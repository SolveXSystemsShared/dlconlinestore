import { randomBytes } from "crypto"
import { getSupabaseAdmin } from "./supabase-admin"
import { CdashError, cancelExchange, fetchSettleQuote, settleExchange } from "./cdash"
import { lookupMember } from "./members"
import { findShortages, shortageMessage } from "./stock-check"
import { SPECIAL_LINE_TYPE } from "./online-specials"
import { findRefund, initializeTransaction, refundTransaction, toCents, verifyTransaction } from "./paystack"

/**
 * Settling an exchange request online, through Paystack.
 *
 * Every online exchange request is settled by card before the team prepares
 * it. The store never decides what is owed and never marks anything settled
 * itself:
 *
 *   1. start     CDASH says what the exchange owes on card (binding); the store
 *                opens a Paystack checkout for exactly that.
 *   2. complete  When Paystack reports the payment — webhook or the member's
 *                return, whichever lands first, both are safe — the store checks
 *                it with Paystack and asks CDASH to settle. CDASH checks it with
 *                Paystack AGAIN, then deducts stock and awards the rewards.
 *   3. refund    If CDASH refuses for a reason that can never come right (stock
 *                gone, order already resolved, the amount moved), the money goes
 *                straight back to the card. A CDASH or Paystack outage is NOT a
 *                refusal: the attempt stays `paid` and the webhook retry, the
 *                member reloading the page or the sweep finishes it. The attempt
 *                stays `refunding` until Paystack says the refund went through.
 */

/** CDASH refusals that mean this payment can never settle this exchange. */
const SETTLEMENT_REFUSALS = new Set(["already_resolved", "insufficient_stock", "payment_invalid", "not_found"])

export class SettlementError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
    this.name = "SettlementError"
  }
}

type OrderForSettlement = { id: string; order_number: string; exchange_id: string | null; member_id: string; status: string; fulfillment_store_id?: string | null }

/**
 * Opens a Paystack checkout for the exchange's binding card amount.
 * Each call is a new attempt with its own reference — Paystack refuses to reuse
 * one — so a member who abandons a checkout can simply start again.
 */
export async function startSettlement(order: OrderForSettlement, input: { email: string; callbackUrl: string }) {
  if (order.status !== "pending_payment") throw new SettlementError("This exchange request is not awaiting settlement.", 409)
  if (!order.exchange_id) throw new SettlementError("This exchange request has not reached the DLC team. Please contact them.", 409)

  const quote = await fetchSettleQuote(order.exchange_id)
  const amountCents = toCents(quote.amountDue)
  if (amountCents <= 0) throw new SettlementError("There is nothing to settle on this exchange request.", 409)

  // Stock again, right before the card: a member settling from the request's
  // page may come back hours after sending it. Nothing is charged if it has gone.
  const supabase = getSupabaseAdmin()
  const { data: lines } = await supabase.from("online_order_items").select("product_type, strain_name, grade, quantity").eq("order_id", order.id)
  // The line naming an online special is not stock; its contents are listed after it.
  const items = (lines || []).filter((line) => line.product_type !== SPECIAL_LINE_TYPE)
  if (items.length) {
    const shortages = await findShortages(
      items.map((item) => ({ productType: item.product_type, strainName: item.strain_name, grade: item.grade, quantity: Number(item.quantity) })),
      order.fulfillment_store_id ?? null,
    )
    if (shortages.length) throw new SettlementError(shortageMessage(shortages).replace("Please update your bag and try again.", "Please send a new request from your bag."), 409)
  }

  const reference = `${order.order_number}-${randomBytes(4).toString("hex")}`.replace(/[^A-Za-z0-9.=-]/g, "")

  // Recorded before Paystack hears of it, so a payment can never arrive for a
  // reference we have no row for.
  const { error: insertError } = await supabase.from("online_payment_attempts").insert({
    reference,
    order_id: order.id,
    exchange_id: order.exchange_id,
    member_id: order.member_id,
    amount_cents: amountCents,
  })
  if (insertError) {
    console.error("Payment attempt could not be recorded", order.id, insertError)
    throw new SettlementError("We could not open settlement just now. Please try again.", 503)
  }

  const checkout = await initializeTransaction({
    email: input.email,
    amountCents,
    reference,
    callbackUrl: input.callbackUrl,
    metadata: { exchange_id: order.exchange_id, online_order_id: order.id, member_id: order.member_id, order_number: order.order_number },
  })

  // Keep the member-facing total in step with what is being collected.
  await supabase.from("online_orders").update({ total: quote.amountDue, delivery_fee: quote.deliveryFee }).eq("id", order.id)

  return { authorizationUrl: checkout.authorization_url, reference, amountDue: quote.amountDue }
}

