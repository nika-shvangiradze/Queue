-- Replace anonymous driver identity with registered vehicle accounts.
-- Existing anonymous queue rows stay in place so a live session can finish.
-- Historical records are preserved. Anonymous profiles keep a null plate.

ALTER TABLE private.driver_profiles
  ADD COLUMN IF NOT EXISTS vehicle_plate text,
  ADD COLUMN IF NOT EXISTS vehicle_plate_normalized text,
  ADD COLUMN IF NOT EXISTS deletion_requested_at timestamptz;

ALTER TABLE private.driver_profiles
  DROP CONSTRAINT IF EXISTS driver_profiles_plate_pair;

ALTER TABLE private.driver_profiles
  ADD CONSTRAINT driver_profiles_plate_pair CHECK (
    (vehicle_plate IS NULL AND vehicle_plate_normalized IS NULL)
    OR (
      vehicle_plate IS NOT NULL
      AND vehicle_plate_normalized IS NOT NULL
      AND char_length(vehicle_plate_normalized) BETWEEN 4 AND 12
    )
  );

CREATE UNIQUE INDEX IF NOT EXISTS driver_profiles_vehicle_plate_normalized_key
  ON private.driver_profiles (vehicle_plate_normalized)
  WHERE vehicle_plate_normalized IS NOT NULL;

ALTER TABLE private.queue_entries
  ADD COLUMN IF NOT EXISTS vehicle_plate_normalized text;

CREATE UNIQUE INDEX IF NOT EXISTS queue_entries_one_active_per_plate
  ON private.queue_entries (vehicle_plate_normalized)
  WHERE status IN ('waiting', 'charging')
    AND vehicle_plate_normalized IS NOT NULL;

CREATE INDEX IF NOT EXISTS queue_entries_profile_id_idx
  ON private.queue_entries (profile_id);

CREATE INDEX IF NOT EXISTS queue_entries_user_history_idx
  ON private.queue_entries (user_id, status, charging_ended_at);

CREATE TABLE IF NOT EXISTS private.charging_monthly_stats (
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  year integer NOT NULL,
  month integer NOT NULL,
  completed_sessions integer NOT NULL DEFAULT 0,
  duration_seconds bigint NOT NULL DEFAULT 0,
  ended_duration_seconds bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (user_id, year, month),
  CONSTRAINT charging_monthly_stats_month_check CHECK (month BETWEEN 1 AND 12),
  CONSTRAINT charging_monthly_stats_year_check CHECK (year BETWEEN 2020 AND 2100),
  CONSTRAINT charging_monthly_stats_counts_check CHECK (
    completed_sessions >= 0
    AND duration_seconds >= 0
    AND ended_duration_seconds >= 0
  )
);

