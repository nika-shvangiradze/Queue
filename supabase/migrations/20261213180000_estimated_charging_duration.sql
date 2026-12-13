-- Estimated charging duration for waiting queue entries.
-- Planning values only. Actual departure selection remains authoritative.
-- Legacy waiting rows may keep a NULL duration.

ALTER TABLE private.queue_entries
  ADD COLUMN IF NOT EXISTS estimated_duration_minutes integer;

ALTER TABLE private.queue_entries
  DROP CONSTRAINT IF EXISTS queue_entries_estimated_duration_check;

ALTER TABLE private.queue_entries
  ADD CONSTRAINT queue_entries_estimated_duration_check CHECK (
    estimated_duration_minutes IS NULL
    OR (
      estimated_duration_minutes >= 15
      AND estimated_duration_minutes <= 1080
      AND estimated_duration_minutes % 15 = 0
    )
  );

ALTER TABLE public.queue_public
  ADD COLUMN IF NOT EXISTS estimated_duration_minutes integer;

UPDATE public.queue_public q
SET estimated_duration_minutes = e.estimated_duration_minutes
FROM private.queue_entries e
WHERE q.id = e.id
  AND q.estimated_duration_minutes IS DISTINCT FROM e.estimated_duration_minutes;

GRANT SELECT (estimated_duration_minutes) ON TABLE public.queue_public TO authenticated;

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
      'reorder_queue',
      'cancel_reservation',
      'update_estimated_duration'
    )
  );

CREATE OR REPLACE FUNCTION private.assert_estimated_duration(p_minutes integer)
RETURNS integer
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
BEGIN
  IF p_minutes IS NULL
     OR p_minutes < 15
     OR p_minutes > 1080
     OR p_minutes % 15 <> 0 THEN
    RAISE EXCEPTION 'INVALID_DURATION';
  END IF;
  RETURN p_minutes;
END;
$$;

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
      estimated_duration_minutes,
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
      NEW.estimated_duration_minutes,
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
      estimated_duration_minutes = EXCLUDED.estimated_duration_minutes,
      updated_at = EXCLUDED.updated_at
    WHERE public.queue_public.display_name IS DISTINCT FROM EXCLUDED.display_name
       OR public.queue_public.first_name IS DISTINCT FROM EXCLUDED.first_name
       OR public.queue_public.last_name IS DISTINCT FROM EXCLUDED.last_name
       OR public.queue_public.status IS DISTINCT FROM EXCLUDED.status
       OR public.queue_public.joined_at IS DISTINCT FROM EXCLUDED.joined_at
       OR public.queue_public.join_seq IS DISTINCT FROM EXCLUDED.join_seq
       OR public.queue_public.queue_rank IS DISTINCT FROM EXCLUDED.queue_rank
       OR public.queue_public.charging_started_at IS DISTINCT FROM EXCLUDED.charging_started_at
       OR public.queue_public.planned_departure_at IS DISTINCT FROM EXCLUDED.planned_departure_at
       OR public.queue_public.estimated_duration_minutes IS DISTINCT FROM EXCLUDED.estimated_duration_minutes;
  ELSE
    DELETE FROM public.queue_public WHERE id = NEW.id;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS queue_entries_sync_public ON private.queue_entries;
CREATE TRIGGER queue_entries_sync_public
AFTER INSERT OR UPDATE OR DELETE ON private.queue_entries
FOR EACH ROW
EXECUTE FUNCTION private.sync_public_queue();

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
        'joinedAt', ranked.joined_at,
        'estimatedDurationMinutes', ranked.estimated_duration_minutes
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
      q.estimated_duration_minutes,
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
      'estimatedDurationMinutes', e.estimated_duration_minutes,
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

-- Keep the deployed join_queue(uuid) contract for clients that are still open
-- during the frontend transition. Legacy joins store an unknown duration.
-- New clients must call the versioned RPC, which requires a duration.
-- Do not create join_queue(integer, uuid): that overload is ambiguous for PostgREST
-- and would replace the deployed one-argument contract.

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

