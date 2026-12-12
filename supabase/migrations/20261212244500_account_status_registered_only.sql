-- Anonymous sessions use the authenticated role. Limit approval-status reads
-- to the signed-in registered account that owns the row.

DROP POLICY IF EXISTS account_status_own_read ON public.account_status;
CREATE POLICY account_status_own_read
  ON public.account_status
  FOR SELECT
  TO authenticated
  USING (
    user_id = auth.uid()
    AND COALESCE((auth.jwt() ->> 'is_anonymous')::boolean, false) = false
  );
