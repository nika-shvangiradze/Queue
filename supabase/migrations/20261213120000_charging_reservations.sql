-- Hybrid FIFO queue and scheduled charging reservations.
-- Business rules live in private.reservation_rules and are enforced by RPCs.
-- Timestamps are timestamptz. Display timezone is Asia/Tbilisi.

CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE private.reservation_rules (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  max_duration_hours integer NOT NULL DEFAULT 9,
  cooldown_days integer NOT NULL DEFAULT 14,
  max_advance_booking_hours integer NOT NULL DEFAULT 48,
  free_cancellation_hours integer NOT NULL DEFAULT 3,
  arrival_grace_minutes integer NOT NULL DEFAULT 30,
  max_active_reservations_per_user integer NOT NULL DEFAULT 1,
  timezone text NOT NULL DEFAULT 'Asia/Tbilisi',
  CONSTRAINT reservation_rules_positive CHECK (
    max_duration_hours > 0
    AND cooldown_days > 0
    AND max_advance_booking_hours > 0
    AND free_cancellation_hours > 0
    AND arrival_grace_minutes > 0
    AND max_active_reservations_per_user > 0
  )
);

INSERT INTO private.reservation_rules (id) VALUES (true);

CREATE TABLE private.app_clock (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  frozen_at timestamptz
);

INSERT INTO private.app_clock (id, frozen_at) VALUES (true, NULL);

CREATE FUNCTION private.app_now()
RETURNS timestamptz
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT COALESCE(
    (SELECT c.frozen_at FROM private.app_clock c WHERE c.id),
    pg_catalog.clock_timestamp()
  );
$$;

CREATE FUNCTION private.reservation_rule_row()
RETURNS private.reservation_rules
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT r FROM private.reservation_rules r WHERE r.id;
$$;

CREATE TABLE private.charging_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  profile_id uuid NOT NULL REFERENCES private.driver_profiles (id) ON DELETE CASCADE,
  start_at timestamptz NOT NULL,
  end_at timestamptz NOT NULL,
  hold_start timestamptz NOT NULL,
  hold_end timestamptz NOT NULL,
  status text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  cancelled_at timestamptz,
  claimed_at timestamptz,
  completed_at timestamptz,
  cancellation_reason text,
  cooldown_until timestamptz,
  blocked_at timestamptz,
  blocked_reason text,
  charger_freed_at timestamptz,
  queue_entry_id uuid REFERENCES private.queue_entries (id) ON DELETE SET NULL,
  display_name text NOT NULL,
  CONSTRAINT charging_reservations_status_check CHECK (
    status IN (
      'confirmed',
      'blocked',
      'active',
      'completed',
      'cancelled_early',
      'cancelled_late',
      'no_show',
      'admin_cancelled',
      'expired'
    )
  ),
  CONSTRAINT charging_reservations_range_check CHECK (end_at > start_at),
  CONSTRAINT charging_reservations_hold_check CHECK (hold_end >= hold_start),
  CONSTRAINT charging_reservations_duration_check CHECK (end_at - start_at <= interval '9 hours'),
  CONSTRAINT charging_reservations_name_len CHECK (char_length(display_name) BETWEEN 1 AND 90)
);

CREATE UNIQUE INDEX charging_reservations_one_active_per_user
  ON private.charging_reservations (user_id)
  WHERE status IN ('confirmed', 'blocked', 'active');

CREATE INDEX charging_reservations_user_start_idx
  ON private.charging_reservations (user_id, start_at DESC);

CREATE INDEX charging_reservations_status_start_idx
  ON private.charging_reservations (status, start_at, end_at);

CREATE INDEX charging_reservations_cooldown_idx
  ON private.charging_reservations (user_id, cooldown_until)
  WHERE cooldown_until IS NOT NULL;

ALTER TABLE private.charging_reservations
  ADD CONSTRAINT charging_reservations_no_overlap
  EXCLUDE USING gist (
    tstzrange(hold_start, hold_end, '[)') WITH &&
  )
  WHERE (status IN ('confirmed', 'blocked', 'active') AND hold_end > hold_start);

ALTER TABLE private.reservation_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.app_clock ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.charging_reservations ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE private.reservation_rules FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE private.app_clock FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE private.charging_reservations FROM PUBLIC, anon, authenticated;

CREATE TABLE public.reservation_public (
  id uuid PRIMARY KEY,
  display_name text NOT NULL,
  start_at timestamptz NOT NULL,
  end_at timestamptz NOT NULL,
  hold_start timestamptz NOT NULL,
  hold_end timestamptz NOT NULL,
  status text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT reservation_public_status_check CHECK (
    status IN ('confirmed', 'blocked', 'active', 'completed')
  )
);

ALTER TABLE public.reservation_public ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.reservation_public FROM PUBLIC, anon, authenticated;
GRANT SELECT (
  id,
  display_name,
  start_at,
  end_at,
  hold_start,
  hold_end,
  status,
  updated_at
) ON TABLE public.reservation_public TO authenticated;

