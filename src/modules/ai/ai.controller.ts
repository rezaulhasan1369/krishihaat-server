import { h, ok } from "../../shared/http";
import { parse } from "../../validators/common";
import * as assistant from "./assistant.service";
import * as S from "./ai.schema";

export const assistantCtl = {
  chat: h(async (req) => { const b = parse(S.assistantChat, req.body); return ok(await assistant.chat(b.message, b.history ?? [])); }),
};
