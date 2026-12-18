-- =============================================================================
-- Online specials in the bag
-- =============================================================================
-- CDASH now keeps a separate list of online specials (specials.channel =
-- 'online'). A member can add one to their bag from the Online specials page,
-- choosing what fills each "any strain" part. One row is one special: adding
-- the same special again, with other picks, is another row.
--
-- `picks` is [{ itemId, productId, quantity }]: the CDASH special_items row,
-- the online_products row chosen for it, and how many. It is only a saved
-- choice. Every read checks it again against the live special and catalogue,
-- and CDASH checks and prices it again when the exchange is placed.
-- =============================================================================
CREATE TABLE IF NOT EXISTS public.online_cart_specials (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id   text NOT NULL,
  special_id  uuid NOT NULL,
  picks       jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(picks) = 'array'),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_online_cart_specials_member ON public.online_cart_specials (member_id, created_at);

-- Server only, like online_cart_items.
ALTER TABLE public.online_cart_specials ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.online_cart_specials FROM anon, authenticated;
