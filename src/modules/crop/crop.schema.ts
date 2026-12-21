import { z } from "zod";
import { CROP_CATEGORIES } from "../../constants";
import { category, imageRef, optText, text } from "../../validators/common";

const cropShape = { name: text(2, 80), category, image: imageRef, season: optText(60), description: optText(600), active: z.boolean() };
export const cropCreate = z.object({ ...cropShape, season: optText(60).default(""), description: optText(600).default(""), active: z.boolean().default(true) }).strict();
export const cropUpdate = z.object(cropShape).partial().strict().refine((o) => Object.keys(o).length > 0, "Provide at least one field to update.");
export const cropListQuery = z.object({
  category: z.enum(CROP_CATEGORIES).optional(),
  active: z.enum(["true", "false"]).optional(),
  q: z.string().max(80).optional(),
}).strict();
