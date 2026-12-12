-- A signed-in account without a driver profile must not be treated as pending.
-- Missing or deleted accounts receive PROFILE_REQUIRED instead of a default status.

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

  IF NOT EXISTS (
    SELECT 1
    FROM auth.users u
    WHERE u.id = v_uid
      AND u.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED';
  END IF;

  v_admin := private.is_admin();

  SELECT *
  INTO v_profile
  FROM private.driver_profiles p
  WHERE p.user_id = v_uid;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PROFILE_REQUIRED';
  END IF;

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
    'approvalStatus', v_profile.approval_status,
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

REVOKE ALL ON FUNCTION public.get_my_access() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_my_access() TO authenticated;
REVOKE EXECUTE ON FUNCTION public.get_my_access() FROM anon;
