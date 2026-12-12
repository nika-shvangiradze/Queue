-- Account approval, designated administrator, and secured administration RPCs.
-- Existing profiles, queue rows, history, and audit records are preserved.
-- Approval strategy:
--   * New driver profiles default to pending.
--   * Existing registered profiles stay pending and are not silently approved.
--   * Legacy anonymous profiles keep their records. Their current waiting or
--     charging session can still be started, finished, or left.
--   * Only the explicitly designated administrator is approved automatically.

ALTER TABLE private.driver_profiles
  ALTER COLUMN first_name DROP NOT NULL,
  ALTER COLUMN last_name DROP NOT NULL;

ALTER TABLE private.driver_profiles
  DROP CONSTRAINT IF EXISTS driver_profiles_first_name_len,
  DROP CONSTRAINT IF EXISTS driver_profiles_last_name_len;

ALTER TABLE private.driver_profiles
  ADD CONSTRAINT driver_profiles_first_name_len CHECK (
    first_name IS NULL OR char_length(first_name) BETWEEN 1 AND 40
  ),
  ADD CONSTRAINT driver_profiles_last_name_len CHECK (
    last_name IS NULL OR char_length(last_name) BETWEEN 1 AND 40
  );

ALTER TABLE private.driver_profiles
  ADD COLUMN IF NOT EXISTS approval_status text NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS approval_updated_at timestamptz NOT NULL DEFAULT clock_timestamp();

ALTER TABLE private.driver_profiles
  DROP CONSTRAINT IF EXISTS driver_profiles_approval_status_check;

ALTER TABLE private.driver_profiles
  ADD CONSTRAINT driver_profiles_approval_status_check CHECK (
    approval_status IN ('pending', 'approved', 'rejected', 'suspended')
  );

CREATE INDEX IF NOT EXISTS driver_profiles_approval_status_idx
  ON private.driver_profiles (approval_status, created_at DESC);

-- Existing registered accounts remain pending until an administrator approves them.
UPDATE private.driver_profiles p
SET approval_status = 'pending'
WHERE EXISTS (
  SELECT 1
  FROM auth.users u
  WHERE u.id = p.user_id
    AND COALESCE(u.is_anonymous, false) = false
)
AND p.user_id <> '7f7ae6c3-715b-489a-97a4-50f6a1b98d13'::uuid;

INSERT INTO private.admin_users (user_id)
SELECT u.id
FROM auth.users u
WHERE u.id = '7f7ae6c3-715b-489a-97a4-50f6a1b98d13'::uuid
  AND COALESCE(u.is_anonymous, false) = false
  AND u.deleted_at IS NULL
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO private.driver_profiles (
  user_id,
  first_name,
  last_name,
  vehicle_plate,
  vehicle_plate_normalized,
  approval_status,
  approval_updated_at
)
SELECT
  u.id,
  NULL,
  NULL,
  NULL,
  NULL,
  'approved',
  clock_timestamp()
FROM auth.users u
WHERE u.id = '7f7ae6c3-715b-489a-97a4-50f6a1b98d13'::uuid
  AND COALESCE(u.is_anonymous, false) = false
  AND u.deleted_at IS NULL
ON CONFLICT (user_id) DO UPDATE SET
  approval_status = 'approved',
  approval_updated_at = clock_timestamp();

ALTER TABLE private.admin_audit_log
  ADD COLUMN IF NOT EXISTS target_user_id uuid,
  ADD COLUMN IF NOT EXISTS reason text;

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
      'suspend_remove_waiting'
    )
  );

CREATE TABLE IF NOT EXISTS public.account_status (
  user_id uuid PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  approval_status text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT account_status_approval_check CHECK (
    approval_status IN ('pending', 'approved', 'rejected', 'suspended')
  )
);

ALTER TABLE public.account_status ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.account_status FROM PUBLIC, anon, authenticated;
GRANT SELECT (user_id, approval_status, updated_at) ON TABLE public.account_status TO authenticated;

DROP POLICY IF EXISTS account_status_own_read ON public.account_status;
CREATE POLICY account_status_own_read
  ON public.account_status
  FOR SELECT
  TO authenticated
  USING (user_id = auth.uid());

