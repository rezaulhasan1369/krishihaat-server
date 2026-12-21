import { AppError } from "../../utils/errors";
import { created, h, me } from "../../shared/http";
import { parse } from "../../validators/common";
import * as S from "./upload.schema";
import * as upload from "./upload.service";

export const uploadCtl = {
  image: h(async (req) => {
    const { kind } = parse(S.uploadQuery, req.query);
    const u = me(req);
    if (kind === "crop" && u.role !== "admin") throw new AppError("FORBIDDEN", "Only administrators can upload crop images.");
    if (kind === "batch" && !(u.role === "operator" || u.role === "admin")) throw new AppError("FORBIDDEN", "Only operators can upload batch images.");
    const buf = req.body;
    if (!Buffer.isBuffer(buf) || buf.length === 0) throw new AppError("VALIDATION_ERROR", "Send the image as the raw request body (JPEG, PNG or WebP, up to 2 MB).");
    return created(await upload.uploadImage(buf, `${kind}-${u.id}`));
  }),
};