export type SettlementOutcome =
  | { outcome: "settled"; orderId: string }
  | { outcome: "not_paid"; orderId: string; paystackStatus: string }
  | { outcome: "refunded"; orderId: string; reason: string }
  | { outcome: "unknown" }

/**
 * Finishes an attempt. Idempotent and safe to run concurrently: the webhook and
 * the member's return routinely race, and CDASH treats a repeat settlement with
 * the same reference as success.
 *
 * Throws (PaystackError / CdashError / SettlementError) only for a TEMPORARY
 * failure, so the caller can ask to be retried.
 */
export async function completeSettlement(reference: string): Promise<SettlementOutcome> {
  const supabase = getSupabaseAdmin()
  const { data: attempt, error } = await supabase
    .from("online_payment_attempts")
    .select("reference, order_id, exchange_id, member_id, amount_cents, currency, status")
    .eq("reference", reference)
    .maybeSingle()
  if (error) throw new SettlementError("Payment attempt could not be read", 503)
  if (!attempt) return { outcome: "unknown" }

  const orderId = attempt.order_id as string
  if (attempt.status === "settled") return { outcome: "settled", orderId }
  if (attempt.status === "refunded" || attempt.status === "refunding") return { outcome: "refunded", orderId, reason: "Already returned" }

  const transaction = await verifyTransaction(reference)
  // Taken, then sent back in the Paystack dashboard before CDASH settled it.
  if (transaction.status === "reversed" && attempt.status === "paid") {
    return refund(reference, orderId, attempt.exchange_id, "Returned in Paystack.", { cancelOrder: true })
  }
  if (transaction.status !== "success") {
    // Still in progress, or abandoned/failed. Only a final failure is recorded;
    // "ongoing" and friends may yet succeed and fire the webhook.
    if (["failed", "abandoned", "reversed"].includes(transaction.status) && attempt.status === "initialized") {
      await supabase.from("online_payment_attempts").update({ status: "failed", paystack_status: transaction.status }).eq("reference", reference).eq("status", "initialized")
    }
    return { outcome: "not_paid", orderId, paystackStatus: transaction.status }
  }

  await supabase.from("online_payment_attempts")
    .update({ status: "paid", paystack_status: transaction.status, paid_at: transaction.paid_at || new Date().toISOString() })
    .eq("reference", reference)
    .in("status", ["initialized", "failed"])

  // Paystack collected something other than what this attempt asked for. CDASH
  // would refuse it too; return it now rather than make a round trip.
  if (transaction.amount !== attempt.amount_cents || String(transaction.currency).toUpperCase() !== "ZAR") {
    return refund(reference, orderId, attempt.exchange_id, "The amount collected did not match this exchange request.", { cancelOrder: false })
  }

  // A membership stopped in CDASH after the checkout opened is not served: the
  // Paystack page cannot be withdrawn once open, so the money goes back instead.
  // A failed lookup throws, and the webhook retries.
  const member = await lookupMember(attempt.member_id)
  if (!member.found || member.verdict !== "active") {
    return refund(reference, orderId, attempt.exchange_id, "This membership is no longer active.", { cancelOrder: true })
  }

  try {
    await settleExchange(attempt.exchange_id, reference)
  } catch (err) {
    if (err instanceof CdashError && err.code && SETTLEMENT_REFUSALS.has(err.code)) {
      // An amount that moved (tier changed between checkout and settlement)
      // leaves the request open so the member can settle again at the new
      // figure. Stock gone or the order already resolved closes it.
      return refund(reference, orderId, attempt.exchange_id, err.message, { cancelOrder: err.code !== "payment_invalid" })
    }
    const message = err instanceof Error ? err.message : String(err)
    await supabase.from("online_payment_attempts").update({ last_error: message }).eq("reference", reference)
    console.error("Paid but not yet settled, will retry", reference, message)
    throw err
  }

  const amount = attempt.amount_cents / 100
  await supabase.from("online_payment_attempts").update({ status: "settled", settled_at: new Date().toISOString(), last_error: null }).eq("reference", reference)
  const { error: orderError } = await supabase.from("online_orders").update({
    status: "paid",
    paid_at: transaction.paid_at || new Date().toISOString(),
    payment_reference: reference,
    payment_details: [{ provider: "paystack", method: "card", reference, amount }],
    total: amount,
  }).eq("id", orderId).eq("status", "pending_payment")
  // CDASH holds the settlement that matters; a stale collection record only
  // affects what the member's page says, and the next read retries nothing.
  if (orderError) console.error("Settled in CDASH but the collection record was not updated", orderId, reference, orderError)
  return { outcome: "settled", orderId }
}

