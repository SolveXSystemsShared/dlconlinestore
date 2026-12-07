import { getSupabaseAdmin } from "./supabase-admin"
import { MEMBER_ID_COLUMN, ONLINE_REGISTRATION_SOURCE, STAFF_ID_COLUMN, STAFF_TABLE } from "./members-schema"
import { lookupMember } from "./members"
import type { MemberProfile } from "./types"
import { getFulfillmentStoreId } from "./store-settings"
import { isPreviewMode, previewMemberRow } from "./preview"
import { parseSaMobile, phoneCandidatePattern, phoneKey } from "./phone"

/** The members row a member edits, by Member ID. Null for staff with no membership row. */
export type EditableMemberRow = { id: string; email: string | null; mobile_number: string | null; residential_address: string | null; marketing_opt_in: boolean | null }

export async function loadEditableMember(memberId: string): Promise<EditableMemberRow | null> {
  if (isPreviewMode()) return previewMemberRow
  const { data, error } = await getSupabaseAdmin()
    .from("members")
    .select(`id, ${MEMBER_ID_COLUMN}, email, mobile_number, residential_address, marketing_opt_in`)
    .ilike(MEMBER_ID_COLUMN, memberId)
    .maybeSingle()
  if (error) throw error
  return (data as unknown as EditableMemberRow | null) ?? null
}

export async function saveMemberRow(rowId: string, update: Record<string, string | boolean>) {
  if (isPreviewMode()) {
    Object.assign(previewMemberRow, update)
    return
  }
  // member_id is never touched: a CDASH trigger rejects any attempt to change
  // it, and changing a mobile number does not re-derive it.
  const { error } = await getSupabaseAdmin().from("members").update(update).eq("id", rowId)
  if (error) throw error
}

export type NewMobileCheck =
  | { ok: true; stored: string | null }
  | { ok: false; status: number; error: string }

/**
 * Whether `input` may become this member's mobile number. `stored` is the +27…
 * form to save, or null when it is the number they already have.
 *
 * The sign-in PIN is texted to this number, so a new one gets the same check
 * as registration: a real South African mobile, saved as +27… like CDASH
 * saves it, and not already another member's. The form always sends the
 * number, so one left as it was passes untouched even if it predates these rules.
 */
export async function checkNewMobile(row: EditableMemberRow, input: string): Promise<NewMobileCheck> {
  if (input === row.mobile_number) return { ok: true, stored: null }
  const parsed = parseSaMobile(input)
  if (!parsed) return { ok: false, status: 400, error: "Enter a valid South African mobile number, like 082 123 4567." }
  const key = phoneKey(parsed.stored)
  if (key === phoneKey(row.mobile_number)) return { ok: true, stored: null }
  if (!isPreviewMode()) {
    // Compared by key, as registration does: older members carry both the
    // 082… and +27… forms, so an exact match would miss the other spelling.
    const { data: sameEnding, error } = await getSupabaseAdmin().from("members").select("id, mobile_number").ilike("mobile_number", phoneCandidatePattern(key)).neq("id", row.id)
    if (error) throw error
    if ((sameEnding || []).some((other) => phoneKey(other.mobile_number as string | null) === key)) {
      return { ok: false, status: 409, error: "That phone number is already registered to another member." }
    }
  }
  return { ok: true, stored: parsed.stored }
}

/** Everything the account page shows about the person, from whichever table knows them. */
export async function getMemberProfile(memberId: string): Promise<MemberProfile | null> {
  const member = await lookupMember(memberId)
  if (!member.found) return null

  if (isPreviewMode()) {
    const row = previewMemberRow
    return { memberId: member.memberId, name: member.name, source: member.source, role: null, editable: true, email: row.email, mobileNumber: row.mobile_number, residentialAddress: row.residential_address, dateOfBirth: row.date_of_birth, memberSince: row.created_at, marketingOptIn: row.marketing_opt_in }
  }

  const base = {
    memberId: member.memberId,
    name: member.name,
    source: member.source,
    role: member.role ?? null,
  }

  // A staff member with no membership row has no email or address here, only the
  // phone on their staff account, which pre-fills checkout.
  if (member.source === "staff") {
    const { data: own } = await getSupabaseAdmin().from(STAFF_TABLE).select("phone").ilike(STAFF_ID_COLUMN, member.memberId).maybeSingle()
    return { ...base, editable: false, email: null, mobileNumber: (own?.phone as string | null) ?? null, residentialAddress: null, dateOfBirth: null, memberSince: null, marketingOptIn: null }
  }

  const { data, error } = await getSupabaseAdmin()
    .from("members")
    .select("email, mobile_number, residential_address, date_of_birth, created_at, marketing_opt_in")
    .ilike(MEMBER_ID_COLUMN, member.memberId)
    .maybeSingle()
  if (error) throw new Error(error.message)

  return {
    ...base,
    editable: true,
    email: data?.email ?? null,
    mobileNumber: data?.mobile_number ?? null,
    residentialAddress: data?.residential_address ?? null,
    dateOfBirth: data?.date_of_birth ?? null,
    memberSince: data?.created_at ?? null,
    marketingOptIn: data?.marketing_opt_in ?? null,
  }
}

/**
 * Records a member's own edit in the CDASH audit trail.
 *
 * CDASH logs every member.update its staff make; a change the member made
 * themselves online is no less worth knowing about, and without this a detail
 * would appear to have changed on its own.
 */
export async function logProfileUpdate(memberRowId: string, memberId: string, changed: Record<string, { from: unknown; to: unknown }>) {
  if (isPreviewMode()) {
    console.log("[PREVIEW] member.update", memberId, Object.keys(changed).join(", "))
    return
  }
  const { error } = await getSupabaseAdmin().from("audit_logs").insert({
    action: "member.update",
    entity_type: "member",
    entity_id: memberRowId,
    user_id: null,
    user_name: ONLINE_REGISTRATION_SOURCE,
    user_role: null,
    store_id: await getFulfillmentStoreId(),
    details: { memberId, changedBy: "member", source: "online_store", changed },
  })
  // The edit stands even if its log line does not.
  if (error) console.error("Profile update audit log failed", error)
}
