import { created, h, id, me, ok } from "../../shared/http";
import { parse } from "../../validators/common";
import * as S from "./review.schema";
import * as reviews from "./review.service";

export const reviewCtl = {
  create: h(async (req) => created(await reviews.createReview(me(req), id(req), parse(S.reviewBody, req.body)))),
  update: h(async (req) => ok(await reviews.updateReview(me(req), id(req), parse(S.reviewBody, req.body)))),
  remove: h(async (req) => ok(await reviews.deleteReview(me(req), id(req)))),
  list: h(async (req) => ok(await reviews.listBatchReviews(id(req), parse(S.reviewListQuery, req.query)))),
};
