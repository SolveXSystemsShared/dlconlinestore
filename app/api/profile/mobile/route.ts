import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"
import { readJsonBody } from "@/lib/request-body"
import { requireActiveMember } from "@/lib/member-session"
import { checkNewMobile, getMemberProfile, loadEditableMember, logProfileUpdate, saveMemberRow } from "@/lib/profile"
import { clearFailures, clientKey, lockedFor, recordFailure } from "@/lib/rate-limit"
import { checkMessage, checkMobileChangeCode } from "@/lib/signin-code"
import { sendSms } from "@/lib/sms"

const input = z.object({
  mobileNumber: z.string().trim().min(7).max(30),
  pin: z.string().regex(/^\d{6}$/, "Enter the 6-digit PIN from your SMS"),
})

/**
 * Step two of changing the mobile number: the PIN that PATCH /api/profile sent
 * to the new number. Only here is the number saved. The PIN only matches the
 * number it was sent to, so it cannot confirm any other.
 */
export async function POST(request: NextRequest) {
  const gate = await requireActiveMember({ fresh: true })
  if (!gate.ok) return gate.response
  const access = gate

  try {
    const client = clientKey(request)
    const wait = lockedFor(`mobile:${client}`)
    if (wait) return NextResponse.json({ error: `Too many attempts. Please try again in ${wait} minute${wait === 1 ? "" : "s"}.` }, { status: 429, headers: { "Retry-After": String(wait * 60) } })

    const json = await readJsonBody(request)
    if (!json.ok) return json.response
    const parsed = input.safeParse(json.data)
    if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message || "Enter the 6-digit PIN from your SMS" }, { status: 400 })

    const row = await loadEditableMember(access.memberId)
    if (!row) return NextResponse.json({ error: "Your details are held on your staff account. Please ask the team to update them." }, { status: 409 })

    // Asked again: another member may have taken the number in the meantime.
    const check = await checkNewMobile(row, parsed.data.mobileNumber)
    if (!check.ok) return NextResponse.json({ error: check.error }, { status: check.status })
    if (!check.stored) return NextResponse.json({ error: "That is already your mobile number." }, { status: 409 })
    const newMobile = check.stored

    const result = await checkMobileChangeCode(access.memberId, newMobile, parsed.data.pin)
    if (!result.ok) {
      recordFailure(`mobile:${client}`)
      return NextResponse.json({ error: checkMessage(result, "mobile_change"), reason: result.reason }, { status: 401 })
    }
    clearFailures(`mobile:${client}`)

    const oldMobile = row.mobile_number
    await saveMemberRow(row.id, { mobile_number: newMobile })
    await logProfileUpdate(row.id, access.memberId, { mobileNumber: { from: oldMobile, to: newMobile } })
    // The sign-in PIN now goes to the new number. Tell the old one, so a change
    // the member did not make does not go unnoticed.
    if (oldMobile) {
      await sendSms(oldMobile, "Your DLC sign-in number was just changed on the website. If this was not you, contact the DLC team straight away.", "online_number_changed")
        .catch((smsError) => console.error("Number change notice failed for", access.memberId, smsError))
    }
    const profile = await getMemberProfile(access.memberId)
    return NextResponse.json({ profile })
  } catch (error) {
    console.error("Mobile number confirm error", error)
    return NextResponse.json({ error: "We could not confirm your new number just now. Please try again." }, { status: 500 })
  }
}
