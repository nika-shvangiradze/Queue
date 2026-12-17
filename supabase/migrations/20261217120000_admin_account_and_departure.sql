ALTER TABLE private.admin_audit_log
  DROP CONSTRAINT admin_audit_action_check,
  ADD CONSTRAINT admin_audit_action_check CHECK (
    action IN (
      'remove_waiting', 'terminate_charging', 'purge_history', 'approve_user',
      'reject_user', 'suspend_user', 'reactivate_user', 'suspend_remove_waiting',
      'reorder_queue', 'cancel_reservation', 'update_estimated_duration',
      'delete_user', 'update_planned_departure'
    )
  );

CREATE FUNCTION public.admin_delete_user(p_user_id uuid, p_reason text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin uuid;
  v_reason text;
  v_profile private.driver_profiles%ROWTYPE;
BEGIN
  v_admin := private.require_admin();
  v_reason := private.normalize_reason(p_reason, true);
  PERFORM pg_catalog.pg_advisory_xact_lock(742001);

  SELECT p.* INTO v_profile
  FROM auth.users u
  JOIN private.driver_profiles p ON p.user_id = u.id
  WHERE u.id = p_user_id AND u.is_anonymous IS NOT TRUE
  FOR UPDATE OF u, p;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ENTRY_NOT_FOUND';
  END IF;

  IF EXISTS (SELECT 1 FROM private.admin_users a WHERE a.user_id = p_user_id)
     OR EXISTS (SELECT 1 FROM private.admin_audit_log a WHERE a.admin_user_id = p_user_id) THEN
    RAISE EXCEPTION 'ADMIN_ACCOUNT_PROTECTED';
  END IF;

  IF EXISTS (
    SELECT 1 FROM private.queue_entries e
    WHERE e.user_id = p_user_id AND e.status IN ('waiting', 'charging')
  ) THEN
    RAISE EXCEPTION 'ADMIN_ACCOUNT_DELETE_BLOCKED';
  END IF;

  DELETE FROM auth.users WHERE id = p_user_id;

  INSERT INTO private.admin_audit_log (
    admin_user_id, action, target_user_id, target_display_name, reason
  ) VALUES (
    v_admin, 'delete_user', p_user_id,
    NULLIF(pg_catalog.btrim(pg_catalog.concat_ws(' ', v_profile.first_name, v_profile.last_name)), ''),
    v_reason
  );
END;
$$;

CREATE FUNCTION public.admin_update_planned_departure(
  p_entry_id uuid,
  p_expected_departure timestamptz,
  p_planned_departure timestamptz,
  p_reason text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin uuid;
  v_reason text;
  v_entry private.queue_entries%ROWTYPE;
  v_now timestamptz;
BEGIN
  v_admin := private.require_admin();
  v_reason := private.normalize_reason(p_reason, true);
  PERFORM pg_catalog.pg_advisory_xact_lock(742001);
  PERFORM private.reconcile_reservations();
  v_now := private.app_now();

  SELECT * INTO v_entry
  FROM private.queue_entries e
  WHERE e.id = p_entry_id AND e.status = 'charging'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_CHARGING';
  END IF;

  IF p_planned_departure = v_entry.planned_departure_at THEN
    RETURN;
  END IF;

  IF p_expected_departure IS DISTINCT FROM v_entry.planned_departure_at THEN
    RAISE EXCEPTION 'QUEUE_STALE';
  END IF;

  IF p_planned_departure IS NULL OR p_planned_departure <= v_now + interval '1 minute' THEN
    RAISE EXCEPTION 'INVALID_DEPARTURE';
  END IF;

  IF p_planned_departure > v_now + interval '18 hours' THEN
    RAISE EXCEPTION 'DEPARTURE_TOO_FAR';
  END IF;

  IF EXISTS (
    SELECT 1 FROM private.charging_reservations r
    WHERE r.status IN ('confirmed', 'blocked', 'active')
      AND (
        (r.queue_entry_id = v_entry.id AND p_planned_departure > r.end_at)
        OR (
          r.queue_entry_id IS DISTINCT FROM v_entry.id
          AND r.hold_start < p_planned_departure
          AND r.hold_end > v_now
          AND r.hold_end > r.hold_start
        )
      )
  ) THEN
    RAISE EXCEPTION 'RESERVATION_LIMITS_DEPARTURE';
  END IF;

  UPDATE private.queue_entries
  SET planned_departure_at = p_planned_departure
  WHERE id = v_entry.id;

  INSERT INTO private.admin_audit_log (
    admin_user_id, action, target_entry_id, target_user_id, target_display_name, reason, details
  ) VALUES (
    v_admin, 'update_planned_departure', v_entry.id, v_entry.user_id, v_entry.display_name, v_reason,
    pg_catalog.jsonb_build_object(
      'previousPlannedDepartureAt', v_entry.planned_departure_at,
      'plannedDepartureAt', p_planned_departure
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_delete_user(uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_update_planned_departure(uuid, timestamptz, timestamptz, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_delete_user(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_update_planned_departure(uuid, timestamptz, timestamptz, text) TO authenticated;