ALTER TABLE private.charging_monthly_stats ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.charging_monthly_stats FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS private.charging_monthly_applied (
  entry_id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

ALTER TABLE private.charging_monthly_applied ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.charging_monthly_applied FROM PUBLIC, anon, authenticated;

CREATE FUNCTION private.normalize_plate(p_value text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v text;
BEGIN
  IF p_value IS NULL THEN
    RAISE EXCEPTION 'INVALID_PLATE';
  END IF;

  v := pg_catalog.upper(pg_catalog.regexp_replace(pg_catalog.btrim(p_value), '[\s\-]+', '', 'g'));

  IF v !~ '^[A-Z0-9]{4,12}$' OR v !~ '[A-Z]' OR v !~ '[0-9]' THEN
    RAISE EXCEPTION 'INVALID_PLATE';
  END IF;

  RETURN v;
END;
$$;

CREATE FUNCTION private.normalize_email(p_value text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v text;
BEGIN
  IF p_value IS NULL THEN
    RAISE EXCEPTION 'INVALID_EMAIL';
  END IF;

  v := pg_catalog.lower(pg_catalog.btrim(p_value));

  IF pg_catalog.char_length(v) < 5
     OR pg_catalog.char_length(v) > 254
     OR v !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    RAISE EXCEPTION 'INVALID_EMAIL';
  END IF;

  RETURN v;
END;
$$;

CREATE FUNCTION private.tbilisi_month_start(p_year integer, p_month integer)
RETURNS timestamptz
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT pg_catalog.make_timestamp(p_year, p_month, 1, 0, 0, 0) AT TIME ZONE 'Asia/Tbilisi';
$$;

CREATE FUNCTION private.overlap_seconds(
  p_start timestamptz,
  p_end timestamptz,
  p_window_start timestamptz,
  p_window_end timestamptz
)
RETURNS bigint
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT GREATEST(
    0,
    pg_catalog.floor(
      EXTRACT(
        EPOCH FROM (
          LEAST(p_end, p_window_end) - GREATEST(p_start, p_window_start)
        )
      )
    )
  )::bigint;
$$;

CREATE FUNCTION private.record_completed_session(p_entry private.queue_entries)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cursor timestamptz;
  v_month_start timestamptz;
  v_month_end timestamptz;
  v_year integer;
  v_month integer;
  v_seconds bigint;
  v_end_year integer;
  v_end_month integer;
  v_full bigint;
BEGIN
  IF p_entry.status <> 'completed'
     OR p_entry.charging_started_at IS NULL
     OR p_entry.charging_ended_at IS NULL THEN
    RETURN;
  END IF;

  INSERT INTO private.charging_monthly_applied (entry_id, user_id)
  VALUES (p_entry.id, p_entry.user_id)
  ON CONFLICT (entry_id) DO NOTHING;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  v_full := GREATEST(
    0,
    pg_catalog.floor(EXTRACT(EPOCH FROM (p_entry.charging_ended_at - p_entry.charging_started_at)))
  )::bigint;

  v_end_year := EXTRACT(YEAR FROM (p_entry.charging_ended_at AT TIME ZONE 'Asia/Tbilisi'))::integer;
  v_end_month := EXTRACT(MONTH FROM (p_entry.charging_ended_at AT TIME ZONE 'Asia/Tbilisi'))::integer;

  v_year := EXTRACT(YEAR FROM (p_entry.charging_started_at AT TIME ZONE 'Asia/Tbilisi'))::integer;
  v_month := EXTRACT(MONTH FROM (p_entry.charging_started_at AT TIME ZONE 'Asia/Tbilisi'))::integer;

  LOOP
    v_month_start := private.tbilisi_month_start(v_year, v_month);
    v_month_end := private.tbilisi_month_start(
      CASE WHEN v_month = 12 THEN v_year + 1 ELSE v_year END,
      CASE WHEN v_month = 12 THEN 1 ELSE v_month + 1 END
    );
    v_seconds := private.overlap_seconds(
      p_entry.charging_started_at,
      p_entry.charging_ended_at,
      v_month_start,
      v_month_end
    );

    INSERT INTO private.charging_monthly_stats (
      user_id, year, month, completed_sessions, duration_seconds, ended_duration_seconds, updated_at
    )
    VALUES (
      p_entry.user_id,
      v_year,
      v_month,
      CASE WHEN v_year = v_end_year AND v_month = v_end_month THEN 1 ELSE 0 END,
      v_seconds,
      CASE WHEN v_year = v_end_year AND v_month = v_end_month THEN v_full ELSE 0 END,
      pg_catalog.clock_timestamp()
    )
    ON CONFLICT (user_id, year, month) DO UPDATE SET
      completed_sessions = private.charging_monthly_stats.completed_sessions + EXCLUDED.completed_sessions,
      duration_seconds = private.charging_monthly_stats.duration_seconds + EXCLUDED.duration_seconds,
      ended_duration_seconds = private.charging_monthly_stats.ended_duration_seconds + EXCLUDED.ended_duration_seconds,
      updated_at = pg_catalog.clock_timestamp();

    EXIT WHEN v_year = v_end_year AND v_month = v_end_month;
    EXIT WHEN v_month_end >= p_entry.charging_ended_at
      AND NOT (v_year = v_end_year AND v_month = v_end_month)
      AND v_month_end > p_entry.charging_ended_at;

    IF v_month = 12 THEN
      v_year := v_year + 1;
      v_month := 1;
    ELSE
      v_month := v_month + 1;
    END IF;

    EXIT WHEN v_year > v_end_year OR (v_year = v_end_year AND v_month > v_end_month);
  END LOOP;
END;
$$;

CREATE FUNCTION private.capture_completed_session()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.status = 'completed' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'completed') THEN
    PERFORM private.record_completed_session(NEW);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS queue_entries_capture_completed ON private.queue_entries;
CREATE TRIGGER queue_entries_capture_completed
AFTER INSERT OR UPDATE OF status, charging_ended_at ON private.queue_entries
FOR EACH ROW
EXECUTE FUNCTION private.capture_completed_session();

DO $$
DECLARE
  v_entry private.queue_entries%ROWTYPE;
BEGIN
  FOR v_entry IN
    SELECT *
    FROM private.queue_entries
    WHERE status = 'completed'
      AND charging_started_at IS NOT NULL
      AND charging_ended_at IS NOT NULL
  LOOP
    PERFORM private.record_completed_session(v_entry);
  END LOOP;
END;
$$;

CREATE FUNCTION private.create_profile_from_signup()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_first text;
  v_last text;
  v_plate text;
  v_email text;
BEGIN
  IF COALESCE(NEW.is_anonymous, false) THEN
    RETURN NEW;
  END IF;

  IF NEW.raw_user_meta_data IS NULL
     OR NOT (NEW.raw_user_meta_data ? 'vehicle_plate') THEN
    RETURN NEW;
  END IF;

  v_email := private.normalize_email(NEW.email);
  v_first := private.normalize_name(NEW.raw_user_meta_data ->> 'first_name');
  v_last := private.normalize_name(NEW.raw_user_meta_data ->> 'last_name');
  v_plate := private.normalize_plate(NEW.raw_user_meta_data ->> 'vehicle_plate');

  IF EXISTS (
    SELECT 1
    FROM private.driver_profiles p
    WHERE p.vehicle_plate_normalized = v_plate
  ) THEN
    RAISE EXCEPTION 'PLATE_TAKEN';
  END IF;

  INSERT INTO private.driver_profiles (
    user_id, first_name, last_name, vehicle_plate, vehicle_plate_normalized
  )
  VALUES (NEW.id, v_first, v_last, v_plate, v_plate);

  RETURN NEW;
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'PLATE_TAKEN';
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created_profile ON auth.users;
CREATE TRIGGER on_auth_user_created_profile
AFTER INSERT ON auth.users
FOR EACH ROW
EXECUTE FUNCTION private.create_profile_from_signup();

CREATE FUNCTION private.require_registered_driver()
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_anonymous boolean;
  v_confirmed timestamptz;
  v_deleted timestamptz;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED';
  END IF;

  SELECT COALESCE(u.is_anonymous, false), u.email_confirmed_at
  INTO v_anonymous, v_confirmed
  FROM auth.users u
  WHERE u.id = v_uid
    AND u.deleted_at IS NULL;

  IF NOT FOUND OR v_anonymous THEN
    RAISE EXCEPTION 'REGISTERED_ACCOUNT_REQUIRED';
  END IF;

  IF v_confirmed IS NULL THEN
    RAISE EXCEPTION 'EMAIL_NOT_CONFIRMED';
  END IF;

  SELECT p.deletion_requested_at
  INTO v_deleted
  FROM private.driver_profiles p
  WHERE p.user_id = v_uid
    AND p.vehicle_plate_normalized IS NOT NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PROFILE_REQUIRED';
  END IF;

  IF v_deleted IS NOT NULL THEN
    RAISE EXCEPTION 'ACCOUNT_DELETION_PENDING';
  END IF;

  RETURN v_uid;
END;
$$;

CREATE FUNCTION private.require_queue_actor()
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_anonymous boolean;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED';
  END IF;

  SELECT COALESCE(u.is_anonymous, false)
  INTO v_anonymous
  FROM auth.users u
  WHERE u.id = v_uid;

  IF COALESCE(v_anonymous, false) THEN
    IF EXISTS (
      SELECT 1
      FROM private.queue_entries e
      WHERE e.user_id = v_uid
        AND e.status IN ('waiting', 'charging')
    ) THEN
      RETURN v_uid;
    END IF;
    RAISE EXCEPTION 'REGISTERED_ACCOUNT_REQUIRED';
  END IF;

  RETURN private.require_registered_driver();
END;
$$;

CREATE OR REPLACE FUNCTION private.queue_snapshot()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_uid uuid := auth.uid();
  v_active jsonb;
  v_waiting jsonb;
  v_my jsonb;
  v_state text;
  v_has_waiting boolean;
BEGIN
  SELECT pg_catalog.jsonb_build_object(
    'id', q.id,
    'displayName', q.display_name,
    'firstName', q.first_name,
    'lastName', q.last_name,
    'chargingStartedAt', q.charging_started_at,
    'plannedDepartureAt', q.planned_departure_at
  )
  INTO v_active
  FROM public.queue_public q
  WHERE q.status = 'charging'
  LIMIT 1;

  SELECT COALESCE(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'id', ranked.id,
        'position', ranked.position,
        'displayName', ranked.display_name,
        'firstName', ranked.first_name,
        'lastName', ranked.last_name,
        'joinedAt', ranked.joined_at
      )
      ORDER BY ranked.position
    ),
    '[]'::jsonb
  )
  INTO v_waiting
  FROM (
    SELECT
      q.id,
      q.display_name,
      q.first_name,
      q.last_name,
      q.joined_at,
      pg_catalog.row_number() OVER (ORDER BY q.joined_at, q.join_seq, q.id) AS position
    FROM public.queue_public q
    WHERE q.status = 'waiting'
  ) ranked;

  v_has_waiting := pg_catalog.jsonb_array_length(v_waiting) > 0;

  IF v_active IS NOT NULL THEN
    IF (v_active ->> 'plannedDepartureAt')::timestamptz <= v_now THEN
      v_state := 'overdue';
    ELSE
      v_state := 'charging';
    END IF;
  ELSIF v_has_waiting THEN
    v_state := 'waiting';
  ELSE
    v_state := 'free';
  END IF;

  v_my := NULL;
  IF v_uid IS NOT NULL THEN
    SELECT pg_catalog.jsonb_build_object(
      'id', e.id,
      'status', e.status,
      'firstName', e.first_name,
      'lastName', e.last_name,
      'position', CASE
        WHEN e.status = 'waiting' THEN (
          SELECT pg_catalog.count(*)::integer + 1
          FROM private.queue_entries earlier
          WHERE earlier.status = 'waiting'
            AND (
              earlier.joined_at < e.joined_at
              OR (earlier.joined_at = e.joined_at AND earlier.join_seq < e.join_seq)
              OR (
                earlier.joined_at = e.joined_at
                AND earlier.join_seq = e.join_seq
                AND earlier.id < e.id
              )
            )
        )
        ELSE NULL
      END
    )
    INTO v_my
    FROM private.queue_entries e
    WHERE e.user_id = v_uid
      AND e.status IN ('waiting', 'charging')
    LIMIT 1;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'serverNow', v_now,
    'chargerState', v_state,
    'active', v_active,
    'waiting', v_waiting,
    'me', v_my
  );
