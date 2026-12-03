-- What a PIN in online_signin_codes is for.
--
-- The table held only sign-in PINs. A member who changes their mobile number on
-- the store now has to prove they hold the new number with a PIN sent to it,
-- and that PIN lives here too. `purpose` keeps the two apart: each purpose has
-- its own latest PIN, cooldown and hourly cap, so asking for one never uses up
-- or locks the other, and a PIN is only ever checked against rows of its own
-- purpose. The HMAC also carries the purpose (and, for a number change, the
-- new number), so even a row read across purposes could not confirm the other.
--
-- Existing rows are sign-in PINs, which the default records. Apply this before
-- deploying the store build that reads the column.

ALTER TABLE public.online_signin_codes
  ADD COLUMN IF NOT EXISTS purpose text NOT NULL DEFAULT 'signin';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'online_signin_codes_purpose_check'
      AND conrelid = 'public.online_signin_codes'::regclass
  ) THEN
    ALTER TABLE public.online_signin_codes
      ADD CONSTRAINT online_signin_codes_purpose_check CHECK (purpose IN ('signin', 'mobile_change'));
  END IF;
END $$;

DROP INDEX IF EXISTS public.idx_online_signin_codes_member;
CREATE INDEX IF NOT EXISTS idx_online_signin_codes_member_purpose
  ON public.online_signin_codes (member_id, purpose, created_at DESC);

COMMENT ON COLUMN public.online_signin_codes.purpose IS
  'signin: the SMS sign-in PIN. mobile_change: a PIN sent to a new mobile number to confirm a member owns it before it replaces the old one.';