async function refund(reference: string, orderId: string, exchangeId: string, reason: string, options: { cancelOrder: boolean }): Promise<SettlementOutcome> {
  const supabase = getSupabaseAdmin()
  // Claim the refund so the webhook and the return cannot both send one.
  const { data: claimed } = await supabase.from("online_payment_attempts")
    .update({ status: "refunding", last_error: reason })
    .eq("reference", reference)
    .in("status", ["initialized", "paid", "failed"])
    .select("reference")
    .maybeSingle()
  if (!claimed) return { outcome: "refunded", orderId, reason }

  if (options.cancelOrder) {
    // Only an order still waiting is closed: if it was settled by another
    // payment (a second checkout that also went through), it stays settled.
    // One the sweep already closed as unsettled is re-marked, so its page says
    // the card settlement went back rather than that nothing was settled.
    const { data: closed } = await supabase.from("online_orders")
      .update({ status: "cancelled", cancellation_reason: `Settlement refused: ${reason}` })
      .eq("id", orderId)
      .in("status", ["pending_payment", "expired"])
      .select("id")
      .maybeSingle()
    if (closed) await cancelExchange(exchangeId).catch((err) => console.error("CDASH exchange left pending after refund", exchangeId, err))
  }

  try {
    await confirmRefund(reference)
  } catch (err) {
    // The attempt stays `refunding`: the sweep looks for the refund, sends it if
    // there is none, and tells the team if it is still not on its way in an hour.
    await supabase.from("online_payment_attempts").update({ last_error: `Refund not confirmed: ${err instanceof Error ? err.message : err}` }).eq("reference", reference)
    console.error("REFUND NOT CONFIRMED: member was charged and the exchange was not settled", reference, err)
  }
  return { outcome: "refunded", orderId, reason }
}

/** `paystack_status` while a refund is on its way and nobody has to act. */
export const REFUND_ON_ITS_WAY = new Set(["refund_pending", "refund_processing"])

/**
 * Brings a refund up to date with Paystack, sending it if it was never made.
 * Only a refund Paystack has processed is `refunded`; until then the attempt is
 * `refunding`, with the refund's own status in `paystack_status`.
 *
 * A failed refund is not sent again: it failed for a reason a person has to
 * see, so the sweep tells the team. If they refund it by hand, the next look
 * finds that one. Safe to repeat. Throws when Paystack cannot answer.
 */
export async function confirmRefund(reference: string): Promise<"refunded" | "waiting" | "failed" | "unknown"> {
  const supabase = getSupabaseAdmin()
  const { data: attempt, error } = await supabase.from("online_payment_attempts")
    .select("reference, order_id, status, paystack_status, created_at")
    .eq("reference", reference)
    .maybeSingle()
  if (error) throw new SettlementError("Payment attempt could not be read", 503)
  if (!attempt || !["refunding", "refunded"].includes(attempt.status)) return "unknown"

  let status = (await findRefund(reference, attempt.created_at))?.status
  if (!status) {
    if (attempt.status === "refunded") return "refunded"
    // `reversed` with no refund listed: Paystack sent the money back itself.
    status = (await verifyTransaction(reference)).status === "reversed"
      ? "processed"
      : (await refundTransaction(reference, `DLC ${attempt.order_id}: exchange not settled`)).status || "pending"
  }

  if (status === "processed") {
    if (attempt.status !== "refunded") {
      await supabase.from("online_payment_attempts").update({ status: "refunded", paystack_status: "refund_processed", refunded_at: new Date().toISOString() }).eq("reference", reference)
    }
    return "refunded"
  }

  const paystackStatus = `refund_${status}`
  const waiting = REFUND_ON_ITS_WAY.has(paystackStatus)
  await supabase.from("online_payment_attempts").update({
    status: "refunding",
    paystack_status: paystackStatus,
    refunded_at: null,
    // Newly failed: the team hears about this even if it was told of the payment before.
    ...(!waiting && attempt.paystack_status !== paystackStatus ? { alerted_at: null, last_error: `Paystack refund is ${status}` } : {}),
  }).eq("reference", reference)
  return waiting ? "waiting" : "failed"
}

/**
 * Where Paystack sends the member back. Paystack appends ?reference=…, which the
 * exchange page uses to finish the settlement without waiting for the webhook.
 */
export function settlementReturnUrl(requestUrl: string, orderId: string) {
  const base = process.env.NEXT_PUBLIC_APP_URL?.trim() || new URL(requestUrl).origin
  return `${base.replace(/\/+$/, "")}/exchange/${orderId}`
}
