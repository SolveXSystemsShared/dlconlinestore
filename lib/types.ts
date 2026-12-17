export type CatalogProduct = {
  id: string
  slug: string
  name: string
  productType: string
  grade: string | null
  /** From CDASH inventory. Sparse — only ~a fifth of stock carries one. */
  brand: string | null
  /** From CDASH inventory_items.strain_type, where recorded. */
  strainType: "indica" | "sativa" | "hybrid" | null
  /** Measured amount per item (edibles, wellness), where recorded. */
  mgAmount: number | null
  description: string | null
  imageUrl: string | null
  price: number
  availableQuantity: number
  storeId: string | null
}

export type CartLine = CatalogProduct & { quantity: number }

/** The store online exchange requests are collected from (CDASH `stores`). */
/** Where members collect. latitude/longitude are the director-set map pin; without them Uber cannot set the drop-off. */
export type CollectionPoint = { name: string; address: string | null; phone: string | null; latitude: number | null; longitude: number | null }

/**
 * The member's own details.
 *
 * `editable` is false for CDASH staff who shop on a `users.member_number` and
 * have no `members` row — there is nothing to edit, and inventing one from the
 * storefront would create a membership record nobody applied for.
 */
export type MemberProfile = {
  memberId: string
  name: string
  source: "member" | "staff"
  role: string | null
  editable: boolean
  email: string | null
  mobileNumber: string | null
  residentialAddress: string | null
  dateOfBirth: string | null
  memberSince: string | null
  marketingOptIn: boolean | null
}

/** One exchange request in the member's history. Deliberately carries no credits or totals. */
export type OrderSummary = {
  id: string
  orderNumber: string
  status: string
  createdAt: string
  itemCount: number
  items: Array<{ name: string; type: string; grade: string | null; quantity: number }>
}

/**
 * The checkout total as CDASH computed it.
 *
 * Both channels come back because §7 rule 2 gives ONE membership discount and it
 * matches how the member pays — online, that is only known at the door. Where
 * only one figure fits, show the card one: it is the smaller discount at every
 * tier, so it can never under-quote.
 */
export type CheckoutQuoteChannel = {
  channel: "card" | "cash"
  goodsTotal: number
  deliveryFee: number
  amountDue: number
  memberDiscountPercent: number
  memberDiscountAmount: number
  creditsApplied: number
  pointsEarned: number
}

export type CheckoutQuote = {
  tier: { key: string; name: string } | null
  gross: number
  credits: { balance: number; maxOnThisBasket: number; basketCapPercent: number }
  card: CheckoutQuoteChannel
  cash: CheckoutQuoteChannel
  /** Always false — prices come from our catalogue, so a quote is a preview. */
  authoritative: boolean
}
