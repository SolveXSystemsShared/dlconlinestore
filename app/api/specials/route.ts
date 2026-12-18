import { NextResponse } from "next/server"
import { requireActiveMember } from "@/lib/member-session"
import { getSpecials } from "@/lib/specials"
import { fillsPart, getOnlineSpecials } from "@/lib/online-specials"
import { getCatalogCached } from "@/lib/catalog"

/**
 * The lounge's in-store specials (shown only) and the online specials (which
 * go in the bag). For each "any strain" part of an online special, the
 * products in stock the member can choose from.
 */
export async function GET() {
  const gate = await requireActiveMember()
  if (!gate.ok) return gate.response
  try {
    const [specials, online, catalog] = await Promise.all([getSpecials(), getOnlineSpecials(), getCatalogCached()])
    return NextResponse.json({
      specials,
      online: online.map((special) => ({
        ...special,
        parts: special.parts.map((part) => ({
          ...part,
          options: part.strainName ? [] : catalog
            .filter((product) => product.availableQuantity > 0 && fillsPart(product, part))
            .map((product) => ({ productId: product.id, name: product.name, imageUrl: product.imageUrl, available: product.availableQuantity })),
        })),
      })),
    })
  } catch (error) {
    console.error("Specials error", error)
    return NextResponse.json({ error: "Could not load the specials" }, { status: 500 })
  }
}
