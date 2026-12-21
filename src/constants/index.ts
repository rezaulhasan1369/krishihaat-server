export const ROLES = ["user", "operator", "admin"] as const;
export type Role = (typeof ROLES)[number];

export const ACCOUNT_STATUSES = ["active", "suspended"] as const;
export const CROP_CATEGORIES = ["Fruit", "Vegetable", "Rice & Grain", "Fish", "Honey & Dairy", "Spice"] as const;
export type CropCategory = (typeof CROP_CATEGORIES)[number];

/** Persisted batch statuses. sold_out / harvest_closed are DERIVED presentation states and are never stored. */
export const BATCH_STATUSES = ["open", "dispatched", "delivered", "cancelled"] as const;
export type BatchStatus = (typeof BATCH_STATUSES)[number];
export const BATCH_TRANSITIONS: Record<BatchStatus, readonly BatchStatus[]> = {
  open: ["dispatched", "cancelled"],
  dispatched: ["delivered"],
  delivered: [],
  cancelled: [],
};

export const ORDER_STATUSES = ["pending", "confirmed", "dispatched", "delivered", "failed", "cancelled"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];
export const PAYMENT_STATES = ["unpaid", "paid", "refund_pending", "refunded"] as const;
export type PaymentState = (typeof PAYMENT_STATES)[number];

/** INITIATED is internal (gateway session created, no result yet). The UI only knows VALID/FAILED/CANCELLED. */
export const GATEWAY_STATUSES = ["INITIATED", "VALID", "FAILED", "CANCELLED"] as const;
export type GatewayStatus = (typeof GATEWAY_STATUSES)[number];
/**
 * Refund lifecycle (never inferred, never automatic):
 *  none     – no refund involved
 *  pending  – refund REQUIRED: money was captured that is not owed (duplicate/unallocated/cancelled batch); nothing has been refunded yet
 *  recorded – an administrator entered a refund reference MANUALLY. This is NOT gateway evidence.
 *  refunded – the payment gateway itself confirmed the refund (verified server-to-server). The only state that may be shown as "refunded".
 */
export const REFUND_STATUSES = ["none", "pending", "recorded", "refunded"] as const;
export const REFUND_EVIDENCE = ["none", "manual", "gateway"] as const;

export const CURRENCY = "BDT";
/** SSLCOMMERZ documents the accepted transaction amount as 10.00 – 500000.00 BDT (developer.sslcommerz.com/doc/v4). Outside it the gateway cannot take a payment. */
export const PAYMENT_MIN_BDT = 10;
export const PAYMENT_MAX_BDT = 500000;
export const paymentLimitMessage = (amount: number) => `The order total must be between ৳${PAYMENT_MIN_BDT} and ৳${PAYMENT_MAX_BDT.toLocaleString("en-US")} (the payment gateway's transaction limits); this order would be ৳${amount}.`;
export const MAX_PER_PAGE = 50;
export const DEFAULT_PER_PAGE = 9;

export const DISTRICTS = [
  "Bagerhat","Bandarban","Barguna","Barishal","Bhola","Bogura","Brahmanbaria","Chandpur","Chattogram","Chuadanga",
  "Cox's Bazar","Cumilla","Dhaka","Dinajpur","Faridpur","Feni","Gaibandha","Gazipur","Gopalganj","Habiganj",
  "Jamalpur","Jashore","Jhalokathi","Jhenaidah","Joypurhat","Khagrachari","Khulna","Kishoreganj","Kurigram","Kushtia",
  "Lakshmipur","Lalmonirhat","Madaripur","Magura","Manikganj","Meherpur","Moulvibazar","Munshiganj","Mymensingh","Naogaon",
  "Narail","Narayanganj","Narsingdi","Natore","Netrokona","Nilphamari","Noakhali","Pabna","Panchagarh","Patuakhali",
  "Pirojpur","Rajbari","Rajshahi","Rangamati","Rangpur","Satkhira","Shariatpur","Sherpur","Sirajganj","Sunamganj",
  "Sylhet","Tangail","Thakurgaon","Chapai Nawabganj",
] as const;

/** Where a payment record came from. Only "sandbox" and "live" are gateway-verified; "synthetic" is seed/demo data. */
export const PAYMENT_SOURCES = ["synthetic", "sandbox", "live"] as const;
export type PaymentSource = (typeof PAYMENT_SOURCES)[number];
/**
 * What happened to money the gateway reports as captured (gatewayStatus = VALID):
 *  allocated   - this payment confirmed the order and committed the inventory (at most one per order)
 *  duplicate   - captured, but the order was already paid by another attempt -> refund/reconciliation required
 *  unallocated - captured, but could not be applied (inventory/operator/order no longer eligible, amount mismatch) -> refund required
 *  none        - nothing captured (initiated / failed / cancelled)
 */
export const ALLOCATIONS = ["none", "allocated", "duplicate", "unallocated", "held"] as const;
export type Allocation = (typeof ALLOCATIONS)[number];

/** Revenue definitions. Verified = gateway-captured, allocated to an order, not refunded, not synthetic. Demo = the same for seeded rows. */
export const VERIFIED_REVENUE = { gatewayStatus: "VALID", allocation: "allocated", refundStatus: "none", source: { $ne: "synthetic" } } as const;
export const DEMO_REVENUE = { gatewayStatus: "VALID", allocation: "allocated", refundStatus: "none", source: "synthetic" } as const;
