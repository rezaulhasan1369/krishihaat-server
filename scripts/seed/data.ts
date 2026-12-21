/**
 * DEMONSTRATION DATA for the KrishiHaat assignment. Invented people, farms and orders (".example" e-mail domains),
 * ported from the approved CP-02 frontend fixtures. Every seeded document carries isDemo: true and every seeded payment
 * is synthetic: true - none of it is a real, gateway-verified transaction.
 */
import type { BatchStatus, CropCategory } from "../../src/constants";

export const SEED_NS = "krishihaat-demo-v1";

export const cropRows: { key: string; name: string; category: CropCategory; image: string; season: string; description: string; active: boolean }[] = [
  { key: "c-himsagar", name: "Himsagar Mango", category: "Fruit", image: "/images/crop-mango.webp", season: "May – July", description: "Fibre-free, fragrant mangoes from the Rajshahi belt.", active: true },
  { key: "c-langra", name: "Langra Mango", category: "Fruit", image: "/images/crop-mango.webp", season: "June – August", description: "Late-season green-skinned mango with a tangy finish.", active: true },
  { key: "c-litchi", name: "Litchi", category: "Fruit", image: "/images/crop-litchi.webp", season: "May – June", description: "Juicy Bombai-type litchi, picked at first blush.", active: true },
  { key: "c-pineapple", name: "Pineapple", category: "Fruit", image: "/images/crop-pineapple.webp", season: "June – September", description: "Honey Queen pineapples from the northern hills.", active: true },
  { key: "c-guava", name: "Guava", category: "Fruit", image: "/images/crop-guava.webp", season: "August – December", description: "Crisp Kazi guava from the Pirojpur orchards.", active: true },
  { key: "c-chinigura", name: "Chinigura Rice", category: "Rice & Grain", image: "/images/crop-rice.webp", season: "November – January", description: "Aromatic small-grain rice, hand-sorted after harvest.", active: true },
  { key: "c-honey", name: "Sundarbans Honey", category: "Honey & Dairy", image: "/images/crop-honey.webp", season: "April – June", description: "Wild-flower honey gathered by licensed collectors.", active: true },
  { key: "c-mustard", name: "Mustard", category: "Spice", image: "/images/crop-mustard.webp", season: "January – March", description: "Mustard seed for cold-pressed oil and cooking.", active: true },
  { key: "c-hilsa", name: "Hilsa", category: "Fish", image: "/images/crop-hilsa.webp", season: "July – October", description: "River hilsa landed and iced within hours.", active: true },
  { key: "c-potato", name: "Potato", category: "Vegetable", image: "/images/crop-potato.webp", season: "January – March", description: "Cold-storage ready Diamond potato.", active: true },
  { key: "c-tomato", name: "Tomato", category: "Vegetable", image: "/images/crop-tomato.webp", season: "December – February", description: "Winter tomatoes, vine-ripened.", active: true },
  { key: "c-turmeric", name: "Turmeric", category: "Spice", image: "/images/crop-turmeric.webp", season: "December – February", description: "Fresh turmeric roots, sun-cured on request.", active: false },
];

