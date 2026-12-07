import crypto from "node:crypto"
import { getSupabaseAdmin } from "./supabase-admin"
import { isPreviewMode } from "./preview"
import { phoneKey } from "./phone"

/**
 * One-time SMS PINs, kept in online_signin_codes as an HMAC keyed with the
 * store's server secret (never the PIN itself).
 *
 * Two purposes share the table and the rules (10 minutes, 5 wrong guesses,
 * one a minute and 5 an hour, single use), each kept apart by its `purpose`
 * column and by its hash:
 * - "signin": sent to the number CDASH holds, checked before the member cookie is set.
 * - "mobile_change": sent to a NEW number a signed-in member wants to use,
 *   checked before that number is saved. Its hash also carries the new number,
 *   so a PIN proves that exact number and nothing else.
 */
export const CODE_TTL_MINUTES = 10
export const RESEND_AFTER_SECONDS = 60
const MAX_ATTEMPTS = 5
const MAX_CODES_PER_HOUR = 5

export type CodePurpose = "signin" | "mobile_change"

function secret() {
  const value = process.env.MEMBER_GATE_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!value) throw new Error("MEMBER_GATE_SECRET or SUPABASE_SERVICE_ROLE_KEY is required")
  return value
}

// The purpose and member ID are part of the hash, so a PIN only ever does the
// one thing for the one member it was sent for. Sign-in keeps its original
// form so PINs already waiting when this shipped still work.
const hashCode = (purpose: CodePurpose, subject: string, code: string) =>
  crypto.createHmac("sha256", secret()).update(`${purpose}:${subject}:${code}`).digest("hex")

const subjectFor = (purpose: CodePurpose, memberId: string, mobile?: string) =>
  purpose === "mobile_change" ? `${memberId}:${phoneKey(mobile)}` : memberId

// Design preview has no database: PINs live in memory for the dev server's life.
// Kept on globalThis so every API route shares one store: a dev server may
// bundle each route with its own copy of this module.
const previewCodes: Map<string, string> = ((globalThis as { __dlcPreviewCodes?: Map<string, string> }).__dlcPreviewCodes ??= new Map())

const sameHash = (a: string, b: string) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b))

export type IssueResult =
  | { ok: true; code: string }
  | { ok: false; reason: "cooldown"; retryAfter: number }
  | { ok: false; reason: "too-many" }

async function issueCode(purpose: CodePurpose, memberId: string, subject: string, ip: string | null): Promise<IssueResult> {
  if (isPreviewMode()) {
    const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, "0")
    previewCodes.set(`${purpose}:${memberId}`, hashCode(purpose, subject, code))
    return { ok: true, code }
  }
  const supabase = getSupabaseAdmin()
  const hourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString()
  const { data: recent, error } = await supabase
    .from("online_signin_codes")
    .select("created_at")
    .eq("member_id", memberId)
    .eq("purpose", purpose)
    .gte("created_at", hourAgo)
    .order("created_at", { ascending: false })
  if (error) throw new Error(error.message)

  if (recent?.length) {
    const seconds = (Date.now() - new Date(recent[0].created_at).getTime()) / 1000
    if (seconds < RESEND_AFTER_SECONDS) return { ok: false, reason: "cooldown", retryAfter: Math.ceil(RESEND_AFTER_SECONDS - seconds) }
    if (recent.length >= MAX_CODES_PER_HOUR) return { ok: false, reason: "too-many" }
  }

  const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, "0")
  // A new PIN replaces any older one of the same purpose still waiting.
  await supabase.from("online_signin_codes").update({ consumed_at: new Date().toISOString() }).eq("member_id", memberId).eq("purpose", purpose).is("consumed_at", null)
  const { error: insertError } = await supabase.from("online_signin_codes").insert({
    member_id: memberId,
    purpose,
    code_hash: hashCode(purpose, subject, code),
    expires_at: new Date(Date.now() + CODE_TTL_MINUTES * 60_000).toISOString(),
    ip_address: ip && ip !== "unknown" ? ip : null,
  })
  if (insertError) throw new Error(insertError.message)
  return { ok: true, code }
}

export type CheckResult = { ok: true } | { ok: false; reason: "missing" | "expired" | "wrong" | "locked"; attemptsLeft?: number }

async function checkCode(purpose: CodePurpose, memberId: string, subject: string, code: string): Promise<CheckResult> {
  if (isPreviewMode()) {
    const key = `${purpose}:${memberId}`
    const expected = previewCodes.get(key)
    if (!expected) return { ok: false, reason: "missing" }
    if (!sameHash(expected, hashCode(purpose, subject, code))) return { ok: false, reason: "wrong", attemptsLeft: MAX_ATTEMPTS - 1 }
    previewCodes.delete(key)
    return { ok: true }
  }
  const supabase = getSupabaseAdmin()
  const { data: row, error } = await supabase
    .from("online_signin_codes")
    .select("id, code_hash, attempts, expires_at")
    .eq("member_id", memberId)
    .eq("purpose", purpose)
    .is("consumed_at", null)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error) throw new Error(error.message)
  if (!row) return { ok: false, reason: "missing" }
  if (new Date(row.expires_at).getTime() < Date.now()) return { ok: false, reason: "expired" }
  if (row.attempts >= MAX_ATTEMPTS) return { ok: false, reason: "locked" }

  if (!sameHash(row.code_hash, hashCode(purpose, subject, code))) {
    const attempts = row.attempts + 1
    await supabase.from("online_signin_codes").update({ attempts }).eq("id", row.id)
    return attempts >= MAX_ATTEMPTS ? { ok: false, reason: "locked" } : { ok: false, reason: "wrong", attemptsLeft: MAX_ATTEMPTS - attempts }
  }

  // Consumed only if still unconsumed, so two requests racing with the same
  // PIN cannot both succeed.
  const { data: used, error: useError } = await supabase
    .from("online_signin_codes")
    .update({ consumed_at: new Date().toISOString() })
    .eq("id", row.id)
    .is("consumed_at", null)
    .select("id")
  if (useError) throw new Error(useError.message)
  return used?.length ? { ok: true } : { ok: false, reason: "missing" }
}

/** Creates a new sign-in PIN for the member, unless one was sent too recently. */
export const issueSigninCode = (memberId: string, ip: string | null) =>
  issueCode("signin", memberId, subjectFor("signin", memberId), ip)

/** Checks a sign-in PIN against the member's latest one and uses it up on success. */
export const checkSigninCode = (memberId: string, code: string) =>
  checkCode("signin", memberId, subjectFor("signin", memberId), code)

/** Creates a PIN that proves the member holds `newMobile`, unless one was sent too recently. */
export const issueMobileChangeCode = (memberId: string, newMobile: string, ip: string | null) =>
  issueCode("mobile_change", memberId, subjectFor("mobile_change", memberId, newMobile), ip)

/** Checks a number-change PIN for exactly `newMobile` and uses it up on success. */
export const checkMobileChangeCode = (memberId: string, newMobile: string, code: string) =>
  checkCode("mobile_change", memberId, subjectFor("mobile_change", memberId, newMobile), code)

export function checkMessage(result: Exclude<CheckResult, { ok: true }>, purpose: CodePurpose = "signin") {
  switch (result.reason) {
    case "wrong": return `That PIN is not right. ${result.attemptsLeft} ${result.attemptsLeft === 1 ? "try" : "tries"} left.`
    case "expired": return "That PIN has expired. Send a new one."
    case "locked": return "Too many wrong tries for that PIN. Send a new one."
    default: return purpose === "mobile_change" ? "Send a PIN to your new number first." : "Send a PIN to your phone first."
  }
}
