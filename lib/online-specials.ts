import { z } from "zod"
import { getSupabaseAdmin } from "./supabase-admin"
import { getFulfillmentStoreId } from "./store-settings"
import { resolveOrderLines } from "./order-lines"
import type { StockLine } from "./stock-check"

/**
 * Online specials: CDASH's Online Specials list (specials.channel = 'online').
 *
 * Unlike the in-store specials (lib/specials.ts), these go in the bag. A part
 * of a special that names a strain is fixed; a part left as "any strain" is
 * filled by the member, from products of that part's type and grade.
 *
 * The store only checks and previews. CDASH takes the special's id and the
 * member's picks, finds the special in its own online list, and prices it
 * itself; settlement treats it as promotional, so no member discount stacks
 * on it. The figure here is what the bag shows until CDASH's quote arrives.
 */

const ANY_STRAIN = "__ANY__"
/** The product_type of the line that names a special on a request. It is a heading, not stock: what it holds follows as lines of its own. */
export const SPECIAL_LINE_TYPE = "Online special"
/** CDASH refuses more than ten special lines on one order. */
export const MAX_BAG_SPECIALS = 10

export type OnlineSpecialPart = {
  /** The CDASH special_items row. */
  id: string
  productType: string
  grade: string | null
  /** A named strain, or null when the member chooses. */
  strainName: string | null
  quantity: number
  percentOff: number | null
}

export type OnlineSpecial = {
  id: string
  name: string
  description: string | null
  kind: "bundle" | "single"
  pricingMode: "fixed" | "percent_bundle" | "percent_item"
  /** Fixed credits for the whole special, or null when it is a percentage off. */
  credits: number | null
  percentOff: number | null
  parts: OnlineSpecialPart[]
}

type PartRow = { id: string; product_type?: string | null; grade?: string | null; strain_name?: string | null; quantity?: number | string | null; discount_percent?: number | string | null }

let cache: { at: number; storeId: string; value: OnlineSpecial[] } | null = null
const CACHE_MS = 30_000

export async function getOnlineSpecials(): Promise<OnlineSpecial[]> {
  const configured = await getFulfillmentStoreId()
  // Goes into a PostgREST filter string, so only a plain id is accepted.
  const storeId = configured && /^[\w-]+$/.test(configured) ? configured : null
  if (cache && cache.storeId === (storeId || "") && Date.now() - cache.at < CACHE_MS) return cache.value

  let query = getSupabaseAdmin()
    .from("specials")
    .select("id, name, description, special_type, price, pricing_mode, discount_percent, store_id, updated_at, special_items(id, product_type, grade, strain_name, quantity, discount_percent)")
    .eq("is_active", true)
    .eq("channel", "online")
    .order("updated_at", { ascending: false })
  query = storeId ? query.or(`store_id.is.null,store_id.eq.${storeId}`) : query.is("store_id", null)
  const { data, error } = await query
  if (error) throw new Error(error.message)

  const value: OnlineSpecial[] = (data || []).flatMap((row) => {
    const parts: OnlineSpecialPart[] = ((row.special_items || []) as PartRow[]).map((item) => ({
      id: String(item.id),
      productType: String(item.product_type || ""),
      grade: item.grade?.trim() || null,
      strainName: item.strain_name && item.strain_name !== ANY_STRAIN ? String(item.strain_name) : null,
      // A special set up with part of a unit can't be split online.
      quantity: Number(item.quantity) || 0,
      percentOff: item.discount_percent == null ? null : Number(item.discount_percent),
    }))
    if (!parts.length || parts.some((part) => !Number.isInteger(part.quantity) || part.quantity < 1)) return []
    const pricingMode = row.pricing_mode === "percent_bundle" || row.pricing_mode === "percent_item" ? row.pricing_mode : "fixed"
    return [{
      id: String(row.id),
      name: String(row.name),
      description: row.description?.trim() || null,
      kind: row.special_type === "bundle" ? "bundle" : "single",
      pricingMode,
      credits: pricingMode === "fixed" ? Number(row.price) || 0 : null,
      percentOff: pricingMode === "percent_bundle" ? Number(row.discount_percent) || 0 : pricingMode === "percent_item" ? (parts.find((p) => p.percentOff != null)?.percentOff ?? null) : null,
      parts,
    }]
  })
  cache = { at: Date.now(), storeId: storeId || "", value }
  return value
}

const fold = (value: string | null | undefined) => (value ?? "").trim().toLowerCase()

/** Whether a catalogue product can fill a part: same type (a dabstick is a moonstick) and, if the part has one, the same grade. */
export function fillsPart(product: { productType: string; grade: string | null }, part: Pick<OnlineSpecialPart, "productType" | "grade">) {
  const type = fold(product.productType) === "dabsticks" ? "moonsticks" : fold(product.productType)
  return type === fold(part.productType) && (!part.grade || fold(product.grade) === fold(part.grade))
}

/** What the member asked for: a special and, for each "any strain" part, the products chosen. */
export type SpecialRequest = { specialId: string; picks: Array<{ itemId: string; productId: string; quantity: number }> }

export type SpecialComponent = { productType: string; strainName: string; grade: string | null; quantity: number; displayName: string }

