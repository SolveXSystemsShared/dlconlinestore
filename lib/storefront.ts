/**
 * The storefront's shelf rules, for the React pages (checkout, account).
 *
 * The static storefront in public/ does the same in `public/store.js`; the two
 * run in different places (plain script vs bundled React) so the rules are kept
 * twice. Change them together — a product must link to the same shelf and show
 * the same artwork wherever it appears.
 */
import type { CatalogProduct } from "./types"

type Shelf = { category: "flower" | "prerolls" | "wellness" | "more"; tier: string }

const TIERS: Array<{ slug: string; label: string; grades: string[] }> = [
  { slug: "outdoor", label: "Outdoor", grades: ["outdoor"] },
  { slug: "greenhouse", label: "Greenhouse", grades: ["greenhouse"] },
  { slug: "executive-greenhouse", label: "Executive Greenhouse", grades: ["executive greenhouse", "exec greenhouse"] },
  { slug: "indoor", label: "Indoor", grades: ["indoor"] },
  { slug: "hydro", label: "Hydro", grades: ["hydroponic", "hydro"] },
]

const fold = (value: string | null | undefined) => (value || "").trim().toLowerCase()
export const slugify = (value: string | null | undefined) =>
  fold(value).replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")

const tierForGrade = (grade: string | null) => TIERS.find((tier) => tier.grades.includes(fold(grade)))?.slug ?? null

type Placeable = Pick<CatalogProduct, "productType" | "grade"> & { slug?: string }

export function classify(product: Placeable): Shelf {
  const type = fold(product.productType)
  const tier = tierForGrade(product.grade)
  if (/flower|bud/.test(type) && tier) return { category: "flower", tier }
  if (/^pre-?rolls?$/.test(type) && tier) return { category: "prerolls", tier }
  if (/wellness/.test(type)) return { category: "wellness", tier: "wellness" }
  return { category: "more", tier: slugify(product.productType) }
}

// Every product type outside flower, prerolls and wellness, as its own
// collection, in the lounge row's order (moreShelves in public/store.js).
const MORE_ORDER = ["concentrates", "shooters", "moonsticks", "dabsticks", "edibles", "drinks", "vapes", "rolling-papers", "accessories", "dab-hits"]
export function moreShelves(products: Placeable[]): Array<{ slug: string; label: string }> {
  const types = new Map<string, string>()
  products.forEach((product) => {
    const place = classify(product)
    if (place.category === "more" && !types.has(place.tier)) types.set(place.tier, product.productType ?? "")
  })
  const rank = (slug: string) => { const i = MORE_ORDER.indexOf(slug); return i === -1 ? MORE_ORDER.length : i }
  return [...types.entries()]
    .sort(([a, labelA], [b, labelB]) => rank(a) - rank(b) || labelA.localeCompare(labelB))
    .map(([slug, label]) => ({ slug, label }))
}

const PREROLL_ART: Record<string, string> = {
  "blue-dream": "/assets/webp/prerolls/blue-dream.webp",
  "lemon-cherry-gelato": "/assets/webp/prerolls/lemon-cherry-gelato.webp",
  "midnight-kush": "/assets/webp/prerolls/midnight-kush.webp",
  "purple-haze": "/assets/webp/prerolls/purple-haze.webp",
}

const WELLNESS_ART: Array<[RegExp, string]> = [
  [/^ecs?-?3-5/, "/assets/webp/wellness/ec-3-5.webp"],
  [/^ecs?-?7-5/, "/assets/webp/wellness/ec-7-5.webp"],
  [/^ecs?-?30($|-)/, "/assets/webp/wellness/ec-30.webp"],
  [/neuro-?2600/, "/assets/webp/wellness/neuro-2600mg.webp"],
  [/neuro/, "/assets/webp/wellness/neuro-plus.webp"],
  [/pain-relax/, "/assets/webp/wellness/pain-relax.webp"],
  [/happy-pet/, "/assets/webp/wellness/happy-pet.webp"],
  [/balance/, "/assets/webp/wellness/natural-balance.webp"],
]