END;
$$;

DROP FUNCTION IF EXISTS public.join_queue(text, text, uuid);

CREATE FUNCTION public.join_queue(p_request_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_profile private.driver_profiles%ROWTYPE;
  v_replay jsonb;
  v_result jsonb;
BEGIN
  v_uid := private.require_registered_driver();

  PERFORM pg_catalog.pg_advisory_xact_lock(742001);

  v_replay := private.replay_request(p_request_id);
  IF v_replay IS NOT NULL THEN
    RETURN v_replay;
  END IF;

  PERFORM private.assert_rate_limit('join_queue', 8);

  SELECT *
  INTO v_profile
  FROM private.driver_profiles p
  WHERE p.user_id = v_uid
  FOR UPDATE;

  IF NOT FOUND OR v_profile.vehicle_plate_normalized IS NULL THEN
    RAISE EXCEPTION 'PROFILE_REQUIRED';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM private.queue_entries e
    WHERE e.user_id = v_uid
      AND e.status IN ('waiting', 'charging')
  ) OR EXISTS (
    SELECT 1
    FROM private.queue_entries e
    WHERE e.vehicle_plate_normalized = v_profile.vehicle_plate_normalized
      AND e.status IN ('waiting', 'charging')
  ) THEN
    v_result := private.queue_snapshot();
    PERFORM private.remember_request(p_request_id, 'join_queue', v_result);
    RETURN v_result;
  END IF;

  INSERT INTO private.queue_entries (
    user_id,
    profile_id,
    first_name,
    last_name,
    display_name,
    vehicle_plate_normalized,
    status,
    joined_at
  )
  VALUES (
    v_uid,
    v_profile.id,
    v_profile.first_name,
    v_profile.last_name,
    v_profile.first_name || ' ' || v_profile.last_name,
    v_profile.vehicle_plate_normalized,
    'waiting',
    pg_catalog.clock_timestamp()
  );

  v_result := private.queue_snapshot();
  PERFORM private.remember_request(p_request_id, 'join_queue', v_result);
  RETURN v_result;