export const userRows: { key: string; name: string; email: string; role: "user" | "operator" | "admin"; phone: string; district: string; address: string; farmName?: string; verified?: boolean; joinedDaysAgo: number }[] = [
  { key: "u-admin", name: "Nusrat Jahan", email: "admin@krishihaat.example", role: "admin", phone: "01700-000001", district: "Dhaka", address: "Platform office (demo)", joinedDaysAgo: 400 },
  { key: "u-buyer", name: "Tahmina Akter", email: "tahmina@buyer.example", role: "user", phone: "01700-000101", district: "Dhaka", address: "House 12, Road 5, Dhanmondi", joinedDaysAgo: 120 },
  { key: "u-buyer2", name: "Imran Hossain", email: "imran@buyer.example", role: "user", phone: "01700-000102", district: "Chattogram", address: "Flat 4B, Agrabad C/A", joinedDaysAgo: 90 },
  { key: "u-buyer3", name: "Sadia Rahman", email: "sadia@buyer.example", role: "user", phone: "01700-000103", district: "Sylhet", address: "Zindabazar Lane 3", joinedDaysAgo: 60 },
  { key: "u-buyer4", name: "Rafiq Uddin", email: "rafiq@buyer.example", role: "user", phone: "01700-000104", district: "Khulna", address: "Sonadanga R/A, Block C", joinedDaysAgo: 35 },
  { key: "u-buyer5", name: "Nadia Sultana", email: "nadia@buyer.example", role: "user", phone: "01700-000105", district: "Rajshahi", address: "Shaheb Bazar, Ward 7", joinedDaysAgo: 2 },
  { key: "u-op1", name: "Abdul Karim", email: "karim@farm.example", role: "operator", phone: "01700-000201", district: "Rajshahi", address: "Godagari Upazila", farmName: "Padma Orchard Collective", verified: true, joinedDaysAgo: 300 },
  { key: "u-op2", name: "Rokeya Begum", email: "rokeya@farm.example", role: "operator", phone: "01700-000202", district: "Dinajpur", address: "Birampur Upazila", farmName: "Teesta Valley Growers", verified: true, joinedDaysAgo: 250 },
  { key: "u-op3", name: "Shafiqul Islam", email: "shafiq@farm.example", role: "operator", phone: "01700-000203", district: "Satkhira", address: "Shyamnagar", farmName: "Sundari Honey Collectors", verified: true, joinedDaysAgo: 210 },
  { key: "u-op4", name: "Mizanur Rahman", email: "mizan@farm.example", role: "operator", phone: "01700-000204", district: "Pirojpur", address: "Nazirpur", farmName: "Baleshwar Guava Farms", verified: true, joinedDaysAgo: 160 },
  { key: "u-op5", name: "Farhana Yasmin", email: "farhana@farm.example", role: "operator", phone: "01700-000205", district: "Bogura", address: "Shibganj", farmName: "Karatoya Harvest Group", verified: false, joinedDaysAgo: 8 },
  { key: "u-op6", name: "Joynal Abedin", email: "joynal@farm.example", role: "operator", phone: "01700-000206", district: "Barishal", address: "Mehendiganj", farmName: "Meghna Catch Cooperative", verified: false, joinedDaysAgo: 4 },
];

