import { after, NextRequest, NextResponse } from "next/server"
import { z } from "zod"
import { readJsonBody } from "@/lib/request-body"
import { getMemberAccess } from "@/lib/member-access"
import { lookupMember, type MemberLookup } from "@/lib/members"
import { clientKey } from "@/lib/rate-limit"
import { CLIENT_LIMIT, NOT_MEMBER_KEY, NOT_MEMBER_LIMIT, recordSigninAttempt, signinWait } from "@/lib/signin-limit"
import { CODE_TTL_MINUTES, issueSigninCode, RESEND_AFTER_SECONDS } from "@/lib/signin-code"
import { sendSms } from "@/lib/sms"
import { atLeast } from "@/lib/uniform-response"

const input = z.object({ memberId: z.string().min(4).max(40) })

/** Every step-one answer takes at least this long, so its timing says nothing either. */
const MIN_RESPONSE_MS = 400

const PIN_STEP = { step: "pin", expiresInMinutes: CODE_TTL_MINUTES, resendAfter: RESEND_AFTER_SECONDS }
const NOT_MEMBER = "We could not find a membership with that Member ID. Check the digits, or register to become a member."

type FoundMember = Extract<MemberLookup, { found: true }>

/**
 * Step one of signing in: a Member ID in, a PIN out by SMS.
 *
 * Whoever types an ID here has not shown it is theirs, so the answer reveals
 * as little as possible:
 *
 * - An ID that is on no membership and no staff account gets `not_member`, so
 *   the gate can send a newcomer to registration. That says only that the ID
 *   is unused: it carries no name, number or status.
 * - Every ID that does exist gets the same "check your phone" answer, in about
 *   the same time, whether it is active, awaiting approval, stopped or has no
 *   number on file. Only an active membership with a number is texted, and
 *   only its PIN, so nothing else costs an SMS. The PIN screen tells anyone
 *   with no SMS to come in to the lounge, where the team can see why.
 *
 * Guessing is slowed three ways, all counted in the database so they hold
 * across every server (lib/signin-limit.ts): each client gets 8 tries in 15
 * minutes; past 300 "not a member" answers in 15 minutes site-wide, unknown
 * IDs get the ordinary "check your phone" answer instead; and each member gets
 * at most one PIN a minute and five an hour (lib/signin-code.ts), so a
 * stranger cannot run up texts to a real member.
 *
 * The SMS goes out after the response, so a slow SMS gateway cannot give the
 * answer away. The PIN goes to the number CDASH texts this person's login
 * codes to (see `signinMobile` in lib/members), never to a number typed here.
 * No cookie is set at this step.
 */
export async function POST(request: NextRequest) {
  const started = Date.now()
  try {
    const access = await getMemberAccess()
    if (!access.ageConfirmed) return NextResponse.json({ error: "Age confirmation is required first" }, { status: 403 })
    const client = clientKey(request)
    const limitKey = `ip:${client}`
    const wait = await signinWait(limitKey, CLIENT_LIMIT)
    if (wait) return NextResponse.json({ error: `Too many attempts. Please try again in ${wait} minute${wait === 1 ? "" : "s"}, or ask the team at the lounge.` }, { status: 429, headers: { "Retry-After": String(wait * 60) } })

    const json = await readJsonBody(request)
    if (!json.ok) return json.response
    const parsed = input.safeParse(json.data)
    if (!parsed.success) return NextResponse.json({ error: "Enter a valid DLC Member ID" }, { status: 400 })

    const member = await lookupMember(parsed.data.memberId, { signin: true })
    // One count per request, real ID or not, shared by every server.
    await recordSigninAttempt(limitKey, CLIENT_LIMIT)

    if (!member.found) {
      // Past the site-wide ceiling, an unknown ID gets the same answer as a
      // real one, so guesses spread over many addresses learn nothing.
      if (!(await signinWait(NOT_MEMBER_KEY, NOT_MEMBER_LIMIT))) {
        await recordSigninAttempt(NOT_MEMBER_KEY, NOT_MEMBER_LIMIT)
        await atLeast(started, MIN_RESPONSE_MS)
        return NextResponse.json({ error: NOT_MEMBER, code: "not_member" }, { status: 404 })
      }
      await atLeast(started, MIN_RESPONSE_MS)
      return NextResponse.json(PIN_STEP)
    }
    const mobile = member.signinMobile
    const reachable = member.verdict === "active" && Boolean(mobile && mobile.replace(/\D/g, "").length >= 9)

    if (reachable) {
      after(() => sendSigninSms(member, mobile as string, client))
    }

    await atLeast(started, MIN_RESPONSE_MS)
    return NextResponse.json(PIN_STEP)
  } catch (error) {
    console.error("Member sign-in PIN error", error)
    return NextResponse.json({ error: "We could not send your PIN just now. Please try again in a moment." }, { status: 500 })
  }
}

async function sendSigninSms(member: FoundMember, mobile: string, client: string) {
  try {
    const issued = await issueSigninCode(member.memberId, client)
    // A PIN sent in the last minute, or five this hour: send nothing more. The
    // member already has a text, and a stranger cannot use this to run up costs.
    if (!issued.ok) return
    await sendSms(mobile, `Your Down Low Cannabis sign-in PIN is ${issued.code}. It expires in ${CODE_TTL_MINUTES} minutes. Never share it - the DLC team will never ask for it.`, "online_signin_pin")
  } catch (error) {
    console.error("Sign-in SMS could not be sent", member.memberId, error)
  }
}
