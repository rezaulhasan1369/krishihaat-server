import { Schema, model, models, type InferSchemaType, type Model } from "mongoose";
import { ACCOUNT_STATUSES, ROLES } from "../../constants";
import { mirrorFields } from "../../shared/mirror";

/**
 * `users` is the Better Auth user collection AND the application users collection (one source of truth).
 * Better Auth writes name/email/emailVerified/image/createdAt/updatedAt and the additional fields below;
 * this model is used for reads and for privileged administrative writes only.
 * Passwords live in the separate Better Auth `account` collection and are never part of this document.
 */
const userSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 80 },
    email: { type: String, required: true, lowercase: true, trim: true },
    emailVerified: { type: Boolean, default: false },
    image: { type: String, maxlength: 500 },
    phone: { type: String, trim: true, maxlength: 20 },
    address: { type: String, trim: true, maxlength: 250 },
    district: { type: String, trim: true, maxlength: 40 },
    role: { type: String, enum: ROLES, default: "user", required: true },
    farmName: { type: String, trim: true, maxlength: 100 },
    verified: { type: Boolean, default: false },
    /** Assignment-named twin of `verified` (kept in step by mirrorFields; see shared/mirror.ts). */
    isVerified: { type: Boolean, default: false },
    status: { type: String, enum: ACCOUNT_STATUSES, default: "active", required: true },
    isDemo: { type: Boolean, default: false },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  { collection: "users", timestamps: false, versionKey: false },
);
mirrorFields(userSchema, [["verified", "isVerified"]]);
userSchema.index({ email: 1 }, { unique: true, name: "uniq_email" });
userSchema.index({ role: 1, verified: 1, createdAt: -1 }, { name: "role_verified_created" });
userSchema.index({ status: 1 }, { name: "status" });
userSchema.index({ createdAt: -1 }, { name: "created_desc" });

export type UserDoc = InferSchemaType<typeof userSchema> & { _id: import("mongoose").Types.ObjectId };
export const User: Model<UserDoc> = (models.User as Model<UserDoc>) ?? model<UserDoc>("User", userSchema);
