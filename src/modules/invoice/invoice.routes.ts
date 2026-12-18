import { Router } from "express";
import { authenticate, requireRole } from "../../middleware/auth";
import { invoiceCtl } from "./invoice.controller";

const r = Router();
// Buyers only: the invoice belongs to the buyer of the order (operators/admins do not download buyer invoices).
r.get("/orders/:id/invoice", authenticate, requireRole("user"), invoiceCtl.download);
export default r;
