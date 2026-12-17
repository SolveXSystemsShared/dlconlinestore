import { beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"

// What the route wrote, and the pin already saved for the store.
const db = vi.hoisted(() => ({ pinRows: [] as Record<string, unknown>[], saved: null as null | { latitude: number; longitude: number; address: string | null; name: string | null } }))

vi.mock("@/lib/member-access", () => ({ getMemberAccess: async () => ({ ageConfirmed: true, memberId: "DLC-0001-01" }) }))
vi.mock("@/lib/members", () => ({ findOpenStaff: async () => ({ memberId: "DLC-0001-01", role: "director" }) }))
vi.mock("@/lib/store-settings", async (original) => ({
  ...(await original<typeof import("@/lib/store-settings")>()),
  clearFulfillmentStoreCache: () => {},
  getFulfillmentStoreId: async () => "store-1",
  getCollectionPin: async () => db.saved,
}))
vi.mock("@/lib/supabase-admin", () => ({
  getSupabaseAdmin: () => ({
    from: (table: string) => {
      const chain: Record<string, unknown> = {
        select: () => chain,
        eq: () => chain,
        maybeSingle: () => Promise.resolve({ data: { id: "store-1", name: "DLC MID" }, error: null }),
        upsert: (row: Record<string, unknown>) => {
          if (table === "online_collection_locations") db.pinRows.push(row)
          return Promise.resolve({ error: null })
        },
      }
      return chain
    },
  }),
}))

const { PUT } = await import("./route")

const put = (body: Record<string, unknown>) =>
  PUT(new NextRequest("http://localhost/api/settings/fulfilment-store", { method: "PUT", body: JSON.stringify({ storeId: "store-1", ...body }), headers: { "content-type": "application/json" } }))

describe("PUT /api/settings/fulfilment-store, name members see", () => {
  beforeEach(() => {
    db.pinRows = []
    db.saved = { latitude: -25.98, longitude: 28.12, address: "1 Scale End", name: null }
  })

  it("saves the name with the pin already on file, leaving the address alone", async () => {
    const response = await put({ pinName: "  Down Low Cannabis " })
    expect(response.status).toBe(200)
    expect(db.pinRows).toEqual([expect.objectContaining({ latitude: -25.98, longitude: 28.12, display_name: "Down Low Cannabis" })])
    expect(db.pinRows[0]).not.toHaveProperty("address")
  })

  it("clears the name when it is emptied, so CDASH's name is used again", async () => {
    await put({ pinName: "" })
    expect(db.pinRows[0]).toMatchObject({ display_name: null })
  })

  it("keeps the saved name when a request does not send one", async () => {
    await put({ pin: "-25.9885, 28.1284" })
    expect(db.pinRows[0]).toMatchObject({ latitude: -25.9885, longitude: 28.1284 })
    expect(db.pinRows[0]).not.toHaveProperty("display_name")
  })

  it("asks for the map pin first when the store has none", async () => {
    db.saved = null
    const response = await put({ pinName: "Down Low Cannabis" })
    expect(response.status).toBe(400)
    expect((await response.json()).error).toMatch(/map pin/)
    expect(db.pinRows).toEqual([])
  })
})
