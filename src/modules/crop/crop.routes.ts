import { Router } from "express";
import { verifyToken, optionalToken, verifyAdmin } from "../../middleware/auth";
import { cropCtl } from "./crop.controller";

const r = Router();
const admin = [verifyToken, verifyAdmin];
r.get("/crops", optionalToken, cropCtl.list);
r.get("/crops/:id", cropCtl.get);
r.post("/crops", ...admin, cropCtl.create);
r.patch("/crops/:id", ...admin, cropCtl.update);
r.delete("/crops/:id", ...admin, cropCtl.remove);
export default r;