EXCEPTION
  WHEN unique_violation THEN
    v_result := private.queue_snapshot();
    PERFORM private.remember_request(p_request_id, 'join_queue', v_result);
    RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.start_charging(
  p_planned_departure timestamptz,
  p_request_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_now timestamptz;
  v_entry private.queue_entries%ROWTYPE;
  v_first_id uuid;
  v_replay jsonb;
  v_result jsonb;
BEGIN
  v_uid := private.require_queue_actor();

  PERFORM pg_catalog.pg_advisory_xact_lock(742001);

  v_replay := private.replay_request(p_request_id);
  IF v_replay IS NOT NULL THEN
    RETURN v_replay;
  END IF;

  PERFORM private.assert_rate_limit('start_charging', 10);

  IF EXISTS (
    SELECT 1
    FROM private.queue_entries e
    WHERE e.user_id = v_uid
      AND e.status = 'charging'
  ) THEN
    v_result := private.queue_snapshot();
    PERFORM private.remember_request(p_request_id, 'start_charging', v_result);
    RETURN v_result;
  END IF;

  IF p_planned_departure IS NULL THEN
    RAISE EXCEPTION 'INVALID_DEPARTURE';
  END IF;

  v_now := pg_catalog.clock_timestamp();

  IF p_planned_departure <= v_now + interval '1 minute' THEN
    RAISE EXCEPTION 'INVALID_DEPARTURE';
  END IF;

  IF p_planned_departure > v_now + interval '18 hours' THEN
    RAISE EXCEPTION 'DEPARTURE_TOO_FAR';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM private.queue_entries e
    WHERE e.status = 'charging'
  ) THEN
    RAISE EXCEPTION 'CHARGER_BUSY';
  END IF;

  SELECT e.id
  INTO v_first_id
  FROM private.queue_entries e
  WHERE e.status = 'waiting'
  ORDER BY e.joined_at, e.join_seq, e.id
  LIMIT 1
  FOR UPDATE;

  IF v_first_id IS NULL THEN
    RAISE EXCEPTION 'NOT_YOUR_TURN';
  END IF;

  SELECT *
  INTO v_entry
  FROM private.queue_entries e
  WHERE e.id = v_first_id
  FOR UPDATE;

  IF v_entry.user_id <> v_uid THEN
    RAISE EXCEPTION 'NOT_YOUR_TURN';
  END IF;

  IF v_entry.status <> 'waiting' THEN
    RAISE EXCEPTION 'NOT_YOUR_TURN';
  END IF;

  UPDATE private.queue_entries
  SET
    status = 'charging',
    charging_started_at = pg_catalog.clock_timestamp(),
    planned_departure_at = p_planned_departure
  WHERE id = v_entry.id
    AND user_id = v_uid
    AND status = 'waiting';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_YOUR_TURN';
  END IF;

  v_result := private.queue_snapshot();
  PERFORM private.remember_request(p_request_id, 'start_charging', v_result);
  RETURN v_result;
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'CHARGER_BUSY';
END;
$$;

