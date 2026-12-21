import { created, h, id, me, ok } from "../../shared/http";
import { parse } from "../../validators/common";
import * as S from "./batch.schema";
import * as batches from "./batch.service";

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
