import crypto from "node:crypto"
import { getSupabaseAdmin } from "./supabase-admin"
import { isPreviewMode } from "./preview"
import { clearFailures, lockedFor, recordFailure, type Limit } from "./rate-limit"

/**
 * Sign-in and registration attempt limits shared by every server instance.
 *
 * lib/rate-limit.ts counts in one instance's memory, which on Vercel means the
 * limit is multiplied by however many instances happen to be running. Signing
 * in and registering are where that matters most, because a guesser there is
 * testing Member IDs, PINs or someone's phone, email or ID number against the
 * member list, so these limits live in the database (online_signin_attempts,
 * migration 20261207120000_signin_attempts.sql).
 *
 * Keys are stored as a keyed hash, never as the IP address itself. A database
 * error is thrown, not swallowed: these routes fail closed rather than unlimited.
 *
 * The design preview has no database, so it keeps the in-memory counter.
 */

/** Requests from one client (IP) to both sign-in steps. */
export const CLIENT_LIMIT: Limit = { windowMs: 15 * 60 * 1000, max: 8 }

/**
 * "Not a member" answers across the whole site. Past this, an unknown ID gets
 * the same "check your phone" answer as every real one, so spreading guesses
 * over many addresses stops telling anyone which IDs exist. Real members are
 * not affected: they still get their PIN.
 */
export const NOT_MEMBER_KEY = "not-member:all"
export const NOT_MEMBER_LIMIT: Limit = { windowMs: 15 * 60 * 1000, max: 300 }

function secret() {
  const value = process.env.MEMBER_GATE_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!value) throw new Error("MEMBER_GATE_SECRET or SUPABASE_SERVICE_ROLE_KEY is required")
  return value
}

const keyHash = (key: string) => crypto.createHmac("sha256", secret()).update(`signin-limit:${key}`).digest("hex")

async function attempt(key: string, limit: Limit, record: boolean) {
  const { data, error } = await getSupabaseAdmin().rpc("online_signin_attempt", {
    p_key_hash: keyHash(key),
    p_window_seconds: Math.round(limit.windowMs / 1000),
    p_max: limit.max,
    p_record: record,
  })
  if (error) throw new Error(`Sign-in limit unavailable: ${error.message}`)
  return Number(data) || 0
}

/** Minutes until `key` may try again, or 0 if it may try now. */
export async function signinWait(key: string, limit: Limit): Promise<number> {
  if (isPreviewMode()) return lockedFor(key, limit)
  const seconds = await attempt(key, limit, false)
  return seconds > 0 ? Math.max(1, Math.ceil(seconds / 60)) : 0
}

/** Counts one attempt against `key`. */
export async function recordSigninAttempt(key: string, limit: Limit): Promise<void> {
  if (isPreviewMode()) return recordFailure(key, limit)
  await attempt(key, limit, true)
}

/** Forgets `key`'s attempts, after a successful sign-in. */
export async function clearSigninAttempts(key: string): Promise<void> {
  if (isPreviewMode()) return clearFailures(key)
  const { error } = await getSupabaseAdmin().from("online_signin_attempts").delete().eq("key_hash", keyHash(key))
  if (error) console.error("Sign-in attempts could not be cleared", error.message)
}
