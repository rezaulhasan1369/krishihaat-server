import { Router } from "express";
import { authenticate } from "../../middleware/auth";
import { uploadCtl } from "./upload.controller";

const r = Router();
r.post("/uploads/image", authenticate, uploadCtl.image);
export default r;
