-- ---------------------------------------------------------------------------
-- The name members see for the collection store: on the bag, the exchange page
-- and as the drop-off label in Uber. CDASH's stores.name is a short staff code
-- ("DLC MID") and the store never writes CDASH tables, so the public name
-- lives with the map pin. Empty means fall back to CDASH's name.
-- ---------------------------------------------------------------------------
ALTER TABLE public.online_collection_locations
  ADD COLUMN IF NOT EXISTS display_name text NULL
    CHECK (display_name IS NULL OR length(display_name) BETWEEN 1 AND 80);
