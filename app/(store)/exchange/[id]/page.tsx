import { notFound } from "next/navigation"
import { getSupabaseAdmin } from "@/lib/supabase-admin"
import { credits, exchangeStatus } from "@/lib/format"
import { getMemberAccess } from "@/lib/member-access"
import { activeMemberFor } from "@/lib/member-session"
import { StoreFooter, StoreHeader } from "@/components/store-header"
import { CollectionPointCard } from "@/components/collection-point"
import { SettlePanel } from "@/components/settle-panel"
import { LiveRefresh } from "@/components/live-refresh"
import { SettledCelebration } from "@/components/settled-celebration"
import { OrderUberCard } from "@/components/order-uber"
import { getCollectionPoint } from "@/lib/store-settings"
import { UNSETTLED_REASON, maybeRunSettlementSweep } from "@/lib/settlement-sweep"
import { after } from "next/server"

export const dynamic = "force-dynamic"

/**
 * An exchange request: settlement straight after sending, the confirmation once
 * settled, and the detail page from the member's history.
 *
 * Every online request is settled by card through Paystack before the team
 * prepares it. Until then this page is where the member settles — and where
 * Paystack sends them back, with ?reference=…, to finish it.
 */
export default async function OrderPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ reference?: string }> }) {
  const [{ id }, { reference }] = await Promise.all([params, searchParams])
  const access = await getMemberAccess()
  if (!access.ageConfirmed || !access.memberId) notFound()
  // A membership stopped in CDASH sees nothing, even with a cookie that is still signed.
  if (!(await activeMemberFor(access.memberId, { fresh: true }))) notFound()
  const supabase = getSupabaseAdmin()
  const [{ data: order }, collectionPoint] = await Promise.all([
    supabase
      .from("online_orders")
      .select("id, order_number, status, member_name, created_at, total, paid_at, cancellation_reason, online_order_items(product_type, strain_name, grade, quantity)")
      .eq("id", id)
      .eq("member_id", access.memberId)
      .maybeSingle(),
    getCollectionPoint(),
  ])
  if (!order) notFound()
  after(maybeRunSettlementSweep)

  // Paystack has the money but CDASH has not settled yet (the webhook retries
  // that). Offering "Settle" again here would invite a second charge.
  const { data: cardIn } = order.status === "pending_payment"
    ? await supabase.from("online_payment_attempts").select("reference").eq("order_id", order.id).eq("status", "paid").limit(1).maybeSingle()
    : { data: null }

  type Line = { product_type: string; strain_name: string; grade: string | null; quantity: number }
  const lines = (order.online_order_items || []) as Line[]
  const when = (value: string) => new Date(value).toLocaleString("en-ZA", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
  const status = String(order.status)
  const awaiting = status === "pending_payment"
  const settled = !awaiting && status !== "cancelled" && status !== "expired"
  const returned = status === "cancelled" && String(order.cancellation_reason || "").startsWith("Settlement refused")
  const timedOut = status === "expired" && order.cancellation_reason === UNSETTLED_REASON
  // The team moves a settled exchange on in CDASH: paid → preparing → ready → completed.
  const preparing = status === "preparing"
  const ready = status === "ready"
  const collected = status === "completed" || status === "out_for_delivery"
  const stage = collected ? 4 : ready ? 3 : preparing ? 2 : settled ? 1 : 0
  const total = Number(order.total) || 0

  const hero = awaiting
    ? { kicker: `EXCHANGE REQUEST · ${when(order.created_at)}`, title: <>Settle to<br />send it.</>, sub: `Thanks, ${order.member_name}. Settle by card within 2 hours to send your request to the DLC team. They start preparing it as soon as it is settled.` }
    : collected
      ? { kicker: "COLLECTED", title: <>All<br />yours.</>, sub: `Thanks, ${order.member_name}. Your exchange has been handed over. Enjoy, and thank you for being a member.` }
      : ready
        ? { kicker: "READY FOR COLLECTION", title: <>Packed and<br />waiting.</>, sub: `Your exchange is packed and waiting at the lounge. If your Uber is not on its way yet, order it now and type member ID ${access.memberId} in the note to the driver.` }
        : preparing
          ? { kicker: "BEING PACKED", title: <>Packing it<br />now.</>, sub: `The DLC team is packing your exchange. Order your Uber to the lounge now and type member ID ${access.memberId} in the note to the driver.` }
          : settled
            ? { kicker: `APPROVED · ${when(order.paid_at || order.created_at)}`, title: <>Approved.<br />Order your Uber.</>, sub: `Thanks, ${order.member_name}. Your card settlement is approved and your exchange is with the DLC team. Order your Uber to the lounge now and type your member ID in the note to the driver.` }
      : { kicker: `EXCHANGE REQUEST · ${exchangeStatus(status).toUpperCase()}`, title: <>Request<br />closed.</>, sub: returned ? "We could not complete this exchange, so your card settlement has been returned to your card. It can take a few working days to show. Please send a new request." : timedOut ? "This exchange request was not settled within 2 hours, so it was closed and nothing was settled. Your items are not held for you. Send a new request from your bag whenever you are ready." : "This exchange request was closed. Send a new request from your bag whenever you are ready." }

  return (
    <div className="sf">
      <StoreHeader />
      <main className="sf-main" id="main-content">
        <nav className="sf-crumbs" aria-label="Breadcrumb"><a href="/account">ACCOUNT</a><span>/</span><strong>EXCHANGE {order.order_number}</strong></nav>
        <section className="sf-hero">
          <div>
            <p className="sf-kicker">{hero.kicker}</p>
            <h1 className="sf-title">{hero.title}</h1>
            <p className="sf-sub">{hero.sub}</p>
          </div>
          <div className="sf-hero-stats">
            <div className="sf-stat"><span>Exchange number</span><strong>{order.order_number}</strong></div>
            {total > 0 && <div className="sf-stat"><span>{settled ? "Settled" : "To settle"}</span><strong>{credits(total)}</strong></div>}
          </div>
        </section>
        <div className="sf-body sf-confirm">
          <section className="sf-panel" aria-labelledby="nextTitle">
            <div className="sf-panel-head"><h2 id="nextTitle">{awaiting ? "Settle by card" : "What happens next"}</h2></div>
            {settled && !collected && <OrderUberCard memberId={access.memberId} point={collectionPoint} packed={ready} />}
            {awaiting && <div style={{ marginBottom: 20 }}><SettlePanel orderId={order.id} amountDue={total > 0 ? total : null} returnedReference={reference || null} cardReceived={Boolean(cardIn)} /></div>}
            <div className="sf-steps">
              {[
                ["Settled by card", "Settled online through Paystack. Nothing is settled at hand-over."],
                ["Order your Uber", "Straight after approval. Type your member ID in the note to the driver. We do not deliver."],
                ["Packed", "The DLC team packs your exchange and marks it ready for collection."],
                ["Hand-over", "The team checks your member ID, then hands your exchange to you or your Uber driver."],
              ].map(([title, detail], index) => <div key={title} className={stage > index ? "is-done" : undefined}><b>{stage > index ? "✓" : `0${index + 1}`}</b><p style={{ margin: 0 }}><strong>{title}</strong><span>{detail}</span></p></div>)}
            </div>
            <div style={{ marginTop: 16 }}><CollectionPointCard point={collectionPoint} /></div>
          </section>
          {settled && !collected && <LiveRefresh />}
          {awaiting && cardIn && <LiveRefresh everyMs={15_000} />}
          {settled && <SettledCelebration orderId={order.id} />}
          <aside className="sf-panel" aria-labelledby="itemsTitle">
            <div className="sf-panel-head"><h2 id="itemsTitle">You requested</h2><span className="sf-badge sf-badge--blue"><i />{exchangeStatus(status)}</span></div>
            {lines.length === 0
              ? <p className="sf-hint">The items for this request are held by the DLC team.</p>
              : lines.map((line, index) => <div className="sf-sumrow" key={index}><span>{line.strain_name}<br /><small style={{ color: "var(--sf-muted)" }}>{[line.product_type, line.grade].filter(Boolean).join(" · ")}</small></span><strong>× {Number(line.quantity)}</strong></div>)}
            <p className="sf-fineprint">Online exchanges are settled by card at your member card discount. DLC Credits and the cash discount apply in the lounge.</p>
            <div className="sf-actions" style={{ marginTop: 16 }}><a className="sf-cta" href="/index.html?home=1">Continue browsing</a><a className="sf-ghost" href="/account?tab=exchanges">View my exchanges</a></div>
          </aside>
        </div>
      </main>
      <StoreFooter />
    </div>
  )
}
