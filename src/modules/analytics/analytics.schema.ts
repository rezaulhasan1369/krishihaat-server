import { z } from "zod";
import { num } from "../../validators/common";

export const analyticsQuery = z.object({ months: num(z.number().int().min(1).max(24)).default(6) }).strict();
