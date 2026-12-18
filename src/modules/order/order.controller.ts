import { created, h, id, me, ok } from "../../shared/http";
import { parse } from "../../validators/common";
import * as S from "./order.schema";
import * as orders from "./order.service";

export const orderCtl = {
  create: h(async (req) => created(await orders.createOrder(me(req), parse(S.orderCreate, req.body)))),
  mine: h(async (req) => ok(await orders.listMyOrders(me(req).id, parse(S.orderListQuery, req.query)))),
  get: h(async (req) => ok(await orders.getOrder(me(req), id(req)))),
  status: h(async (req) => ok(await orders.changeOrderStatus(me(req), id(req), parse(S.orderStatusBody, req.body).status))),
};
