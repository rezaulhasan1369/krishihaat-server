import type { Request, RequestHandler } from "express";
import { getAuth } from "../auth/auth";
import { connectDatabase } from "../config/database";
import * as batches from "../services/batch.service";
import * as crops from "../services/crop.service";
import * as dash from "../services/dashboard.service";
import { toUserDto } from "../services/dto";
import * as orders from "../services/order.service";
import * as payments from "../services/payment.service";
import * as users from "../services/user.service";
import { sendCreated, sendOk } from "../utils/response";
import { AppError } from "../utils/errors";
import * as S from "../validators/schemas";
import { parse } from "../validators/common";

const h = (fn: (req: Request) => Promise<{ status?: number; data: unknown }>): RequestHandler => (req, res, next) => {
  fn(req).then((r) => (r.status === 201 ? sendCreated(res, r.data) : sendOk(res, r.data)), next);
};
const ok = (data: unknown) => ({ data });
const created = (data: unknown) => ({ status: 201, data });
const me = (req: Request) => {
  if (!req.user) throw new AppError("UNAUTHENTICATED", "Please log in to continue.");
  return req.user;
};
const id = (req: Request) => String(req.params.id);

export const userCtl = {
  me: h(async (req) => ok(toUserDto(me(req).doc))),
  updateMe: h(async (req) => ok(await users.updateProfile(me(req).id, me(req).role, parse(S.profileUpdate, req.body)))),
  adminList: h(async (req) => ok(await users.listUsers(parse(S.adminUserQuery, req.query)))),
  verify: h(async (req) => ok(await users.setVerified(id(req), parse(S.verifyBody, req.body).verified))),
  status: h(async (req) => ok(await users.setStatus(me(req).id, id(req), parse(S.userStatusBody, req.body).status))),
  role: h(async (req) => ok(await users.setRole(me(req).id, id(req), parse(S.userRoleBody, req.body).role))),
};

export const cropCtl = {
  list: h(async (req) => {
    const q = parse(S.cropListQuery, req.query);
    // Only administrators may see inactive crops; everyone else gets the active catalogue.
    return ok(await crops.listCrops(req.user?.role === "admin" ? q : { ...q, active: "true" }));
  }),
  get: h(async (req) => ok(await crops.getCrop(id(req)))),
  create: h(async (req) => created(await crops.createCrop(parse(S.cropCreate, req.body)))),
  update: h(async (req) => ok(await crops.updateCrop(id(req), parse(S.cropUpdate, req.body)))),
  remove: h(async (req) => ok(await crops.deleteCrop(id(req)))),
};

export const batchCtl = {
  list: h(async (req) => ok(await batches.listPublicBatches(parse(S.batchListQuery, req.query)))),
  latest: h(async (req) => ok(await batches.latestBatches(parse(S.latestQuery, req.query).limit))),
  get: h(async (req) => ok(await batches.getBatch(id(req)))),
  mine: h(async (req) => ok(await batches.listOperatorBatches(me(req).id, parse(S.adminBatchQuery, req.query)))),
  admin: h(async (req) => ok(await batches.listAdminBatches(parse(S.adminBatchQuery, req.query)))),
  create: h(async (req) => created(await batches.createBatch(me(req), parse(S.batchCreate, req.body)))),
  update: h(async (req) => ok(await batches.updateBatch(me(req), id(req), parse(S.batchUpdate, req.body)))),
  status: h(async (req) => ok(await batches.changeBatchStatus(me(req), id(req), parse(S.batchStatusBody, req.body).status))),
  remove: h(async (req) => ok(await batches.deleteBatch(me(req), id(req)))),
  orders: h(async (req) => ok(await batches.listBatchOrders(me(req), id(req)))),
};

export const orderCtl = {
  create: h(async (req) => created(await orders.createOrder(me(req), parse(S.orderCreate, req.body)))),
  mine: h(async (req) => ok(await orders.listMyOrders(me(req).id, parse(S.orderListQuery, req.query)))),
  get: h(async (req) => ok(await orders.getOrder(me(req), id(req)))),
  status: h(async (req) => ok(await orders.changeOrderStatus(me(req), id(req), parse(S.orderStatusBody, req.body).status))),
};

export const paymentCtl = {
  mine: h(async (req) => ok(await payments.listMyPayments(me(req).id, parse(S.paymentListQuery, req.query)))),
  admin: h(async (req) => ok(await payments.listAllPayments(parse(S.paymentListQuery, req.query)))),
  reconcileRefund: h(async (req) => { const b = parse(S.refundReconcile, req.body); return ok(await payments.markRefundReconciled(me(req).id, String(req.params.id), b.refundRef, b.note)); }),
  get: h(async (req) => ok(await payments.getPayment(me(req), id(req)))),
};

export const dashCtl = {
  user: h(async (req) => ok(await dash.buyerDashboard(me(req).id))),
  operator: h(async (req) => ok(await dash.operatorDashboard(me(req).id))),
  admin: h(async () => ok(await dash.adminDashboard())),
  analytics: h(async (req) => ok(await dash.adminAnalytics(parse(S.analyticsQuery, req.query).months))),
};
export { getAuth, connectDatabase };