CREATE POLICY reservation_public_read
  ON public.reservation_public
  FOR SELECT
  TO authenticated
  USING (public.can_read_queue());

ALTER TABLE public.reservation_public REPLICA IDENTITY FULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'reservation_public'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.reservation_public;
  END IF;
END;
$$;

CREATE FUNCTION private.sync_public_reservation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM public.reservation_public WHERE id = OLD.id;
    RETURN OLD;
  END IF;

  IF NEW.status IN ('confirmed', 'blocked', 'active', 'completed') AND NEW.hold_end > NEW.hold_start THEN
    INSERT INTO public.reservation_public (
      id, display_name, start_at, end_at, hold_start, hold_end, status, updated_at
    )
    VALUES (
      NEW.id,
      NEW.display_name,
      NEW.start_at,
      NEW.end_at,
      NEW.hold_start,
      NEW.hold_end,
      NEW.status,
      private.app_now()
    )
    ON CONFLICT (id) DO UPDATE SET
      display_name = EXCLUDED.display_name,
      start_at = EXCLUDED.start_at,
      end_at = EXCLUDED.end_at,
      hold_start = EXCLUDED.hold_start,
      hold_end = EXCLUDED.hold_end,
      status = EXCLUDED.status,
      updated_at = EXCLUDED.updated_at;
  ELSE
    DELETE FROM public.reservation_public WHERE id = NEW.id;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER charging_reservations_sync_public
AFTER INSERT OR UPDATE OR DELETE ON private.charging_reservations
FOR EACH ROW
EXECUTE FUNCTION private.sync_public_reservation();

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
      'cancel_reservation'
    )
  );

CREATE FUNCTION private.release_reservation_hold(p_id uuid, p_at timestamptz)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE private.charging_reservations
  SET
    hold_end = GREATEST(hold_start, LEAST(hold_end, p_at)),
    updated_at = p_at
  WHERE id = p_id;

  UPDATE private.charging_reservations
  SET hold_end = hold_start
  WHERE id = p_id
    AND hold_start >= p_at;
END;
$$;

CREATE FUNCTION private.reconcile_reservations()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := private.app_now();
  v_grace interval;
  v_row private.charging_reservations%ROWTYPE;
  v_busy private.queue_entries%ROWTYPE;
  v_has_busy boolean;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(742001);

  SELECT make_interval(mins => r.arrival_grace_minutes)
  INTO v_grace
  FROM private.reservation_rules r
  WHERE r.id;

  FOR v_row IN
    SELECT *
    FROM private.charging_reservations r
    WHERE r.status IN ('confirmed', 'blocked', 'active')
    ORDER BY r.start_at, r.id
    FOR UPDATE
  LOOP
    SELECT *
    INTO v_busy
    FROM private.queue_entries e
    WHERE e.status = 'charging'
    LIMIT 1;
    v_has_busy := FOUND;

    IF v_row.status = 'active' THEN
      IF v_row.queue_entry_id IS NOT NULL AND NOT EXISTS (
        SELECT 1
        FROM private.queue_entries e
        WHERE e.id = v_row.queue_entry_id
          AND e.status = 'charging'
      ) THEN
        UPDATE private.charging_reservations
        SET
          status = 'completed',
          completed_at = COALESCE(completed_at, v_now),
          hold_end = GREATEST(hold_start, LEAST(hold_end, v_now)),
          cooldown_until = start_at + make_interval(days => (SELECT cooldown_days FROM private.reservation_rules WHERE id)),
          updated_at = v_now
        WHERE id = v_row.id;
      ELSIF v_now >= v_row.end_at AND (
        v_row.queue_entry_id IS NULL OR NOT EXISTS (
          SELECT 1 FROM private.queue_entries e WHERE e.id = v_row.queue_entry_id AND e.status = 'charging'
        )
      ) THEN
        UPDATE private.charging_reservations
        SET
          status = 'completed',
          completed_at = COALESCE(completed_at, v_now),
          cooldown_until = start_at + make_interval(days => (SELECT cooldown_days FROM private.reservation_rules WHERE id)),
          updated_at = v_now
        WHERE id = v_row.id;
      END IF;
      CONTINUE;
    END IF;

    IF v_now < v_row.start_at THEN
      CONTINUE;
    END IF;

    IF v_has_busy AND v_busy.user_id = v_row.user_id AND v_row.claimed_at IS NULL THEN
      UPDATE private.charging_reservations
      SET
        status = 'active',
        claimed_at = COALESCE(claimed_at, v_now),
        queue_entry_id = v_busy.id,
        blocked_reason = NULL,
        updated_at = v_now
      WHERE id = v_row.id;
      CONTINUE;
    END IF;

    IF v_has_busy AND v_busy.user_id IS DISTINCT FROM v_row.user_id THEN
      IF v_row.status <> 'blocked' OR v_row.charger_freed_at IS NOT NULL THEN
        UPDATE private.charging_reservations
        SET
          status = 'blocked',
          blocked_at = COALESCE(blocked_at, v_now),
          blocked_reason = 'charger_occupied',
          charger_freed_at = NULL,
          updated_at = v_now
        WHERE id = v_row.id
          AND status IN ('confirmed', 'blocked');
      END IF;

      IF v_now >= v_row.end_at THEN
        UPDATE private.charging_reservations
        SET
          status = 'expired',
          hold_end = hold_start,
          cooldown_until = NULL,
          cancellation_reason = 'charger_unavailable',
          updated_at = v_now
        WHERE id = v_row.id
          AND status = 'blocked'
          AND claimed_at IS NULL;
      END IF;
      CONTINUE;
    END IF;

    IF v_row.status = 'blocked' AND v_row.claimed_at IS NULL THEN
      IF v_row.charger_freed_at IS NULL THEN
        UPDATE private.charging_reservations
        SET charger_freed_at = v_now, updated_at = v_now
        WHERE id = v_row.id;
        CONTINUE;
      END IF;

      IF v_now >= v_row.end_at THEN
        UPDATE private.charging_reservations
        SET
          status = 'expired',
          hold_end = hold_start,
          cooldown_until = NULL,
          cancellation_reason = 'charger_unavailable',
          updated_at = v_now
        WHERE id = v_row.id;
        CONTINUE;
      END IF;

      IF v_now >= v_row.charger_freed_at + v_grace THEN
        UPDATE private.charging_reservations
        SET
          status = 'no_show',
          hold_end = hold_start,
          cooldown_until = start_at + make_interval(days => (SELECT cooldown_days FROM private.reservation_rules WHERE id)),
          updated_at = v_now
        WHERE id = v_row.id;
      END IF;
      CONTINUE;
    END IF;

    IF v_row.status = 'confirmed' AND v_row.claimed_at IS NULL AND v_now >= v_row.start_at + v_grace THEN
      UPDATE private.charging_reservations
      SET
        status = 'no_show',
        hold_end = hold_start,
        cooldown_until = start_at + make_interval(days => (SELECT cooldown_days FROM private.reservation_rules WHERE id)),
        updated_at = v_now
      WHERE id = v_row.id;
      CONTINUE;
    END IF;

    IF v_row.claimed_at IS NULL AND v_now >= v_row.end_at THEN
      UPDATE private.charging_reservations
      SET
        status = 'expired',
        hold_end = hold_start,
        updated_at = v_now
      WHERE id = v_row.id
        AND status IN ('confirmed', 'blocked');
    END IF;
  END LOOP;
