import { h, me, ok } from "../../shared/http";
import { parse } from "../../validators/common";
import * as assistant from "./assistant.service";
import * as S from "./ai.schema";
import { describeBatch } from "./describer.service";

export const assistantCtl = {
  chat: h(async (req) => { const b = parse(S.assistantChat, req.body); return ok(await assistant.chat(b.message, b.history ?? [], b.lang)); }),
  describeBatch: h(async (req) => ok(await describeBatch(me(req), parse(S.describeBatch, req.body)))),
};
