import { Schema, model, models, type InferSchemaType, type Model, type Types } from "mongoose";
import { BATCH_STATUSES, CROP_CATEGORIES } from "../../constants";

const batchSchema = new Schema(
  {
    title: { type: String, required: true, trim: true, minlength: 3, maxlength: 120 },
    cropId: { type: Schema.Types.ObjectId, ref: "Crop", required: true },
    operatorId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    /** Snapshots taken when the batch is created (history must not change when the crop or operator profile is later edited). */
    cropName: { type: String, trim: true, maxlength: 80 },
    category: { type: String, enum: CROP_CATEGORIES },
    operatorName: { type: String, trim: true, maxlength: 80 },
    operatorEmail: { type: String, lowercase: true, trim: true, maxlength: 160 },
    farmName: { type: String, trim: true, maxlength: 100 },
    description: { type: String, trim: true, maxlength: 1500, default: "" },
    harvestDate: { type: Date, required: true },
    district: { type: String, required: true, trim: true, maxlength: 40 },
    image: { type: String, required: true, maxlength: 500 },
    totalKg: { type: Number, required: true, min: 0.01 },
    soldKg: { type: Number, required: true, default: 0, min: 0 },
    /** = totalKg - soldKg, stored (assignment field). Moved in the SAME atomic update as soldKg / totalKg; never recomputed from a stale read. */
    availableKg: { type: Number, min: 0 },
    pricePerKg: { type: Number, required: true, min: 0.01 },
    minOrderKg: { type: Number, required: true, min: 0.01 },
    deliveryCharge: { type: Number, required: true, default: 0, min: 0 },
    status: { type: String, enum: BATCH_STATUSES, default: "open", required: true },
    isDemo: { type: Boolean, default: false },
  },
  { collection: "batches", timestamps: true, versionKey: false },
);
batchSchema.pre("validate", function () {
  if (this.soldKg > this.totalKg) this.invalidate("soldKg", "Sold quantity cannot exceed total quantity");
  if (this.minOrderKg > this.totalKg) this.invalidate("minOrderKg", "Minimum order cannot exceed total quantity");
});
batchSchema.index({ status: 1, harvestDate: 1 }, { name: "status_harvest" });
batchSchema.index({ operatorId: 1, createdAt: -1 }, { name: "operator_created" });
batchSchema.index({ cropId: 1 }, { name: "crop" });
batchSchema.index({ district: 1, status: 1 }, { name: "district_status" });
batchSchema.index({ status: 1, pricePerKg: 1 }, { name: "status_price" });
batchSchema.index({ createdAt: -1 }, { name: "created_desc" });

export type BatchDoc = InferSchemaType<typeof batchSchema> & { _id: Types.ObjectId; createdAt: Date; updatedAt: Date };
export const Batch: Model<BatchDoc> = (models.Batch as Model<BatchDoc>) ?? model<BatchDoc>("Batch", batchSchema);
