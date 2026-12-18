import { describe, it, expect, vi, beforeEach } from "vitest"

const orderLines = vi.hoisted(() => ({ resolveOrderLines: vi.fn() }))
vi.mock("./order-lines", () => orderLines)
vi.mock("./supabase-admin", () => ({ getSupabaseAdmin: () => { throw new Error("no database in this test") } }))
vi.mock("./store-settings", () => ({ getFulfillmentStoreId: async () => "store-1" }))

import { fillsPart, resolveSpecial, specialStockLines, type OnlineSpecial } from "./online-specials"

const SPECIAL = "11111111-2222-4333-8444-555555555555"
const FIXED = "bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee"
const ANY = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"
const P1 = "cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee"
const P2 = "dddddddd-bbbb-4ccc-8ddd-eeeeeeeeeeee"

const special: OnlineSpecial = {
  id: SPECIAL, name: "Online Combo", description: null, kind: "bundle", pricingMode: "fixed", credits: 150, percentOff: null,
  parts: [
    { id: FIXED, productType: "Buds/Flower", grade: "Indoor", strainName: "Blue Dream", quantity: 1, percentOff: null },
    { id: ANY, productType: "Pre-rolls", grade: "Greenhouse", strainName: null, quantity: 2, percentOff: null },
  ],
}

const line = (productId: string, strainName: string, quantity: number, grade = "Greenhouse", productType = "Pre-rolls") =>
  ({ productId, productType, strainName, grade, displayName: `${strainName} preroll`, quantity, unitPrice: 50, lineTotal: 50 * quantity })

beforeEach(() => orderLines.resolveOrderLines.mockReset())

describe("resolveSpecial", () => {
  it("turns the member's picks into CDASH's selections, priced at the special's credits", async () => {
    orderLines.resolveOrderLines.mockResolvedValue({ lines: [line(P1, "Runtz", 1), line(P2, "Swazi", 1)] })
    const result = await resolveSpecial({ specialId: SPECIAL, picks: [{ itemId: ANY, productId: P1, quantity: 1 }, { itemId: ANY, productId: P2, quantity: 1 }] }, [special], "store-1")
    if ("error" in result) throw new Error(result.error)
    expect(result.value).toBe(150)
    expect(result.cdash).toEqual({
      specialId: SPECIAL, quantity: 1,
      selections: [{ itemId: ANY, allocations: [{ strainName: "Runtz", grade: "Greenhouse", quantity: 1 }, { strainName: "Swazi", grade: "Greenhouse", quantity: 1 }] }],
    })
    // The named strain is packed too, so it is checked for stock with the picks.
    expect(specialStockLines([result]).map((l) => `${l.quantity} ${l.strainName}`)).toEqual(["1 Blue Dream", "1 Runtz", "1 Swazi"])
  })

  it("refuses a special that is no longer on the online list", async () => {
    const result = await resolveSpecial({ specialId: "99999999-2222-4333-8444-555555555555", picks: [] }, [special], null)
    expect(result).toMatchObject({ status: 409 })
  })

  it("needs exactly as many picks as the part holds", async () => {
    expect(await resolveSpecial({ specialId: SPECIAL, picks: [{ itemId: ANY, productId: P1, quantity: 1 }] }, [special], null)).toMatchObject({ status: 400, error: expect.stringMatching(/Choose 2/) })
    expect(await resolveSpecial({ specialId: SPECIAL, picks: [{ itemId: ANY, productId: P1, quantity: 3 }] }, [special], null)).toMatchObject({ status: 400 })
    expect(orderLines.resolveOrderLines).not.toHaveBeenCalled()
  })

  it("refuses a pick for a part the special doesn't have, or for the named part", async () => {
    const stray = "eeeeeeee-bbbb-4ccc-8ddd-eeeeeeeeeeee"
    expect(await resolveSpecial({ specialId: SPECIAL, picks: [{ itemId: stray, productId: P1, quantity: 2 }] }, [special], null)).toMatchObject({ status: 409 })
  })

  it("refuses a product from another grade or type", async () => {
    orderLines.resolveOrderLines.mockResolvedValue({ lines: [line(P1, "Runtz", 2, "Indoor")] })
    expect(await resolveSpecial({ specialId: SPECIAL, picks: [{ itemId: ANY, productId: P1, quantity: 2 }] }, [special], null)).toMatchObject({ status: 400 })
    orderLines.resolveOrderLines.mockResolvedValue({ lines: [line(P1, "Runtz", 2, "Greenhouse", "Vapes")] })
    expect(await resolveSpecial({ specialId: SPECIAL, picks: [{ itemId: ANY, productId: P1, quantity: 2 }] }, [special], null)).toMatchObject({ status: 400 })
  })

  it("previews a percentage special from the catalogue prices of the picks", async () => {
    const percent: OnlineSpecial = { ...special, pricingMode: "percent_bundle", credits: null, percentOff: 20, parts: [special.parts[1]] }
    orderLines.resolveOrderLines.mockResolvedValue({ lines: [line(P1, "Runtz", 2)] })
    const result = await resolveSpecial({ specialId: SPECIAL, picks: [{ itemId: ANY, productId: P1, quantity: 2 }] }, [percent], null)
    expect(result).toMatchObject({ value: 80 })
  })
})

describe("fillsPart", () => {
  it("matches type and grade without minding case, and counts a dabstick as a moonstick", () => {
    expect(fillsPart({ productType: "pre-rolls", grade: "greenhouse " }, { productType: "Pre-rolls", grade: "Greenhouse" })).toBe(true)
    expect(fillsPart({ productType: "Pre-rolls", grade: "Indoor" }, { productType: "Pre-rolls", grade: "Greenhouse" })).toBe(false)
    expect(fillsPart({ productType: "Pre-rolls", grade: "Indoor" }, { productType: "Pre-rolls", grade: null })).toBe(true)
    expect(fillsPart({ productType: "Dabsticks", grade: null }, { productType: "Moonsticks", grade: null })).toBe(true)
  })
})