END;
$$;

CREATE FUNCTION private.next_occupying_reservation(p_after timestamptz)
RETURNS private.charging_reservations
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT r.*
  FROM private.charging_reservations r
  WHERE r.status IN ('confirmed', 'blocked', 'active')
    AND r.hold_end > r.hold_start
    AND r.hold_end > p_after
    AND r.start_at >= p_after
  ORDER BY r.start_at, r.id
  LIMIT 1;
$$;

CREATE FUNCTION private.active_reservation_window(p_at timestamptz)
RETURNS private.charging_reservations
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT r.*
  FROM private.charging_reservations r
  WHERE r.status IN ('confirmed', 'blocked', 'active')
    AND r.hold_end > r.hold_start
    AND tstzrange(r.hold_start, r.hold_end, '[)') @> p_at
  ORDER BY r.start_at
  LIMIT 1;
$$;

CREATE FUNCTION private.reservation_payload(p_row private.charging_reservations, p_viewer uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := private.app_now();
BEGIN
  IF p_row.id IS NULL THEN
    RETURN NULL;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'id', p_row.id,
    'displayName', p_row.display_name,
    'startAt', p_row.start_at,
    'endAt', p_row.end_at,
    'status', p_row.status,
    'createdAt', p_row.created_at,
    'cancelledAt', p_row.cancelled_at,
    'claimedAt', p_row.claimed_at,
    'completedAt', p_row.completed_at,
    'cancellationReason', p_row.cancellation_reason,
    'cooldownUntil', p_row.cooldown_until,
    'blockedReason', p_row.blocked_reason,
    'durationMinutes', GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (p_row.end_at - p_row.start_at)) / 60))::integer,
    'isMine', p_row.user_id = p_viewer,
    'canClaim', (
      p_row.user_id = p_viewer
      AND p_row.status IN ('confirmed', 'blocked')
      AND p_row.claimed_at IS NULL
      AND v_now >= p_row.start_at
      AND v_now < p_row.end_at
      AND NOT EXISTS (SELECT 1 FROM private.queue_entries e WHERE e.status = 'charging')
    ),
    'freeCancellation', v_now <= p_row.start_at - make_interval(hours => (SELECT free_cancellation_hours FROM private.reservation_rules WHERE id))
  );
END;
$$;

CREATE FUNCTION private.assert_reservation_access()
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT private.can_read_queue() THEN
    PERFORM private.require_approved_driver();
  END IF;
  RETURN private.require_approved_driver();
END;
$$;

