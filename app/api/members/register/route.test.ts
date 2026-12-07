import { beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"
import { MEMBERSHIP_RULES, TERMS_VERSION } from "@/lib/legal"

// Which members-table lookups find an existing row, by column.
const taken = vi.hoisted(() => new Set<string>())
const limits = vi.hoisted(() => ({ waits: new Map<string, number>(), recorded: [] as string[] }))
const inserted = vi.hoisted(() => ({ count: 0 }))

vi.mock("@/lib/member-access", () => ({ AGE_COOKIE: "dlc_age_confirmed", getMemberAccess: async () => ({ ageConfirmed: true, memberId: null }) }))
vi.mock("@/lib/preview", () => ({ isPreviewMode: () => false }))
vi.mock("@/lib/signin-limit", () => ({
  signinWait: async (key: string) => limits.waits.get(key) ?? 0,
  recordSigninAttempt: async (key: string) => { limits.recorded.push(key) },
}))
vi.mock("@/lib/notify-staff", () => ({ notifyStaff: async () => ({ delivered: true }) }))
vi.mock("@/lib/sms", () => ({ sendSms: async () => {}, maskMobile: () => "•••" }))
vi.mock("@/lib/store-settings", () => ({ getFulfillmentStoreId: async () => "store-1" }))
vi.mock("@/lib/acceptance", async (original) => ({ ...(await original<typeof import("@/lib/acceptance")>()), recordAcceptance: async () => "acc-1", linkAcceptance: async () => {} }))
vi.mock("@/lib/supabase-admin", () => {
  const query = (column?: string) => {
    const rows = () => (column && taken.has(column) ? [{ id: "x" }] : [])
    const chain: Record<string, unknown> = {
      select: () => chain,
      eq: (col: string) => query(col),
      ilike: (col: string) => Promise.resolve({ data: taken.has(col) ? [{ mobile_number: "+27821234567" }] : [], error: null }),
      limit: () => Promise.resolve({ data: rows(), error: null }),
      maybeSingle: () => Promise.resolve({ data: null, error: null }),
      insert: () => { inserted.count++; return chain },
      single: () => Promise.resolve({ data: { id: "m1", full_name: "Test Person", member_id: "DLC-4567-01" }, error: null }),
      then: (resolve: (v: unknown) => unknown) => resolve({ error: null }),
    }
    return chain
  }
  return { getSupabaseAdmin: () => ({ from: () => query() }) }
})

const { POST } = await import("./route")

const body = {
  fullName: "Test Person",
  email: "test@example.com",
  mobileNumber: "082 123 4567",
  dateOfBirth: "1990-01-01",
  foreignPassport: "A1234567",
  residentialAddress: "1 Test Street, Midrand",
  digitalSignature: "data:image/png;base64," + "A".repeat(80),
  acceptedRules: MEMBERSHIP_RULES.map((rule) => rule.key),
  acceptedTerms: true,
  termsVersion: TERMS_VERSION,
}
const register = () => POST(new NextRequest("http://localhost/api/members/register", {
  method: "POST",
  headers: { "content-type": "application/json", "x-forwarded-for": "10.0.0.1" },
  body: JSON.stringify(body),
}))

describe("POST /api/members/register", () => {
  beforeEach(() => { taken.clear(); limits.waits.clear(); limits.recorded.length = 0; inserted.count = 0 })

  it("gives one answer whichever detail is already registered, naming no field", async () => {
    const answers = []
    for (const column of ["email", "mobile_number", "foreign_passport"]) {
      taken.clear(); taken.add(column)
      const response = await register()
      answers.push({ status: response.status, body: await response.json() })
    }
    for (const answer of answers) expect(answer).toEqual(answers[0])
    expect(answers[0].status).toBe(409)
    expect(answers[0].body).not.toHaveProperty("clashes")
    expect(JSON.stringify(answers[0].body)).not.toMatch(/email|phone|passport|ID number/i)
    expect(inserted.count).toBe(0)
  })

  it("counts every attempt and every 'already registered' answer in the shared store", async () => {
    taken.add("email")
    await register()
    expect(limits.recorded).toEqual(["register:10.0.0.1", "register-clash:10.0.0.1"])
  })

  it("refuses a client that has used up its 'already registered' answers, before looking anything up", async () => {
    limits.waits.set("register-clash:10.0.0.1", 600)
    const response = await register()
    expect(response.status).toBe(429)
    expect((await response.json()).error).toMatch(/in 10 hours/)
    expect(limits.recorded).toEqual([])
  })
})