ALTER TABLE public.account_status REPLICA IDENTITY FULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'account_status'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.account_status;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION private.sync_account_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.account_status (user_id, approval_status, updated_at)
  VALUES (NEW.user_id, NEW.approval_status, pg_catalog.clock_timestamp())
  ON CONFLICT (user_id) DO UPDATE SET
    approval_status = EXCLUDED.approval_status,
    updated_at = EXCLUDED.updated_at;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS driver_profiles_sync_account_status ON private.driver_profiles;
CREATE TRIGGER driver_profiles_sync_account_status
AFTER INSERT OR UPDATE OF approval_status ON private.driver_profiles
FOR EACH ROW
EXECUTE FUNCTION private.sync_account_status();

INSERT INTO public.account_status (user_id, approval_status, updated_at)
SELECT p.user_id, p.approval_status, pg_catalog.clock_timestamp()
FROM private.driver_profiles p
ON CONFLICT (user_id) DO UPDATE SET
  approval_status = EXCLUDED.approval_status,
  updated_at = EXCLUDED.updated_at;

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

  IF EXISTS (
    SELECT 1
    FROM private.driver_profiles p
    WHERE p.vehicle_plate_normalized = v_plate
  ) THEN
    RAISE EXCEPTION 'PLATE_TAKEN';
  END IF;

  INSERT INTO private.driver_profiles (
    user_id, first_name, last_name, vehicle_plate, vehicle_plate_normalized, approval_status
  )
  VALUES (NEW.id, v_first, v_last, v_plate, v_plate, 'pending');

  RETURN NEW;
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'PLATE_TAKEN';
END;
$$;

CREATE OR REPLACE FUNCTION private.require_registered_driver()
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_anonymous boolean;
  v_deleted timestamptz;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED';
  END IF;

  SELECT COALESCE(u.is_anonymous, false)
  INTO v_anonymous
  FROM auth.users u
  WHERE u.id = v_uid
    AND u.deleted_at IS NULL;

  IF NOT FOUND OR v_anonymous THEN
    RAISE EXCEPTION 'REGISTERED_ACCOUNT_REQUIRED';
  END IF;

  SELECT p.deletion_requested_at
  INTO v_deleted
  FROM private.driver_profiles p
  WHERE p.user_id = v_uid;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PROFILE_REQUIRED';
  END IF;

  IF v_deleted IS NOT NULL THEN
    RAISE EXCEPTION 'ACCOUNT_DELETION_PENDING';
  END IF;

  RETURN v_uid;
END;
$$;

CREATE OR REPLACE FUNCTION private.require_approved_driver()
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
  v_uid := private.require_registered_driver();

  SELECT p.approval_status
  INTO v_status
  FROM private.driver_profiles p
  WHERE p.user_id = v_uid;

  IF v_status = 'pending' THEN
    RAISE EXCEPTION 'ACCOUNT_PENDING';
  END IF;
  IF v_status = 'rejected' THEN
    RAISE EXCEPTION 'ACCOUNT_REJECTED';
  END IF;
  IF v_status = 'suspended' THEN
    RAISE EXCEPTION 'ACCOUNT_SUSPENDED';
  END IF;
  IF v_status IS DISTINCT FROM 'approved' THEN
    RAISE EXCEPTION 'ACCOUNT_PENDING';
  END IF;

  RETURN v_uid;
END;
$$;

CREATE OR REPLACE FUNCTION private.normalize_reason(p_reason text, p_required boolean)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v text;
BEGIN
  v := pg_catalog.btrim(COALESCE(p_reason, ''));
  v := pg_catalog.regexp_replace(v, '[[:cntrl:]]', '', 'g');

  IF p_required AND pg_catalog.char_length(v) < 3 THEN
    RAISE EXCEPTION 'REASON_REQUIRED';
  END IF;

  IF pg_catalog.char_length(v) > 240 THEN
    RAISE EXCEPTION 'REASON_REQUIRED';
  END IF;

  IF v = '' THEN
    RETURN NULL;
  END IF;

  RETURN v;
END;
$$;

