-- Charging queue schema, policies, and transactional RPCs.
-- Private driver records stay in the private schema.
-- Public reads go through a sanitized projection and snapshot RPC.

CREATE SCHEMA IF NOT EXISTS private;

REVOKE ALL ON SCHEMA private FROM PUBLIC;
REVOKE ALL ON SCHEMA private FROM anon, authenticated;

CREATE TABLE private.driver_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES auth.users (id) ON DELETE CASCADE,
  first_name text NOT NULL,
  last_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT driver_profiles_first_name_len CHECK (char_length(first_name) BETWEEN 1 AND 40),
  CONSTRAINT driver_profiles_last_name_len CHECK (char_length(last_name) BETWEEN 1 AND 40)
);

CREATE TABLE private.queue_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  profile_id uuid NOT NULL REFERENCES private.driver_profiles (id) ON DELETE CASCADE,
  first_name text NOT NULL,
  last_name text NOT NULL,
  display_name text NOT NULL,
  status text NOT NULL,
  joined_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  join_seq bigint GENERATED ALWAYS AS IDENTITY,
  charging_started_at timestamptz,
  planned_departure_at timestamptz,
  charging_ended_at timestamptz,
  closed_at timestamptz,
  ended_reason text,
  CONSTRAINT queue_entries_status_check CHECK (
    status IN ('waiting', 'charging', 'completed', 'left', 'removed')
  ),
  CONSTRAINT queue_entries_name_len CHECK (
    char_length(first_name) BETWEEN 1 AND 40
    AND char_length(last_name) BETWEEN 1 AND 40
  ),
  CONSTRAINT queue_entries_times_check CHECK (
    (
      status = 'waiting'
      AND charging_started_at IS NULL
      AND planned_departure_at IS NULL
      AND charging_ended_at IS NULL
    )
    OR (
      status = 'charging'
      AND charging_started_at IS NOT NULL
      AND planned_departure_at IS NOT NULL
      AND charging_ended_at IS NULL
    )
    OR (
      status = 'completed'
      AND charging_started_at IS NOT NULL
      AND planned_departure_at IS NOT NULL
      AND charging_ended_at IS NOT NULL
    )
    OR (status IN ('left', 'removed'))
  ),
  CONSTRAINT queue_entries_departure_after_start CHECK (
    planned_departure_at IS NULL
    OR charging_started_at IS NULL
    OR planned_departure_at > charging_started_at
  ),
  CONSTRAINT queue_entries_end_after_start CHECK (
    charging_ended_at IS NULL
    OR charging_started_at IS NULL
    OR charging_ended_at >= charging_started_at
  )
);

CREATE UNIQUE INDEX queue_entries_one_active_per_user
  ON private.queue_entries (user_id)
  WHERE status IN ('waiting', 'charging');

CREATE UNIQUE INDEX queue_entries_single_charging
  ON private.queue_entries ((true))
  WHERE status = 'charging';

CREATE INDEX queue_entries_waiting_order
  ON private.queue_entries (joined_at, join_seq, id)
  WHERE status = 'waiting';

CREATE INDEX queue_entries_history_retention
  ON private.queue_entries (status, closed_at, joined_at);

CREATE TABLE private.admin_users (
  user_id uuid PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE private.admin_audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  action text NOT NULL,
  target_entry_id uuid,
  target_display_name text,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT admin_audit_action_check CHECK (
    action IN ('remove_waiting', 'terminate_charging', 'purge_history')
  )
);

CREATE TABLE private.rate_limits (
  actor uuid NOT NULL,
  action text NOT NULL,
  window_start timestamptz NOT NULL,
  hits integer NOT NULL,
  PRIMARY KEY (actor, action, window_start)
);

CREATE TABLE private.mutation_requests (
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  action text NOT NULL,
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (user_id, request_id)
);

CREATE TABLE public.queue_public (
  id uuid PRIMARY KEY,
  display_name text NOT NULL,
  first_name text NOT NULL,
  last_name text NOT NULL,
  status text NOT NULL,
  joined_at timestamptz NOT NULL,
  join_seq bigint NOT NULL,
  charging_started_at timestamptz,
  planned_departure_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT queue_public_status_check CHECK (status IN ('waiting', 'charging'))
);

ALTER TABLE private.driver_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.queue_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.admin_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.admin_audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.mutation_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.queue_public ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE private.driver_profiles FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE private.queue_entries FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE private.admin_users FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE private.admin_audit_log FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE private.rate_limits FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE private.mutation_requests FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.queue_public FROM PUBLIC, anon, authenticated;

GRANT USAGE ON SCHEMA public TO anon, authenticated;
GRANT SELECT (
  id,
  display_name,
  first_name,
  last_name,
  status,
  joined_at,
  join_seq,
  charging_started_at,
  planned_departure_at,
  updated_at
) ON TABLE public.queue_public TO anon, authenticated;

