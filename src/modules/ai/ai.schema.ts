import { z } from "zod";
import { district, text } from "../../validators/common";
import { dateStr } from "../batch/batch.schema";

export const assistantChat = z.object({
  message: z.string().trim().min(1, "Please type a question.").max(500),
  history: z.array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().max(1400) })).max(12).optional(),
  /** UI language: the reply is written in Bangla when "bn" (default English). */
  lang: z.enum(["en", "bn"]).optional(),
}).strict();

/** Operator-supplied facts for a draft batch description. Everything the model may say must come from these fields. */
export const describeBatch = z.object({
  cropId: z.string().regex(/^[a-f0-9]{24}$/i, "Choose a crop."),
  district,
  harvestDate: dateStr.optional(),
  season: text(2, 60).optional(),
  quality: text(5, 400),
  keywords: z.array(text(2, 30)).max(8).optional(),
  lang: z.enum(["en", "bn"]).optional(),
}).strict().refine((o) => !!o.harvestDate || !!o.season, { message: "Provide the harvest date or the harvest season.", path: ["harvestDate"] });
