import { Schema } from "mongoose";

/**
 * Optional feature "Rating & Review". A review is a bounded sub-document of the buyer's own delivered order
 * (at most one per order), so the assignment's five-collection design is preserved and nothing grows without bound.
 */
export const reviewSchema = new Schema(
  {
    rating: { type: Number, required: true, min: 1, max: 5, validate: { validator: Number.isInteger, message: "Rating must be a whole number from 1 to 5." } },
    comment: { type: String, trim: true, maxlength: 500, default: "" },
    createdAt: { type: Date, required: true },
    updatedAt: { type: Date, required: true },
  },
  { _id: false },
);
