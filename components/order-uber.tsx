"use client"

import { useState } from "react"
import type { CollectionPoint } from "@/lib/types"
import { uberToStore } from "@/components/collection-point"

/**
 * Shown once a card settlement is approved: the member ID to type into Uber and
 * the button to order it.
 *
 * Uber shows the rider's account name, not their DLC member ID, and its link
 * cannot fill in the note to the driver. So the member ID is shown large, with
 * a copy button, and the member is told to type it in the note. Staff check
 * that member ID at hand-over, whoever collects.
 */
export function OrderUberCard({ memberId, point, packed }: { memberId: string; point: CollectionPoint | null; packed: boolean }) {
  const [copied, setCopied] = useState(false)

  async function copy() {
    try {
      await navigator.clipboard.writeText(memberId)
      setCopied(true)
      setTimeout(() => setCopied(false), 2500)
    } catch {
      setCopied(false)
    }
  }

  return <section className="sf-approved" aria-labelledby="approvedTitle">
    <small id="approvedTitle">{packed ? "PACKED AND READY FOR COLLECTION" : "CARD SETTLEMENT APPROVED"}</small>
    <p>{packed ? "Your exchange is waiting at the lounge." : "Your exchange request is with the DLC team."} Order your Uber to the lounge now. Uber shows your account name, not your member ID, so type this member ID in the note to the driver.</p>
    <div className="sf-memberid">
      <span>YOUR MEMBER ID</span>
      <strong>{memberId}</strong>
      <button type="button" className="sf-ghost" onClick={copy} aria-live="polite">{copied ? "Copied" : "Copy"}</button>
    </div>
    <div className="sf-actions">
      {point
        ? <a className="sf-cta" href={uberToStore(point)} target="_blank" rel="noopener noreferrer">Order your Uber now <span>→</span></a>
        : <a className="sf-cta" href="https://m.uber.com/ul/" target="_blank" rel="noopener noreferrer">Order your Uber now <span>→</span></a>}
    </div>
    <p className="sf-fineprint">The team checks this member ID before handing over your exchange, to you or your Uber driver. Collecting in person? Bring your ID.</p>
  </section>
}