CREATE OR REPLACE FUNCTION public.finish_charging(
  p_request_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_entry private.queue_entries%ROWTYPE;
  v_replay jsonb;
  v_result jsonb;
  v_updated integer;
BEGIN
  v_uid := private.require_queue_actor();

  PERFORM pg_catalog.pg_advisory_xact_lock(742001);

  v_replay := private.replay_request(p_request_id);
  IF v_replay IS NOT NULL THEN
    RETURN v_replay;
  END IF;

  PERFORM private.assert_rate_limit('finish_charging', 10);

  SELECT *
  INTO v_entry
  FROM private.queue_entries e
  WHERE e.user_id = v_uid
    AND e.status = 'charging'
  FOR UPDATE;

  IF NOT FOUND THEN
    IF EXISTS (
      SELECT 1
      FROM private.queue_entries e
      WHERE e.user_id = v_uid
        AND e.status = 'completed'
        AND e.charging_ended_at > pg_catalog.clock_timestamp() - interval '10 minutes'
    ) AND NOT EXISTS (
      SELECT 1
      FROM private.queue_entries e
      WHERE e.user_id = v_uid
        AND e.status IN ('waiting', 'charging')
    ) THEN
      v_result := private.queue_snapshot();
      PERFORM private.remember_request(p_request_id, 'finish_charging', v_result);
      RETURN v_result;
    END IF;

    RAISE EXCEPTION 'NOT_CHARGING';
  END IF;

  UPDATE private.queue_entries
  SET
    status = 'completed',
    charging_ended_at = pg_catalog.clock_timestamp(),
    closed_at = pg_catalog.clock_timestamp(),
    ended_reason = 'driver_finished'
  WHERE id = v_entry.id
    AND user_id = v_uid
    AND status = 'charging';

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  IF v_updated <> 1 THEN
    RAISE EXCEPTION 'NOT_CHARGING';
  END IF;

  v_result := private.queue_snapshot();
  PERFORM private.remember_request(p_request_id, 'finish_charging', v_result);
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.leave_queue(
  p_request_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_entry private.queue_entries%ROWTYPE;
  v_replay jsonb;
  v_result jsonb;
  v_updated integer;
BEGIN
  v_uid := private.require_queue_actor();

  PERFORM pg_catalog.pg_advisory_xact_lock(742001);

  v_replay := private.replay_request(p_request_id);
  IF v_replay IS NOT NULL THEN
    RETURN v_replay;
  END IF;

  PERFORM private.assert_rate_limit('leave_queue', 10);

  SELECT *
  INTO v_entry
  FROM private.queue_entries e
  WHERE e.user_id = v_uid
    AND e.status = 'waiting'
  FOR UPDATE;

  IF NOT FOUND THEN
    IF EXISTS (
      SELECT 1
      FROM private.queue_entries e
      WHERE e.user_id = v_uid
        AND e.status = 'left'
        AND e.closed_at > pg_catalog.clock_timestamp() - interval '10 minutes'
    ) AND NOT EXISTS (
      SELECT 1
      FROM private.queue_entries e
      WHERE e.user_id = v_uid
        AND e.status IN ('waiting', 'charging')
    ) THEN
      v_result := private.queue_snapshot();
      PERFORM private.remember_request(p_request_id, 'leave_queue', v_result);
      RETURN v_result;
    END IF;

    RAISE EXCEPTION 'NOT_IN_QUEUE';
  END IF;

  UPDATE private.queue_entries
  SET
    status = 'left',
    closed_at = pg_catalog.clock_timestamp(),
    ended_reason = 'driver_left'
  WHERE id = v_entry.id
    AND user_id = v_uid
    AND status = 'waiting';

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  IF v_updated <> 1 THEN
    RAISE EXCEPTION 'NOT_IN_QUEUE';
  END IF;

  v_result := private.queue_snapshot();
  PERFORM private.remember_request(p_request_id, 'leave_queue', v_result);
  RETURN v_result;
END;
$$;

CREATE FUNCTION public.validate_registration_input(
  p_first_name text,
  p_last_name text,
  p_vehicle_plate text,
  p_email text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_plate text;
BEGIN
  PERFORM private.normalize_name(p_first_name);
  PERFORM private.normalize_name(p_last_name);
  PERFORM private.normalize_email(p_email);
  v_plate := private.normalize_plate(p_vehicle_plate);

  IF EXISTS (
    SELECT 1
    FROM private.driver_profiles p
    WHERE p.vehicle_plate_normalized = v_plate
  ) THEN
    RAISE EXCEPTION 'PLATE_TAKEN';
  END IF;

  RETURN pg_catalog.jsonb_build_object('ok', true);
END;
$$;

CREATE FUNCTION public.get_my_profile()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_profile private.driver_profiles%ROWTYPE;
  v_email text;
  v_confirmed boolean;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED';
  END IF;

  IF COALESCE((auth.jwt() ->> 'is_anonymous')::boolean, false) THEN
    RAISE EXCEPTION 'REGISTERED_ACCOUNT_REQUIRED';
  END IF;

  SELECT *
  INTO v_profile
  FROM private.driver_profiles p
  WHERE p.user_id = v_uid;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PROFILE_REQUIRED';
  END IF;

  SELECT u.email, u.email_confirmed_at IS NOT NULL
  INTO v_email, v_confirmed
  FROM auth.users u
  WHERE u.id = v_uid;

  RETURN pg_catalog.jsonb_build_object(
    'firstName', v_profile.first_name,
    'lastName', v_profile.last_name,
    'email', v_email,
    'emailConfirmed', v_confirmed,
    'vehiclePlate', v_profile.vehicle_plate,
    'deletionRequestedAt', v_profile.deletion_requested_at
  );
END;
$$;

CREATE FUNCTION public.update_my_name(p_first_name text, p_last_name text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_first text;
  v_last text;
BEGIN
  v_uid := private.require_registered_driver();
  PERFORM private.assert_rate_limit('update_my_name', 8);

  v_first := private.normalize_name(p_first_name);
  v_last := private.normalize_name(p_last_name);

  UPDATE private.driver_profiles
  SET
    first_name = v_first,
    last_name = v_last,
    updated_at = pg_catalog.clock_timestamp()
  WHERE user_id = v_uid;

  UPDATE private.queue_entries
  SET
    first_name = v_first,
    last_name = v_last,
    display_name = v_first || ' ' || v_last
  WHERE user_id = v_uid
    AND status IN ('waiting', 'charging');

  RETURN public.get_my_profile();
END;
$$;

CREATE FUNCTION public.update_my_vehicle_plate(p_vehicle_plate text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_plate text;
BEGIN
  v_uid := private.require_registered_driver();
  PERFORM private.assert_rate_limit('update_my_vehicle_plate', 6);
  PERFORM pg_catalog.pg_advisory_xact_lock(742001);

  IF EXISTS (
    SELECT 1
    FROM private.queue_entries e
    WHERE e.user_id = v_uid
      AND e.status IN ('waiting', 'charging')
  ) THEN
    RAISE EXCEPTION 'PLATE_CHANGE_BLOCKED';
  END IF;

  v_plate := private.normalize_plate(p_vehicle_plate);

  IF EXISTS (
    SELECT 1
    FROM private.driver_profiles p
    WHERE p.vehicle_plate_normalized = v_plate
      AND p.user_id <> v_uid
  ) THEN
    RAISE EXCEPTION 'PLATE_TAKEN';
  END IF;

  UPDATE private.driver_profiles
  SET
    vehicle_plate = v_plate,
    vehicle_plate_normalized = v_plate,
    updated_at = pg_catalog.clock_timestamp()
  WHERE user_id = v_uid;

  RETURN public.get_my_profile();
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'PLATE_TAKEN';
END;
$$;

CREATE FUNCTION public.get_my_dashboard(p_year integer DEFAULT NULL, p_month integer DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_profile private.driver_profiles%ROWTYPE;
  v_email text;
  v_year integer;
  v_month integer;
  v_start timestamptz;
  v_end timestamptz;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_completed integer := 0;
  v_duration bigint := 0;
  v_ended_duration bigint := 0;
  v_average bigint := 0;
  v_life_count integer := 0;
  v_life_duration bigint := 0;
  v_ongoing jsonb;
  v_queue jsonb;
  v_chart jsonb;
  v_has_detail boolean;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED';
  END IF;
  IF COALESCE((auth.jwt() ->> 'is_anonymous')::boolean, false) THEN
    RAISE EXCEPTION 'REGISTERED_ACCOUNT_REQUIRED';
  END IF;

  SELECT * INTO v_profile
  FROM private.driver_profiles p
  WHERE p.user_id = v_uid;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PROFILE_REQUIRED';
  END IF;

  SELECT u.email INTO v_email FROM auth.users u WHERE u.id = v_uid;

  v_year := COALESCE(p_year, EXTRACT(YEAR FROM (v_now AT TIME ZONE 'Asia/Tbilisi'))::integer);
  v_month := COALESCE(p_month, EXTRACT(MONTH FROM (v_now AT TIME ZONE 'Asia/Tbilisi'))::integer);

  IF v_month < 1 OR v_month > 12 OR v_year < 2020 OR v_year > 2100 THEN
    RAISE EXCEPTION 'INVALID_MONTH';
  END IF;

  v_start := private.tbilisi_month_start(v_year, v_month);
  v_end := private.tbilisi_month_start(
    CASE WHEN v_month = 12 THEN v_year + 1 ELSE v_year END,
    CASE WHEN v_month = 12 THEN 1 ELSE v_month + 1 END
  );

  SELECT EXISTS (
    SELECT 1
    FROM private.queue_entries e
    WHERE e.user_id = v_uid
      AND e.status = 'completed'
      AND e.charging_started_at IS NOT NULL
      AND e.charging_ended_at IS NOT NULL
      AND e.charging_ended_at >= v_now - interval '90 days'
  ) OR NOT EXISTS (
    SELECT 1 FROM private.charging_monthly_stats s
    WHERE s.user_id = v_uid AND s.year = v_year AND s.month = v_month
  )
  INTO v_has_detail;

  IF v_start >= v_now - interval '90 days' THEN
    SELECT
      COUNT(*) FILTER (
        WHERE e.charging_ended_at >= v_start AND e.charging_ended_at < v_end
      )::integer,
      COALESCE(SUM(
        private.overlap_seconds(e.charging_started_at, e.charging_ended_at, v_start, v_end)
      ), 0)::bigint,
      COALESCE(SUM(
        CASE
          WHEN e.charging_ended_at >= v_start AND e.charging_ended_at < v_end
          THEN GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (e.charging_ended_at - e.charging_started_at))))
          ELSE 0
        END
      ), 0)::bigint
    INTO v_completed, v_duration, v_ended_duration
    FROM private.queue_entries e
    WHERE e.user_id = v_uid
      AND e.status = 'completed'
      AND e.charging_started_at IS NOT NULL
      AND e.charging_ended_at IS NOT NULL
      AND e.charging_started_at < v_end
      AND e.charging_ended_at >= v_start;
  ELSE
    SELECT
      COALESCE(s.completed_sessions, 0),
      COALESCE(s.duration_seconds, 0),
      COALESCE(s.ended_duration_seconds, 0)
    INTO v_completed, v_duration, v_ended_duration
    FROM private.charging_monthly_stats s
    WHERE s.user_id = v_uid
      AND s.year = v_year
      AND s.month = v_month;

    v_completed := COALESCE(v_completed, 0);
    v_duration := COALESCE(v_duration, 0);
    v_ended_duration := COALESCE(v_ended_duration, 0);
  END IF;

  IF v_completed > 0 THEN
    v_average := (v_ended_duration / v_completed)::bigint;
  END IF;

  SELECT
    COUNT(*)::integer,
    COALESCE(SUM(GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (e.charging_ended_at - e.charging_started_at))))), 0)::bigint
  INTO v_life_count, v_life_duration
  FROM private.queue_entries e
  WHERE e.user_id = v_uid
    AND e.status = 'completed'
    AND e.charging_started_at IS NOT NULL
    AND e.charging_ended_at IS NOT NULL;

  SELECT
    COALESCE(SUM(s.completed_sessions), 0)::integer,
    COALESCE(SUM(s.ended_duration_seconds), 0)::bigint
  INTO v_life_count, v_life_duration
  FROM private.charging_monthly_stats s
  WHERE s.user_id = v_uid;

  -- Lifetime totals come from retained aggregates, which include purged detail rows
  -- and sessions still present in history.
  SELECT COALESCE(SUM(s.completed_sessions), 0)::integer,
         COALESCE(SUM(s.ended_duration_seconds), 0)::bigint
  INTO v_life_count, v_life_duration
  FROM private.charging_monthly_stats s
  WHERE s.user_id = v_uid;

  SELECT pg_catalog.jsonb_build_object(
    'status', e.status,
    'position', CASE
      WHEN e.status = 'waiting' THEN (
        SELECT pg_catalog.count(*)::integer + 1
        FROM private.queue_entries earlier
        WHERE earlier.status = 'waiting'
          AND (
            earlier.joined_at < e.joined_at
            OR (earlier.joined_at = e.joined_at AND earlier.join_seq < e.join_seq)
            OR (
              earlier.joined_at = e.joined_at
              AND earlier.join_seq = e.join_seq
              AND earlier.id < e.id
            )
          )
      )
      ELSE NULL
    END,
    'chargingStartedAt', e.charging_started_at,
    'plannedDepartureAt', e.planned_departure_at,
    'elapsedSeconds', CASE
      WHEN e.status = 'charging' AND e.charging_started_at IS NOT NULL
      THEN GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (v_now - e.charging_started_at))))::bigint
      ELSE NULL
    END
  )
  INTO v_queue
  FROM private.queue_entries e
  WHERE e.user_id = v_uid
    AND e.status IN ('waiting', 'charging')
  LIMIT 1;

  IF v_queue IS NOT NULL AND (v_queue ->> 'status') = 'charging' THEN
    v_ongoing := v_queue;
  ELSE
    v_ongoing := NULL;
  END IF;

  SELECT COALESCE(pg_catalog.jsonb_agg(day_row ORDER BY day_row ->> 'date'), '[]'::jsonb)
  INTO v_chart
  FROM (
    SELECT pg_catalog.jsonb_build_object(
      'date', to_char(day_start AT TIME ZONE 'Asia/Tbilisi', 'YYYY-MM-DD'),
      'sessions', (
        SELECT COUNT(*)::integer
        FROM private.queue_entries e
        WHERE e.user_id = v_uid
          AND e.status = 'completed'
          AND e.charging_started_at IS NOT NULL
          AND e.charging_ended_at IS NOT NULL
          AND (e.charging_ended_at AT TIME ZONE 'Asia/Tbilisi')::date
            = (day_start AT TIME ZONE 'Asia/Tbilisi')::date
      ),
      'durationSeconds', (
        SELECT COALESCE(SUM(
          private.overlap_seconds(
            e.charging_started_at,
            e.charging_ended_at,
            day_start,
            day_start + interval '1 day'
          )
        ), 0)::bigint
        FROM private.queue_entries e
        WHERE e.user_id = v_uid
          AND e.status = 'completed'
          AND e.charging_started_at IS NOT NULL
          AND e.charging_ended_at IS NOT NULL
          AND e.charging_started_at < day_start + interval '1 day'
          AND e.charging_ended_at > day_start
      )
    ) AS day_row
    FROM generate_series(v_start, v_end - interval '1 day', interval '1 day') AS day_start
  ) days;

  RETURN pg_catalog.jsonb_build_object(
    'firstName', v_profile.first_name,
    'lastName', v_profile.last_name,
    'email', v_email,
    'vehiclePlate', v_profile.vehicle_plate,
    'year', v_year,
    'month', v_month,
    'queue', v_queue,
    'ongoing', v_ongoing,
    'completedSessions', v_completed,
    'durationSeconds', v_duration,
    'averageDurationSeconds', v_average,
    'lifetimeCompletedSessions', v_life_count,
    'lifetimeDurationSeconds', v_life_duration,
    'chart', v_chart,
    'detailAvailable', v_start >= v_now - interval '90 days'
  );
