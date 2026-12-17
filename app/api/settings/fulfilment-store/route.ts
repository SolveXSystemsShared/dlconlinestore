import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"
import { readJsonBody } from "@/lib/request-body"
import { getSupabaseAdmin } from "@/lib/supabase-admin"
import { getMemberAccess } from "@/lib/member-access"
import { findOpenStaff } from "@/lib/members"
import { clearFulfillmentStoreCache, getCollectionPin, getFulfillmentStoreId, parsePin } from "@/lib/store-settings"

const input = z.object({
  storeId: z.string().min(1).max(64),
  // The collection map pin as Google Maps copies it ("-25.99, 28.12") or a
  // Maps link. Empty or missing leaves the saved pin alone.
  pin: z.string().max(500).optional(),
  pinAddress: z.string().max(300).optional(),
  // The store's name as members see it (bag, exchange page, Uber). Empty falls
  // back to CDASH's store name; missing leaves the saved name alone.
  pinName: z.string().max(80).optional(),
})

/**
 * Which store fulfils online orders — read and changed by directors.
 *
 * This was an environment variable, so moving online fulfilment between stores
 * meant a redeploy and directors could not do it themselves. It is a database
 * row now, and this is the control over it.
 *
 * The gate is the caller's CDASH role, resolved from the signed member cookie
 * through the same lookup the door uses. Only a director qualifies: the setting
 * decides which team's pending queue every online order lands in, and which
 * store's shelf the catalogue advertises.
 */
async function requireDirector() {
  const access = await getMemberAccess()
  if (!access.ageConfirmed || !access.memberId) return { ok: false as const, response: NextResponse.json({ error: "Sign in with your DLC Member ID first" }, { status: 401 }) }
  // Asked of the staff account itself, every time: a director whose account was
  // closed in CDASH loses this the moment it closes, not when their week-long
  // cookie runs out, and a director who also has a members row still counts.
  let staff: Awaited<ReturnType<typeof findOpenStaff>>
  try {
    staff = await findOpenStaff(access.memberId)
  } catch (error) {
    console.error("Director check failed", access.memberId, error)
    return { ok: false as const, response: NextResponse.json({ error: "We could not check your access just now. Please try again." }, { status: 503 }) }
  }
  if (!staff || (staff.role || "").toLowerCase() !== "director") {
    return { ok: false as const, response: NextResponse.json({ error: "Only DLC directors can change online fulfilment" }, { status: 403 }) }
  }
  return { ok: true as const, member: staff }
}

export async function GET() {
  const gate = await requireDirector()
  if (!gate.ok) return gate.response

  // Read-only against CDASH's store list, so the picker can never offer a store
  // that does not exist.
  const { data: stores, error } = await getSupabaseAdmin().from("stores").select("id, name").order("name")
  if (error) {
    console.error("Store list error", error)
    return NextResponse.json({ error: "Could not load stores" }, { status: 500 })
  }
  const fulfillmentStoreId = await getFulfillmentStoreId()
  const pin = fulfillmentStoreId ? await getCollectionPin(fulfillmentStoreId) : null
  return NextResponse.json({ fulfillmentStoreId, stores: stores || [], pin })
}

export async function PUT(request: NextRequest) {
  const gate = await requireDirector()
  if (!gate.ok) return gate.response
  const json = await readJsonBody(request)
  if (!json.ok) return json.response
  const parsed = input.safeParse(json.data)
  if (!parsed.success) return NextResponse.json({ error: "Choose a store" }, { status: 400 })

  const supabase = getSupabaseAdmin()
  const { data: store } = await supabase.from("stores").select("id, name").eq("id", parsed.data.storeId).maybeSingle()
  if (!store) return NextResponse.json({ error: "That store does not exist" }, { status: 404 })

  // Checked before anything is saved, so a mistyped pin changes nothing.
  const pinText = parsed.data.pin?.trim() || ""
  const pin = pinText ? parsePin(pinText) : null
  if (pinText && !pin) return NextResponse.json({ error: "That map pin could not be read. In Google Maps, right-click the store, click the numbers at the top to copy them, and paste them here." }, { status: 400 })

  const { error } = await supabase
    .from("online_store_settings")
    .upsert({ id: true, fulfillment_store_id: store.id, updated_by: gate.member.memberId }, { onConflict: "id" })
  if (error) {
    console.error("Fulfilment store update failed", error)
    return NextResponse.json({ error: "Could not save the fulfilment store" }, { status: 500 })
  }

  // A new pin, or only a new address or name for the pin already saved.
  const { pinAddress, pinName } = parsed.data
  const existing = pin ? null : pinAddress !== undefined || pinName !== undefined ? await getCollectionPin(store.id) : null
  const target = pin ?? existing
  // The name is stored with the pin, so a store needs its pin first.
  if (!target && pinName?.trim()) {
    clearFulfillmentStoreCache()
    return NextResponse.json({ error: "The fulfilment store was saved. Add its map pin before setting the name members see." }, { status: 400 })
  }
  if (target) {
    const row: Record<string, unknown> = { store_id: store.id, latitude: target.latitude, longitude: target.longitude, updated_by: gate.member.memberId }
    // Fields the request left out keep their saved values.
    if (pinAddress !== undefined) row.address = pinAddress.trim() || null
    if (pinName !== undefined) row.display_name = pinName.trim() || null
    const { error: pinError } = await supabase
      .from("online_collection_locations")
      .upsert(row, { onConflict: "store_id" })
    if (pinError) {
      console.error("Collection pin update failed", pinError)
      return NextResponse.json({ error: "The fulfilment store was saved, but the map pin could not be. Please try again." }, { status: 500 })
    }
  }

  // The setting is cached for half a minute; a director who just changed it
  // should see the new answer immediately, not eventually.
  clearFulfillmentStoreCache()
  return NextResponse.json({ fulfillmentStoreId: store.id, storeName: store.name, pin: await getCollectionPin(store.id) })
}
