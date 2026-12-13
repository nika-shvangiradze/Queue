-- Driver contact numbers for direct calling.
-- Existing profiles, queue positions, and active charging sessions stay unchanged.
-- Phone numbers live only on private.driver_profiles and are never copied into
-- the public queue projection or Realtime payloads.

ALTER TABLE private.driver_profiles
  ADD COLUMN IF NOT EXISTS phone_e164 text;

ALTER TABLE private.driver_profiles
  DROP CONSTRAINT IF EXISTS driver_profiles_phone_e164_check;

ALTER TABLE private.driver_profiles
  ADD CONSTRAINT driver_profiles_phone_e164_check CHECK (
    phone_e164 IS NULL OR phone_e164 ~ '^\+9955[0-9]{8}$'
  );

COMMENT ON COLUMN private.driver_profiles.phone_e164 IS
  'Optional Georgian mobile number in E.164 format. Not unique, because family members may share a contact number.';

CREATE OR REPLACE FUNCTION private.normalize_ge_phone(p_value text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v text;
  v_digits text;
BEGIN
  IF p_value IS NULL THEN
    RAISE EXCEPTION 'INVALID_PHONE';
  END IF;

  v := pg_catalog.btrim(p_value);
  IF v = '' OR pg_catalog.char_length(v) > 32 THEN
    RAISE EXCEPTION 'INVALID_PHONE';
  END IF;

  IF v ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'INVALID_PHONE';
  END IF;

  v_digits := pg_catalog.regexp_replace(v, '[^0-9+]', '', 'g');

  IF pg_catalog.left(v_digits, 1) = '+' THEN
    v_digits := pg_catalog.substr(v_digits, 2);
  END IF;

  IF v_digits !~ '^[0-9]+$' THEN
    RAISE EXCEPTION 'INVALID_PHONE';
  END IF;

  IF v_digits ~ '^009955[0-9]{8}$' THEN
    v_digits := pg_catalog.substr(v_digits, 3);
  END IF;

  IF v_digits ~ '^9955[0-9]{8}$' THEN
    RETURN '+' || v_digits;
  END IF;

  IF v_digits ~ '^05[0-9]{8}$' THEN
    RETURN '+995' || pg_catalog.substr(v_digits, 2);
  END IF;

  IF v_digits ~ '^5[0-9]{8}$' THEN
    RETURN '+995' || v_digits;
  END IF;

  RAISE EXCEPTION 'INVALID_PHONE';
END;
$$;

REVOKE ALL ON FUNCTION private.normalize_ge_phone(text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.create_profile_from_signup()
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
  v_phone text;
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
  v_phone := private.normalize_ge_phone(NEW.raw_user_meta_data ->> 'phone');

  IF EXISTS (
    SELECT 1
    FROM private.driver_profiles p
    WHERE p.vehicle_plate_normalized = v_plate
  ) THEN
    RAISE EXCEPTION 'PLATE_TAKEN';
  END IF;

  INSERT INTO private.driver_profiles (
    user_id, first_name, last_name, vehicle_plate, vehicle_plate_normalized, approval_status, phone_e164
  )
  VALUES (NEW.id, v_first, v_last, v_plate, v_plate, 'pending', v_phone);

  RETURN NEW;
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'PLATE_TAKEN';
END;
$$;

DROP FUNCTION IF EXISTS public.validate_registration_input(text, text, text, text);

CREATE FUNCTION public.validate_registration_input(
  p_first_name text,
  p_last_name text,
  p_vehicle_plate text,
  p_email text,
  p_phone text DEFAULT NULL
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
  PERFORM private.normalize_ge_phone(p_phone);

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

REVOKE ALL ON FUNCTION public.validate_registration_input(text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.validate_registration_input(text, text, text, text, text) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_my_profile()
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
    'firstName', COALESCE(v_profile.first_name, ''),
    'lastName', COALESCE(v_profile.last_name, ''),
    'email', v_email,
    'emailConfirmed', v_confirmed,
    'vehiclePlate', COALESCE(v_profile.vehicle_plate, ''),
    'phoneE164', v_profile.phone_e164,
    'deletionRequestedAt', v_profile.deletion_requested_at,
    'approvalStatus', v_profile.approval_status,
    'profileComplete', (
      v_profile.first_name IS NOT NULL
      AND v_profile.last_name IS NOT NULL
      AND v_profile.vehicle_plate_normalized IS NOT NULL
    ),
    'isAdmin', private.is_admin()
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.update_my_phone(p_phone text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_phone text;
BEGIN
  v_uid := private.require_registered_driver();
  PERFORM private.assert_rate_limit('update_my_phone', 8);

  v_phone := private.normalize_ge_phone(p_phone);

  UPDATE private.driver_profiles
  SET
    phone_e164 = v_phone,
    updated_at = pg_catalog.clock_timestamp()
  WHERE user_id = v_uid;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PROFILE_REQUIRED';
  END IF;

  RETURN public.get_my_profile();
END;
$$;

REVOKE ALL ON FUNCTION public.update_my_phone(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_my_phone(text) TO authenticated;

CREATE OR REPLACE FUNCTION private.require_contact_reader()
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_status text;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED';
  END IF;

  IF COALESCE((auth.jwt() ->> 'is_anonymous')::boolean, false) THEN
    RAISE EXCEPTION 'REGISTERED_ACCOUNT_REQUIRED';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM auth.users u
    WHERE u.id = v_uid
      AND u.deleted_at IS NULL
      AND COALESCE(u.is_anonymous, false) = false
  ) THEN
    RAISE EXCEPTION 'REGISTERED_ACCOUNT_REQUIRED';
  END IF;

  IF private.can_read_queue() THEN
    RETURN v_uid;
  END IF;

  SELECT p.approval_status
  INTO v_status
  FROM private.driver_profiles p
  WHERE p.user_id = v_uid
    AND p.deletion_requested_at IS NULL;

  IF v_status = 'rejected' THEN
    RAISE EXCEPTION 'ACCOUNT_REJECTED';
  END IF;
  IF v_status = 'suspended' THEN
    RAISE EXCEPTION 'ACCOUNT_SUSPENDED';
  END IF;
  IF v_status = 'pending' OR v_status IS NULL THEN
    RAISE EXCEPTION 'ACCOUNT_PENDING';
  END IF;

  RAISE EXCEPTION 'FORBIDDEN';
END;
$$;

REVOKE ALL ON FUNCTION private.require_contact_reader() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_active_queue_contact_flags()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_flags jsonb;
BEGIN
  v_uid := private.require_contact_reader();
  PERFORM private.assert_rate_limit('get_active_queue_contact_flags', 40);

  SELECT COALESCE(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'id', e.id,
        'hasPhone', p.phone_e164 IS NOT NULL,
        'isSelf', e.user_id = v_uid
      )
      ORDER BY e.status, e.queue_rank, e.joined_at, e.id
    ),
    '[]'::jsonb
  )
  INTO v_flags
  FROM private.queue_entries e
  JOIN private.driver_profiles p ON p.id = e.profile_id
  WHERE e.status IN ('waiting', 'charging');

  RETURN pg_catalog.jsonb_build_object('flags', COALESCE(v_flags, '[]'::jsonb));
END;
$$;

REVOKE ALL ON FUNCTION public.get_active_queue_contact_flags() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_active_queue_contact_flags() TO authenticated;

CREATE OR REPLACE FUNCTION public.get_queue_contact(p_entry_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_phone text;
  v_found boolean := false;
BEGIN
  v_uid := private.require_contact_reader();
  PERFORM private.assert_rate_limit('get_queue_contact', 20);

  IF p_entry_id IS NULL THEN
    RAISE EXCEPTION 'ENTRY_NOT_FOUND';
  END IF;

  SELECT p.phone_e164, true
  INTO v_phone, v_found
  FROM private.queue_entries e
  JOIN private.driver_profiles p ON p.id = e.profile_id
  WHERE e.id = p_entry_id
    AND e.status IN ('waiting', 'charging');

  IF NOT COALESCE(v_found, false) THEN
    RAISE EXCEPTION 'ENTRY_NOT_FOUND';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'entryId', p_entry_id,
    'hasPhone', v_phone IS NOT NULL,
    'phoneE164', v_phone
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_queue_contact(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_queue_contact(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_list_users(
  p_search text DEFAULT NULL,
  p_status text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin uuid;
  v_search text;
  v_status text;
  v_users jsonb;
BEGIN
  v_admin := private.require_admin();
  v_search := NULLIF(pg_catalog.lower(pg_catalog.btrim(COALESCE(p_search, ''))), '');
  v_status := NULLIF(pg_catalog.btrim(COALESCE(p_status, '')), '');

  IF v_status IS NOT NULL AND v_status NOT IN ('pending', 'approved', 'rejected', 'suspended') THEN
    RAISE EXCEPTION 'INVALID_STATUS';
  END IF;

  SELECT COALESCE(
    pg_catalog.jsonb_agg(item ORDER BY item ->> 'createdAt' DESC),
    '[]'::jsonb
  )
  INTO v_users
  FROM (
    SELECT pg_catalog.jsonb_build_object(
      'userId', p.user_id,
      'firstName', COALESCE(p.first_name, ''),
      'lastName', COALESCE(p.last_name, ''),
      'email', COALESCE(u.email, ''),
      'vehiclePlate', COALESCE(p.vehicle_plate, ''),
      'phoneE164', p.phone_e164,
      'createdAt', p.created_at,
      'approvalStatus', p.approval_status,
      'isAdmin', EXISTS (SELECT 1 FROM private.admin_users a WHERE a.user_id = p.user_id),
      'isSelf', p.user_id = v_admin,
      'completedSessions', (
        SELECT COUNT(*)::integer
        FROM private.queue_entries e
        WHERE e.user_id = p.user_id
          AND e.status = 'completed'
          AND e.charging_started_at IS NOT NULL
          AND e.charging_ended_at IS NOT NULL
      ),
      'totalDurationSeconds', (
        SELECT COALESCE(SUM(GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (e.charging_ended_at - e.charging_started_at))))), 0)::bigint
        FROM private.queue_entries e
        WHERE e.user_id = p.user_id
          AND e.status = 'completed'
          AND e.charging_started_at IS NOT NULL
          AND e.charging_ended_at IS NOT NULL
      )
    ) AS item
    FROM private.driver_profiles p
    JOIN auth.users u ON u.id = p.user_id
    WHERE COALESCE(u.is_anonymous, false) = false
      AND u.deleted_at IS NULL
      AND (v_status IS NULL OR p.approval_status = v_status)
      AND (
        v_search IS NULL
        OR pg_catalog.lower(COALESCE(p.first_name, '')) LIKE '%' || v_search || '%'
        OR pg_catalog.lower(COALESCE(p.last_name, '')) LIKE '%' || v_search || '%'
        OR pg_catalog.lower(COALESCE(u.email, '')) LIKE '%' || v_search || '%'
        OR pg_catalog.lower(COALESCE(p.vehicle_plate, '')) LIKE '%' || v_search || '%'
      )
    ORDER BY p.created_at DESC
    LIMIT 200
  ) listed;

  RETURN pg_catalog.jsonb_build_object('users', v_users);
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

REVOKE ALL ON TABLE private.driver_profiles FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION public.get_queue_contact(uuid) IS
  'Returns one active queue contact for an approved driver or administrator. Phone numbers are omitted from logs.';
COMMENT ON FUNCTION public.get_active_queue_contact_flags() IS
  'Returns whether currently waiting or charging drivers have a contact number, without exposing the numbers.';