END;
$$;

CREATE FUNCTION public.get_my_charging_history(
  p_year integer DEFAULT NULL,
  p_month integer DEFAULT NULL,
  p_page integer DEFAULT 1,
  p_page_size integer DEFAULT 10
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_year integer;
  v_month integer;
  v_start timestamptz;
  v_end timestamptz;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_page integer;
  v_size integer;
  v_total integer;
  v_items jsonb;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED';
  END IF;
  IF COALESCE((auth.jwt() ->> 'is_anonymous')::boolean, false) THEN
    RAISE EXCEPTION 'REGISTERED_ACCOUNT_REQUIRED';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM private.driver_profiles p WHERE p.user_id = v_uid
  ) THEN
    RAISE EXCEPTION 'PROFILE_REQUIRED';
  END IF;

  v_year := COALESCE(p_year, EXTRACT(YEAR FROM (v_now AT TIME ZONE 'Asia/Tbilisi'))::integer);
  v_month := COALESCE(p_month, EXTRACT(MONTH FROM (v_now AT TIME ZONE 'Asia/Tbilisi'))::integer);
  IF v_month < 1 OR v_month > 12 OR v_year < 2020 OR v_year > 2100 THEN
    RAISE EXCEPTION 'INVALID_MONTH';
  END IF;

  v_page := GREATEST(1, COALESCE(p_page, 1));
  v_size := LEAST(20, GREATEST(1, COALESCE(p_page_size, 10)));
  v_start := private.tbilisi_month_start(v_year, v_month);
  v_end := private.tbilisi_month_start(
    CASE WHEN v_month = 12 THEN v_year + 1 ELSE v_year END,
    CASE WHEN v_month = 12 THEN 1 ELSE v_month + 1 END
  );

  SELECT COUNT(*)::integer
  INTO v_total
  FROM private.queue_entries e
  WHERE e.user_id = v_uid
    AND e.status = 'completed'
    AND e.charging_started_at IS NOT NULL
    AND e.charging_ended_at IS NOT NULL
    AND e.charging_ended_at >= v_start
    AND e.charging_ended_at < v_end;

  SELECT COALESCE(pg_catalog.jsonb_agg(item ORDER BY item ->> 'chargingEndedAt' DESC), '[]'::jsonb)
  INTO v_items
  FROM (
    SELECT pg_catalog.jsonb_build_object(
      'id', e.id,
      'chargingDate', to_char(e.charging_started_at AT TIME ZONE 'Asia/Tbilisi', 'YYYY-MM-DD'),
      'chargingStartedAt', e.charging_started_at,
      'plannedDepartureAt', e.planned_departure_at,
      'chargingEndedAt', e.charging_ended_at,
      'durationSeconds', GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (e.charging_ended_at - e.charging_started_at))))::bigint,
      'completionStatus', COALESCE(e.ended_reason, 'completed')
    ) AS item
    FROM private.queue_entries e
    WHERE e.user_id = v_uid
      AND e.status = 'completed'
      AND e.charging_started_at IS NOT NULL
      AND e.charging_ended_at IS NOT NULL
      AND e.charging_ended_at >= v_start
      AND e.charging_ended_at < v_end
    ORDER BY e.charging_ended_at DESC, e.id DESC
    OFFSET (v_page - 1) * v_size
    LIMIT v_size
  ) page_rows;

  RETURN pg_catalog.jsonb_build_object(
    'year', v_year,
    'month', v_month,
    'page', v_page,
    'pageSize', v_size,
    'total', v_total,
    'items', v_items
  );
