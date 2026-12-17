"use client"

import { useEffect, useState } from "react"
import Link from "next/link"

type Store = { id: string; name: string }
type Pin = { latitude: number; longitude: number; address: string | null; name: string | null }

/**
 * Director control for online fulfilment.
 *
 * Which store fulfils online orders decides three things at once: whose pending
 * queue every order lands in, which shelf the catalogue advertises, and which
 * store new online registrations are attached to. It used to be an environment
 * variable, which meant a redeploy — and not by a director.
 */
export default function FulfilmentSettingsPage() {
  const [stores, setStores] = useState<Store[]>([])
  const [selected, setSelected] = useState("")
  const [message, setMessage] = useState("")
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [savedPin, setSavedPin] = useState<Pin | null>(null)
  const [pin, setPin] = useState("")
  const [pinAddress, setPinAddress] = useState("")
  const [pinName, setPinName] = useState("")

  useEffect(() => {
    fetch("/api/settings/fulfilment-store")
      .then(async (response) => ({ ok: response.ok, data: await response.json() }))
      .then(({ ok, data }) => {
        if (!ok) return setError(data.error || "Could not load this setting")
        setStores(data.stores as Store[])
        setSelected(data.fulfillmentStoreId || "")
        setSavedPin(data.pin || null)
        setPinAddress(data.pin?.address || "")
        setPinName(data.pin?.name || "")
      })
      .catch(() => setError("Could not load this setting"))
      .finally(() => setLoading(false))
  }, [])

  async function save() {
    setSaving(true); setMessage(""); setError("")
    try {
      const response = await fetch("/api/settings/fulfilment-store", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ storeId: selected, pin, pinAddress, pinName }) })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || "Could not save")
      setSavedPin(data.pin || null)
      setPin("")
      setMessage(data.pin ? `Online orders now go to ${data.storeName}, and Uber drops members at its map pin.` : `Online orders now go to ${data.storeName}. Add its map pin so Uber can find it.`)
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Could not save")
    } finally { setSaving(false) }
  }

  return (
    <main className="shell">
      <header className="topbar"><Link className="brand-logo" href="/"><img src="/assets/dlc-logo-black.png" alt="DLC" /></Link><Link className="button secondary" href="/">Back to store</Link></header>
      <section className="content">
        <div className="section-heading"><div><h2>Online fulfilment</h2><p>The store that picks, packs and settles every online order.</p></div></div>
        <div className="card" style={{ maxWidth: 480 }}>
          {loading && <p className="empty">Loading…</p>}
          {!loading && !error && (
            <>
              <div className="field">
                <label htmlFor="store">Fulfilment store</label>
                <select id="store" value={selected} onChange={(event) => setSelected(event.target.value)}>
                  <option value="">Choose a store…</option>
                  {stores.map((store) => <option key={store.id} value={store.id}>{store.name}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="pin">Map pin for Uber</label>
                <input id="pin" value={pin} onChange={(event) => setPin(event.target.value)} placeholder={savedPin ? `${savedPin.latitude}, ${savedPin.longitude}` : "-25.99, 28.12"} inputMode="decimal" autoComplete="off" />
                <small>{savedPin ? "Saved. Paste a new pin only to change it." : "Not set. Members' Uber opens with no destination until it is."} In Google Maps, right-click the store&apos;s entrance, click the numbers at the top to copy them, and paste them here.</small>
              </div>
              <div className="field">
                <label htmlFor="pinAddress">Address shown in Uber <small>(optional)</small></label>
                <input id="pinAddress" value={pinAddress} onChange={(event) => setPinAddress(event.target.value)} placeholder="Street, suburb, city" maxLength={300} />
              </div>
              <div className="field">
                <label htmlFor="pinName">Name members see <small>(optional)</small></label>
                <input id="pinName" value={pinName} onChange={(event) => setPinName(event.target.value)} placeholder={stores.find((store) => store.id === selected)?.name || "Down Low Cannabis"} maxLength={80} />
                <small>Shown on the bag, the exchange page and as the drop-off name in Uber. Leave it empty to use the store&apos;s name in CDASH.</small>
              </div>
              <p className="notice">Changing this moves the pending queue, the catalogue and new online registrations to the store you pick. It takes effect within a minute.</p>
              <button className="button" onClick={save} disabled={saving || !selected}>{saving ? "Saving…" : "Save"}</button>
            </>
          )}
          {message && <p className="notice">{message}</p>}
          {error && <p className="error">{error}</p>}
        </div>
      </section>
    </main>
  )
}