export type SpecialOrderLine = {
  specialId: string
  name: string
  /** The bag's preview, in credits. CDASH prices the real one. */
  value: number
  components: SpecialComponent[]
  /** Exactly what CDASH's order takes (its backend/lib/store-order.ts). */
  cdash: { specialId: string; quantity: 1; selections: Array<{ itemId: string; allocations: Array<{ strainName: string; grade: string | null; quantity: number }> }> }
}

type Refusal = { error: string; status: number }

const round2 = (n: number) => Math.round(n * 100) / 100

/** The catalogue price of a named strain, for a percentage special's preview. */
async function namedUnitPrice(part: OnlineSpecialPart, storeId: string | null): Promise<number> {
  let query = getSupabaseAdmin()
    .from("inventory_items")
    .select("online_price, exchange_price")
    .eq("product_type", part.productType)
    .ilike("strain_name", (part.strainName || "").trim().replace(/[\\%_]/g, (c) => "\\" + c))
    .eq("is_archived", false)
    .gt("quantity", 0)
    .limit(1)
  if (part.grade) query = query.eq("grade", part.grade)
  if (storeId) query = query.or(`store_id.eq.${storeId},store_id.is.null`)
  const { data, error } = await query
  if (error) throw error
  return Number(data?.[0]?.online_price ?? data?.[0]?.exchange_price ?? 0)
}

/**
 * Checks one special in the bag and turns it into its order line: the special
 * is still on the online list, every "any strain" part is filled exactly, and
 * every pick is a published product of the part's type and grade.
 */
export async function resolveSpecial(request: SpecialRequest, specials: OnlineSpecial[], storeId: string | null): Promise<SpecialOrderLine | Refusal> {
  const special = specials.find((s) => s.id === request.specialId.toLowerCase())
  if (!special) return { error: "One of the online specials in your bag has ended. Please remove it and try again.", status: 409 }

  const components: SpecialComponent[] = []
  const selections: SpecialOrderLine["cdash"]["selections"] = []
  let catalogueValue = 0

  const known = new Set(special.parts.map((part) => part.id))
  if (request.picks.some((pick) => !known.has(pick.itemId.toLowerCase()))) {
    return { error: `Choose again for "${special.name}": it has changed since you added it.`, status: 409 }
  }

  for (const part of special.parts) {
    if (part.strainName) {
      const price = special.pricingMode === "fixed" ? 0 : await namedUnitPrice(part, storeId)
      catalogueValue += price * part.quantity * (special.pricingMode === "percent_item" ? 1 - (part.percentOff ?? 0) / 100 : 1)
      components.push({ productType: part.productType, strainName: part.strainName, grade: part.grade, quantity: part.quantity, displayName: part.strainName })
      continue
    }
    const picks = request.picks.filter((pick) => pick.itemId.toLowerCase() === part.id)
    const total = picks.reduce((sum, pick) => sum + pick.quantity, 0)
    if (total !== part.quantity) {
      return { error: `Choose ${part.quantity} for "${special.name}" (${part.grade ? `${part.grade} ` : ""}${part.productType}).`, status: 400 }
    }
    const resolved = await resolveOrderLines(picks.map((pick) => ({ productId: pick.productId, quantity: pick.quantity })), storeId)
    if ("error" in resolved) return resolved
    for (const line of resolved.lines) {
      if (!fillsPart({ productType: line.productType, grade: line.grade }, part)) {
        return { error: `"${line.displayName}" can't go into "${special.name}".`, status: 400 }
      }
      catalogueValue += line.lineTotal * (special.pricingMode === "percent_item" ? 1 - (part.percentOff ?? 0) / 100 : 1)
      components.push({ productType: line.productType, strainName: line.strainName, grade: line.grade, quantity: line.quantity, displayName: line.displayName })
    }
    selections.push({ itemId: part.id, allocations: resolved.lines.map((line) => ({ strainName: line.strainName, grade: line.grade, quantity: line.quantity })) })
  }

  const value = special.pricingMode === "fixed"
    ? special.credits ?? 0
    : special.pricingMode === "percent_bundle" ? catalogueValue * (1 - (special.percentOff ?? 0) / 100) : catalogueValue
  return { specialId: special.id, name: special.name, value: round2(value), components, cdash: { specialId: special.id, quantity: 1, selections } }
}

/** Every special in a bag, or the first reason one can't be exchanged. */
export async function resolveSpecials(requests: SpecialRequest[], storeId: string | null): Promise<{ lines: SpecialOrderLine[] } | Refusal> {
  if (!requests.length) return { lines: [] }
  if (requests.length > MAX_BAG_SPECIALS) return { error: `A bag can hold up to ${MAX_BAG_SPECIALS} online specials.`, status: 400 }
  const specials = await getOnlineSpecials()
  const lines: SpecialOrderLine[] = []
  for (const request of requests) {
    const line = await resolveSpecial(request, specials, storeId)
    if ("error" in line) return line
    lines.push(line)
  }
  return { lines }
}

/** The stock a set of specials draws on, for lib/stock-check.ts. */
export const specialStockLines = (lines: SpecialOrderLine[]): StockLine[] =>
  lines.flatMap((line) => line.components.map((c) => ({ productType: c.productType, strainName: c.strainName, grade: c.grade, quantity: c.quantity, displayName: c.displayName })))

/** The input schema shared by the quote, the order and the bag. */
export const specialRequestSchema = z.object({
  specialId: z.guid(),
  picks: z.array(z.object({ itemId: z.guid(), productId: z.guid(), quantity: z.number().int().positive().max(100) })).max(20).default([]),
})
