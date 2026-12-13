-- Expose each waiting entry's estimated duration to the administrator dashboard
-- so duration edits start from the current value instead of a default of 60.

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
        'isSelf', ranked.user_id = v_admin,
        'estimatedDurationMinutes', ranked.estimated_duration_minutes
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
      e.estimated_duration_minutes,
      pg_catalog.row_number() OVER (ORDER BY e.queue_rank, e.joined_at, e.join_seq, e.id) AS position
    FROM private.queue_entries e
    WHERE e.status = 'waiting'
  ) ranked;

  SELECT pg_catalog.jsonb_build_object(
    'id', e.id,
    'displayName', e.display_name,
    'chargingStartedAt', e.charging_started_at,
    'plannedDepartureAt', e.planned_departure_at,
    'status', e.status,
    'isSelf', e.user_id = v_admin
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

REVOKE ALL ON FUNCTION public.admin_dashboard() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_dashboard() TO authenticated;

NOTIFY pgrst, 'reload schema';
