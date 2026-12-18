import { toUserDto } from "../../shared/dto";
import { h, id, me, ok } from "../../shared/http";
import { parse } from "../../validators/common";
import * as S from "./user.schema";
import * as users from "./user.service";

export const userCtl = {
  me: h(async (req) => ok(toUserDto(me(req).doc))),
  updateMe: h(async (req) => ok(await users.updateProfile(me(req).id, me(req).role, parse(S.profileUpdate, req.body)))),
  adminList: h(async (req) => ok(await users.listUsers(parse(S.adminUserQuery, req.query)))),
  verify: h(async (req) => ok(await users.setVerified(id(req), parse(S.verifyBody, req.body).verified))),
  status: h(async (req) => ok(await users.setStatus(me(req).id, id(req), parse(S.userStatusBody, req.body).status))),
  role: h(async (req) => ok(await users.setRole(me(req).id, id(req), parse(S.userRoleBody, req.body).role))),
};