CREATE FUNCTION public.update_estimated_duration(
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
  v_entry private.queue_entries%ROWTYPE;
  v_replay jsonb;
  v_result jsonb;
  v_duration integer;
  v_rank bigint;
  v_joined timestamptz;
  v_seq bigint;
BEGIN
  v_uid := private.require_approved_driver();
  PERFORM pg_catalog.pg_advisory_xact_lock(742001);

  v_replay := private.replay_request(p_request_id);
  IF v_replay IS NOT NULL THEN
    RETURN private.visible_queue_result(v_replay);
  END IF;

  PERFORM private.assert_rate_limit('update_estimated_duration', 12);
  v_duration := private.assert_estimated_duration(p_estimated_duration_minutes);

  SELECT *
  INTO v_entry
  FROM private.queue_entries e
  WHERE e.user_id = v_uid
    AND e.status = 'waiting'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_IN_QUEUE';
  END IF;

  v_rank := v_entry.queue_rank;
  v_joined := v_entry.joined_at;
  v_seq := v_entry.join_seq;

  UPDATE private.queue_entries
  SET estimated_duration_minutes = v_duration
  WHERE id = v_entry.id
    AND user_id = v_uid
    AND status = 'waiting'
    AND queue_rank = v_rank
    AND joined_at = v_joined
    AND join_seq = v_seq;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_IN_QUEUE';
  END IF;

  v_result := private.visible_queue_result(private.queue_snapshot());
  PERFORM private.remember_request(p_request_id, 'update_estimated_duration', v_result);
  RETURN v_result;
END;
$$;

CREATE FUNCTION public.admin_update_estimated_duration(
  p_entry_id uuid,
  p_estimated_duration_minutes integer,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin uuid;
  v_entry private.queue_entries%ROWTYPE;
  v_duration integer;
  v_reason text;
  v_rank bigint;
  v_joined timestamptz;
  v_seq bigint;
BEGIN
  v_admin := private.require_admin();
  PERFORM pg_catalog.pg_advisory_xact_lock(742001);
  v_duration := private.assert_estimated_duration(p_estimated_duration_minutes);
  v_reason := private.normalize_reason(p_reason, true);

  SELECT *
  INTO v_entry
  FROM private.queue_entries e
  WHERE e.id = p_entry_id
    AND e.status = 'waiting'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ENTRY_NOT_FOUND';
  END IF;

  v_rank := v_entry.queue_rank;
  v_joined := v_entry.joined_at;
  v_seq := v_entry.join_seq;

  UPDATE private.queue_entries
  SET estimated_duration_minutes = v_duration
  WHERE id = v_entry.id
    AND status = 'waiting'
    AND queue_rank = v_rank
    AND joined_at = v_joined
    AND join_seq = v_seq;

  INSERT INTO private.admin_audit_log (
    admin_user_id,
    action,
    target_entry_id,
    target_display_name,
    details
  )
  VALUES (
    v_admin,
    'update_estimated_duration',
    v_entry.id,
    v_entry.display_name,
    pg_catalog.jsonb_build_object(
      'reason', v_reason,
      'estimatedDurationMinutes', v_duration,
      'previousEstimatedDurationMinutes', v_entry.estimated_duration_minutes
    )
  );

  RETURN private.queue_snapshot();
END;
$$;

CREATE FUNCTION public.get_queue_forecast_context()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_items jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED';
  END IF;
  IF NOT private.can_read_queue() THEN
    PERFORM private.require_approved_driver();
  END IF;

  SELECT COALESCE(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'id', r.id,
        'startAt', r.start_at,
        'endAt', r.end_at,
        'holdStart', r.hold_start,
        'holdEnd', r.hold_end,
        'status', r.status,
        'ownerEntryId', (
          SELECT e.id
          FROM private.charging_reservations c
          JOIN private.queue_entries e
            ON e.user_id = c.user_id
           AND e.status IN ('waiting', 'charging')
          WHERE c.id = r.id
          LIMIT 1
        )
      )
      ORDER BY r.hold_start, r.id
    ),
    '[]'::jsonb
  )
  INTO v_items
  FROM public.reservation_public r
  WHERE r.status IN ('confirmed', 'blocked', 'active')
    AND r.hold_end > r.hold_start;

  RETURN pg_catalog.jsonb_build_object(
    'serverNow', private.app_now(),
    'reservations', v_items
  );
END;
$$;

REVOKE ALL ON FUNCTION private.assert_estimated_duration(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.sync_public_queue() FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.join_queue(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.join_queue(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.join_queue_with_estimated_duration(integer, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.join_queue_with_estimated_duration(integer, uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.update_estimated_duration(integer, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_estimated_duration(integer, uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.admin_update_estimated_duration(uuid, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_update_estimated_duration(uuid, integer, text) TO authenticated;

REVOKE ALL ON FUNCTION public.get_queue_forecast_context() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_queue_forecast_context() TO authenticated;

NOTIFY pgrst, 'reload schema';