END;
$$;

CREATE FUNCTION public.request_account_deletion()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
BEGIN
  v_uid := private.require_registered_driver();
  PERFORM private.assert_rate_limit('request_account_deletion', 3);
  PERFORM pg_catalog.pg_advisory_xact_lock(742001);

  IF EXISTS (
    SELECT 1
    FROM private.queue_entries e
    WHERE e.user_id = v_uid
      AND e.status IN ('waiting', 'charging')
  ) THEN
    RAISE EXCEPTION 'ACCOUNT_DELETE_BLOCKED';
  END IF;

  UPDATE private.driver_profiles
  SET deletion_requested_at = pg_catalog.clock_timestamp()
  WHERE user_id = v_uid;

  DELETE FROM private.queue_entries
  WHERE user_id = v_uid;

  DELETE FROM private.charging_monthly_applied
  WHERE user_id = v_uid;

  DELETE FROM private.charging_monthly_stats
  WHERE user_id = v_uid;

  DELETE FROM private.mutation_requests
  WHERE user_id = v_uid;

  DELETE FROM private.driver_profiles
  WHERE user_id = v_uid;

  DELETE FROM auth.users
  WHERE id = v_uid;

  RETURN pg_catalog.jsonb_build_object('deleted', true);
END;
$$;

CREATE OR REPLACE FUNCTION private.purge_expired_records()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_deleted integer;
  v_entry private.queue_entries%ROWTYPE;
