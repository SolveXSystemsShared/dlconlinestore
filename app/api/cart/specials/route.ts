import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"
import { readJsonBody } from "@/lib/request-body"
import { getSupabaseAdmin } from "@/lib/supabase-admin"
import { requireActiveMember } from "@/lib/member-session"
import { getFulfillmentStoreId } from "@/lib/store-settings"
import { MAX_BAG_SPECIALS, resolveSpecials, specialRequestSchema, specialStockLines } from "@/lib/online-specials"
import { findShortages, shortageMessage } from "@/lib/stock-check"
import { readBagSpecials } from "@/lib/bag-specials"

/**
 * Online specials in the bag. POST adds one, with the member's picks; DELETE
 * takes one out by its bag id. Each is checked now against the live special,
 * catalogue and stock, and again by the quote, the order and CDASH.
 */
export async function POST(request: NextRequest) {
  const gate = await requireActiveMember({ fresh: true })
  if (!gate.ok) return gate.response
  try {
    const json = await readJsonBody(request)
    if (!json.ok) return json.response
    const parsed = specialRequestSchema.safeParse(json.data)
    if (!parsed.success) return NextResponse.json({ error: "Please choose what goes into the special" }, { status: 400 })
    const supabase = getSupabaseAdmin()

    const { count, error: countError } = await supabase.from("online_cart_specials").select("id", { count: "exact", head: true }).eq("member_id", gate.memberId)
    if (countError) throw countError
    if ((count ?? 0) >= MAX_BAG_SPECIALS) return NextResponse.json({ error: `A bag can hold up to ${MAX_BAG_SPECIALS} online specials.` }, { status: 409 })

    const storeId = await getFulfillmentStoreId()
    const resolved = await resolveSpecials([parsed.data], storeId)
    if ("error" in resolved) return NextResponse.json({ error: resolved.error }, { status: resolved.status })
    const shortages = await findShortages(specialStockLines(resolved.lines), storeId)
    if (shortages.length) return NextResponse.json({ error: shortageMessage(shortages).replace("Some of your bag", "Some of this special"), shortages }, { status: 409 })

    const { error } = await supabase.from("online_cart_specials").insert({
      member_id: gate.memberId,
      special_id: parsed.data.specialId.toLowerCase(),
      picks: parsed.data.picks.map((pick) => ({ itemId: pick.itemId.toLowerCase(), productId: pick.productId.toLowerCase(), quantity: pick.quantity })),
    })
    if (error) throw error
    return NextResponse.json(await readBagSpecials(gate.memberId))
  } catch (error) {
    console.error("Bag special add error", error)
    return NextResponse.json({ error: "Could not add the special to your bag" }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest) {
  const gate = await requireActiveMember({ fresh: true })
  if (!gate.ok) return gate.response
  const id = z.guid().safeParse(new URL(request.url).searchParams.get("id"))
  if (!id.success) return NextResponse.json({ error: "Choose a special to remove" }, { status: 400 })
  const { error } = await getSupabaseAdmin().from("online_cart_specials").delete().eq("member_id", gate.memberId).eq("id", id.data.toLowerCase())
  if (error) {
    console.error("Bag special remove error", error)
    return NextResponse.json({ error: "Could not remove the special" }, { status: 500 })
  }
  return NextResponse.json(await readBagSpecials(gate.memberId))
}
