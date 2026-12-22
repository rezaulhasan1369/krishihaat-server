import { Schema, model, models, type InferSchemaType, type Model, type Types } from "mongoose";
import { ORDER_STATUSES, PAYMENT_STATES } from "../../constants";
import { mirrorFields } from "../../shared/mirror";
import { reviewSchema } from "../review/review.model";

/** Prices are SNAPSHOTS taken on the server at order time; later batch edits never change them. */
const orderSchema = new Schema(
  {
    buyerId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    batchId: { type: Schema.Types.ObjectId, ref: "Batch", required: true },
    operatorId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    batchTitle: { type: String, required: true },
    /** Snapshots taken at order time: the order, its invoice and the dashboards never depend on later edits of the batch, crop or profiles. */
    cropName: { type: String, trim: true, maxlength: 80 },
    image: { type: String, maxlength: 500 },
    harvestDate: { type: Date },
    operatorEmail: { type: String, lowercase: true, trim: true, maxlength: 160 },
    farmName: { type: String, trim: true, maxlength: 100 },
    buyerName: { type: String, trim: true, maxlength: 80 },
    buyerEmail: { type: String, lowercase: true, trim: true, maxlength: 160 },
    buyerPhone: { type: String, trim: true, maxlength: 20 },
    contactName: { type: String, required: true, trim: true, maxlength: 80 },
    contactPhone: { type: String, required: true, trim: true, maxlength: 20 },
    deliveryAddress: { type: String, required: true, trim: true, maxlength: 250 },
    deliveryDistrict: { type: String, required: true, trim: true, maxlength: 40 },
    quantityKg: { type: Number, required: true, min: 0.01 },
    unitPrice: { type: Number, required: true, min: 0 },
    deliveryCharge: { type: Number, required: true, min: 0 },
    amount: { type: Number, required: true, min: 0 },
    /** Assignment-named twins of unitPrice / amount / paymentState (kept in step by mirrorFields). */
    pricePerKg: { type: Number, min: 0 },
    totalAmount: { type: Number, min: 0 },
    paymentStatus: { type: String, enum: PAYMENT_STATES },
    /** Transaction id of the payment attempt attached to this order (the allocated one once paid). */
    tranId: { type: String, maxlength: 64 },
    status: { type: String, enum: ORDER_STATUSES, default: "pending", required: true },
    paymentState: { type: String, enum: PAYMENT_STATES, default: "unpaid", required: true },
    /** Client-generated idempotency key: a repeated submit (double click / refresh / retry) returns the same order. */
    requestKey: { type: String, maxlength: 64 },
    isDemo: { type: Boolean, default: false },
    /** Optional feature: the buyer's single rating & review of this delivered order (bounded sub-document, absent until written). */
    review: { type: reviewSchema },
  },
  { collection: "orders", timestamps: true, versionKey: false },
);
mirrorFields(orderSchema, [["unitPrice", "pricePerKg"], ["amount", "totalAmount"], ["paymentState", "paymentStatus"], ["contactPhone", "buyerPhone"]]);
orderSchema.index({ buyerId: 1, createdAt: -1 }, { name: "buyer_created" });
orderSchema.index({ buyerId: 1, requestKey: 1 }, { unique: true, partialFilterExpression: { requestKey: { $type: "string" } }, name: "uniq_buyer_request" });
orderSchema.index({ batchId: 1, createdAt: -1 }, { name: "batch_created" });
orderSchema.index({ operatorId: 1, createdAt: -1 }, { name: "operator_created" });
orderSchema.index({ status: 1, paymentState: 1 }, { name: "status_payment" });
orderSchema.index({ createdAt: 1 }, { name: "created_asc" });
/** Partial indexes: only reviewed orders are indexed (batch review list, farm average rating). */
orderSchema.index({ batchId: 1, "review.createdAt": -1 }, { name: "review_batch", partialFilterExpression: { "review.rating": { $exists: true } } });
orderSchema.index({ operatorId: 1, "review.rating": 1 }, { name: "review_operator", partialFilterExpression: { "review.rating": { $exists: true } } });

export type OrderDoc = InferSchemaType<typeof orderSchema> & { _id: Types.ObjectId; createdAt: Date; updatedAt: Date };
export const Order: Model<OrderDoc> = (models.Order as Model<OrderDoc>) ?? model<OrderDoc>("Order", orderSchema);
