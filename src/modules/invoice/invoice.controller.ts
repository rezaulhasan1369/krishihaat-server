import type { RequestHandler } from "express";
import { me } from "../../shared/http";
import { buildInvoice } from "./invoice.service";

/** GET /api/orders/:id/invoice - streams the PDF. Errors fall through to the standard JSON error envelope. */
export const invoiceCtl: { download: RequestHandler } = {
  download: (req, res, next) => {
    buildInvoice(me(req), String(req.params.id)).then(({ pdf, filename }) => {
      res.status(200);
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      res.setHeader("Content-Length", String(pdf.length));
      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.end(pdf);
    }, next);
  },
};
