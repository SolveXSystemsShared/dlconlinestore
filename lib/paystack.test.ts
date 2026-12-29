import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { findRefund } from "./paystack"

const pages = (...lists: object[][]) => {
  const fetch = vi.fn(async (url: string) => Response.json({ status: true, data: lists[Number(new URL(url).searchParams.get("page")) - 1] ?? [] }))
  vi.stubGlobal("fetch", fetch)
  return fetch
}
const refund = (id: number, status: string, transaction_reference = "ref-1") => ({ id, status, transaction_reference })

describe("findRefund", () => {
  beforeEach(() => vi.stubEnv("PAYSTACK_SECRET_KEY", "sk_test_x"))
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })
  const look = () => findRefund("ref-1", "2026-12-21T09:00:00Z")

  it("ignores other payments' refunds", async () => {
    pages([refund(1, "processed", "ref-2")])
    expect(await look()).toBeNull()
  })
  it("prefers a processed refund, then the newest", async () => {
    pages([refund(1, "processed"), refund(2, "failed")])
    expect((await look())?.status).toBe("processed")
    pages([refund(1, "failed"), refund(2, "pending")])
    expect((await look())?.status).toBe("pending")
  })
  it("reads every page before answering", async () => {
    const full = Array.from({ length: 100 }, (_, i) => refund(i, "processed", "other"))
    const fetch = pages(full, [refund(500, "failed")])
    expect((await look())?.status).toBe("failed")
    expect(fetch).toHaveBeenCalledTimes(2)
  })
  it("throws rather than say there is none when the list is too long to read", async () => {
    const full = Array.from({ length: 100 }, (_, i) => refund(i, "processed", "other"))
    pages(...Array.from({ length: 11 }, () => full))
    await expect(look()).rejects.toThrow("Too many refunds")
  })
})
