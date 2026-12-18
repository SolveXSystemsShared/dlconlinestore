import { getSupabaseAdmin } from "./supabase-admin"
import { getFulfillmentStoreId } from "./store-settings"
import { getOnlineSpecials, resolveSpecial, type SpecialRequest } from "./online-specials"

/** An online special as the bag shows it. `request` is what the quote and the order send back. */
export type BagSpecial = {
  id: string
  specialId: string
  name: string
  value: number
  items: Array<{ name: string; quantity: number }>
  request: SpecialRequest
}

/**
 * The member's saved online specials, each checked again against the live
 * special and catalogue. One that can no longer be exchanged (the special
 * ended or changed, or a pick left the catalogue) is taken out and counted in
 * `removed`, so the bag can say so.
 */
export async function readBagSpecials(memberId: string): Promise<{ specials: BagSpecial[]; removed: number }> {
  const supabase = getSupabaseAdmin()
  const { data, error } = await supabase
    .from("online_cart_specials")
    .select("id, special_id, picks")
    .eq("member_id", memberId)
    .order("created_at")
  if (error) throw new Error(error.message)
  if (!data?.length) return { specials: [], removed: 0 }

  const [specials, storeId] = await Promise.all([getOnlineSpecials(), getFulfillmentStoreId()])
  const kept: BagSpecial[] = []
  const stale: string[] = []
  for (const row of data) {
    const request: SpecialRequest = { specialId: String(row.special_id), picks: Array.isArray(row.picks) ? row.picks : [] }
    const line = await resolveSpecial(request, specials, storeId).catch(() => null)
    if (!line || "error" in line) { stale.push(row.id); continue }
    kept.push({ id: row.id, specialId: line.specialId, name: line.name, value: line.value, items: line.components.map((c) => ({ name: c.displayName, quantity: c.quantity })), request })
  }
  if (stale.length) await supabase.from("online_cart_specials").delete().eq("member_id", memberId).in("id", stale)
  return { specials: kept, removed: stale.length }
}
