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
export const PAYMENT_STATES = ["unpaid", "paid", "refund_pending"] as const;
export type PaymentState = (typeof PAYMENT_STATES)[number];

/** INITIATED is internal (gateway session created, no result yet). The UI only knows VALID/FAILED/CANCELLED. */
export const GATEWAY_STATUSES = ["INITIATED", "VALID", "FAILED", "CANCELLED"] as const;
export type GatewayStatus = (typeof GATEWAY_STATUSES)[number];
export const REFUND_STATUSES = ["none", "pending", "refunded"] as const;

export const CURRENCY = "BDT";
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
