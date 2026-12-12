-- Administrator waiting-queue reordering.
-- Original join timestamps, charging history, and statistics stay unchanged.
-- Waiting order is stored in queue_rank so a reorder does not rewrite joined_at.

ALTER TABLE private.queue_entries
  ADD COLUMN IF NOT EXISTS queue_rank bigint NOT NULL DEFAULT 0;

ALTER TABLE public.queue_public
  ADD COLUMN IF NOT EXISTS queue_rank bigint NOT NULL DEFAULT 0;

WITH ranked AS (
  SELECT
    id,
    pg_catalog.row_number() OVER (ORDER BY joined_at, join_seq, id) AS position
  FROM private.queue_entries
  WHERE status = 'waiting'
)
UPDATE private.queue_entries e
SET queue_rank = ranked.position
FROM ranked
WHERE e.id = ranked.id;

UPDATE public.queue_public q
SET queue_rank = e.queue_rank
FROM private.queue_entries e
WHERE q.id = e.id;

CREATE UNIQUE INDEX IF NOT EXISTS queue_entries_waiting_rank
  ON private.queue_entries (queue_rank)
  WHERE status = 'waiting';

CREATE INDEX IF NOT EXISTS queue_entries_waiting_rank_order
  ON private.queue_entries (queue_rank, joined_at, join_seq, id)
  WHERE status = 'waiting';

CREATE TABLE IF NOT EXISTS private.queue_revision (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  revision bigint NOT NULL DEFAULT 1
);

ALTER TABLE private.queue_revision ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.queue_revision FROM PUBLIC, anon, authenticated;

INSERT INTO private.queue_revision (id, revision)
VALUES (true, 1)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE private.admin_audit_log
  DROP CONSTRAINT IF EXISTS admin_audit_action_check;

ALTER TABLE private.admin_audit_log
  ADD CONSTRAINT admin_audit_action_check CHECK (
    action IN (
      'remove_waiting',
      'terminate_charging',
      'purge_history',
      'approve_user',
      'reject_user',
      'suspend_user',
      'reactivate_user',
      'suspend_remove_waiting',
      'reorder_queue'
    )
  );

CREATE OR REPLACE FUNCTION private.assign_queue_rank()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.status = 'waiting' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'waiting') THEN
    SELECT COALESCE(pg_catalog.max(e.queue_rank), 0) + 1
    INTO NEW.queue_rank
    FROM private.queue_entries e
    WHERE e.status = 'waiting'
      AND e.id IS DISTINCT FROM NEW.id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS queue_entries_assign_rank ON private.queue_entries;
CREATE TRIGGER queue_entries_assign_rank
BEFORE INSERT OR UPDATE OF status ON private.queue_entries
FOR EACH ROW
EXECUTE FUNCTION private.assign_queue_rank();

CREATE OR REPLACE FUNCTION private.bump_queue_revision()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('waiting', 'charging') THEN
      UPDATE private.queue_revision
      SET revision = revision + 1
      WHERE id;
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status IN ('waiting', 'charging') THEN
      UPDATE private.queue_revision
      SET revision = revision + 1
      WHERE id;
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.status IS DISTINCT FROM NEW.status
     OR OLD.queue_rank IS DISTINCT FROM NEW.queue_rank THEN
    UPDATE private.queue_revision
    SET revision = revision + 1
    WHERE id;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS queue_entries_bump_revision ON private.queue_entries;
CREATE TRIGGER queue_entries_bump_revision
AFTER INSERT OR UPDATE OF status, queue_rank OR DELETE ON private.queue_entries
FOR EACH ROW
EXECUTE FUNCTION private.bump_queue_revision();