CREATE OR REPLACE FUNCTION private.require_queue_actor()
RETURNS uuid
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
    RAISE EXCEPTION 'NOT_AUTHENTICATED';
  END IF;

  SELECT COALESCE(u.is_anonymous, false)
  INTO v_anonymous
  FROM auth.users u
  WHERE u.id = v_uid;

  IF COALESCE(v_anonymous, false) THEN
    IF EXISTS (
      SELECT 1
      FROM private.queue_entries e
      WHERE e.user_id = v_uid
        AND e.status IN ('waiting', 'charging')
    ) THEN
      RETURN v_uid;
    END IF;
    RAISE EXCEPTION 'REGISTERED_ACCOUNT_REQUIRED';
  END IF;

  RETURN private.require_registered_driver();
END;
$$;

CREATE OR REPLACE FUNCTION public.join_queue(p_request_id uuid DEFAULT NULL)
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
    RETURN v_replay;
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
    v_result := private.queue_snapshot();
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

CREATE OR REPLACE FUNCTION public.start_charging(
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
      RETURN private.queue_snapshot();
    END IF;
    PERFORM private.require_approved_driver();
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

CREATE OR REPLACE FUNCTION public.get_my_access()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_profile private.driver_profiles%ROWTYPE;
  v_admin boolean;
  v_pending integer := 0;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED';
  END IF;

  IF COALESCE((auth.jwt() ->> 'is_anonymous')::boolean, false) THEN
    RAISE EXCEPTION 'REGISTERED_ACCOUNT_REQUIRED';
  END IF;

  v_admin := private.is_admin();

  SELECT *
  INTO v_profile
  FROM private.driver_profiles p
  WHERE p.user_id = v_uid;

  IF v_admin THEN
    SELECT COUNT(*)::integer
    INTO v_pending
    FROM private.driver_profiles p
    JOIN auth.users u ON u.id = p.user_id
    WHERE p.approval_status = 'pending'
      AND COALESCE(u.is_anonymous, false) = false
      AND u.deleted_at IS NULL;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'approvalStatus', COALESCE(v_profile.approval_status, 'pending'),
    'isAdmin', v_admin,
    'profileComplete', (
      v_profile.first_name IS NOT NULL
      AND v_profile.last_name IS NOT NULL
      AND v_profile.vehicle_plate_normalized IS NOT NULL
    ),
    'firstName', COALESCE(v_profile.first_name, ''),
    'lastName', COALESCE(v_profile.last_name, ''),
    'vehiclePlate', COALESCE(v_profile.vehicle_plate, ''),
    'pendingApprovals', CASE WHEN v_admin THEN COALESCE(v_pending, 0) ELSE NULL END
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.request_account_deletion()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
BEGIN
  v_uid := private.require_registered_driver();

  IF private.is_admin() THEN
    RAISE EXCEPTION 'ADMIN_ACCOUNT_PROTECTED';
  END IF;

  PERFORM private.assert_rate_limit('request_account_deletion', 3);
  PERFORM pg_catalog.pg_advisory_xact_lock(742001);

  IF EXISTS (
    SELECT 1
    FROM private.queue_entries e
    WHERE e.user_id = v_uid
      AND e.status IN ('waiting', 'charging')
  ) THEN
    RAISE EXCEPTION 'ACCOUNT_DELETE_BLOCKED';
  END IF;

  UPDATE private.driver_profiles
  SET deletion_requested_at = pg_catalog.clock_timestamp()
  WHERE user_id = v_uid;

  DELETE FROM private.queue_entries
  WHERE user_id = v_uid;

  DELETE FROM private.charging_monthly_applied
  WHERE user_id = v_uid;

  DELETE FROM private.charging_monthly_stats
  WHERE user_id = v_uid;

  DELETE FROM private.mutation_requests
  WHERE user_id = v_uid;

  DELETE FROM public.account_status
  WHERE user_id = v_uid;

  DELETE FROM private.driver_profiles
  WHERE user_id = v_uid;

  DELETE FROM auth.users
  WHERE id = v_uid;

  RETURN pg_catalog.jsonb_build_object('deleted', true);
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

  RETURN pg_catalog.jsonb_build_object(
    'waiting', v_waiting,
    'active', v_active,
    'audit', v_audit,
    'history', v_history,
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

DROP FUNCTION IF EXISTS public.admin_remove_waiting(uuid);
DROP FUNCTION IF EXISTS public.admin_terminate_charging(uuid);

CREATE FUNCTION public.admin_remove_waiting(p_entry_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin uuid;
  v_entry private.queue_entries%ROWTYPE;
  v_reason text;
BEGIN
  v_admin := private.require_admin();
  v_reason := private.normalize_reason(p_reason, true);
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
    target_user_id,
    target_display_name,
    reason,
    details
  )
  VALUES (
    v_admin,
    'remove_waiting',
    v_entry.id,
    v_entry.user_id,
    v_entry.display_name,
    v_reason,
    pg_catalog.jsonb_build_object('previousStatus', 'waiting', 'reason', v_reason)
  );

  RETURN public.admin_dashboard();
END;
$$;

CREATE FUNCTION public.admin_terminate_charging(p_entry_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin uuid;
  v_entry private.queue_entries%ROWTYPE;
  v_reason text;
BEGIN
  v_admin := private.require_admin();
  v_reason := private.normalize_reason(p_reason, true);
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
    target_user_id,
    target_display_name,
    reason,
    details
  )
  VALUES (
    v_admin,
    'terminate_charging',
    v_entry.id,
    v_entry.user_id,
    v_entry.display_name,
    v_reason,
    pg_catalog.jsonb_build_object(
      'plannedDepartureAt', v_entry.planned_departure_at,
      'chargingStartedAt', v_entry.charging_started_at,
      'reason', v_reason
    )
  );

  RETURN public.admin_dashboard();
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_purge_history()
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
    reason,
    details
  )
  VALUES (
    v_admin,
    'purge_history',
    'ვადაგასული ისტორიის გაწმენდა',
    pg_catalog.jsonb_build_object('deleted', v_deleted, 'retentionDays', 90)
  );

  RETURN public.admin_dashboard();
END;
$$;

CREATE FUNCTION public.admin_list_users(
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

CREATE FUNCTION public.admin_user_history(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin uuid;
  v_items jsonb;
BEGIN
  v_admin := private.require_admin();

  IF p_user_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM private.driver_profiles p WHERE p.user_id = p_user_id
  ) THEN
    RAISE EXCEPTION 'ENTRY_NOT_FOUND';
  END IF;

  SELECT COALESCE(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'id', h.id,
        'chargingStartedAt', h.charging_started_at,
        'chargingEndedAt', h.charging_ended_at,
        'plannedDepartureAt', h.planned_departure_at,
        'durationSeconds', GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (h.charging_ended_at - h.charging_started_at))))::bigint,
        'endedReason', h.ended_reason
      )
      ORDER BY h.charging_ended_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_items
  FROM (
    SELECT e.id, e.charging_started_at, e.charging_ended_at, e.planned_departure_at, e.ended_reason
    FROM private.queue_entries e
    WHERE e.user_id = p_user_id
      AND e.status = 'completed'
      AND e.charging_started_at IS NOT NULL
      AND e.charging_ended_at IS NOT NULL
    ORDER BY e.charging_ended_at DESC
    LIMIT 50
  ) h;

  RETURN pg_catalog.jsonb_build_object('items', COALESCE(v_items, '[]'::jsonb));
