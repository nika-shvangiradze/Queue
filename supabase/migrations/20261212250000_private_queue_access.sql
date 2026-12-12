-- Make the charging queue private.
-- Unauthenticated callers lose table, RPC, and realtime read access.
-- Approved registered drivers and administrators may read the live queue.
-- Pending, rejected, and suspended accounts keep owner-only session release.
-- Existing accounts, queue rows, sessions, and statistics are preserved.

CREATE OR REPLACE FUNCTION private.can_read_queue()
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RETURN false;
  END IF;

  IF COALESCE((auth.jwt() ->> 'is_anonymous')::boolean, false) THEN
    RETURN false;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM auth.users u
    WHERE u.id = v_uid
      AND u.deleted_at IS NULL
      AND COALESCE(u.is_anonymous, false) = false
  ) THEN
    RETURN false;
  END IF;

  IF private.is_admin() THEN
    RETURN true;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM private.driver_profiles p
    WHERE p.user_id = v_uid
      AND p.approval_status = 'approved'
      AND p.deletion_requested_at IS NULL
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.can_read_queue()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT private.can_read_queue();
$$;

REVOKE ALL ON FUNCTION public.can_read_queue() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_read_queue() TO authenticated;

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
        ORDER BY first_entry.joined_at, first_entry.join_seq, first_entry.id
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

CREATE OR REPLACE FUNCTION private.visible_queue_result(p_result jsonb)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF private.can_read_queue() THEN
    IF p_result IS NOT NULL AND p_result ? 'waiting' THEN
      RETURN p_result;
    END IF;
    RETURN private.queue_snapshot();
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'ownerOnly', true,
    'me', private.owner_session_payload()
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.get_my_active_session()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED';
  END IF;

  RETURN private.owner_session_payload();
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_active_session() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_active_session() TO authenticated;

CREATE OR REPLACE FUNCTION public.get_queue_snapshot()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_status text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED';
  END IF;

  IF private.can_read_queue() THEN
    RETURN private.queue_snapshot();
  END IF;

  IF COALESCE((auth.jwt() ->> 'is_anonymous')::boolean, false) THEN
    RAISE EXCEPTION 'REGISTERED_ACCOUNT_REQUIRED';
  END IF;

  SELECT p.approval_status
  INTO v_status
  FROM private.driver_profiles p
  WHERE p.user_id = auth.uid();

  IF v_status = 'rejected' THEN
    RAISE EXCEPTION 'ACCOUNT_REJECTED';
  END IF;
  IF v_status = 'suspended' THEN
    RAISE EXCEPTION 'ACCOUNT_SUSPENDED';
  END IF;

  RAISE EXCEPTION 'ACCOUNT_PENDING';
END;
$$;

REVOKE ALL ON FUNCTION public.get_queue_snapshot() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_queue_snapshot() TO authenticated;
REVOKE EXECUTE ON FUNCTION public.get_queue_snapshot() FROM anon;

CREATE OR REPLACE FUNCTION public.join_queue(p_request_id uuid DEFAULT NULL::uuid)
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
  v_uid := private.require_approved_driver();

  PERFORM pg_catalog.pg_advisory_xact_lock(742001);

  v_replay := private.replay_request(p_request_id);
  IF v_replay IS NOT NULL THEN
    RETURN private.visible_queue_result(v_replay);
  END IF;

  PERFORM private.assert_rate_limit('join_queue', 8);

  SELECT *
  INTO v_profile
  FROM private.driver_profiles p
  WHERE p.user_id = v_uid
  FOR UPDATE;

  IF NOT FOUND
     OR v_profile.vehicle_plate_normalized IS NULL
     OR v_profile.first_name IS NULL
     OR v_profile.last_name IS NULL THEN
    RAISE EXCEPTION 'PROFILE_INCOMPLETE';
  END IF;

  IF v_profile.approval_status IS DISTINCT FROM 'approved' THEN
    RAISE EXCEPTION 'ACCOUNT_PENDING';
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
    v_result := private.visible_queue_result(private.queue_snapshot());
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

  v_result := private.visible_queue_result(private.queue_snapshot());
  PERFORM private.remember_request(p_request_id, 'join_queue', v_result);
  RETURN v_result;
EXCEPTION
  WHEN unique_violation THEN
    v_result := private.visible_queue_result(private.queue_snapshot());
    PERFORM private.remember_request(p_request_id, 'join_queue', v_result);
    RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.leave_queue(p_request_id uuid DEFAULT NULL::uuid)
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
    RETURN private.visible_queue_result(v_replay);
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
      v_result := private.visible_queue_result(private.queue_snapshot());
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

  v_result := private.visible_queue_result(private.queue_snapshot());
  PERFORM private.remember_request(p_request_id, 'leave_queue', v_result);
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.finish_charging(p_request_id uuid DEFAULT NULL::uuid)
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
    RETURN private.visible_queue_result(v_replay);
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
      v_result := private.visible_queue_result(private.queue_snapshot());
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

  v_result := private.visible_queue_result(private.queue_snapshot());
  PERFORM private.remember_request(p_request_id, 'finish_charging', v_result);
  RETURN v_result;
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

  v_result := private.visible_queue_result(private.queue_snapshot());
  PERFORM private.remember_request(p_request_id, 'start_charging', v_result);
  RETURN v_result;
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'CHARGER_BUSY';
END;
$$;

REVOKE ALL ON FUNCTION public.join_queue(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.leave_queue(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.finish_charging(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.start_charging(timestamp with time zone, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.join_queue(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.leave_queue(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.finish_charging(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.start_charging(timestamp with time zone, uuid) TO authenticated;

REVOKE ALL ON TABLE public.queue_public FROM PUBLIC, anon;
REVOKE SELECT (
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
) ON TABLE public.queue_public FROM anon;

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
) ON TABLE public.queue_public TO authenticated;

DROP POLICY IF EXISTS queue_public_read ON public.queue_public;
CREATE POLICY queue_public_read
  ON public.queue_public
  FOR SELECT
  TO authenticated
  USING (public.can_read_queue());

REVOKE ALL ON TABLE public.account_status FROM PUBLIC, anon;
GRANT SELECT (user_id, approval_status, updated_at) ON TABLE public.account_status TO authenticated;

COMMENT ON TABLE public.queue_public IS
  'Sanitized live queue projection without Auth user identifiers. Readable only by approved drivers and administrators.';