CREATE POLICY queue_public_read
  ON public.queue_public
  FOR SELECT
  TO anon, authenticated
  USING (true);

ALTER TABLE public.queue_public REPLICA IDENTITY FULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'queue_public'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.queue_public;
  END IF;
END;
$$;

CREATE FUNCTION private.normalize_name(p_value text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v text;
BEGIN
  IF p_value IS NULL THEN
    RAISE EXCEPTION 'INVALID_NAME';
  END IF;

  v := pg_catalog.btrim(pg_catalog.regexp_replace(p_value, '\s+', ' ', 'g'));

  IF pg_catalog.char_length(v) < 1 OR pg_catalog.char_length(v) > 40 THEN
    RAISE EXCEPTION 'INVALID_NAME';
  END IF;

  IF v ~ '[[:digit:]]' OR v ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'INVALID_NAME';
  END IF;

  IF v ~ '[!@#$%^&*()_+=\[\]{};:"\\|,.<>/?`~]' THEN
    RAISE EXCEPTION 'INVALID_NAME';
  END IF;

  IF v !~ '[[:alpha:]]' AND v !~ '[ა-ჰ]' THEN
    RAISE EXCEPTION 'INVALID_NAME';
  END IF;

  RETURN v;
END;
$$;

CREATE FUNCTION private.assert_rate_limit(p_action text, p_limit integer)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor uuid;
  v_window timestamptz;
  v_hits integer;
BEGIN
  v_actor := auth.uid();
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED';
  END IF;

  v_window := pg_catalog.date_trunc('minute', pg_catalog.clock_timestamp());

  INSERT INTO private.rate_limits (actor, action, window_start, hits)
  VALUES (v_actor, p_action, v_window, 1)
  ON CONFLICT (actor, action, window_start)
  DO UPDATE SET hits = private.rate_limits.hits + 1
  RETURNING hits INTO v_hits;

  IF v_hits > p_limit THEN
    RAISE EXCEPTION 'RATE_LIMITED';
  END IF;
END;
$$;

CREATE FUNCTION private.is_admin()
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

CREATE FUNCTION private.require_admin()
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL OR NOT private.is_admin() THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;
  RETURN v_uid;
END;
$$;

CREATE FUNCTION private.sync_public_queue()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM public.queue_public WHERE id = OLD.id;
    RETURN OLD;
  END IF;

  IF NEW.status IN ('waiting', 'charging') THEN
    INSERT INTO public.queue_public (
      id,
      display_name,
      first_name,
      last_name,
      status,
      joined_at,
      join_seq,
      charging_started_at,
      planned_departure_at,
      updated_at
    )
    VALUES (
      NEW.id,
      NEW.display_name,
      NEW.first_name,
      NEW.last_name,
      NEW.status,
      NEW.joined_at,
      NEW.join_seq,
      NEW.charging_started_at,
      NEW.planned_departure_at,
      pg_catalog.clock_timestamp()
    )
    ON CONFLICT (id) DO UPDATE SET
      display_name = EXCLUDED.display_name,
      first_name = EXCLUDED.first_name,
      last_name = EXCLUDED.last_name,
      status = EXCLUDED.status,
      joined_at = EXCLUDED.joined_at,
      join_seq = EXCLUDED.join_seq,
      charging_started_at = EXCLUDED.charging_started_at,
      planned_departure_at = EXCLUDED.planned_departure_at,
      updated_at = EXCLUDED.updated_at;
  ELSE
    DELETE FROM public.queue_public WHERE id = NEW.id;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER queue_entries_sync_public
AFTER INSERT OR UPDATE OR DELETE ON private.queue_entries
FOR EACH ROW
EXECUTE FUNCTION private.sync_public_queue();

CREATE FUNCTION private.queue_snapshot()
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

CREATE FUNCTION private.remember_request(
  p_request_id uuid,
  p_action text,
  p_response jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_request_id IS NULL THEN
    RETURN;
  END IF;

  INSERT INTO private.mutation_requests (user_id, request_id, action, response)
  VALUES (auth.uid(), p_request_id, p_action, p_response)
  ON CONFLICT (user_id, request_id) DO NOTHING;
END;
$$;

CREATE FUNCTION private.replay_request(p_request_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_response jsonb;
BEGIN
  IF p_request_id IS NULL OR auth.uid() IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT m.response
  INTO v_response
  FROM private.mutation_requests m
  WHERE m.user_id = auth.uid()
    AND m.request_id = p_request_id;

  RETURN v_response;
END;
$$;

CREATE FUNCTION public.get_queue_snapshot()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  RETURN private.queue_snapshot();
END;
$$;

CREATE FUNCTION public.join_queue(
  p_first_name text,
  p_last_name text,
  p_request_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_first text;
  v_last text;
  v_profile_id uuid;
  v_replay jsonb;
  v_result jsonb;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(742001);

  v_replay := private.replay_request(p_request_id);
  IF v_replay IS NOT NULL THEN
    RETURN v_replay;
  END IF;

  PERFORM private.assert_rate_limit('join_queue', 8);

  v_first := private.normalize_name(p_first_name);
  v_last := private.normalize_name(p_last_name);

  IF EXISTS (
    SELECT 1
    FROM private.queue_entries e
    WHERE e.user_id = v_uid
      AND e.status IN ('waiting', 'charging')
  ) THEN
    v_result := private.queue_snapshot();
    PERFORM private.remember_request(p_request_id, 'join_queue', v_result);
    RETURN v_result;
  END IF;

  INSERT INTO private.driver_profiles (user_id, first_name, last_name)
  VALUES (v_uid, v_first, v_last)
  ON CONFLICT (user_id) DO UPDATE SET
    first_name = EXCLUDED.first_name,
    last_name = EXCLUDED.last_name,
    updated_at = pg_catalog.clock_timestamp()
  RETURNING id INTO v_profile_id;

  INSERT INTO private.queue_entries (
    user_id,
    profile_id,
    first_name,
    last_name,
    display_name,
    status,
    joined_at
  )
  VALUES (
    v_uid,
    v_profile_id,
    v_first,
    v_last,
    v_first || ' ' || v_last,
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

CREATE FUNCTION public.start_charging(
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
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED';
  END IF;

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

CREATE FUNCTION public.finish_charging(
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
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED';
  END IF;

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

CREATE FUNCTION public.leave_queue(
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
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED';
  END IF;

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

CREATE FUNCTION public.admin_dashboard()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin uuid;
  v_waiting jsonb;
  v_active jsonb;
  v_audit jsonb;
BEGIN
  v_admin := private.require_admin();

  SELECT COALESCE(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'id', ranked.id,
        'position', ranked.position,
        'displayName', ranked.display_name,
        'joinedAt', ranked.joined_at,
        'status', ranked.status
      )
      ORDER BY ranked.position
    ),
    '[]'::jsonb
  )
  INTO v_waiting
  FROM (
    SELECT
      e.id,
      e.display_name,
      e.joined_at,
      e.status,
      pg_catalog.row_number() OVER (ORDER BY e.joined_at, e.join_seq, e.id) AS position
    FROM private.queue_entries e
    WHERE e.status = 'waiting'
  ) ranked;

  SELECT pg_catalog.jsonb_build_object(
    'id', e.id,
    'displayName', e.display_name,
    'chargingStartedAt', e.charging_started_at,
    'plannedDepartureAt', e.planned_departure_at,
    'status', e.status
  )
  INTO v_active
  FROM private.queue_entries e
  WHERE e.status = 'charging'
  LIMIT 1;

  SELECT COALESCE(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'id', a.id,
        'action', a.action,
        'targetDisplayName', a.target_display_name,
        'createdAt', a.created_at,
        'details', a.details
      )
      ORDER BY a.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_audit
  FROM (
    SELECT *
    FROM private.admin_audit_log
    ORDER BY created_at DESC
    LIMIT 50
  ) a;

  RETURN pg_catalog.jsonb_build_object(
    'waiting', v_waiting,
    'active', v_active,
    'audit', v_audit
  );
END;
$$;

CREATE FUNCTION public.admin_remove_waiting(p_entry_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin uuid;
  v_entry private.queue_entries%ROWTYPE;
BEGIN
  v_admin := private.require_admin();
  PERFORM pg_catalog.pg_advisory_xact_lock(742001);

  IF p_entry_id IS NULL THEN
    RAISE EXCEPTION 'ENTRY_NOT_FOUND';
  END IF;

  SELECT *
  INTO v_entry
  FROM private.queue_entries e
  WHERE e.id = p_entry_id
  FOR UPDATE;

  IF NOT FOUND OR v_entry.status <> 'waiting' THEN
    RAISE EXCEPTION 'ENTRY_NOT_FOUND';
  END IF;

  UPDATE private.queue_entries
  SET
    status = 'removed',
    closed_at = pg_catalog.clock_timestamp(),
    ended_reason = 'admin_removed'
  WHERE id = v_entry.id
    AND status = 'waiting';

  INSERT INTO private.admin_audit_log (
    admin_user_id,
    action,
    target_entry_id,
    target_display_name,
    details
  )
  VALUES (
    v_admin,
    'remove_waiting',
    v_entry.id,
    v_entry.display_name,
    pg_catalog.jsonb_build_object('previousStatus', 'waiting')
  );

  RETURN public.admin_dashboard();
END;
$$;

CREATE FUNCTION public.admin_terminate_charging(p_entry_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin uuid;
  v_entry private.queue_entries%ROWTYPE;
BEGIN
  v_admin := private.require_admin();
  PERFORM pg_catalog.pg_advisory_xact_lock(742001);

  IF p_entry_id IS NULL THEN
    RAISE EXCEPTION 'ENTRY_NOT_FOUND';
  END IF;

  SELECT *
  INTO v_entry
  FROM private.queue_entries e
  WHERE e.id = p_entry_id
  FOR UPDATE;

  IF NOT FOUND OR v_entry.status <> 'charging' THEN
    RAISE EXCEPTION 'ENTRY_NOT_FOUND';
  END IF;

  UPDATE private.queue_entries
  SET
    status = 'completed',
    charging_ended_at = pg_catalog.clock_timestamp(),
    closed_at = pg_catalog.clock_timestamp(),
    ended_reason = 'admin_terminated'
  WHERE id = v_entry.id
    AND status = 'charging';

  INSERT INTO private.admin_audit_log (
    admin_user_id,
    action,
    target_entry_id,
    target_display_name,
    details
  )
  VALUES (
    v_admin,
    'terminate_charging',
    v_entry.id,
    v_entry.display_name,
    pg_catalog.jsonb_build_object(
      'plannedDepartureAt', v_entry.planned_departure_at,
      'chargingStartedAt', v_entry.charging_started_at
    )
  );

  RETURN public.admin_dashboard();
END;
$$;

CREATE FUNCTION private.purge_expired_records()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_deleted integer;
BEGIN
  DELETE FROM private.queue_entries
  WHERE status IN ('completed', 'left', 'removed')
    AND COALESCE(closed_at, charging_ended_at, joined_at) < pg_catalog.clock_timestamp() - interval '90 days';

  GET DIAGNOSTICS v_deleted = ROW_COUNT;

  DELETE FROM private.mutation_requests
  WHERE created_at < pg_catalog.clock_timestamp() - interval '2 days';

  DELETE FROM private.rate_limits
  WHERE window_start < pg_catalog.clock_timestamp() - interval '2 days';

  DELETE FROM private.driver_profiles p
  WHERE NOT EXISTS (
    SELECT 1
    FROM private.queue_entries e
    WHERE e.profile_id = p.id
  )
  AND p.updated_at < pg_catalog.clock_timestamp() - interval '90 days';

  RETURN v_deleted;
END;
$$;

CREATE FUNCTION public.admin_purge_history()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin uuid;
  v_deleted integer;
BEGIN
  v_admin := private.require_admin();
  v_deleted := private.purge_expired_records();

  INSERT INTO private.admin_audit_log (
    admin_user_id,
    action,
    details
  )
  VALUES (
    v_admin,
    'purge_history',
    pg_catalog.jsonb_build_object('deleted', v_deleted, 'retentionDays', 90)
  );

  RETURN public.admin_dashboard();
END;
$$;

REVOKE ALL ON FUNCTION private.normalize_name(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.assert_rate_limit(text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.is_admin() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.require_admin() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.sync_public_queue() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.queue_snapshot() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.remember_request(uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.replay_request(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.purge_expired_records() FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.get_queue_snapshot() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.join_queue(text, text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.start_charging(timestamptz, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.finish_charging(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.leave_queue(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_dashboard() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_remove_waiting(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_terminate_charging(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_purge_history() FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.get_queue_snapshot() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.join_queue(text, text, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.start_charging(timestamptz, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.finish_charging(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.leave_queue(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_dashboard() TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_remove_waiting(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_terminate_charging(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_purge_history() TO authenticated;

REVOKE EXECUTE ON FUNCTION public.join_queue(text, text, uuid) FROM anon;
REVOKE EXECUTE ON FUNCTION public.start_charging(timestamptz, uuid) FROM anon;
REVOKE EXECUTE ON FUNCTION public.finish_charging(uuid) FROM anon;
REVOKE EXECUTE ON FUNCTION public.leave_queue(uuid) FROM anon;
REVOKE EXECUTE ON FUNCTION public.admin_dashboard() FROM anon;
REVOKE EXECUTE ON FUNCTION public.admin_remove_waiting(uuid) FROM anon;
REVOKE EXECUTE ON FUNCTION public.admin_terminate_charging(uuid) FROM anon;
REVOKE EXECUTE ON FUNCTION public.admin_purge_history() FROM anon;

COMMENT ON TABLE private.queue_entries IS
  'Private charging history. Completed, left, and removed rows are retained for 90 days.';
COMMENT ON TABLE public.queue_public IS
  'Sanitized live queue projection without Auth user identifiers.';
COMMENT ON FUNCTION private.purge_expired_records() IS
  'Deletes historical charging records older than 90 days.';
