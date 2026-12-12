-- Email is a unique login identifier. New registered accounts are usable immediately.
-- Existing records and active queue entries are left unchanged.

CREATE FUNCTION private.confirm_registered_email()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF COALESCE(NEW.is_anonymous, false) = false AND NEW.email IS NOT NULL THEN
    NEW.email_confirmed_at := COALESCE(NEW.email_confirmed_at, pg_catalog.now());
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_confirm_email ON auth.users;
CREATE TRIGGER on_auth_user_confirm_email
BEFORE INSERT ON auth.users
FOR EACH ROW
EXECUTE FUNCTION private.confirm_registered_email();

CREATE FUNCTION private.confirm_registered_email_after_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF COALESCE(NEW.is_anonymous, false) = false
     AND NEW.email IS NOT NULL
     AND NEW.email_confirmed_at IS NULL THEN
    UPDATE auth.users
    SET email_confirmed_at = pg_catalog.now()
    WHERE id = NEW.id
      AND email_confirmed_at IS NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_confirm_email_after ON auth.users;
CREATE TRIGGER on_auth_user_confirm_email_after
AFTER INSERT ON auth.users
FOR EACH ROW
EXECUTE FUNCTION private.confirm_registered_email_after_insert();

UPDATE auth.users
SET email_confirmed_at = pg_catalog.now()
WHERE email IS NOT NULL
  AND COALESCE(is_anonymous, false) = false
  AND email_confirmed_at IS NULL
  AND deleted_at IS NULL;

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
  WHERE p.user_id = v_uid
    AND p.vehicle_plate_normalized IS NOT NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PROFILE_REQUIRED';
  END IF;

  IF v_deleted IS NOT NULL THEN
    RAISE EXCEPTION 'ACCOUNT_DELETION_PENDING';
  END IF;

  RETURN v_uid;
END;
$$;

CREATE FUNCTION public.update_my_email(p_email text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_email text;
BEGIN
  v_uid := private.require_registered_driver();
  PERFORM private.assert_rate_limit('update_my_email', 6);
  v_email := private.normalize_email(p_email);

  IF EXISTS (
    SELECT 1
    FROM auth.users u
    WHERE pg_catalog.lower(u.email) = v_email
      AND u.id <> v_uid
      AND u.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'EMAIL_TAKEN';
  END IF;

  UPDATE auth.users
  SET
    email = v_email,
    email_confirmed_at = COALESCE(email_confirmed_at, pg_catalog.now()),
    email_change = '',
    email_change_token_new = '',
    updated_at = pg_catalog.now()
  WHERE id = v_uid;

  UPDATE auth.identities
  SET
    identity_data = pg_catalog.jsonb_set(
      COALESCE(identity_data, '{}'::jsonb),
      '{email}',
      pg_catalog.to_jsonb(v_email),
      true
    ),
    updated_at = pg_catalog.now()
  WHERE user_id = v_uid
    AND provider = 'email';

  RETURN public.get_my_profile();
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'EMAIL_TAKEN';
END;
$$;

REVOKE ALL ON FUNCTION private.confirm_registered_email() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.confirm_registered_email_after_insert() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_my_email(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.update_my_email(text) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.update_my_email(text) FROM anon;

COMMENT ON FUNCTION private.confirm_registered_email() IS
  'Marks registered email accounts confirmed on creation so sign-in does not depend on email delivery.';
