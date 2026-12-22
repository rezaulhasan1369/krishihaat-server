import { z } from "zod";
import { optText } from "../../validators/common";

/** Plain text only: control characters are stripped by `optText`; React escapes everything on output. */
export const reviewBody = z.object({ rating: z.number().int("Rating must be a whole number from 1 to 5.").min(1).max(5), comment: optText(500).default("") }).strict();
export const reviewListQuery = z.object({
  page: z.preprocess((v) => (v === undefined ? 1 : Number(v)), z.number().int().min(1).max(100000)),
  perPage: z.preprocess((v) => (v === undefined ? 10 : Number(v)), z.number().int().min(1).max(50)),
}).strict();
