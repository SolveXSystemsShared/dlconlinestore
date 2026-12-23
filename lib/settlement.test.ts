import { beforeEach, describe, expect, it, vi } from "vitest"

/** A small in-memory stand-in for the tables settlement touches. */
type Row = Record<string, unknown>
const db = vi.hoisted(() => ({ tables: {} as Record<string, Record<string, unknown>[]> }))

vi.mock("./supabase-admin", () => ({
  getSupabaseAdmin: () => ({
    from(table: string) {
      const rows = (db.tables[table] ??= [])
      const tests: Array<(row: Row) => boolean> = []
      let patch: Row | null = null
      let max = Infinity
      const run = () => {
        const hit = rows.filter((row) => tests.every((test) => test(row))).slice(0, max)
        if (patch) hit.forEach((row) => Object.assign(row, { updated_at: new Date().toISOString() }, patch))
        return hit.map((row) => ({ ...row }))
      }
      const query: Record<string, unknown> = {
        select: () => query, order: () => query, ilike: () => query, or: () => query,
        limit: (n: number) => { max = n; return query },
        eq: (k: string, v: unknown) => { tests.push((row) => row[k] === v); return query },
        in: (k: string, v: unknown[]) => { tests.push((row) => v.includes(row[k])); return query },
        lt: (k: string, v: string) => { tests.push((row) => row[k] != null && String(row[k]) < v); return query },
        gt: (k: string, v: string | number) => { tests.push((row) => row[k] != null && (row[k] as string | number) > v); return query },
        update: (v: Row) => { patch = v; return query },
        insert: (v: Row) => { rows.push({ status: "initialized", ...v }); return query },
        maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
        then: (done: (value: unknown) => unknown) => Promise.resolve({ data: run(), error: null }).then(done),
      }
      return query
    },
  }),
}))

const paystack = vi.hoisted(() => ({ findRefund: vi.fn(), refundTransaction: vi.fn(), verifyTransaction: vi.fn(), initializeTransaction: vi.fn() }))
vi.mock("./paystack", async (original) => ({ ...(await original<object>()), ...paystack }))
const cdash = vi.hoisted(() => ({ settleExchange: vi.fn(), cancelExchange: vi.fn(), fetchSettleQuote: vi.fn() }))
vi.mock("./cdash", async (original) => ({ ...(await original<object>()), ...cdash }))
vi.mock("./members", () => ({ lookupMember: async () => ({ found: true, verdict: "active" }) }))
const notifyStaff = vi.hoisted(() => vi.fn())
vi.mock("./notify-staff", () => ({ notifyStaff }))

const { completeSettlement, confirmRefund, startSettlement } = await import("./settlement")
const { runSettlementSweep } = await import("./settlement-sweep")
const { CdashError } = await import("./cdash")
const { PaystackError } = await import("./paystack")

const HOUR = 60 * 60 * 1000
const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
const attempt = (over: Row = {}): Row => ({
  reference: "ref-1", order_id: "order-1", exchange_id: "ex-1", member_id: "DLC-1", amount_cents: 10000, currency: "ZAR",
  status: "paid", paystack_status: "success", last_error: null, alerted_at: null,
  created_at: ago(72 * HOUR), updated_at: ago(HOUR), paid_at: ago(72 * HOUR), ...over,
})
const row = () => db.tables.online_payment_attempts[0]
const order = () => db.tables.online_orders[0]

beforeEach(() => {
  vi.resetAllMocks()
  vi.spyOn(console, "error").mockImplementation(() => {})
  db.tables = {
    online_payment_attempts: [attempt()],
    online_orders: [{ id: "order-1", exchange_id: "ex-1", status: "pending_payment", created_at: ago(72 * HOUR) }],
    online_order_items: [],
    inventory_items: [],
  }
  paystack.verifyTransaction.mockResolvedValue({ status: "success", amount: 10000, currency: "ZAR", paid_at: ago(72 * HOUR) })
  paystack.findRefund.mockResolvedValue(null)
  paystack.refundTransaction.mockResolvedValue({ status: "pending" })
  cdash.cancelExchange.mockResolvedValue({})
})

