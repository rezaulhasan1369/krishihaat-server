import { z } from "zod";

export const assistantChat = z.object({
  message: z.string().trim().min(1, "Please type a question.").max(500),
  history: z.array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().max(1400) })).max(12).optional(),
}).strict();
