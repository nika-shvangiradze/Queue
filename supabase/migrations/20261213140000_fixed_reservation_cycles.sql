-- Fixed, globally synchronized 14-day reservation cycles.
-- Existing reservations are preserved. The active cycle is derived from the
-- configured anchor and private.app_now(), so no scheduled job is required.

ALTER TABLE private.reservation_rules
  ADD COLUMN IF NOT EXISTS cycle_anchor timestamptz NOT NULL DEFAULT timestamptz '2026-12-13 00:00:00+04',
  ADD COLUMN IF NOT EXISTS cycle_duration_days integer NOT NULL DEFAULT 14,
  ADD COLUMN IF NOT EXISTS min_advance_booking_hours integer NOT NULL DEFAULT 48;

ALTER TABLE private.reservation_rules
  DROP CONSTRAINT IF EXISTS reservation_rules_cycle_positive;

ALTER TABLE private.reservation_rules
  ADD CONSTRAINT reservation_rules_cycle_positive CHECK (
    cycle_duration_days > 0
    AND min_advance_booking_hours > 0
  );

UPDATE private.reservation_rules
SET
  cycle_anchor = timestamptz '2026-12-13 00:00:00+04',
  cycle_duration_days = 14,
  min_advance_booking_hours = 48
WHERE id;

CREATE FUNCTION private.reservation_cycle_state(p_now timestamptz DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := COALESCE(p_now, private.app_now());
  v_rules private.reservation_rules%ROWTYPE;
  v_index integer;
  v_start timestamptz;
  v_end timestamptz;
  v_earliest timestamptz;
  v_open boolean;
BEGIN
  v_rules := private.reservation_rule_row();
  v_index := floor(
    extract(epoch FROM (v_now - v_rules.cycle_anchor))
    / (v_rules.cycle_duration_days * 86400)
  )::integer;
  v_start := v_rules.cycle_anchor + make_interval(days => v_index * v_rules.cycle_duration_days);
  v_end := v_start + make_interval(days => v_rules.cycle_duration_days);
  v_earliest := v_now + make_interval(hours => v_rules.min_advance_booking_hours);
  v_open := v_earliest < v_end;

  RETURN pg_catalog.jsonb_build_object(
    'cycleIndex', v_index,
    'cycleStart', v_start,
    'cycleEnd', v_end,
    'cycleStartDate', (v_start AT TIME ZONE v_rules.timezone)::date,
    'cycleEndDate', ((v_end AT TIME ZONE v_rules.timezone)::date - 1),
    'nextCycleOpensAt', v_end,
    'earliestEligibleAt', v_earliest,
    'bookingOpen', v_open,
    'minAdvanceBookingHours', v_rules.min_advance_booking_hours,
    'cycleDurationDays', v_rules.cycle_duration_days,
    'timezone', v_rules.timezone
  );
END;
$$;

CREATE FUNCTION private.reservation_cycle_days(p_now timestamptz, p_cycle jsonb)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
  v_rules private.reservation_rules%ROWTYPE;
  v_start timestamptz;
  v_end timestamptz;
  v_earliest timestamptz;
  v_open boolean;
  v_days jsonb := '[]'::jsonb;
  v_i integer;
  v_date date;
  v_day_start timestamptz;
  v_day_end timestamptz;
  v_book_start timestamptz;
  v_book_end timestamptz;
  v_overlaps boolean;
  v_covered boolean;
  v_cursor timestamptz;
  v_res record;
  v_state text;
  v_reason text;
BEGIN
  v_rules := private.reservation_rule_row();
  v_start := (p_cycle ->> 'cycleStart')::timestamptz;
  v_end := (p_cycle ->> 'cycleEnd')::timestamptz;
  v_earliest := (p_cycle ->> 'earliestEligibleAt')::timestamptz;
  v_open := COALESCE((p_cycle ->> 'bookingOpen')::boolean, false);

  FOR v_i IN 0..(v_rules.cycle_duration_days - 1) LOOP
    v_date := ((v_start AT TIME ZONE v_rules.timezone)::date + v_i);
    v_day_start := (v_date::timestamp AT TIME ZONE v_rules.timezone);
    v_day_end := ((v_date + 1)::timestamp AT TIME ZONE v_rules.timezone);
    v_book_start := GREATEST(v_day_start, v_earliest, v_start);
    v_book_end := LEAST(v_day_end, v_end);
    v_reason := NULL;

    SELECT EXISTS (
      SELECT 1
      FROM private.charging_reservations r
      WHERE r.status IN ('confirmed', 'blocked', 'active', 'completed')
        AND r.hold_end > r.hold_start
        AND r.start_at < v_day_end
        AND r.end_at > v_day_start
    )
    INTO v_overlaps;

    v_covered := false;
    IF v_book_start < v_book_end THEN
      v_cursor := v_book_start;
      v_covered := true;
      FOR v_res IN
        SELECT r.start_at, r.end_at
        FROM private.charging_reservations r
        WHERE r.status IN ('confirmed', 'blocked', 'active', 'completed')
          AND r.hold_end > r.hold_start
          AND r.start_at < v_book_end
          AND r.end_at > v_book_start
        ORDER BY r.start_at, r.end_at
      LOOP
        IF v_res.start_at > v_cursor THEN
          v_covered := false;
          EXIT;
        END IF;
        IF v_res.end_at > v_cursor THEN
          v_cursor := v_res.end_at;
        END IF;
      END LOOP;
      IF v_cursor < v_book_end THEN
        v_covered := false;
      END IF;
    END IF;

    IF v_day_end <= p_now THEN
      v_state := 'unavailable';
      v_reason := 'past';
    ELSIF NOT v_open OR v_book_start >= v_book_end THEN
      v_state := 'unavailable';
      v_reason := CASE WHEN NOT v_open THEN 'cycle_closed' ELSE 'too_soon' END;
    ELSIF v_covered THEN
      v_state := 'booked';
    ELSIF v_overlaps THEN
      v_state := 'partial';
    ELSE
      v_state := 'available';
    END IF;

    v_days := v_days || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'date', v_date,
        'state', v_state,
        'reason', v_reason,
        'hasReservations', v_overlaps
      )
    );
  END LOOP;

  RETURN v_days;
