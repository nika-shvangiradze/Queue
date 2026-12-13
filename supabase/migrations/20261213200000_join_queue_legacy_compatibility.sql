-- Restore an unambiguous legacy join contract for clients deployed before
-- estimated charging duration. Safe to apply after either the breaking
-- join_queue(integer, uuid) migration or the compatible duration migration.

DROP FUNCTION IF EXISTS public.join_queue(integer, uuid);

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
    joined_at,
    estimated_duration_minutes
  )
  VALUES (
    v_uid,
    v_profile.id,
    v_profile.first_name,
    v_profile.last_name,
    v_profile.first_name || ' ' || v_profile.last_name,
    v_profile.vehicle_plate_normalized,
    'waiting',
    pg_catalog.clock_timestamp(),
    NULL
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

CREATE OR REPLACE FUNCTION public.join_queue_with_estimated_duration(
  p_estimated_duration_minutes integer,
  p_request_id uuid DEFAULT NULL::uuid
)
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
  v_duration integer;
BEGIN
  v_uid := private.require_approved_driver();

  PERFORM pg_catalog.pg_advisory_xact_lock(742001);

  v_replay := private.replay_request(p_request_id);
  IF v_replay IS NOT NULL THEN
    RETURN private.visible_queue_result(v_replay);
  END IF;

  PERFORM private.assert_rate_limit('join_queue', 8);
  v_duration := private.assert_estimated_duration(p_estimated_duration_minutes);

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
    joined_at,
    estimated_duration_minutes
  )
  VALUES (
    v_uid,
    v_profile.id,
    v_profile.first_name,
    v_profile.last_name,
    v_profile.first_name || ' ' || v_profile.last_name,
    v_profile.vehicle_plate_normalized,
    'waiting',
    pg_catalog.clock_timestamp(),
    v_duration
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

REVOKE ALL ON FUNCTION public.join_queue(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.join_queue(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.join_queue_with_estimated_duration(integer, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.join_queue_with_estimated_duration(integer, uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