describe("opening the card checkout for a bag with an online special", () => {
  const pending = { id: "order-1", order_number: "DLC-ABC", exchange_id: "ex-1", member_id: "DLC-1", status: "pending_payment" }
  const open = () => startSettlement(pending, { email: "a@example.com", callbackUrl: "https://store.test" })
  beforeEach(() => {
    cdash.fetchSettleQuote.mockResolvedValue({ amountDue: 100, deliveryFee: 0 })
    paystack.initializeTransaction.mockResolvedValue({ authorization_url: "https://checkout.test" })
    db.tables.online_order_items = [
      { order_id: "order-1", product_type: "Online special", strain_name: "Weekend bundle", grade: null, quantity: 1 },
      { order_id: "order-1", product_type: "Edibles", strain_name: "Gummies", grade: null, quantity: 2 },
    ]
  })
  const stock = (quantity: number) => { db.tables.inventory_items = [{ product_type: "Edibles", strain_name: "Gummies", is_archived: false, quantity }] }

  it("does not look for the special's name in stock", async () => {
    stock(5)
    expect((await open()).authorizationUrl).toBe("https://checkout.test")
  })
  it("still refuses when what is inside the special has run out", async () => {
    stock(1)
    await expect(open()).rejects.toThrow("Gummies (only 1 left)")
    expect(paystack.initializeTransaction).not.toHaveBeenCalled()
  })
})

describe("a payment CDASH has not settled", () => {
  it("is still settled after more than 48 hours", async () => {
    cdash.settleExchange.mockResolvedValue({})
    const report = await runSettlementSweep()
    expect(report.settled).toBe(1)
    expect(row().status).toBe("settled")
    expect(order().status).toBe("paid")
  })
  it("stays open, is not refunded, and reminds the team daily while CDASH is failing", async () => {
    cdash.settleExchange.mockRejectedValue(new CdashError("Paystack answered 401", 503))
    await runSettlementSweep()
    await runSettlementSweep()
    expect(row().status).toBe("paid")
    expect(paystack.refundTransaction).not.toHaveBeenCalled()
    expect(notifyStaff).toHaveBeenCalledTimes(1)
    row().alerted_at = ago(25 * HOUR)
    await runSettlementSweep()
    expect(notifyStaff).toHaveBeenCalledTimes(2)
  })
  it("lets go of an unpaid checkout after 48 hours", async () => {
    Object.assign(row(), { status: "initialized", paid_at: null })
    order().status = "expired"
    expect((await runSettlementSweep()).lookedUp).toBe(0)
  })
  it("is closed when someone returned it in the Paystack dashboard", async () => {
    paystack.verifyTransaction.mockResolvedValue({ status: "reversed" })
    paystack.findRefund.mockResolvedValue({ status: "processed" })
    await completeSettlement("ref-1")
    expect(row().status).toBe("refunded")
    expect(order().status).toBe("cancelled")
    expect(paystack.refundTransaction).not.toHaveBeenCalled()
  })
})

describe("returning a payment CDASH refused", () => {
  beforeEach(() => { cdash.settleExchange.mockRejectedValue(new CdashError("Out of stock", 409, "insufficient_stock")) })

  it("is not called refunded until Paystack has processed it", async () => {
    expect((await completeSettlement("ref-1")).outcome).toBe("refunded")
    expect(row()).toMatchObject({ status: "refunding", paystack_status: "refund_pending" })
    expect(order().status).toBe("cancelled")
    paystack.findRefund.mockResolvedValue({ status: "processed" })
    expect(await confirmRefund("ref-1")).toBe("refunded")
    expect(row().status).toBe("refunded")
    expect(paystack.refundTransaction).toHaveBeenCalledTimes(1)
  })
  it("does not alert the team about a refund that is on its way", async () => {
    Object.assign(row(), { status: "refunding" })
    paystack.findRefund.mockResolvedValue({ status: "processing" })
    await runSettlementSweep()
    expect(notifyStaff).not.toHaveBeenCalled()
  })
  it("tells the team when the refund fails, even if they heard about the payment, and does not send another", async () => {
    for (const status of ["failed", "needs-attention"]) {
      notifyStaff.mockClear()
      Object.assign(row(), { status: "refunding", paystack_status: "refund_pending", alerted_at: ago(HOUR), updated_at: ago(HOUR) })
      paystack.findRefund.mockResolvedValue({ status })
      await runSettlementSweep()
      expect(notifyStaff).toHaveBeenCalledTimes(1)
      expect(row().status).toBe("refunding")
    }
    expect(paystack.refundTransaction).not.toHaveBeenCalled()
  })
  it("reopens a refund that was marked done and then failed", async () => {
    row().status = "refunded"
    paystack.findRefund.mockResolvedValue({ status: "failed" })
    expect(await confirmRefund("ref-1")).toBe("failed")
    expect(row().status).toBe("refunding")
  })
  it("keeps the refund owed when Paystack cannot be reached, then sends it once", async () => {
    paystack.refundTransaction.mockRejectedValueOnce(new PaystackError("Paystack is not reachable", 503))
    await completeSettlement("ref-1")
    expect(row().status).toBe("refunding")
    row().updated_at = ago(HOUR)
    await runSettlementSweep()
    expect(row()).toMatchObject({ status: "refunding", paystack_status: "refund_pending" })
    expect(paystack.refundTransaction).toHaveBeenCalledTimes(2)
  })
})
