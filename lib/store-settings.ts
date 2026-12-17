import { getSupabaseAdmin } from "./supabase-admin"
import type { CollectionPoint } from "./types"

/**
 * Which CDASH store fulfils online orders.
 *
 * This used to be DEFAULT_STORE_ID, an environment variable, which meant moving
 * online fulfilment between stores was a redeploy and directors could not do it
 * at all. It lives in `online_store_settings` now — one row, changed from the
 * dashboard — and the environment variable survives only as the fallback for an
 * environment that has not run the migration yet.
 *
 * It governs more than the order stamp: the catalogue, the stock the store is
 * willing to sell and the store new members are registered against all follow
 * the same answer, because a shopper must never be shown stock that the
 * fulfilling store cannot pick.
 */

const SETTINGS_TTL_MS = 30_000

let cached: { storeId: string | null; readAt: number } | null = null

/**
 * The fulfilment store id, or null if nobody has chosen one.
 *
 * Cached for half a minute. The setting changes about once a year; reading it
 * on every catalogue request would add a round trip to every page for nothing.
 * A director's change is live within the TTL.
 */
export async function getFulfillmentStoreId(): Promise<string | null> {
  if (cached && Date.now() - cached.readAt < SETTINGS_TTL_MS) return cached.storeId

  let storeId: string | null = null
  try {
    const { data, error } = await getSupabaseAdmin()
      .from("online_store_settings")
      .select("fulfillment_store_id")
      .eq("id", true)
      .maybeSingle()
    if (error) throw error
    storeId = (data?.fulfillment_store_id as string | null) ?? null
  } catch (error) {
    // An unreadable settings row must not take the storefront down: fall back to
    // the environment and say so, rather than serving an unscoped catalogue.
    console.error("Fulfilment store setting could not be read; falling back to DEFAULT_STORE_ID", error)
    storeId = null
  }

  const resolved = storeId || process.env.DEFAULT_STORE_ID?.trim() || null
  cached = { storeId: resolved, readAt: Date.now() }
  return resolved
}

/** Drops the cache so a change made through the settings API is visible at once. */
export function clearFulfillmentStoreCache() {
  cached = null
  collectionCache = null
}

/**
 * The fulfilment store, insisting there is one.
 *
 * Order creation cannot guess: an order stamped with the wrong store is picked
 * by staff who were not expecting it, and one stamped with no store appears in
 * nobody's pending queue at all.
 */
export async function requireFulfillmentStoreId(): Promise<string> {
  const storeId = await getFulfillmentStoreId()
  if (!storeId) throw new Error("No fulfilment store is configured for online orders")
  return storeId
}

let collectionCache: { storeId: string; point: CollectionPoint | null; readAt: number } | null = null

/**
 * Where members collect online exchange requests: the fulfilment store, as
 * CDASH's `stores` row describes it.
 *
 * Online requests are collection only. Members arrange their own Uber to the
 * store, so checkout and the confirmation page need the address to send them
 * to — read from CDASH rather than typed into the store, so a director moving
 * fulfilment moves the address with it.
 */
export async function getCollectionPoint(): Promise<CollectionPoint | null> {
  const storeId = await getFulfillmentStoreId()
  if (!storeId) return null
  // Same half-minute life as the setting: the bag and every exchange request
  // ask for it, and a store's address changes even less often.
  if (collectionCache?.storeId === storeId && Date.now() - collectionCache.readAt < SETTINGS_TTL_MS) return collectionCache.point
  const supabase = getSupabaseAdmin()
  const [{ data, error }, pin] = await Promise.all([
    supabase.from("stores").select("name, address, phone").eq("id", storeId).maybeSingle(),
    getCollectionPin(storeId),
  ])
  if (error) {
    // Not cached, so the next request tries again.
    console.error("Collection point could not be read", error)
    return null
  }
  const point: CollectionPoint | null = data
    ? {
        // The public name set with the pin wins over CDASH's staff code.
        name: pin?.name || (data.name as string),
        // A director's address for the pin wins over CDASH's short address line.
        address: pin?.address || (data.address as string | null)?.trim() || null,
        phone: (data.phone as string | null)?.trim() || null,
        latitude: pin?.latitude ?? null,
        longitude: pin?.longitude ?? null,
      }
    : null
  collectionCache = { storeId, point, readAt: Date.now() }
  return point
}

export type CollectionPin = { latitude: number; longitude: number; address: string | null; name: string | null }

/**
 * The map pin a director set for a store, or null. Uber needs coordinates to
 * set a drop-off; an address alone opens it with an empty destination. A
 * missing table or row is not an error worth failing a page over.
 */
export async function getCollectionPin(storeId: string): Promise<CollectionPin | null> {
  const { data, error } = await getSupabaseAdmin()
    .from("online_collection_locations")
    .select("latitude, longitude, address, display_name")
    .eq("store_id", storeId)
    .maybeSingle()
  if (error) {
    console.error("Collection pin could not be read", error.message)
    return null
  }
  if (!data) return null
  const latitude = Number(data.latitude)
  const longitude = Number(data.longitude)
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null
  return {
    latitude,
    longitude,
    address: (data.address as string | null)?.trim() || null,
    name: (data.display_name as string | null)?.trim() || null,
  }
}

/**
 * Reads "lat, lng" as Google Maps copies it (right-click the pin, click the
 * numbers), or a Google Maps link with @lat,lng or ?q=lat,lng in it.
 */
export function parsePin(text: string): { latitude: number; longitude: number } | null {
  const match = text.match(/(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)/)
  if (!match) return null
  const latitude = Number(match[1])
  const longitude = Number(match[2])
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null
  return { latitude, longitude }
}

/** One line for the exchange record, so staff see at a glance how it leaves the store. */
export function collectionRecord(point: CollectionPoint | null) {
  const where = point ? [point.name, point.address].filter(Boolean).join(", ") : "the fulfilment store"
  return `Collection at ${where}. Member arranges their own Uber`
}
