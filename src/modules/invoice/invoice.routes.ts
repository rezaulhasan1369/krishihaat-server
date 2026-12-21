import { Router } from "express";
import { verifyToken, verifyUser } from "../../middleware/auth";
import { invoiceCtl } from "./invoice.controller";

const r = Router();
// Buyers only: the invoice belongs to the buyer of the order (operators/admins do not download buyer invoices).
r.get("/orders/:id/invoice", verifyToken, verifyUser, invoiceCtl.download);
export default r;