CREATE FUNCTION public.get_reservation_calendar(p_day date DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_now timestamptz;
  v_day date;
  v_start timestamptz;
  v_end timestamptz;
  v_items jsonb;
  v_rules private.reservation_rules%ROWTYPE;
BEGIN
  v_uid := private.assert_reservation_access();
  PERFORM private.reconcile_reservations();
  v_now := private.app_now();
  v_rules := private.reservation_rule_row();
  v_day := COALESCE(p_day, (v_now AT TIME ZONE v_rules.timezone)::date);
  v_start := (v_day::timestamp AT TIME ZONE v_rules.timezone);
  v_end := ((v_day + 1)::timestamp AT TIME ZONE v_rules.timezone);

  SELECT COALESCE(pg_catalog.jsonb_agg(private.reservation_payload(r, v_uid) ORDER BY r.start_at), '[]'::jsonb)
  INTO v_items
  FROM private.charging_reservations r
  WHERE r.status IN ('confirmed', 'blocked', 'active', 'completed')
    AND r.hold_end > r.hold_start
    AND r.start_at < v_end
    AND r.end_at > v_start;

  RETURN pg_catalog.jsonb_build_object(
    'serverNow', v_now,
    'day', v_day,
    'timezone', v_rules.timezone,
    'bookingWindowEnd', v_now + make_interval(hours => v_rules.max_advance_booking_hours),
    'maxDurationHours', v_rules.max_duration_hours,
    'items', COALESCE(v_items, '[]'::jsonb)
  );
END;
$$;

CREATE FUNCTION public.get_my_reservation()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_row private.charging_reservations%ROWTYPE;
  v_next timestamptz;
  v_cooldown timestamptz;
BEGIN
  v_uid := private.assert_reservation_access();
  PERFORM private.reconcile_reservations();

  SELECT *
  INTO v_row
  FROM private.charging_reservations r
  WHERE r.user_id = v_uid
    AND r.status IN ('confirmed', 'blocked', 'active')
  ORDER BY r.start_at
  LIMIT 1;

  SELECT MAX(r.cooldown_until)
  INTO v_cooldown
  FROM private.charging_reservations r
  WHERE r.user_id = v_uid
    AND r.cooldown_until IS NOT NULL
    AND r.status IN ('confirmed', 'blocked', 'active', 'completed', 'cancelled_late', 'no_show');

  IF v_cooldown IS NOT NULL AND v_cooldown > private.app_now() THEN
    v_next := v_cooldown;
  ELSE
    v_next := NULL;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'serverNow', private.app_now(),
    'reservation', CASE WHEN v_row.id IS NULL THEN NULL ELSE private.reservation_payload(v_row, v_uid) END,
    'nextEligibleAt', v_next,
    'cooldownUntil', v_next
  );
END;
$$;

CREATE FUNCTION public.get_reservation_eligibility()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_mine jsonb;
BEGIN
  v_uid := private.assert_reservation_access();
  v_mine := public.get_my_reservation();
  RETURN v_mine || pg_catalog.jsonb_build_object(
    'canCreate', (v_mine -> 'reservation') = 'null'::jsonb OR v_mine -> 'reservation' IS NULL,
    'rules', (
      SELECT pg_catalog.jsonb_build_object(
        'maxDurationHours', r.max_duration_hours,
        'cooldownDays', r.cooldown_days,
        'maxAdvanceBookingHours', r.max_advance_booking_hours,
        'freeCancellationHours', r.free_cancellation_hours,
        'arrivalGraceMinutes', r.arrival_grace_minutes,
        'maxActiveReservationsPerUser', r.max_active_reservations_per_user,
        'timezone', r.timezone
      )
      FROM private.reservation_rules r
      WHERE r.id
    )
  );
END;
$$;

