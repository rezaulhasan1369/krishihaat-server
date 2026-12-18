import { Schema, model, models, type InferSchemaType, type Model, type Types } from "mongoose";
import { CROP_CATEGORIES } from "../../constants";

const cropSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, minlength: 2, maxlength: 80 },
    category: { type: String, enum: CROP_CATEGORIES, required: true },
    image: { type: String, required: true, maxlength: 500 },
    season: { type: String, trim: true, maxlength: 60, default: "" },
    description: { type: String, trim: true, maxlength: 600, default: "" },
    active: { type: Boolean, default: true },
    isDemo: { type: Boolean, default: false },
  },
  { collection: "crops", timestamps: true, versionKey: false },
);
cropSchema.index({ name: 1 }, { unique: true, collation: { locale: "en", strength: 2 }, name: "uniq_name_ci" });
cropSchema.index({ category: 1, active: 1 }, { name: "category_active" });

export type CropDoc = InferSchemaType<typeof cropSchema> & { _id: Types.ObjectId; createdAt: Date; updatedAt: Date };
export const Crop: Model<CropDoc> = (models.Crop as Model<CropDoc>) ?? model<CropDoc>("Crop", cropSchema);
