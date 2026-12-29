import { NextRequest, NextResponse } from "next/server"
import { isPaystackSignature } from "@/lib/paystack"
import { MAX_WEBHOOK_BODY, readTextBody } from "@/lib/request-body"
import { completeSettlement, confirmRefund } from "@/lib/settlement"

/**
 * Paystack's webhook — the reliable path to settlement.
 *
 * The member's return to /exchange/:id usually settles first, but a closed tab
 * or a dropped connection must not leave a paid request unsettled, so this
 * does the same thing. The body is only a hint: `completeSettlement` looks the
 * reference up with Paystack before anything moves, and CDASH checks again.
 *
 * Refund events work the same way: they only prompt `confirmRefund` to ask
 * Paystack how the refund stands. The settlement sweep asks too, so a missed
 * one is picked up there.
 *
 * Answers 200 once handled (or for events we ignore) and 5xx for a temporary
 * failure, so Paystack retries it.
 *
 * Point the Paystack dashboard's webhook URL at https://<store>/api/webhooks/paystack.
 */
export async function POST(request: NextRequest) {
  const body = await readTextBody(request, MAX_WEBHOOK_BODY)
  if (!body.ok) return body.response
  const raw = body.data
  let signed = false
  try {
    signed = isPaystackSignature(raw, request.headers.get("x-paystack-signature"))
  } catch (error) {
    console.error("Paystack webhook received but Paystack is not configured", error)
    return NextResponse.json({ error: "Not configured" }, { status: 503 })
  }
  if (!signed) return NextResponse.json({ error: "Invalid signature" }, { status: 401 })

  // Signed but unreadable is a bad request, not a crash.
  let event: { event?: string; data?: { reference?: string; transaction_reference?: string } }
  try {
    event = JSON.parse(raw)
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 })
  }
  if (!event || typeof event !== "object") return NextResponse.json({ error: "Invalid JSON" }, { status: 400 })

  if (event.event?.startsWith("refund.") && event.data?.transaction_reference) {
    try {
      return NextResponse.json({ ok: true, refund: await confirmRefund(event.data.transaction_reference) })
    } catch (error) {
      console.error("Paystack webhook could not confirm a refund yet", event.data.transaction_reference, error)
      return NextResponse.json({ error: "Refund not confirmed, retry" }, { status: 503 })
    }
  }
  if (event.event !== "charge.success" || !event.data?.reference) return NextResponse.json({ ok: true, ignored: event.event })

  try {
    const result = await completeSettlement(event.data.reference)
    return NextResponse.json({ ok: true, ...result })
  } catch (error) {
    console.error("Paystack webhook could not settle yet", event.data.reference, error)
    return NextResponse.json({ error: "Settlement pending, retry" }, { status: 503 })
  }
}