// Pack shots for individual products, keyed by the CDASH-synced product slug.
// The file is named after the slug: /assets/webp/products/<slug>.webp.
// Keep in step with PRODUCT_ART in public/store.js.
const PRODUCT_ART = new Set([
  "accessories-lifted-vape-battery-lifted-battery",
  "accessories-raw-drawstring-bag-black-raw",
  "accessories-raw-drawstring-bag-tan-raw",
  "accessories-raw-tray-key-chain-raw",
  "accessories-raw-wooden-pokers-raw",
  "drinks-coke-soft-drinks",
  "drinks-fanta-soft-drinks",
  "drinks-redbull-original-energy-drinks",
  "drinks-sprite-soft-drinks",
  "edibles-astroman-raspberry-gummy",
  "edibles-blaze-blocks",
  "edibles-buzz-pops-dlc",
  "edibles-caramel",
  "edibles-chocolate-chip-cookie",
  "edibles-chocolate-chip-cookies",
  "edibles-death-by-chocolate-cups",
  "edibles-fruity-pastilles",
  "edibles-fudge-bloom-bakery",
  "edibles-gummies-peach-watermelon-lucky-club",
  "edibles-gummy-bear-indica-dlc",
  "edibles-gummy-bears",
  "edibles-heart-stopper-gummies",
  "edibles-lifted-love-bites-150mg",
  "edibles-lifted-rainbow-stripz",
  "edibles-lifted-wacky-worms",
  "edibles-loaded-leaf-gummies",
  "edibles-mango-lollipop",
  "edibles-nano-infused-gummies-nugg-nano",
  "edibles-nougat-jane-s",
  "edibles-red-vine-stripz",
  "edibles-share-square-gummies",
  "edibles-stoned-pineapple-stoned-edibles",
  "edibles-strawberry-donut-jellies",
  "edibles-strawberry-lemonade-jane-s",
  "edibles-sugar-coated-gummies",
  "edibles-tangerine-gummies-gobbles",
  "edibles-tropical-sour-cubes",
  "edibles-tropical-sours-jane-s",
  "rolling-papers-black-classic-kingsize-3-cones-raw",
  "rolling-papers-black-raw-classic-1-1-4-size-6-cones-raw",
  "rolling-papers-black-raw-classic-connoisseur-king-size-slim-tips-raw",
  "rolling-papers-culture-paper-culture",
  "rolling-papers-mary-jane-cones-mary-jane",
  "rolling-papers-ocb-platinum-slim-ocb",
  "rolling-papers-raw-classic-connoisseur-1-1-4-tips-raw",
  "rolling-papers-raw-ethereal-raw",
  "vapes-amnesia-mountain-awaken-duo-2ml",
  "vapes-blood-orange-jackpot",
  "vapes-chocolope-nugg",
  "vapes-fuji-sugar-awaken-duo-2ml",
  "vapes-sour-slapper-awaken-duo-2ml",
  "vapes-super-lemon-haze-lifted",
  "vapes-white-widow-nugg-carts",
  "wellness-cbd-colorado-snow-cannabinoid-nutrition",
  "wellness-cbd-ecs-7-5-cannabinoid-nutrition",
  "wellness-cbd-ecs-900-cannabinoid-nutrition",
  "wellness-cbd-happy-pet-cannabinoid-nutrition",
  "wellness-cbd-pain-relax-cannabinoid-nutrition",
])

// Products that share another product's photo: the same gummies, listed by strain type.
const SHARED_ART: Record<string, string> = {
  "edibles-gummy-bears-hybrid": "edibles-gummy-bears",
  "edibles-gummy-bears-sativa": "edibles-gummy-bears",
}

// Bumped when artwork was swapped while browsers still kept images for a
// week, so those stored copies are skipped. Keep in step with ART_VERSION in
// public/store.js and public/script.js.
const ART_VERSION = "2026-12-30"

function artFor(product: Placeable & Pick<CatalogProduct, "name">): string | null {
  const shot = product.slug && (PRODUCT_ART.has(product.slug) ? product.slug : SHARED_ART[product.slug])
  if (shot) return `/assets/webp/products/${shot}.webp`
  if (/moonstick|dabstick/.test(fold(product.productType))) return "/assets/webp/moonsticks/indoor.webp"
  // The DLC tube, for shooters graded by tier; other brands' packs look different.
  if (/^shooters?$/.test(fold(product.productType)) && tierForGrade(product.grade)) return "/assets/webp/shooters/dlc-shooter.webp"
  const { category, tier } = classify(product)
  const key = slugify(product.name)
  if (category === "flower") return `/assets/webp/flower/${tier}.webp`
  if (category === "prerolls") return PREROLL_ART[key] ?? `/assets/webp/preroll-tiers/${tier}.webp`
  if (category === "wellness") return WELLNESS_ART.find(([pattern]) => pattern.test(key))?.[1] ?? null
  return null
}

export function imageFor(product: Placeable & Pick<CatalogProduct, "name" | "imageUrl">): string | null {
  if (product.imageUrl) return product.imageUrl
  const art = artFor(product)
  return art ? `${art}?v=${ART_VERSION}` : null
}

export function productUrl(product: Placeable & Pick<CatalogProduct, "id">) {
  const { category, tier } = classify(product)
  return `/product.html?category=${encodeURIComponent(category)}&tier=${encodeURIComponent(tier)}&id=${encodeURIComponent(product.id)}`
}

/** "Greenhouse · Buds/Flower" — the line under a product name. */
export function shelfLabel(product: Placeable) {
  const { category, tier } = classify(product)
  if (category === "flower" || category === "prerolls") return `${TIERS.find((t) => t.slug === tier)?.label} · ${category === "flower" ? "Flower" : "Preroll"}`
  return [product.productType, product.grade].filter(Boolean).join(" · ")
}