CREATE OR REPLACE FUNCTION private.sync_public_queue()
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
      queue_rank,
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
      NEW.queue_rank,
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
      queue_rank = EXCLUDED.queue_rank,
      charging_started_at = EXCLUDED.charging_started_at,
      planned_departure_at = EXCLUDED.planned_departure_at,
      updated_at = EXCLUDED.updated_at;
  ELSE
    DELETE FROM public.queue_public WHERE id = NEW.id;
  END IF;

  RETURN NEW;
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
      pg_catalog.row_number() OVER (ORDER BY q.queue_rank, q.joined_at, q.join_seq, q.id) AS position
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
              earlier.queue_rank < e.queue_rank
              OR (
                earlier.queue_rank = e.queue_rank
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

CREATE OR REPLACE FUNCTION private.owner_session_payload()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_my jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT pg_catalog.jsonb_build_object(
    'id', e.id,
    'status', e.status,
    'firstName', e.first_name,
    'lastName', e.last_name,
    'chargingStartedAt', e.charging_started_at,
    'plannedDepartureAt', e.planned_departure_at,
    'canStart', (
      e.status = 'waiting'
      AND NOT EXISTS (
        SELECT 1
        FROM private.queue_entries busy
        WHERE busy.status = 'charging'
      )
      AND e.id = (
        SELECT first_entry.id
        FROM private.queue_entries first_entry
        WHERE first_entry.status = 'waiting'
        ORDER BY first_entry.queue_rank, first_entry.joined_at, first_entry.join_seq, first_entry.id
        LIMIT 1
      )
    )
  )
  INTO v_my
  FROM private.queue_entries e
  WHERE e.user_id = v_uid
    AND e.status IN ('waiting', 'charging')
  LIMIT 1;

  RETURN v_my;
END;
$$;

CREATE OR REPLACE FUNCTION public.start_charging(
  p_planned_departure timestamp with time zone,
  p_request_id uuid DEFAULT NULL::uuid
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
  v_anonymous boolean;
BEGIN
  v_uid := private.require_queue_actor();

  SELECT COALESCE(u.is_anonymous, false)
  INTO v_anonymous
  FROM auth.users u
  WHERE u.id = v_uid;

  IF NOT COALESCE(v_anonymous, false) THEN
    IF EXISTS (
      SELECT 1
      FROM private.queue_entries e
      WHERE e.user_id = v_uid
        AND e.status = 'charging'
    ) THEN
      RETURN private.visible_queue_result(private.queue_snapshot());
    END IF;
    PERFORM private.require_approved_driver();
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(742001);

  v_replay := private.replay_request(p_request_id);
  IF v_replay IS NOT NULL THEN
    RETURN private.visible_queue_result(v_replay);
  END IF;

  PERFORM private.assert_rate_limit('start_charging', 10);

  IF EXISTS (
    SELECT 1
    FROM private.queue_entries e
    WHERE e.user_id = v_uid
      AND e.status = 'charging'
  ) THEN
    v_result := private.visible_queue_result(private.queue_snapshot());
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
  ORDER BY e.queue_rank, e.joined_at, e.join_seq, e.id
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

  v_result := private.visible_queue_result(private.queue_snapshot());
  PERFORM private.remember_request(p_request_id, 'start_charging', v_result);
  RETURN v_result;
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'CHARGER_BUSY';
END;
$$;

CREATE OR REPLACE FUNCTION public.get_my_dashboard(p_year integer DEFAULT NULL::integer, p_month integer DEFAULT NULL::integer)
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
BEGIN
  v_uid := private.require_approved_driver();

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
            earlier.queue_rank < e.queue_rank
            OR (
              earlier.queue_rank = e.queue_rank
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
    'firstName', COALESCE(v_profile.first_name, ''),
    'lastName', COALESCE(v_profile.last_name, ''),
    'email', v_email,
    'vehiclePlate', COALESCE(v_profile.vehicle_plate, ''),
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

CREATE OR REPLACE FUNCTION public.admin_dashboard()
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
  v_history jsonb;
  v_total integer;
  v_pending integer;
  v_approved integer;
  v_suspended integer;
  v_waiting_count integer;
  v_completed integer;
  v_duration bigint;
  v_state text;
  v_revision bigint;
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  v_admin := private.require_admin();

  SELECT COUNT(*)::integer INTO v_total
  FROM private.driver_profiles p
  JOIN auth.users u ON u.id = p.user_id
  WHERE COALESCE(u.is_anonymous, false) = false
    AND u.deleted_at IS NULL;

  SELECT COUNT(*)::integer INTO v_pending
  FROM private.driver_profiles p
  JOIN auth.users u ON u.id = p.user_id
  WHERE p.approval_status = 'pending'
    AND COALESCE(u.is_anonymous, false) = false
    AND u.deleted_at IS NULL;

  SELECT COUNT(*)::integer INTO v_approved
  FROM private.driver_profiles p
  JOIN auth.users u ON u.id = p.user_id
  WHERE p.approval_status = 'approved'
    AND COALESCE(u.is_anonymous, false) = false
    AND u.deleted_at IS NULL;

  SELECT COUNT(*)::integer INTO v_suspended
  FROM private.driver_profiles p
  JOIN auth.users u ON u.id = p.user_id
  WHERE p.approval_status = 'suspended'
    AND COALESCE(u.is_anonymous, false) = false
    AND u.deleted_at IS NULL;

  SELECT COUNT(*)::integer INTO v_waiting_count
  FROM private.queue_entries e
  WHERE e.status = 'waiting';

  SELECT
    COUNT(*)::integer,
    COALESCE(SUM(GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (e.charging_ended_at - e.charging_started_at))))), 0)::bigint
  INTO v_completed, v_duration
  FROM private.queue_entries e
  WHERE e.status = 'completed'
    AND e.charging_started_at IS NOT NULL
    AND e.charging_ended_at IS NOT NULL;

  SELECT COALESCE(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'id', ranked.id,
        'position', ranked.position,
        'displayName', ranked.display_name,
        'joinedAt', ranked.joined_at,
        'status', ranked.status,
        'isSelf', ranked.user_id = v_admin
      )
      ORDER BY ranked.position
    ),
    '[]'::jsonb
  )
  INTO v_waiting
  FROM (
    SELECT
      e.id,
      e.user_id,
      e.display_name,
      e.joined_at,
      e.status,
      pg_catalog.row_number() OVER (ORDER BY e.queue_rank, e.joined_at, e.join_seq, e.id) AS position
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

  IF v_active IS NOT NULL THEN
    IF (v_active ->> 'plannedDepartureAt')::timestamptz <= v_now THEN
      v_state := 'overdue';
    ELSE
      v_state := 'charging';
    END IF;
  ELSIF COALESCE(v_waiting_count, 0) > 0 THEN
    v_state := 'waiting';
  ELSE
    v_state := 'free';
  END IF;

  SELECT COALESCE(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'id', a.id,
        'action', a.action,
        'targetDisplayName', a.target_display_name,
        'createdAt', a.created_at,
        'details', a.details,
        'reason', a.reason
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

  SELECT COALESCE(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'id', h.id,
        'displayName', h.display_name,
        'chargingStartedAt', h.charging_started_at,
        'chargingEndedAt', h.charging_ended_at,
        'durationSeconds', GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (h.charging_ended_at - h.charging_started_at))))::bigint,
        'endedReason', h.ended_reason
      )
      ORDER BY h.charging_ended_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_history
  FROM (
    SELECT e.id, e.display_name, e.charging_started_at, e.charging_ended_at, e.ended_reason
    FROM private.queue_entries e
    WHERE e.status = 'completed'
      AND e.charging_started_at IS NOT NULL
      AND e.charging_ended_at IS NOT NULL
    ORDER BY e.charging_ended_at DESC
    LIMIT 30
  ) h;

  SELECT r.revision
  INTO v_revision
  FROM private.queue_revision r
  WHERE r.id;

  RETURN pg_catalog.jsonb_build_object(
    'waiting', v_waiting,
    'active', v_active,
    'audit', v_audit,
    'history', v_history,
    'queueRevision', COALESCE(v_revision, 1),
    'overview', pg_catalog.jsonb_build_object(
      'totalRegisteredDrivers', COALESCE(v_total, 0),
      'pendingApprovals', COALESCE(v_pending, 0),
      'approvedDrivers', COALESCE(v_approved, 0),
      'suspendedDrivers', COALESCE(v_suspended, 0),
      'chargerState', v_state,
      'waitingCount', COALESCE(v_waiting_count, 0),
      'completedSessions', COALESCE(v_completed, 0),
      'totalDurationSeconds', COALESCE(v_duration, 0)
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_reorder_waiting(
  p_entry_id uuid,
  p_new_position integer,
  p_expected_position integer,
  p_expected_revision bigint,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin uuid;
  v_reason text;
  v_entry private.queue_entries%ROWTYPE;
  v_revision bigint;
  v_ids uuid[];
  v_next uuid[];
  v_ordered uuid[];
  v_count integer;
  v_from integer;
  v_index integer;
  v_slot integer;
  v_rest integer;
  v_current integer;
  v_charging_id uuid;
  v_charging_started timestamptz;
  v_charging_departure timestamptz;
  v_joined timestamptz;
BEGIN
  v_admin := private.require_admin();
  v_reason := private.normalize_reason(p_reason, true);

  PERFORM pg_catalog.pg_advisory_xact_lock(742001);

  IF p_entry_id IS NULL OR p_expected_position IS NULL OR p_expected_revision IS NULL THEN
    RAISE EXCEPTION 'INVALID_QUEUE_POSITION';
  END IF;

  SELECT r.revision
  INTO v_revision
  FROM private.queue_revision r
  WHERE r.id
  FOR UPDATE;

  IF v_revision IS DISTINCT FROM p_expected_revision THEN
    RAISE EXCEPTION 'QUEUE_STALE';
  END IF;

  PERFORM 1
  FROM private.queue_entries e
  WHERE e.status = 'waiting'
  ORDER BY e.id
  FOR UPDATE;

  SELECT e.id, e.charging_started_at, e.planned_departure_at
  INTO v_charging_id, v_charging_started, v_charging_departure
  FROM private.queue_entries e
  WHERE e.status = 'charging'
  FOR UPDATE;

  SELECT *
  INTO v_entry
  FROM private.queue_entries e
  WHERE e.id = p_entry_id
  FOR UPDATE;

  IF NOT FOUND OR v_entry.status <> 'waiting' THEN
    RAISE EXCEPTION 'ENTRY_NOT_FOUND';
  END IF;

  v_joined := v_entry.joined_at;

  SELECT COALESCE(pg_catalog.array_agg(ordered.id ORDER BY ordered.position), ARRAY[]::uuid[])
  INTO v_ids
  FROM (
    SELECT
      e.id,
      pg_catalog.row_number() OVER (ORDER BY e.queue_rank, e.joined_at, e.join_seq, e.id) AS position
    FROM private.queue_entries e
    WHERE e.status = 'waiting'
  ) ordered;

  v_count := COALESCE(pg_catalog.array_length(v_ids, 1), 0);
  v_from := NULL;

  FOR v_index IN 1..v_count LOOP
    IF v_ids[v_index] = p_entry_id THEN
      v_from := v_index;
    END IF;
  END LOOP;

  IF v_from IS NULL THEN
    RAISE EXCEPTION 'ENTRY_NOT_FOUND';
  END IF;

  IF v_from <> p_expected_position THEN
    RAISE EXCEPTION 'QUEUE_STALE';
  END IF;

  IF p_new_position IS NULL OR p_new_position < 1 OR p_new_position > v_count OR p_new_position = v_from THEN
    RAISE EXCEPTION 'INVALID_QUEUE_POSITION';
  END IF;

  v_next := ARRAY[]::uuid[];
  FOR v_index IN 1..v_count LOOP
    IF v_index <> v_from THEN
      v_next := pg_catalog.array_append(v_next, v_ids[v_index]);
    END IF;
  END LOOP;

  v_ordered := ARRAY[]::uuid[];
  v_rest := 1;
  FOR v_slot IN 1..v_count LOOP
    IF v_slot = p_new_position THEN
      v_ordered := pg_catalog.array_append(v_ordered, p_entry_id);
    ELSE
      v_ordered := pg_catalog.array_append(v_ordered, v_next[v_rest]);
      v_rest := v_rest + 1;
    END IF;
  END LOOP;

  UPDATE private.queue_entries e
  SET queue_rank = -1000000 - ordered.ord
  FROM pg_catalog.unnest(v_ordered) WITH ORDINALITY AS ordered(id, ord)
  WHERE e.id = ordered.id
    AND e.status = 'waiting';

  UPDATE private.queue_entries e
  SET queue_rank = ordered.ord
  FROM pg_catalog.unnest(v_ordered) WITH ORDINALITY AS ordered(id, ord)
  WHERE e.id = ordered.id
    AND e.status = 'waiting';

  IF EXISTS (
    SELECT 1
    FROM private.queue_entries e
    WHERE e.id = p_entry_id
      AND e.joined_at IS DISTINCT FROM v_joined
  ) THEN
    RAISE EXCEPTION 'QUEUE_STALE';
  END IF;

  SELECT ranked.position
  INTO v_current
  FROM (
    SELECT
      e.id,
      pg_catalog.row_number() OVER (ORDER BY e.queue_rank, e.joined_at, e.join_seq, e.id) AS position
    FROM private.queue_entries e
    WHERE e.status = 'waiting'
  ) ranked
  WHERE ranked.id = p_entry_id;

  IF v_current IS DISTINCT FROM p_new_position THEN
    RAISE EXCEPTION 'QUEUE_STALE';
  END IF;

  IF (
    SELECT COUNT(*) <> COUNT(DISTINCT ranked.position)
      OR MIN(ranked.position) <> 1
      OR MAX(ranked.position) <> COUNT(*)
    FROM (
      SELECT pg_catalog.row_number() OVER (ORDER BY e.queue_rank, e.joined_at, e.join_seq, e.id) AS position
      FROM private.queue_entries e
      WHERE e.status = 'waiting'
    ) ranked
  ) THEN
    RAISE EXCEPTION 'QUEUE_STALE';
  END IF;

  IF v_charging_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM private.queue_entries e
    WHERE e.id = v_charging_id
      AND e.status = 'charging'
      AND e.charging_started_at IS NOT DISTINCT FROM v_charging_started
      AND e.planned_departure_at IS NOT DISTINCT FROM v_charging_departure
  ) THEN
    RAISE EXCEPTION 'QUEUE_STALE';
  END IF;

  INSERT INTO private.admin_audit_log (
    admin_user_id,
    action,
    target_entry_id,
    target_user_id,
    target_display_name,
    reason,
    details
  )
  VALUES (
    v_admin,
    'reorder_queue',
    v_entry.id,
    v_entry.user_id,
    v_entry.display_name,
    v_reason,
    pg_catalog.jsonb_build_object(
      'previousPosition', v_from,
      'newPosition', p_new_position,
      'reason', v_reason
    )
  );

  RETURN public.admin_dashboard();
END;
$$;

REVOKE ALL ON FUNCTION private.assign_queue_rank() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.bump_queue_revision() FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.admin_reorder_waiting(uuid, integer, integer, bigint, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_reorder_waiting(uuid, integer, integer, bigint, text) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.admin_reorder_waiting(uuid, integer, integer, bigint, text) FROM anon;

GRANT SELECT (queue_rank) ON TABLE public.queue_public TO authenticated;

GRANT EXECUTE ON FUNCTION public.start_charging(timestamp with time zone, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_my_dashboard(integer, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_dashboard() TO authenticated;

COMMENT ON COLUMN private.queue_entries.queue_rank IS
  'Waiting-queue order. Lower values are served first. Join timestamps stay unchanged when an administrator reorders the queue.';
COMMENT ON FUNCTION public.admin_reorder_waiting(uuid, integer, integer, bigint, text) IS
  'Moves one waiting driver to a new queue position. Administrator only.';