type B = [key: string, cropKey: string, title: string, district: string, harvestOffsetDays: number, totalKg: number, soldKg: number, price: number, min: number, delivery: number, status: BatchStatus, op: string, desc: string];
export const batchRows: B[] = [
  ["b-001", "c-himsagar", "Rajshahi Himsagar – Orchard Pick", "Rajshahi", 12, 800, 310, 145, 5, 120, "open", "u-op1", "Tree-ripened Himsagar mangoes picked at dawn from our Godagari orchards. Graded by size, packed in ventilated crates."],
  ["b-002", "c-langra", "Langra Late-Season Lot", "Chapai Nawabganj", 25, 1200, 150, 120, 5, 120, "open", "u-op1", "Late-season Langra with a clean tangy-sweet balance. Harvested to order, never cold-stored."],
  ["b-003", "c-litchi", "Dinajpur Bombai Litchi", "Dinajpur", 9, 500, 460, 210, 2, 100, "open", "u-op2", "Bombai litchi from Birampur, picked in the cool of the morning and sorted the same day."],
  ["b-004", "c-pineapple", "Hill-Grown Honey Queen Pineapple", "Moulvibazar", 18, 900, 120, 65, 10, 150, "open", "u-op2", "Sweet, low-acid Honey Queen pineapples from sloping tea-country plots."],
  ["b-005", "c-guava", "Pirojpur Kazi Guava", "Pirojpur", 6, 400, 400, 90, 3, 90, "open", "u-op4", "Crisp thick-fleshed guava from the floating orchards of Swarupkathi. This lot has sold out."],
  ["b-006", "c-chinigura", "Aromatic Chinigura – New Crop", "Dinajpur", 45, 2000, 380, 135, 10, 130, "open", "u-op2", "Hand-sorted aromatic Chinigura from the new paddy, milled just before dispatch."],
  ["b-007", "c-honey", "Sundarbans Wild-Flower Honey", "Satkhira", 14, 250, 90, 850, 1, 100, "open", "u-op3", "Wild honey collected by licensed collectors at the edge of the Sundarbans. Unheated, strained once."],
  ["b-008", "c-mustard", "Mustard Seed – Cold-Press Grade", "Rajshahi", 60, 1500, 200, 110, 10, 130, "open", "u-op1", "Clean, dry mustard seed ideal for cold-pressed oil."],
  ["b-009", "c-hilsa", "Padma Hilsa – Iced Dispatch", "Barishal", 3, 300, 210, 1650, 1, 180, "open", "u-op2", "River hilsa, landed at dawn and packed in ice for same-day dispatch."],
  ["b-010", "c-potato", "Diamond Potato – Cold Storage", "Bogura", 30, 3000, 500, 38, 20, 150, "open", "u-op1", "Diamond potato, graded and ready for the pantry."],
  ["b-011", "c-tomato", "Winter Vine-Ripened Tomato", "Jashore", 40, 600, 60, 55, 5, 100, "open", "u-op4", "Winter tomatoes ripened on the vine, harvested to order."],
  ["b-012", "c-himsagar", "Himsagar Family Crate", "Rajshahi", 20, 400, 80, 150, 5, 120, "open", "u-op1", "A smaller crate lot for households – same orchard, same grading."],
  ["b-013", "c-litchi", "Orchard Litchi – Early Pick", "Dinajpur", 11, 350, 40, 225, 2, 100, "open", "u-op2", "Early-pick litchi with a firmer bite, packed in leaf-lined baskets."],
  ["b-014", "c-pineapple", "Pineapple Gift Pack", "Moulvibazar", 22, 300, 20, 70, 4, 140, "open", "u-op2", "Smaller, sweeter pineapples selected for gifting."],
  ["b-015", "c-guava", "Kazi Guava – Second Flush", "Pirojpur", 35, 500, 30, 95, 3, 90, "open", "u-op4", "The second flush of guava from the same orchards."],
  ["b-016", "c-hilsa", "Meghna Hilsa – Monsoon Catch", "Chandpur", -3, 200, 120, 1750, 1, 180, "open", "u-op2", "Harvest date has passed. Orders are closed while the lot is being prepared."],
  ["b-017", "c-himsagar", "Himsagar – Dispatch Run", "Rajshahi", -6, 600, 600, 140, 5, 120, "dispatched", "u-op1", "Fully allocated and now travelling to buyers across the country."],
  ["b-018", "c-honey", "Spring Honey Reserve", "Satkhira", -20, 180, 180, 820, 1, 100, "delivered", "u-op3", "Delivered to all buyers. Thank you for the pre-orders."],
  ["b-019", "c-mustard", "Mustard Seed – Early Lot", "Rajshahi", -12, 800, 90, 105, 10, 130, "cancelled", "u-op1", "Cancelled by the operator after a weather loss. Paid orders are refund-pending."],
  ["b-020", "c-chinigura", "Chinigura – Premium Reserve", "Dinajpur", 50, 700, 70, 145, 5, 130, "open", "u-op2", "A premium reserve lot of finely sorted Chinigura."],
  ["b-021", "c-potato", "Red Potato Small-Lot", "Bogura", 16, 800, 150, 42, 10, 150, "open", "u-op1", "Red-skinned potato for roasting and curries."],
];

type OStatus = "pending" | "confirmed" | "dispatched" | "delivered" | "failed" | "cancelled";
type PState = "unpaid" | "paid" | "refund_pending";
/** Explicit "story" orders from the approved fixtures (kept so the demo matches the UI previews). */
export const storyOrders: [key: string, batch: string, buyer: string, kg: number, status: OStatus, pay: PState, ageDays: number][] = [
  ["o-1001", "b-001", "u-buyer", 10, "confirmed", "paid", 5],
  ["o-1002", "b-007", "u-buyer", 2, "confirmed", "paid", 9],
  ["o-1003", "b-017", "u-buyer", 15, "dispatched", "paid", 14],
  ["o-1004", "b-018", "u-buyer", 3, "delivered", "paid", 40],
  ["o-1005", "b-009", "u-buyer", 4, "pending", "unpaid", 1],
  ["o-1006", "b-004", "u-buyer", 20, "failed", "unpaid", 11],
  ["o-1007", "b-019", "u-buyer", 25, "cancelled", "refund_pending", 18],
  ["o-1008", "b-003", "u-buyer2", 6, "confirmed", "paid", 3],
  ["o-1009", "b-001", "u-buyer3", 8, "confirmed", "paid", 4],
  ["o-1010", "b-001", "u-buyer4", 12, "confirmed", "paid", 2],
  ["o-1011", "b-017", "u-buyer2", 30, "dispatched", "paid", 16],
  ["o-1012", "b-002", "u-buyer3", 5, "confirmed", "paid", 6],
];
export const PAY_METHODS = ["bKash", "Nagad", "VISA", "Rocket", "City Bank"];
