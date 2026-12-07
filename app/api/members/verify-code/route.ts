import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"
import { readJsonBody } from "@/lib/request-body"
import { AGE_COOKIE, createMemberAccessToken, getMemberAccess, MEMBER_COOKIE, MEMBER_SESSION_SECONDS } from "@/lib/member-access"
import { lookupMember } from "@/lib/members"
import { clientKey } from "@/lib/rate-limit"
import { CLIENT_LIMIT, clearSigninAttempts, recordSigninAttempt, signinWait } from "@/lib/signin-limit"
import { checkSigninCode } from "@/lib/signin-code"
import { atLeast } from "@/lib/uniform-response"

const input = z.object({ memberId: z.string().min(4).max(40), pin: z.string().regex(/^\d{6}$/) })

/**
 * The one answer to every PIN that does not sign someone in: a wrong, expired
 * or used-up PIN, too many tries, an ID that does not exist or one that cannot
 * shop. Telling these apart would let anyone check, by trying a PIN, whether a
 * Member ID is real (step one already answers every ID alike).
 */
const PIN_FAILED = "That PIN did not work. Check the latest SMS, or send a new PIN. No SMS? Please come in to the lounge."
const MIN_RESPONSE_MS = 400

/**
 * Step two of signing in: the PIN from the SMS. Only here is the signed member
 * cookie set. The membership is looked up again so one stopped in CDASH
 * between the two steps does not get in.
 */
export async function POST(request: NextRequest) {
  const started = Date.now()
  try {
    const access = await getMemberAccess()
    if (!access.ageConfirmed) return NextResponse.json({ error: "Age confirmation is required first" }, { status: 403 })
    const limitKey = `ip:${clientKey(request)}`
    const wait = await signinWait(limitKey, CLIENT_LIMIT)
    if (wait) return NextResponse.json({ error: `Too many attempts. Please try again in ${wait} minute${wait === 1 ? "" : "s"}, or ask the team at the lounge.` }, { status: 429, headers: { "Retry-After": String(wait * 60) } })

    const json = await readJsonBody(request)
    if (!json.ok) return json.response
    const parsed = input.safeParse(json.data)
    if (!parsed.success) return NextResponse.json({ error: "Enter the 6-digit PIN from your SMS" }, { status: 400 })

    const member = await lookupMember(parsed.data.memberId)
    const result = member.found && member.verdict === "active" ? await checkSigninCode(member.memberId, parsed.data.pin) : null
    if (!member.found || !result?.ok) {
      await recordSigninAttempt(limitKey, CLIENT_LIMIT)
      await atLeast(started, MIN_RESPONSE_MS)
      return NextResponse.json({ error: PIN_FAILED }, { status: 401 })
    }

    await clearSigninAttempts(limitKey)
    const response = NextResponse.json({ member: { memberId: member.memberId, name: member.name } })
    response.cookies.set({ name: MEMBER_COOKIE, value: createMemberAccessToken(member.memberId), httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", maxAge: MEMBER_SESSION_SECONDS, path: "/" })
    response.cookies.set({ name: AGE_COOKIE, value: "1", httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/" })
    return response
  } catch (error) {
    console.error("Member PIN check error", error)
    return NextResponse.json({ error: "We could not check your PIN just now. Please try again." }, { status: 500 })
  }
}