END;
$$;

REVOKE ALL ON FUNCTION private.reservation_cycle_state(timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.reservation_cycle_days(timestamptz, jsonb) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_reservation_calendar(p_day date DEFAULT NULL)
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
  v_cycle jsonb;
  v_cooldown timestamptz;
BEGIN
  v_uid := private.assert_reservation_access();
  PERFORM private.reconcile_reservations();
  v_now := private.app_now();
  v_rules := private.reservation_rule_row();
  v_cycle := private.reservation_cycle_state(v_now);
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

  SELECT MAX(r.start_at + make_interval(days => v_rules.cooldown_days))
  INTO v_cooldown
  FROM private.charging_reservations r
  WHERE r.user_id = v_uid
    AND r.status IN ('confirmed', 'blocked', 'active', 'completed', 'cancelled_late', 'no_show');

  RETURN v_cycle || pg_catalog.jsonb_build_object(
    'serverNow', v_now,
    'day', v_day,
    'timezone', v_rules.timezone,
    'bookingWindowEnd', (v_cycle ->> 'cycleEnd')::timestamptz,
    'maxDurationHours', v_rules.max_duration_hours,
    'cycle', v_cycle,
    'cycleDays', private.reservation_cycle_days(v_now, v_cycle),
    'personalNextEligibleAt', CASE WHEN v_cooldown IS NOT NULL AND v_cooldown > v_now THEN v_cooldown ELSE NULL END,
    'items', COALESCE(v_items, '[]'::jsonb)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.get_my_reservation()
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
  v_cycle jsonb;
BEGIN
  v_uid := private.assert_reservation_access();
  PERFORM private.reconcile_reservations();
  v_cycle := private.reservation_cycle_state(private.app_now());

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

  RETURN v_cycle || pg_catalog.jsonb_build_object(
    'serverNow', private.app_now(),
    'reservation', CASE WHEN v_row.id IS NULL THEN NULL ELSE private.reservation_payload(v_row, v_uid) END,
    'nextEligibleAt', v_next,
    'cooldownUntil', v_next,
    'cycle', v_cycle
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.get_reservation_eligibility()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_mine jsonb;
  v_cycle jsonb;
BEGIN
  v_uid := private.assert_reservation_access();
  v_mine := public.get_my_reservation();
  v_cycle := private.reservation_cycle_state(private.app_now());
  RETURN v_mine || v_cycle || pg_catalog.jsonb_build_object(
    'canCreate', ((v_mine -> 'reservation') = 'null'::jsonb OR v_mine -> 'reservation' IS NULL)
      AND COALESCE((v_cycle ->> 'bookingOpen')::boolean, false)
      AND (v_mine ->> 'cooldownUntil') IS NULL,
    'cycle', v_cycle,
    'rules', (
      SELECT pg_catalog.jsonb_build_object(
        'maxDurationHours', r.max_duration_hours,
        'cooldownDays', r.cooldown_days,
        'minAdvanceBookingHours', r.min_advance_booking_hours,
        'maxAdvanceBookingHours', r.max_advance_booking_hours,
        'cycleAnchor', r.cycle_anchor,
        'cycleDurationDays', r.cycle_duration_days,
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

CREATE OR REPLACE FUNCTION public.create_reservation(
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
  v_cycle jsonb;
  v_cycle_start timestamptz;
  v_cycle_end timestamptz;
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
  v_cycle := private.reservation_cycle_state(v_now);
  v_cycle_start := (v_cycle ->> 'cycleStart')::timestamptz;
  v_cycle_end := (v_cycle ->> 'cycleEnd')::timestamptz;

  IF p_start_at IS NULL OR p_end_at IS NULL OR p_end_at <= p_start_at THEN
    RAISE EXCEPTION 'RESERVATION_INVALID_RANGE';
  END IF;

  IF p_start_at <= v_now THEN
    RAISE EXCEPTION 'RESERVATION_IN_PAST';
  END IF;

  IF p_end_at - p_start_at > make_interval(hours => v_rules.max_duration_hours) THEN
    RAISE EXCEPTION 'RESERVATION_TOO_LONG';
  END IF;

  IF p_start_at < v_now + make_interval(hours => v_rules.min_advance_booking_hours) THEN
    RAISE EXCEPTION 'RESERVATION_TOO_SOON';
  END IF;

  IF p_start_at < v_cycle_start OR p_start_at >= v_cycle_end THEN
    RAISE EXCEPTION 'RESERVATION_OUTSIDE_CYCLE';
  END IF;

  IF p_end_at > v_cycle_end THEN
    RAISE EXCEPTION 'RESERVATION_BEYOND_CYCLE';
  END IF;

  IF NOT COALESCE((v_cycle ->> 'bookingOpen')::boolean, false) THEN
    RAISE EXCEPTION 'RESERVATION_CYCLE_CLOSED';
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

REVOKE ALL ON FUNCTION public.get_reservation_calendar(date) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_my_reservation() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_reservation_eligibility() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.create_reservation(timestamptz, timestamptz, uuid) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.get_reservation_calendar(date) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_my_reservation() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_reservation_eligibility() TO authenticated;
GRANT EXECUTE ON FUNCTION public.create_reservation(timestamptz, timestamptz, uuid) TO authenticated;

COMMENT ON COLUMN private.reservation_rules.cycle_anchor IS
  'Global booking-cycle anchor. The active half-open cycle is derived from this timestamp and private.app_now().';

NOTIFY pgrst, 'reload schema';
