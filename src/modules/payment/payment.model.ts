import { Schema, model, models, type InferSchemaType, type Model, type Types } from "mongoose";
import { mirrorFields } from "../../shared/mirror";
import { ALLOCATIONS, CURRENCY, GATEWAY_STATUSES, PAYMENT_SOURCES, REFUND_EVIDENCE, REFUND_STATUSES } from "../../constants";

const paymentSchema = new Schema(
  {
    transactionId: { type: String, required: true, trim: true, maxlength: 64 },
    /** Assignment-named twins: tranId = transactionId, status = gatewayStatus, cardType = method (kept in step by mirrorFields). */
    tranId: { type: String, maxlength: 64 },
    status: { type: String, enum: GATEWAY_STATUSES },
    cardType: { type: String, trim: true, maxlength: 40 },
    /** Gateway validation id (val_id) of the verified capture; absent when the gateway never issued one (failed, cancelled, synthetic). */
    valId: { type: String, trim: true, maxlength: 80 },
    /** Snapshots for the transaction table / reconciliation (copied from the order and batch when the attempt is created). */
    buyerEmail: { type: String, lowercase: true, trim: true, maxlength: 160 },
    operatorEmail: { type: String, lowercase: true, trim: true, maxlength: 160 },
    cropName: { type: String, trim: true, maxlength: 80 },
    orderId: { type: Schema.Types.ObjectId, ref: "Order", required: true },
    batchId: { type: Schema.Types.ObjectId, ref: "Batch", required: true },
    buyerId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    operatorId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    amount: { type: Number, required: true, min: 0 },
    currency: { type: String, default: CURRENCY, enum: [CURRENCY] },
    method: { type: String, trim: true, maxlength: 40, default: "" },
    gatewayRef: { type: String, trim: true, maxlength: 120 },
    gatewayStatus: { type: String, enum: GATEWAY_STATUSES, default: "INITIATED", required: true },
    /** Hosted-gateway checkout URL for an open attempt (reused for 15 min; never exposed in lists). */
    gatewayUrl: { type: String, maxlength: 600, select: false },
    verifiedAt: { type: Date },
    failureReason: { type: String, maxlength: 200 },
    refundStatus: { type: String, enum: REFUND_STATUSES, default: "none", required: true },
    refundRef: { type: String, maxlength: 120 },
    /** How the refund state was established: manual = admin typed a reference (NOT evidence); gateway = confirmed by the gateway API. */
    refundEvidence: { type: String, enum: REFUND_EVIDENCE, default: "none", required: true },
    /** Gateway risk indicator from the validation API ("0" safe, "1" risky). Risky captures are held for manual review. */
    riskLevel: { type: String, maxlength: 8 },
    /** Reconciliation bookkeeping so unfinished attempts can be retried safely later (never contains secrets). */
    reconcileAttempts: { type: Number, default: 0 },
    lastReconcileAt: { type: Date },
    lastReconcileError: { type: String, maxlength: 120 },
    refundedAt: { type: Date },
    /** Amount/currency the gateway reports as captured (may differ from `amount`, the amount we expected). */
    capturedAmount: { type: Number, min: 0 },
    capturedCurrency: { type: String, maxlength: 8 },
    /** Allocation of captured money to the order (see constants.ALLOCATIONS). */
    allocation: { type: String, enum: ALLOCATIONS, default: "none", required: true },
    /** synthetic = seed/demo; sandbox = SSLCommerz sandbox (no real money); live = real money (never enabled in this assignment). */
    source: { type: String, enum: PAYMENT_SOURCES, default: "sandbox", required: true },
    /** Reconciliation trail for a manually confirmed refund (never set automatically). */
    reconciledBy: { type: Schema.Types.ObjectId, ref: "User" },
    reconcileNote: { type: String, maxlength: 300 },
    /** Legacy flag kept in step with source === "synthetic". */
    synthetic: { type: Boolean, default: false },
    isDemo: { type: Boolean, default: false },
  },
  { collection: "payments", timestamps: true, versionKey: false },
);
mirrorFields(paymentSchema, [["transactionId", "tranId"], ["gatewayStatus", "status"], ["method", "cardType"]]);
paymentSchema.index({ transactionId: 1 }, { unique: true, name: "uniq_transaction" });
// Every verified capture stays recorded (several VALID rows per order are possible), but at most ONE of them may be
// allocated to the order / consume inventory. This index is the database-level guarantee behind that invariant.
paymentSchema.index({ orderId: 1 }, { unique: true, partialFilterExpression: { allocation: "allocated" }, name: "uniq_allocated_per_order" });
paymentSchema.index({ source: 1, gatewayStatus: 1, allocation: 1 }, { name: "source_state" });
paymentSchema.index({ orderId: 1, createdAt: -1 }, { name: "order_created" });
paymentSchema.index({ buyerId: 1, createdAt: -1 }, { name: "buyer_created" });
paymentSchema.index({ operatorId: 1, createdAt: -1 }, { name: "operator_created" });
paymentSchema.index({ gatewayStatus: 1, refundStatus: 1, createdAt: -1 }, { name: "reconcile" });
paymentSchema.pre("validate", function () { this.synthetic = this.source === "synthetic"; });

export type PaymentDoc = InferSchemaType<typeof paymentSchema> & { _id: Types.ObjectId; createdAt: Date; updatedAt: Date };
export const Payment: Model<PaymentDoc> = (models.Payment as Model<PaymentDoc>) ?? model<PaymentDoc>("Payment", paymentSchema);
