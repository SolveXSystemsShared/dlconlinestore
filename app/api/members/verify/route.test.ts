import { beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"

const lookupMember = vi.hoisted(() => vi.fn())
const issueSigninCode = vi.hoisted(() => vi.fn())
const sendSms = vi.hoisted(() => vi.fn())
const deferred = vi.hoisted(() => [] as Array<() => unknown>)
const limits = vi.hoisted(() => ({ waits: new Map<string, number>(), recorded: [] as string[] }))

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), after: (task: () => unknown) => { deferred.push(task) } }))
vi.mock("@/lib/member-access", () => ({ getMemberAccess: async () => ({ ageConfirmed: true, memberId: null }) }))
vi.mock("@/lib/members", async (original) => ({ ...(await original<typeof import("@/lib/members")>()), lookupMember }))
vi.mock("@/lib/signin-code", () => ({ CODE_TTL_MINUTES: 10, RESEND_AFTER_SECONDS: 60, issueSigninCode }))
vi.mock("@/lib/sms", () => ({ sendSms }))
vi.mock("@/lib/uniform-response", () => ({ atLeast: async () => {} }))
vi.mock("@/lib/signin-limit", () => ({
  CLIENT_LIMIT: { windowMs: 1, max: 8 },
  NOT_MEMBER_KEY: "not-member:all",
  NOT_MEMBER_LIMIT: { windowMs: 1, max: 300 },
  signinWait: async (key: string) => limits.waits.get(key) ?? 0,
  recordSigninAttempt: async (key: string) => { limits.recorded.push(key) },
}))

const { POST } = await import("./route")

let ip = 0
const ask = (memberId: string) => POST(new NextRequest("http://localhost/api/members/verify", {
  method: "POST",
  headers: { "content-type": "application/json", "x-forwarded-for": `10.0.0.${++ip}` },
  body: JSON.stringify({ memberId }),
}))
const flush = async () => { while (deferred.length) await deferred.shift()!() }

const member = (verdict: "active" | "pending" | "deactivated", signinMobile: string | null = "+27821234567") =>
  ({ found: true, memberId: "DLC-1234-56", name: "Someone", verdict, source: "member", status: verdict, signinMobile })

describe("POST /api/members/verify", () => {
  beforeEach(() => {
    lookupMember.mockReset(); issueSigninCode.mockReset(); sendSms.mockReset(); deferred.length = 0
    issueSigninCode.mockResolvedValue({ ok: true, code: "123456" })
    limits.waits.clear(); limits.recorded.length = 0
  })

  it("answers a pending, stopped, unreachable and active ID identically", async () => {
    const bodies = []
    for (const lookup of [member("pending"), member("deactivated"), member("active", null), member("active")]) {
      lookupMember.mockResolvedValueOnce(lookup)
      const response = await ask("DLC-1234-56")
      bodies.push({ status: response.status, body: await response.json() })
    }
    for (const answer of bodies) expect(answer).toEqual(bodies[0])
    expect(bodies[0]).toEqual({ status: 200, body: { step: "pin", expiresInMinutes: 10, resendAfter: 60 } })
  })

  it("tells an unknown ID it is not a member, and nothing more", async () => {
    lookupMember.mockResolvedValueOnce({ found: false })
    const response = await ask("DLC-0000-00")
    expect(response.status).toBe(404)
    const body = await response.json()
    expect(Object.keys(body).sort()).toEqual(["code", "error"])
    expect(body.code).toBe("not_member")
  })

  it("texts the PIN only to an active membership", async () => {
    lookupMember.mockResolvedValueOnce(member("active"))
    await ask("DLC-1234-56"); await flush()
    expect(sendSms).toHaveBeenCalledWith("+27821234567", expect.stringContaining("123456"), "online_signin_pin")
  })

  it("sends no SMS at all to an application awaiting approval or a stopped membership", async () => {
    for (const verdict of ["pending", "deactivated"] as const) {
      lookupMember.mockResolvedValueOnce(member(verdict))
      await ask("DLC-1234-56"); await flush()
    }
    expect(issueSigninCode).not.toHaveBeenCalled()
    expect(sendSms).not.toHaveBeenCalled()
  })

  it("sends nothing for an unknown ID or when the per-member limit is reached", async () => {
    lookupMember.mockResolvedValueOnce({ found: false })
    await ask("DLC-0000-00"); await flush()
    issueSigninCode.mockResolvedValueOnce({ ok: false, reason: "cooldown", retryAfter: 30 })
    lookupMember.mockResolvedValueOnce(member("active"))
    const limited = await ask("DLC-1234-56"); await flush()
    expect(limited.status).toBe(200)
    expect(sendSms).not.toHaveBeenCalled()
  })

  it("counts every request against the client in the shared store, and refuses once it is locked", async () => {
    lookupMember.mockResolvedValueOnce(member("active"))
    await ask("DLC-1234-56")
    expect(limits.recorded).toEqual([`ip:10.0.0.${ip}`])
    limits.waits.set(`ip:10.0.0.${ip + 1}`, 5)
    const locked = await ask("DLC-1234-56")
    expect(locked.status).toBe(429)
    expect(lookupMember).toHaveBeenCalledTimes(1)
  })

  it("past the site-wide ceiling, an unknown ID gets the same answer as a real one", async () => {
    limits.waits.set("not-member:all", 3)
    lookupMember.mockResolvedValueOnce({ found: false })
    const unknown = await ask("DLC-0000-00")
    lookupMember.mockResolvedValueOnce(member("active"))
    const real = await ask("DLC-1234-56")
    expect(unknown.status).toBe(200)
    expect(await unknown.json()).toEqual(await real.json())
  })
})
