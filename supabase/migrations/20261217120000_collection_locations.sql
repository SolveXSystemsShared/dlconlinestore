-- ---------------------------------------------------------------------------
-- Map pin for each store members collect online exchanges from.
--
-- "Order your Uber now" has to land the member at the right DLC. Uber ignores a
-- drop-off sent as an address alone; it needs coordinates. CDASH's `stores`
-- holds only a name, an address line and a phone, and the store never writes
-- CDASH tables, so the pin lives here, one row per store, set by a director on
-- /settings/fulfilment. Moving fulfilment to another store picks up that
-- store's own pin, or none until a director sets it.
-- ---------------------------------------------------------------------------
DO $pin$
DECLARE v_type text;
BEGIN
  -- stores.id is text in CDASH; copy whatever type it really is.
  SELECT format_type(a.atttypid, a.atttypmod) INTO v_type
  FROM pg_attribute a
  JOIN pg_class c ON c.oid = a.attrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'stores'
    AND a.attname = 'id' AND a.attnum > 0 AND NOT a.attisdropped;

  IF v_type IS NULL THEN
    RAISE EXCEPTION 'CDASH table public.stores is missing — apply this migration to the CDASH Supabase project';
  END IF;

  EXECUTE format($sql$
    CREATE TABLE IF NOT EXISTS public.online_collection_locations (
      store_id %s PRIMARY KEY REFERENCES public.stores(id) ON DELETE CASCADE,
      latitude double precision NOT NULL CHECK (latitude BETWEEN -90 AND 90),
      longitude double precision NOT NULL CHECK (longitude BETWEEN -180 AND 180),
      address text NULL CHECK (address IS NULL OR length(address) <= 300),
      updated_at timestamptz NOT NULL DEFAULT now(),
      updated_by text NULL
    )$sql$, v_type);
END
$pin$;

DROP TRIGGER IF EXISTS trg_online_collection_locations_updated_at ON public.online_collection_locations;
CREATE TRIGGER trg_online_collection_locations_updated_at
  BEFORE UPDATE ON public.online_collection_locations
  FOR EACH ROW EXECUTE FUNCTION public.online_store_touch_updated_at();

-- Server-only, like every online_* table: the service role reads and writes it,
-- nobody else.
ALTER TABLE public.online_collection_locations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.online_collection_locations FROM anon, authenticated;