BEGIN
  FOR v_entry IN
    SELECT *
    FROM private.queue_entries
    WHERE status = 'completed'
      AND charging_started_at IS NOT NULL
      AND charging_ended_at IS NOT NULL
      AND COALESCE(closed_at, charging_ended_at, joined_at) < pg_catalog.clock_timestamp() - interval '90 days'
  LOOP
    PERFORM private.record_completed_session(v_entry);
  END LOOP;

  DELETE FROM private.queue_entries
  WHERE status IN ('completed', 'left', 'removed')
    AND COALESCE(closed_at, charging_ended_at, joined_at) < pg_catalog.clock_timestamp() - interval '90 days';

  GET DIAGNOSTICS v_deleted = ROW_COUNT;

  DELETE FROM private.mutation_requests
  WHERE created_at < pg_catalog.clock_timestamp() - interval '2 days';

  DELETE FROM private.rate_limits
  WHERE window_start < pg_catalog.clock_timestamp() - interval '2 days';

  DELETE FROM private.driver_profiles p
  WHERE p.vehicle_plate_normalized IS NULL
    AND NOT EXISTS (
      SELECT 1
      FROM private.queue_entries e
      WHERE e.profile_id = p.id
    )
    AND p.updated_at < pg_catalog.clock_timestamp() - interval '90 days';

  RETURN v_deleted;
END;
$$;

CREATE OR REPLACE FUNCTION private.is_admin()
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_anonymous boolean;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RETURN false;
  END IF;

  v_anonymous := COALESCE((auth.jwt() ->> 'is_anonymous')::boolean, false);
  IF v_anonymous THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM private.admin_users a
    WHERE a.user_id = v_uid
  );
END;
$$;

REVOKE ALL ON FUNCTION private.normalize_plate(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.normalize_email(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.tbilisi_month_start(integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.overlap_seconds(timestamptz, timestamptz, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.record_completed_session(private.queue_entries) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.capture_completed_session() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.create_profile_from_signup() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.require_registered_driver() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.require_queue_actor() FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.join_queue(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.validate_registration_input(text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_my_profile() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.update_my_name(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.update_my_vehicle_plate(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_my_dashboard(integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_my_charging_history(integer, integer, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.request_account_deletion() FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.join_queue(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.validate_registration_input(text, text, text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_my_profile() TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_my_name(text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_my_vehicle_plate(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_my_dashboard(integer, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_my_charging_history(integer, integer, integer, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.request_account_deletion() TO authenticated;

REVOKE EXECUTE ON FUNCTION public.join_queue(uuid) FROM anon;
REVOKE EXECUTE ON FUNCTION public.get_my_profile() FROM anon;
REVOKE EXECUTE ON FUNCTION public.update_my_name(text, text) FROM anon;
REVOKE EXECUTE ON FUNCTION public.update_my_vehicle_plate(text) FROM anon;
REVOKE EXECUTE ON FUNCTION public.get_my_dashboard(integer, integer) FROM anon;
REVOKE EXECUTE ON FUNCTION public.get_my_charging_history(integer, integer, integer, integer) FROM anon;
REVOKE EXECUTE ON FUNCTION public.request_account_deletion() FROM anon;

GRANT EXECUTE ON FUNCTION public.start_charging(timestamptz, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.finish_charging(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.leave_queue(uuid) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.start_charging(timestamptz, uuid) FROM anon;
REVOKE EXECUTE ON FUNCTION public.finish_charging(uuid) FROM anon;
REVOKE EXECUTE ON FUNCTION public.leave_queue(uuid) FROM anon;

COMMENT ON TABLE private.charging_monthly_stats IS
  'Long-term monthly charging aggregates. Detailed sessions remain for 90 days.';
COMMENT ON COLUMN private.driver_profiles.vehicle_plate_normalized IS
  'Normalized vehicle plate. Unique when present. Legacy anonymous profiles may be null.';
COMMENT ON FUNCTION private.purge_expired_records() IS
  'Deletes detailed historical charging records older than 90 days after monthly aggregates are stored.';