END;
$$;

CREATE FUNCTION public.admin_set_account_status(
  p_user_id uuid,
  p_status text,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin uuid;
  v_profile private.driver_profiles%ROWTYPE;
  v_reason text;
  v_action text;
  v_current text;
  v_removed integer := 0;
  v_name text;
BEGIN
  v_admin := private.require_admin();
  PERFORM pg_catalog.pg_advisory_xact_lock(742001);

  IF p_user_id IS NULL OR p_status IS NULL THEN
    RAISE EXCEPTION 'ENTRY_NOT_FOUND';
  END IF;

  IF p_user_id = v_admin THEN
    RAISE EXCEPTION 'ADMIN_SELF_ACTION';
  END IF;

  IF p_status IN ('suspended', 'rejected') AND EXISTS (
    SELECT 1 FROM private.admin_users a WHERE a.user_id = p_user_id
  ) THEN
    RAISE EXCEPTION 'ADMIN_ACCOUNT_PROTECTED';
  END IF;

  SELECT *
  INTO v_profile
  FROM private.driver_profiles p
  WHERE p.user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ENTRY_NOT_FOUND';
  END IF;

  v_current := v_profile.approval_status;

  IF p_status = 'approved' AND v_current = 'pending' THEN
    v_action := 'approve_user';
    v_reason := private.normalize_reason(p_reason, false);
  ELSIF p_status = 'rejected' AND v_current = 'pending' THEN
    v_action := 'reject_user';
    v_reason := private.normalize_reason(p_reason, true);
  ELSIF p_status = 'suspended' AND v_current = 'approved' THEN
    v_action := 'suspend_user';
    v_reason := private.normalize_reason(p_reason, true);
  ELSIF p_status = 'approved' AND v_current = 'suspended' THEN
    v_action := 'reactivate_user';
    v_reason := private.normalize_reason(p_reason, false);
  ELSIF p_status = 'approved' AND v_current = 'rejected' THEN
    v_action := 'approve_user';
    v_reason := private.normalize_reason(p_reason, false);
  ELSE
    RAISE EXCEPTION 'INVALID_STATUS';
  END IF;

  UPDATE private.driver_profiles
  SET
    approval_status = p_status,
    approval_updated_at = pg_catalog.clock_timestamp(),
    updated_at = pg_catalog.clock_timestamp()
  WHERE user_id = p_user_id;

  IF p_status IN ('suspended', 'rejected') THEN
    UPDATE private.queue_entries
    SET
      status = 'removed',
      closed_at = pg_catalog.clock_timestamp(),
      ended_reason = 'admin_removed'
    WHERE user_id = p_user_id
      AND status = 'waiting';
    GET DIAGNOSTICS v_removed = ROW_COUNT;
  END IF;

  v_name := pg_catalog.btrim(COALESCE(v_profile.first_name, '') || ' ' || COALESCE(v_profile.last_name, ''));

  INSERT INTO private.admin_audit_log (
    admin_user_id,
    action,
    target_user_id,
    target_display_name,
    reason,
    details
  )
  VALUES (
    v_admin,
    v_action,
    p_user_id,
    NULLIF(v_name, ''),
    v_reason,
    pg_catalog.jsonb_build_object(
      'previousStatus', v_current,
      'nextStatus', p_status,
      'removedWaiting', v_removed
    )
  );

  IF v_removed > 0 THEN
    INSERT INTO private.admin_audit_log (
      admin_user_id,
      action,
      target_user_id,
      target_display_name,
      reason,
      details
    )
    VALUES (
      v_admin,
      'suspend_remove_waiting',
      p_user_id,
      NULLIF(v_name, ''),
      v_reason,
      pg_catalog.jsonb_build_object('removedWaiting', v_removed, 'cause', v_action)
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'userId', p_user_id,
    'approvalStatus', p_status,
    'removedWaiting', v_removed
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_register_local(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'ENTRY_NOT_FOUND';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM auth.users u
    WHERE u.id = p_user_id
      AND COALESCE(u.is_anonymous, false) = false
  ) THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;

  INSERT INTO private.admin_users (user_id)
  VALUES (p_user_id)
  ON CONFLICT (user_id) DO NOTHING;

  UPDATE private.driver_profiles
  SET
    approval_status = 'approved',
    approval_updated_at = pg_catalog.clock_timestamp()
  WHERE user_id = p_user_id;
END;
$$;

-- Personal statistics stay private and available to approved drivers, including administrators.
CREATE OR REPLACE FUNCTION public.get_my_dashboard(p_year integer DEFAULT NULL, p_month integer DEFAULT NULL)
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

CREATE OR REPLACE FUNCTION public.get_my_charging_history(
  p_year integer DEFAULT NULL,
  p_month integer DEFAULT NULL,
  p_page integer DEFAULT 1,
  p_page_size integer DEFAULT 10
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_year integer;
  v_month integer;
  v_start timestamptz;
  v_end timestamptz;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_page integer;
  v_size integer;
  v_total integer;
  v_items jsonb;
BEGIN
  v_uid := private.require_approved_driver();

  v_year := COALESCE(p_year, EXTRACT(YEAR FROM (v_now AT TIME ZONE 'Asia/Tbilisi'))::integer);
  v_month := COALESCE(p_month, EXTRACT(MONTH FROM (v_now AT TIME ZONE 'Asia/Tbilisi'))::integer);
  IF v_month < 1 OR v_month > 12 OR v_year < 2020 OR v_year > 2100 THEN
    RAISE EXCEPTION 'INVALID_MONTH';
  END IF;

  v_page := GREATEST(1, COALESCE(p_page, 1));
  v_size := LEAST(20, GREATEST(1, COALESCE(p_page_size, 10)));
  v_start := private.tbilisi_month_start(v_year, v_month);
  v_end := private.tbilisi_month_start(
    CASE WHEN v_month = 12 THEN v_year + 1 ELSE v_year END,
    CASE WHEN v_month = 12 THEN 1 ELSE v_month + 1 END
  );

  SELECT COUNT(*)::integer
  INTO v_total
  FROM private.queue_entries e
  WHERE e.user_id = v_uid
    AND e.status = 'completed'
    AND e.charging_started_at IS NOT NULL
    AND e.charging_ended_at IS NOT NULL
    AND e.charging_ended_at >= v_start
    AND e.charging_ended_at < v_end;

  SELECT COALESCE(pg_catalog.jsonb_agg(item ORDER BY item ->> 'chargingEndedAt' DESC), '[]'::jsonb)
  INTO v_items
  FROM (
    SELECT pg_catalog.jsonb_build_object(
      'id', e.id,
      'chargingDate', to_char(e.charging_started_at AT TIME ZONE 'Asia/Tbilisi', 'YYYY-MM-DD'),
      'chargingStartedAt', e.charging_started_at,
      'plannedDepartureAt', e.planned_departure_at,
      'chargingEndedAt', e.charging_ended_at,
      'durationSeconds', GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (e.charging_ended_at - e.charging_started_at))))::bigint,
      'completionStatus', COALESCE(e.ended_reason, 'completed')
    ) AS item
    FROM private.queue_entries e
    WHERE e.user_id = v_uid
      AND e.status = 'completed'
      AND e.charging_started_at IS NOT NULL
      AND e.charging_ended_at IS NOT NULL
      AND e.charging_ended_at >= v_start
      AND e.charging_ended_at < v_end
    ORDER BY e.charging_ended_at DESC, e.id DESC
    OFFSET (v_page - 1) * v_size
    LIMIT v_size
  ) page_rows;

  RETURN pg_catalog.jsonb_build_object(
    'year', v_year,
    'month', v_month,
    'page', v_page,
    'pageSize', v_size,
    'total', v_total,
    'items', v_items
  );
