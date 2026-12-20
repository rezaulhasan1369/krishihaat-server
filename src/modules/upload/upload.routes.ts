import { Router } from "express";
import { verifyToken } from "../../middleware/auth";
import { uploadCtl } from "./upload.controller";

const r = Router();
r.post("/uploads/image", verifyToken, uploadCtl.image);
export default r;
