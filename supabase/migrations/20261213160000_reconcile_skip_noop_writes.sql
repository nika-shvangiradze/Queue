-- Skip public reservation writes when the published row is already current.
-- No-op updates previously changed updated_at and emitted Realtime events,
-- which caused clients to refetch reservation RPCs and reconcile again.

CREATE OR REPLACE FUNCTION private.sync_public_reservation()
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
      updated_at = EXCLUDED.updated_at
    WHERE public.reservation_public.display_name IS DISTINCT FROM EXCLUDED.display_name
       OR public.reservation_public.start_at IS DISTINCT FROM EXCLUDED.start_at
       OR public.reservation_public.end_at IS DISTINCT FROM EXCLUDED.end_at
       OR public.reservation_public.hold_start IS DISTINCT FROM EXCLUDED.hold_start
       OR public.reservation_public.hold_end IS DISTINCT FROM EXCLUDED.hold_end
       OR public.reservation_public.status IS DISTINCT FROM EXCLUDED.status;
  ELSE
    DELETE FROM public.reservation_public WHERE id = NEW.id;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.sync_public_reservation() FROM PUBLIC, anon, authenticated;

NOTIFY pgrst, 'reload schema';