CREATE FUNCTION public.create_reservation(
  p_start_at timestamptz,
  p_end_at timestamptz,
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
  v_rules private.reservation_rules%ROWTYPE;
  v_profile private.driver_profiles%ROWTYPE;
  v_replay jsonb;
  v_id uuid;
  v_cooldown timestamptz;
  v_result jsonb;
BEGIN
  v_uid := private.require_approved_driver();
  PERFORM pg_catalog.pg_advisory_xact_lock(742001);
  PERFORM private.reconcile_reservations();

  v_replay := private.replay_request(p_request_id);
  IF v_replay IS NOT NULL THEN
    RETURN v_replay;
  END IF;

  PERFORM private.assert_rate_limit('create_reservation', 8);
  v_now := private.app_now();
  v_rules := private.reservation_rule_row();

  IF p_start_at IS NULL OR p_end_at IS NULL OR p_end_at <= p_start_at THEN
    RAISE EXCEPTION 'RESERVATION_INVALID_RANGE';
  END IF;

  IF p_start_at <= v_now THEN
    RAISE EXCEPTION 'RESERVATION_IN_PAST';
  END IF;

  IF p_end_at - p_start_at > make_interval(hours => v_rules.max_duration_hours) THEN
    RAISE EXCEPTION 'RESERVATION_TOO_LONG';
  END IF;

  IF p_start_at > v_now + make_interval(hours => v_rules.max_advance_booking_hours) THEN
    RAISE EXCEPTION 'RESERVATION_TOO_FAR';
  END IF;

  SELECT * INTO v_profile FROM private.driver_profiles p WHERE p.user_id = v_uid;
  IF NOT FOUND OR v_profile.first_name IS NULL OR v_profile.last_name IS NULL OR v_profile.vehicle_plate_normalized IS NULL THEN
    RAISE EXCEPTION 'PROFILE_INCOMPLETE';
  END IF;

  IF (
    SELECT COUNT(*)
    FROM private.charging_reservations r
    WHERE r.user_id = v_uid
      AND r.status IN ('confirmed', 'blocked', 'active')
  ) >= v_rules.max_active_reservations_per_user THEN
    RAISE EXCEPTION 'RESERVATION_ACTIVE_EXISTS';
  END IF;

  SELECT MAX(r.start_at + make_interval(days => v_rules.cooldown_days))
  INTO v_cooldown
  FROM private.charging_reservations r
  WHERE r.user_id = v_uid
    AND r.status IN ('confirmed', 'blocked', 'active', 'completed', 'cancelled_late', 'no_show');

  IF v_cooldown IS NOT NULL AND p_start_at < v_cooldown THEN
    RAISE EXCEPTION 'RESERVATION_COOLDOWN';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM private.charging_reservations r
    WHERE r.status IN ('confirmed', 'blocked', 'active')
      AND r.hold_end > r.hold_start
      AND tstzrange(r.hold_start, r.hold_end, '[)') && tstzrange(p_start_at, p_end_at, '[)')
  ) THEN
    RAISE EXCEPTION 'RESERVATION_OVERLAP';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM private.queue_entries e
    WHERE e.status = 'charging'
      AND e.planned_departure_at IS NOT NULL
      AND e.charging_started_at IS NOT NULL
      AND tstzrange(e.charging_started_at, e.planned_departure_at, '[)') && tstzrange(p_start_at, p_end_at, '[)')
  ) THEN
    RAISE EXCEPTION 'RESERVATION_CONFLICTS_CHARGING';
  END IF;

  INSERT INTO private.charging_reservations (
    user_id, profile_id, start_at, end_at, hold_start, hold_end, status, display_name, created_at, updated_at
  )
  VALUES (
    v_uid,
    v_profile.id,
    p_start_at,
    p_end_at,
    p_start_at,
    p_end_at,
    'confirmed',
    v_profile.first_name || ' ' || v_profile.last_name,
    v_now,
    v_now
  )
  RETURNING id INTO v_id;

  v_result := public.get_my_reservation();
  PERFORM private.remember_request(p_request_id, 'create_reservation', v_result);
  RETURN v_result;
EXCEPTION
  WHEN exclusion_violation THEN
    RAISE EXCEPTION 'RESERVATION_OVERLAP';
  WHEN unique_violation THEN
    RAISE EXCEPTION 'RESERVATION_ACTIVE_EXISTS';
END;
$$;

