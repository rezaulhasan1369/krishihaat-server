import { Schema, model, models, type InferSchemaType, type Model, type Types } from "mongoose";
import { CURRENCY, GATEWAY_STATUSES, REFUND_STATUSES } from "../constants";

const paymentSchema = new Schema(
  {
    transactionId: { type: String, required: true, trim: true, maxlength: 64 },
    orderId: { type: Schema.Types.ObjectId, ref: "Order", required: true },
    batchId: { type: Schema.Types.ObjectId, ref: "Batch", required: true },
    buyerId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    operatorId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    amount: { type: Number, required: true, min: 0 },
    currency: { type: String, default: CURRENCY, enum: [CURRENCY] },
    method: { type: String, trim: true, maxlength: 40, default: "" },
    gatewayRef: { type: String, trim: true, maxlength: 120 },
    gatewayStatus: { type: String, enum: GATEWAY_STATUSES, default: "INITIATED", required: true },
    verifiedAt: { type: Date },
    failureReason: { type: String, maxlength: 200 },
    refundStatus: { type: String, enum: REFUND_STATUSES, default: "none", required: true },
    refundRef: { type: String, maxlength: 120 },
    refundedAt: { type: Date },
    /** true => created by seed or an internal test; never a gateway-verified transaction. */
    synthetic: { type: Boolean, default: false },
    isDemo: { type: Boolean, default: false },
  },
  { collection: "payments", timestamps: true, versionKey: false },
);
paymentSchema.index({ transactionId: 1 }, { unique: true, name: "uniq_transaction" });
// At most ONE successful payment per order: second VALID insert/update is rejected by the database.
paymentSchema.index({ orderId: 1 }, { unique: true, partialFilterExpression: { gatewayStatus: "VALID" }, name: "uniq_valid_per_order" });
paymentSchema.index({ orderId: 1, createdAt: -1 }, { name: "order_created" });
paymentSchema.index({ buyerId: 1, createdAt: -1 }, { name: "buyer_created" });
paymentSchema.index({ operatorId: 1, createdAt: -1 }, { name: "operator_created" });
paymentSchema.index({ gatewayStatus: 1, refundStatus: 1, createdAt: -1 }, { name: "reconcile" });

export type PaymentDoc = InferSchemaType<typeof paymentSchema> & { _id: Types.ObjectId; createdAt: Date; updatedAt: Date };
export const Payment: Model<PaymentDoc> = (models.Payment as Model<PaymentDoc>) ?? model<PaymentDoc>("Payment", paymentSchema);
