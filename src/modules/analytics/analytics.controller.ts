import { h, me, ok } from "../../shared/http";
import { parse } from "../../validators/common";
import * as S from "./analytics.schema";
import * as dash from "./analytics.service";

export const dashCtl = {
  user: h(async (req) => ok(await dash.buyerDashboard(me(req).id))),
  operator: h(async (req) => ok(await dash.operatorDashboard(me(req).id))),
  admin: h(async () => ok(await dash.adminDashboard())),
  analytics: h(async (req) => ok(await dash.adminAnalytics(parse(S.analyticsQuery, req.query).months))),
};