CREATE FUNCTION public.cancel_reservation(
  p_reservation_id uuid DEFAULT NULL,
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
  v_row private.charging_reservations%ROWTYPE;
  v_replay jsonb;
  v_free boolean;
  v_result jsonb;
  v_rules private.reservation_rules%ROWTYPE;
BEGIN
  v_uid := private.require_approved_driver();
  PERFORM pg_catalog.pg_advisory_xact_lock(742001);
  PERFORM private.reconcile_reservations();

  v_replay := private.replay_request(p_request_id);
  IF v_replay IS NOT NULL THEN
    RETURN v_replay;
  END IF;

  PERFORM private.assert_rate_limit('cancel_reservation', 8);
  v_now := private.app_now();
  v_rules := private.reservation_rule_row();

  SELECT *
  INTO v_row
  FROM private.charging_reservations r
  WHERE r.user_id = v_uid
    AND r.status IN ('confirmed', 'blocked')
    AND (p_reservation_id IS NULL OR r.id = p_reservation_id)
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RESERVATION_NOT_FOUND';
  END IF;

  v_free := v_now <= v_row.start_at - make_interval(hours => v_rules.free_cancellation_hours);

  UPDATE private.charging_reservations
  SET
    status = CASE WHEN v_free THEN 'cancelled_early' ELSE 'cancelled_late' END,
    cancelled_at = v_now,
    hold_end = hold_start,
    cooldown_until = CASE
      WHEN v_free THEN NULL
      ELSE start_at + make_interval(days => v_rules.cooldown_days)
    END,
    updated_at = v_now
  WHERE id = v_row.id
    AND user_id = v_uid;

  v_result := public.get_my_reservation();
  PERFORM private.remember_request(p_request_id, 'cancel_reservation', v_result);
  RETURN v_result;
END;
$$;

CREATE FUNCTION public.claim_reservation(
  p_reservation_id uuid DEFAULT NULL,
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
  v_row private.charging_reservations%ROWTYPE;
  v_profile private.driver_profiles%ROWTYPE;
  v_entry private.queue_entries%ROWTYPE;
  v_replay jsonb;
  v_entry_id uuid;
  v_result jsonb;
BEGIN
  v_uid := private.require_approved_driver();
  PERFORM pg_catalog.pg_advisory_xact_lock(742001);
  PERFORM private.reconcile_reservations();

  v_replay := private.replay_request(p_request_id);
  IF v_replay IS NOT NULL THEN
    RETURN v_replay;
  END IF;

  PERFORM private.assert_rate_limit('claim_reservation', 8);
  v_now := private.app_now();

  SELECT *
  INTO v_row
  FROM private.charging_reservations r
  WHERE r.user_id = v_uid
    AND r.status IN ('confirmed', 'blocked', 'active')
    AND (p_reservation_id IS NULL OR r.id = p_reservation_id)
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RESERVATION_NOT_FOUND';
  END IF;

  IF v_row.status = 'active' AND v_row.claimed_at IS NOT NULL THEN
    v_result := private.visible_queue_result(private.queue_snapshot());
    PERFORM private.remember_request(p_request_id, 'claim_reservation', v_result);
    RETURN v_result;
  END IF;

  IF v_now < v_row.start_at OR v_now >= v_row.end_at THEN
    RAISE EXCEPTION 'RESERVATION_NOT_CLAIMABLE';
  END IF;

  IF EXISTS (SELECT 1 FROM private.queue_entries e WHERE e.status = 'charging' AND e.user_id <> v_uid) THEN
    UPDATE private.charging_reservations
    SET status = 'blocked', blocked_at = COALESCE(blocked_at, v_now), blocked_reason = 'charger_occupied', updated_at = v_now
    WHERE id = v_row.id;
    RAISE EXCEPTION 'CHARGER_BUSY';
  END IF;

  SELECT * INTO v_profile FROM private.driver_profiles p WHERE p.user_id = v_uid FOR UPDATE;

  SELECT * INTO v_entry
  FROM private.queue_entries e
  WHERE e.user_id = v_uid
    AND e.status IN ('waiting', 'charging')
  FOR UPDATE;

  IF FOUND AND v_entry.status = 'charging' THEN
    v_entry_id := v_entry.id;
    UPDATE private.queue_entries
    SET planned_departure_at = LEAST(planned_departure_at, v_row.end_at)
    WHERE id = v_entry.id;
  ELSIF FOUND AND v_entry.status = 'waiting' THEN
    UPDATE private.queue_entries
    SET
      status = 'charging',
      charging_started_at = v_now,
      planned_departure_at = v_row.end_at
    WHERE id = v_entry.id
      AND status = 'waiting';
    v_entry_id := v_entry.id;
  ELSE
    INSERT INTO private.queue_entries (
      user_id, profile_id, first_name, last_name, display_name, vehicle_plate_normalized,
      status, joined_at, charging_started_at, planned_departure_at
    )
    VALUES (
      v_uid,
      v_profile.id,
      v_profile.first_name,
      v_profile.last_name,
      v_profile.first_name || ' ' || v_profile.last_name,
      v_profile.vehicle_plate_normalized,
      'charging',
      v_now,
      v_now,
      v_row.end_at
    )
    RETURNING id INTO v_entry_id;
  END IF;

  UPDATE private.charging_reservations
  SET
    status = 'active',
    claimed_at = v_now,
    queue_entry_id = v_entry_id,
    blocked_reason = NULL,
    updated_at = v_now
  WHERE id = v_row.id
    AND user_id = v_uid;

  v_result := private.visible_queue_result(private.queue_snapshot());
  PERFORM private.remember_request(p_request_id, 'claim_reservation', v_result);
  RETURN v_result;
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'CHARGER_BUSY';
END;
$$;

CREATE FUNCTION public.get_next_reservation()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_now timestamptz;
  v_current private.charging_reservations%ROWTYPE;
  v_next private.charging_reservations%ROWTYPE;
  v_limit timestamptz;
  v_busy private.queue_entries%ROWTYPE;
BEGIN
  v_uid := private.assert_reservation_access();
  PERFORM private.reconcile_reservations();
  v_now := private.app_now();
  v_current := private.active_reservation_window(v_now);
  v_next := private.next_occupying_reservation(v_now);

  SELECT * INTO v_busy FROM private.queue_entries e WHERE e.status = 'charging' LIMIT 1;

  IF v_next.id IS NOT NULL THEN
    v_limit := v_next.start_at;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'serverNow', v_now,
    'current', CASE WHEN v_current.id IS NULL THEN NULL ELSE private.reservation_payload(v_current, v_uid) END,
    'next', CASE WHEN v_next.id IS NULL THEN NULL ELSE private.reservation_payload(v_next, v_uid) END,
    'latestAllowedDeparture', v_limit,
    'availableSeconds', CASE
      WHEN v_limit IS NULL THEN NULL
      ELSE GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (v_limit - v_now))))::bigint
    END,
    'windowActive', v_current.id IS NOT NULL,
    'overdueBlocking', (
      v_current.id IS NOT NULL
      AND v_current.status = 'blocked'
      AND v_busy.id IS NOT NULL
    ),
    'activeEntryId', v_busy.id
  );
