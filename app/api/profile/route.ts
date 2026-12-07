import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"
import { readJsonBody } from "@/lib/request-body"
import { getSupabaseAdmin } from "@/lib/supabase-admin"
import { requireActiveMember } from "@/lib/member-session"
import { checkNewMobile, getMemberProfile, loadEditableMember, logProfileUpdate, saveMemberRow } from "@/lib/profile"
import { isPreviewMode } from "@/lib/preview"
import { clientKey, lockedFor, recordFailure } from "@/lib/rate-limit"
import { CODE_TTL_MINUTES, issueMobileChangeCode, RESEND_AFTER_SECONDS } from "@/lib/signin-code"
import { maskMobile, sendSms } from "@/lib/sms"

export async function GET() {
  const gate = await requireActiveMember()
  if (!gate.ok) return gate.response
  const access = gate
  try {
    const profile = await getMemberProfile(access.memberId)
    if (!profile) return NextResponse.json({ error: "Member not found" }, { status: 404 })
    return NextResponse.json({ profile })
  } catch (error) {
    console.error("Profile load error", error)
    return NextResponse.json({ error: "Could not load your profile" }, { status: 500 })
  }
}

// Only the details a member may reasonably correct about themselves. Name, ID
// number and date of birth are identity, tied to the application they signed,
// and stay with the team.
const patchInput = z.object({
  email: z.string().trim().email().max(160).optional(),
  mobileNumber: z.string().trim().min(7).max(30).optional(),
  residentialAddress: z.string().trim().min(6).max(500).optional(),
  marketingOptIn: z.boolean().optional(),
})

/**
 * Saves a member's own details. Email, address and the marketing choice save
 * at once. A new mobile number does not: it is where the sign-in PIN goes, so
 * whoever holds a signed-in browser could otherwise move the account to their
 * own phone for good. Instead a PIN goes to the NEW number and the change
 * waits for /api/profile/mobile to confirm it.
 */
export async function PATCH(request: NextRequest) {
  const gate = await requireActiveMember({ fresh: true })
  if (!gate.ok) return gate.response
  const access = gate

  try {
    const json = await readJsonBody(request)
    if (!json.ok) return json.response
    const parsed = patchInput.safeParse(json.data)
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0]?.message || "Please check the details you entered" }, { status: 400 })
    }
    const body = parsed.data
    if (Object.keys(body).length === 0) return NextResponse.json({ error: "Nothing to update" }, { status: 400 })

    const row = await loadEditableMember(access.memberId)
    // CDASH staff shopping on a users.member_number have no membership row.
    // Creating one here would invent a membership nobody applied for.
    if (!row) {
      return NextResponse.json({ error: "Your details are held on your staff account. Please ask the team to update them." }, { status: 409 })
    }

    // Checked before anything saves, so a number that cannot be used turns the
    // whole form back as it did before.
    let newMobile: string | null = null
    if (body.mobileNumber !== undefined) {
      const check = await checkNewMobile(row, body.mobileNumber)
      if (!check.ok) return NextResponse.json({ error: check.error }, { status: check.status })
      newMobile = check.stored
    }

    const update: Record<string, string | boolean> = {}
    const changed: Record<string, { from: unknown; to: unknown }> = {}

    if (body.email !== undefined) {
      const email = body.email.toLowerCase()
      if (email !== row.email) {
        // Email is UNIQUE in CDASH. Catching it here gives the member a useful
        // sentence instead of a raw constraint violation.
        if (!isPreviewMode()) {
          const { data: taken, error: takenError } = await getSupabaseAdmin().from("members").select("id").eq("email", email).neq("id", row.id).limit(1)
          if (takenError) throw takenError
          if (taken?.length) return NextResponse.json({ error: "That email is already registered to another member." }, { status: 409 })
        }
        update.email = email
        changed.email = { from: row.email, to: email }
      }
    }

    if (body.residentialAddress !== undefined && body.residentialAddress !== row.residential_address) {
      update.residential_address = body.residentialAddress
      changed.residentialAddress = { from: row.residential_address, to: body.residentialAddress }
    }

    if (body.marketingOptIn !== undefined && body.marketingOptIn !== row.marketing_opt_in) {
      update.marketing_opt_in = body.marketingOptIn
      update.marketing_opt_in_at = new Date().toISOString()
      update.marketing_opt_in_source = "online_store"
      changed.marketingOptIn = { from: row.marketing_opt_in, to: body.marketingOptIn }
    }

    if (Object.keys(changed).length > 0) {
      await saveMemberRow(row.id, update)
      await logProfileUpdate(row.id, access.memberId, changed)
    }

    if (!newMobile) {
      const profile = await getMemberProfile(access.memberId)
      return NextResponse.json(Object.keys(changed).length ? { profile } : { profile, unchanged: true })
    }

    // The new number has to prove itself. The PIN is tied to this member AND
    // this number, and kept apart from sign-in PINs, so neither can stand in
    // for the other.
    const client = clientKey(request)
    const saved = Object.keys(changed).length > 0
    const profile = saved ? await getMemberProfile(access.memberId) : undefined
    const wait = lockedFor(`sms:${client}`)
    if (wait) {
      return NextResponse.json({ error: `Too many PINs sent from here. Please try again in ${wait} minute${wait === 1 ? "" : "s"}.`, profile, saved }, { status: 429, headers: { "Retry-After": String(wait * 60) } })
    }
    const issued = await issueMobileChangeCode(access.memberId, newMobile, client)
    if (!issued.ok) {
      const error = issued.reason === "cooldown"
        ? `A PIN was just sent. You can ask for another in ${issued.retryAfter} seconds.`
        : "Too many PINs sent for a number change in the last hour. Please try again later, or ask the team at the lounge."
      return NextResponse.json({ error, retryAfter: issued.reason === "cooldown" ? issued.retryAfter : undefined, profile, saved }, { status: 429 })
    }
    recordFailure(`sms:${client}`)
    await sendSms(newMobile, `Your DLC PIN to make this your sign-in number is ${issued.code}. It expires in ${CODE_TTL_MINUTES} minutes. Never share it. The DLC team will never ask for it.`, "online_number_verify")

    return NextResponse.json({ step: "verify-mobile", sentTo: maskMobile(newMobile), expiresInMinutes: CODE_TTL_MINUTES, resendAfter: RESEND_AFTER_SECONDS, profile, saved })
  } catch (error) {
    console.error("Profile update error", error)
    return NextResponse.json({ error: "Could not save your details" }, { status: 500 })
  }
}
