import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"
import { readJsonBody } from "@/lib/request-body"
import { requireActiveMember } from "@/lib/member-session"
import { getFulfillmentStoreId } from "@/lib/store-settings"
import { CdashError, fetchQuote } from "@/lib/cdash"
import { resolveOrderLines } from "@/lib/order-lines"
import { findShortages, shortageMessage } from "@/lib/stock-check"
import { resolveSpecials, specialRequestSchema, specialStockLines } from "@/lib/online-specials"

const input = z.object({
  dlcCreditsRequested: z.number().min(0).max(100000).optional().default(0),
  items: z.array(z.object({ productId: z.guid(), quantity: z.number().int().positive().max(100) })).max(50).default([]),
  specials: z.array(specialRequestSchema).max(10).default([]),
}).refine((bag) => bag.items.length + bag.specials.length > 0)

/**
 * What the basket costs, for the checkout screen.
 *
 * This replaces the total the browser used to add up for itself. Neither a
 * client-side sum nor the catalogue subtotal is real under §7: the membership
 * discount, the card-XOR-cash split and the 20% DLC Credit cap all land
 * server-side, and only CDASH knows a member's tier.
 *
 * The member comes from the signed access cookie, never from the request body —
 * otherwise anyone could price a basket against someone else's tier and read
 * their credit balance off the response.
 */
export async function POST(request: NextRequest) {
  try {
    const gate = await requireActiveMember({ fresh: true })
    if (!gate.ok) return gate.response
    const access = gate
    const json = await readJsonBody(request)
    if (!json.ok) return json.response
    const parsed = input.safeParse(json.data)
    if (!parsed.success) return NextResponse.json({ error: "Please provide a valid bag" }, { status: 400 })

    const storeId = await getFulfillmentStoreId()
    const resolved = parsed.data.items.length ? await resolveOrderLines(parsed.data.items, storeId) : { lines: [] }
    if ("error" in resolved) return NextResponse.json({ error: resolved.error }, { status: resolved.status })
    const specials = await resolveSpecials(parsed.data.specials, storeId)
    if ("error" in specials) return NextResponse.json({ error: specials.error }, { status: specials.status })

    // Say so on the bag, before the member gets as far as the card.
    const shortages = await findShortages([...resolved.lines, ...specialStockLines(specials.lines)], storeId)
    if (shortages.length) return NextResponse.json({ error: shortageMessage(shortages), shortages }, { status: 409 })

    const quote = await fetchQuote({
      memberId: access.memberId,
      dlcCreditsRequested: parsed.data.dlcCreditsRequested,
      lines: [
        ...resolved.lines.map((line) => ({ type: line.productType, grade: line.grade, quantity: line.quantity, value: line.lineTotal })),
        // Already a promotional price, so no member discount stacks on it (as CDASH settles it).
        ...specials.lines.map((line) => ({ type: "Special", grade: null, quantity: 1, value: line.value, promotional: true })),
      ],
    })

    // Passed through as CDASH returned it, including authoritative:false. The
    // screen shows both channels because §7 rule 2 gives one discount, matching
    // how the member pays, and online that is only known at the door.
    return NextResponse.json({ quote })
  } catch (error) {
    if (error instanceof CdashError) {
      console.error("CDASH quote failed", error.status, error.message)
      return NextResponse.json({ error: "We could not work out the credits for your bag just now. Please try again." }, { status: error.status >= 500 ? 502 : error.status })
    }
    console.error("Quote error", error)
    return NextResponse.json({ error: "We could not work out the credits for your bag just now. Please try again." }, { status: 500 })
  }
}