END;
$$;

CREATE FUNCTION public.get_allowed_charging_end_time()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_info jsonb;
  v_now timestamptz;
  v_existing timestamptz;
BEGIN
  PERFORM private.assert_reservation_access();
  v_info := public.get_next_reservation();
  v_now := private.app_now();
  v_existing := v_now + interval '18 hours';

  RETURN v_info || pg_catalog.jsonb_build_object(
    'existingMaximumDeparture', v_existing,
    'latestAllowedDeparture', CASE
      WHEN v_info ->> 'latestAllowedDeparture' IS NULL THEN v_existing
      ELSE LEAST(v_existing, (v_info ->> 'latestAllowedDeparture')::timestamptz)
    END
  );
END;
$$;

CREATE FUNCTION public.admin_list_reservations(
  p_day date DEFAULT NULL,
  p_search text DEFAULT NULL,
  p_status text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin uuid;
  v_search text;
  v_items jsonb;
  v_audit jsonb;
BEGIN
  v_admin := private.require_admin();
  PERFORM private.reconcile_reservations();
  v_search := NULLIF(pg_catalog.lower(pg_catalog.btrim(COALESCE(p_search, ''))), '');

  IF p_status IS NOT NULL AND p_status <> '' AND p_status NOT IN (
    'confirmed', 'blocked', 'active', 'completed', 'cancelled_early', 'cancelled_late', 'no_show', 'admin_cancelled', 'expired'
  ) THEN
    RAISE EXCEPTION 'INVALID_STATUS';
  END IF;

  SELECT COALESCE(pg_catalog.jsonb_agg(item ORDER BY item ->> 'startAt' DESC), '[]'::jsonb)
  INTO v_items
  FROM (
    SELECT pg_catalog.jsonb_build_object(
      'id', r.id,
      'displayName', r.display_name,
      'startAt', r.start_at,
      'endAt', r.end_at,
      'status', r.status,
      'cooldownUntil', r.cooldown_until,
      'cancellationReason', r.cancellation_reason,
      'blockedReason', r.blocked_reason,
      'createdAt', r.created_at,
      'cancelledAt', r.cancelled_at,
      'claimedAt', r.claimed_at,
      'completedAt', r.completed_at
    ) AS item
    FROM private.charging_reservations r
    WHERE (p_status IS NULL OR p_status = '' OR r.status = p_status)
      AND (
        p_day IS NULL
        OR (r.start_at AT TIME ZONE 'Asia/Tbilisi')::date = p_day
        OR (r.end_at AT TIME ZONE 'Asia/Tbilisi')::date = p_day
      )
      AND (v_search IS NULL OR pg_catalog.lower(r.display_name) LIKE '%' || v_search || '%')
    ORDER BY r.start_at DESC
    LIMIT 200
  ) listed;

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'id', a.id,
    'action', a.action,
    'targetDisplayName', a.target_display_name,
    'reason', a.reason,
    'createdAt', a.created_at
  ) ORDER BY a.created_at DESC), '[]'::jsonb)
  INTO v_audit
  FROM (
    SELECT *
    FROM private.admin_audit_log
    WHERE action = 'cancel_reservation'
    ORDER BY created_at DESC
    LIMIT 50
  ) a;

  RETURN pg_catalog.jsonb_build_object(
    'serverNow', private.app_now(),
    'items', COALESCE(v_items, '[]'::jsonb),
    'audit', COALESCE(v_audit, '[]'::jsonb)
  );
END;
$$;

