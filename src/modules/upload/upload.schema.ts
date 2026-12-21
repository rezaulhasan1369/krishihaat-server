import { z } from "zod";

export const uploadQuery = z.object({ kind: z.enum(["batch", "crop", "profile"]) });