END;
$$;

REVOKE ALL ON FUNCTION private.sync_account_status() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.require_approved_driver() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.normalize_reason(text, boolean) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.get_my_access() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_list_users(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_user_history(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_set_account_status(uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_remove_waiting(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_terminate_charging(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_register_local(uuid) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.get_my_access() TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_list_users(text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_user_history(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_set_account_status(uuid, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_remove_waiting(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_terminate_charging(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_register_local(uuid) TO service_role;

REVOKE EXECUTE ON FUNCTION public.get_my_access() FROM anon;
REVOKE EXECUTE ON FUNCTION public.admin_list_users(text, text) FROM anon;
REVOKE EXECUTE ON FUNCTION public.admin_user_history(uuid) FROM anon;
REVOKE EXECUTE ON FUNCTION public.admin_set_account_status(uuid, text, text) FROM anon;
REVOKE EXECUTE ON FUNCTION public.admin_remove_waiting(uuid, text) FROM anon;
REVOKE EXECUTE ON FUNCTION public.admin_terminate_charging(uuid, text) FROM anon;

GRANT EXECUTE ON FUNCTION public.join_queue(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.start_charging(timestamptz, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_my_profile() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_my_dashboard(integer, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_my_charging_history(integer, integer, integer, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.request_account_deletion() TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_dashboard() TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_purge_history() TO authenticated;

COMMENT ON COLUMN private.driver_profiles.approval_status IS
  'Driver approval status: pending, approved, rejected, or suspended. New registrations default to pending.';
COMMENT ON TABLE public.account_status IS
  'Per-user approval status for authenticated realtime updates. Readable only by the owning account.';