CREATE FUNCTION public.admin_cancel_reservation(p_reservation_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin uuid;
  v_row private.charging_reservations%ROWTYPE;
  v_reason text;
  v_now timestamptz;
BEGIN
  v_admin := private.require_admin();
  v_reason := private.normalize_reason(p_reason, true);
  PERFORM pg_catalog.pg_advisory_xact_lock(742001);
  PERFORM private.reconcile_reservations();
  v_now := private.app_now();

  SELECT * INTO v_row
  FROM private.charging_reservations r
  WHERE r.id = p_reservation_id
  FOR UPDATE;

  IF NOT FOUND OR v_row.status NOT IN ('confirmed', 'blocked', 'active') THEN
    RAISE EXCEPTION 'RESERVATION_NOT_FOUND';
  END IF;

  UPDATE private.charging_reservations
  SET
    status = 'admin_cancelled',
    cancelled_at = v_now,
    cancellation_reason = v_reason,
    hold_end = hold_start,
    cooldown_until = NULL,
    updated_at = v_now
  WHERE id = v_row.id;

  INSERT INTO private.admin_audit_log (
    admin_user_id, action, target_entry_id, target_user_id, target_display_name, reason, details
  )
  VALUES (
    v_admin,
    'cancel_reservation',
    v_row.queue_entry_id,
    v_row.user_id,
    v_row.display_name,
    v_reason,
    pg_catalog.jsonb_build_object('reservationId', v_row.id, 'previousStatus', v_row.status, 'penalized', false)
  );

  RETURN public.admin_list_reservations(NULL, NULL, NULL);
END;
$$;

CREATE FUNCTION public.reconcile_reservations()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM private.assert_reservation_access();
  PERFORM private.reconcile_reservations();
  RETURN pg_catalog.jsonb_build_object('ok', true, 'serverNow', private.app_now());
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
  v_window private.charging_reservations%ROWTYPE;
  v_next private.charging_reservations%ROWTYPE;
  v_limit timestamptz;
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
  PERFORM private.reconcile_reservations();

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

  v_now := private.app_now();

  IF p_planned_departure <= v_now + interval '1 minute' THEN
    RAISE EXCEPTION 'INVALID_DEPARTURE';
  END IF;

  IF p_planned_departure > v_now + interval '18 hours' THEN
    RAISE EXCEPTION 'DEPARTURE_TOO_FAR';
  END IF;

  v_window := private.active_reservation_window(v_now);
  IF v_window.id IS NOT NULL THEN
    RAISE EXCEPTION 'RESERVATION_WINDOW_ACTIVE';
  END IF;

  v_next := private.next_occupying_reservation(v_now);
  IF v_next.id IS NOT NULL THEN
    v_limit := LEAST(v_now + interval '18 hours', v_next.start_at);
    IF p_planned_departure > v_limit THEN
      RAISE EXCEPTION 'RESERVATION_LIMITS_DEPARTURE';
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM private.charging_reservations r
    WHERE r.status IN ('confirmed', 'blocked', 'active')
      AND r.hold_end > r.hold_start
      AND tstzrange(v_now, p_planned_departure, '[)') && tstzrange(r.hold_start, r.hold_end, '[)')
  ) THEN
    RAISE EXCEPTION 'RESERVATION_LIMITS_DEPARTURE';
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
    charging_started_at = v_now,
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
  v_now timestamptz;
BEGIN
  v_uid := private.require_queue_actor();

  PERFORM pg_catalog.pg_advisory_xact_lock(742001);
  PERFORM private.reconcile_reservations();

  v_replay := private.replay_request(p_request_id);
  IF v_replay IS NOT NULL THEN
    RETURN private.visible_queue_result(v_replay);
  END IF;

  PERFORM private.assert_rate_limit('finish_charging', 10);
  v_now := private.app_now();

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
        AND e.charging_ended_at > v_now - interval '10 minutes'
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
    charging_ended_at = v_now,
    closed_at = v_now,
    ended_reason = 'driver_finished'
  WHERE id = v_entry.id
    AND user_id = v_uid
    AND status = 'charging';

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  IF v_updated <> 1 THEN
    RAISE EXCEPTION 'NOT_CHARGING';
  END IF;

  UPDATE private.charging_reservations
  SET
    status = 'completed',
    completed_at = v_now,
    hold_end = GREATEST(hold_start, LEAST(hold_end, v_now)),
    cooldown_until = start_at + make_interval(days => (SELECT cooldown_days FROM private.reservation_rules WHERE id)),
    updated_at = v_now
  WHERE user_id = v_uid
    AND status = 'active'
    AND (queue_entry_id = v_entry.id OR queue_entry_id IS NULL);

  PERFORM private.reconcile_reservations();

  v_result := private.visible_queue_result(private.queue_snapshot());
  PERFORM private.remember_request(p_request_id, 'finish_charging', v_result);
  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION private.app_now() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.reservation_rule_row() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.sync_public_reservation() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.release_reservation_hold(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.reconcile_reservations() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.next_occupying_reservation(timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.active_reservation_window(timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.reservation_payload(private.charging_reservations, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.assert_reservation_access() FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.get_reservation_calendar(date) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_my_reservation() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_reservation_eligibility() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.create_reservation(timestamptz, timestamptz, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.cancel_reservation(uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.claim_reservation(uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_next_reservation() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_allowed_charging_end_time() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_list_reservations(date, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_cancel_reservation(uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.reconcile_reservations() FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.get_reservation_calendar(date) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_my_reservation() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_reservation_eligibility() TO authenticated;
GRANT EXECUTE ON FUNCTION public.create_reservation(timestamptz, timestamptz, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_reservation(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.claim_reservation(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_next_reservation() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_allowed_charging_end_time() TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_list_reservations(date, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_cancel_reservation(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_reservations() TO authenticated;

GRANT EXECUTE ON FUNCTION public.start_charging(timestamp with time zone, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.finish_charging(uuid) TO authenticated;

DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_cron;
  PERFORM cron.schedule(
    'reconcile-charging-reservations',
    '* * * * *',
    'SELECT private.reconcile_reservations()'
  );
EXCEPTION
  WHEN OTHERS THEN
    RAISE NOTICE 'Reservation reconciliation schedule was not installed: %', SQLERRM;
END;
$$;

COMMENT ON TABLE private.charging_reservations IS
  'Scheduled charging reservations for the single station. Occupying ranges use half-open intervals.';
COMMENT ON TABLE private.reservation_rules IS
  'Authoritative reservation limits. Frontend values are display hints only.';
