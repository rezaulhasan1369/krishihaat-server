import { created, h, id, ok } from "../../shared/http";
import { parse } from "../../validators/common";
import * as S from "./crop.schema";
import * as crops from "./crop.service";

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
