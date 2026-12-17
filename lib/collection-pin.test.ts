import { describe, expect, it } from "vitest"
import { parsePin } from "./store-settings"
import { mapsToStore, uberToStore } from "@/components/collection-point"

const point = { name: "DLC MID", address: "1 Scale End, Midrand", phone: null, latitude: -25.9921, longitude: 28.1287 }

describe("uberToStore", () => {
  it("sends the pin as the drop-off, with the name and address as its label", () => {
    const url = new URL(uberToStore(point))
    expect(url.searchParams.get("dropoff[latitude]")).toBe("-25.9921")
    expect(url.searchParams.get("dropoff[longitude]")).toBe("28.1287")
    expect(url.searchParams.get("dropoff[nickname]")).toBe("DLC MID")
    expect(url.searchParams.get("dropoff[formatted_address]")).toBe("1 Scale End, Midrand")
    expect(url.searchParams.get("pickup")).toBe("my_location")
  })

  it("without a pin sends no coordinates rather than made-up ones", () => {
    const url = new URL(uberToStore({ ...point, latitude: null, longitude: null }))
    expect(url.searchParams.has("dropoff[latitude]")).toBe(false)
  })
})

describe("mapsToStore", () => {
  it("points at the pin when there is one", () => {
    expect(mapsToStore(point)).toContain(encodeURIComponent("-25.9921,28.1287"))
  })
})

describe("parsePin", () => {
  it("reads what Google Maps copies, and Maps links", () => {
    expect(parsePin("-25.99213, 28.12874")).toEqual({ latitude: -25.99213, longitude: 28.12874 })
    expect(parsePin("https://www.google.com/maps/@-25.99213,28.12874,17z")).toEqual({ latitude: -25.99213, longitude: 28.12874 })
    expect(parsePin("https://maps.google.com/?q=-25.99213,28.12874")).toEqual({ latitude: -25.99213, longitude: 28.12874 })
  })

  it("refuses text that is not a pin", () => {
    expect(parsePin("1 Scale End Midrand")).toBeNull()
    expect(parsePin("95, 200")).toBeNull()
  })
})
