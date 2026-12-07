-- Sign-in attempt limits that hold across every server.
--
-- The sign-in routes used to count attempts in each server's memory. On Vercel
-- the store runs as many instances at once, each with its own count, so the
-- real limit was "8 tries per instance" and a patient guesser could test far
-- more Member IDs than intended. These rows are the shared count.
--
-- `key_hash` is a keyed hash (HMAC-SHA256 with the store's server secret) of
-- what is being limited, e.g. one client's IP address. No IP address or Member
-- ID is stored in the clear. Rows older than a day are pruned as new ones land.
--
-- Apply BEFORE deploying the code that calls online_signin_attempt: until then
-- sign-in fails closed with "could not send your PIN".

CREATE TABLE IF NOT EXISTS public.online_signin_attempts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  key_hash text NOT NULL,
  attempted_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_online_signin_attempts_key
  ON public.online_signin_attempts (key_hash, attempted_at DESC);
CREATE INDEX IF NOT EXISTS idx_online_signin_attempts_at
  ON public.online_signin_attempts (attempted_at);

COMMENT ON TABLE public.online_signin_attempts IS
  'Online store sign-in attempts, by keyed hash of the client. Shared rate limit across server instances. Rows older than a day are pruned.';

-- Reached only through server routes with the service role.
ALTER TABLE public.online_signin_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.online_signin_attempts FROM anon, authenticated;

-- Optionally records an attempt, then answers how many seconds remain before
-- another is allowed (0 = allowed now). Counting and recording happen under a
-- per-key lock, so two requests racing cannot both slip in under the limit.
CREATE OR REPLACE FUNCTION public.online_signin_attempt(
  p_key_hash text,
  p_window_seconds integer,
  p_max integer,
  p_record boolean
) RETURNS integer
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_count integer;
  v_oldest timestamptz;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('online_signin_attempt:' || p_key_hash, 0));

  IF p_record THEN
    INSERT INTO public.online_signin_attempts (key_hash) VALUES (p_key_hash);
    -- Keep the table small without a separate job.
    IF random() < 0.02 THEN
      DELETE FROM public.online_signin_attempts WHERE attempted_at < now() - interval '1 day';
    END IF;
  END IF;

  -- The newest p_max attempts in the window; the oldest of them decides when
  -- one falls out and another try is allowed.
  SELECT count(*), min(attempted_at) INTO v_count, v_oldest
  FROM (
    SELECT attempted_at FROM public.online_signin_attempts
    WHERE key_hash = p_key_hash AND attempted_at > now() - make_interval(secs => p_window_seconds)
    ORDER BY attempted_at DESC
    LIMIT p_max
  ) recent;

  IF v_count < p_max THEN
    RETURN 0;
  END IF;
  RETURN GREATEST(1, ceil(extract(epoch FROM (v_oldest + make_interval(secs => p_window_seconds) - now())))::integer);
END
$$;

REVOKE ALL ON FUNCTION public.online_signin_attempt(text, integer, integer, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.online_signin_attempt(text, integer, integer, boolean) TO service_role;
