import type { HostService } from "../../service.js";
import { route, type Route, str, obj } from "../../http/route.js";
import { HostError } from "../../core/shared.js";
import { checkSetups } from "./setups.js";
import { PERSON } from "../../runtime/runtime.js";

/** 立即发送 / 重新发送 after the person was told the model remembers nothing (memory_gone, R4-16). */
const startsOver = (body: unknown) => ({ startOver: (body as { startOver?: unknown } | null | undefined)?.startOver === true });

/** The HTTP routes of this feature (see protocol/src/api.ts for each route's request and response). */
export function sessionsRoutes(service: HostService): Route[] {
  return [
    // 远程副本 (R6-35): a copy's model, effort and Fast are changed on its computer (never its permissions there).
    route("PATCH /api/sessions/:id/options", ({ params, body }) => (service.store.getSession(params.id!)?.runtime === "remote" ? service.remote.copies.setOptions(params.id!, body) : service.sessions.updateSessionOptions(params.id!, body)), { remoteCopy: "forward" }),
    // 远程副本 (remoteCopy, http/route.ts): renamed on A (RemoteCopies.renameSession, 2026-10-30); its options are A's.
    // 先问 (2026-11-25, Session.askFirst): with the name or on its own.
    route("PATCH /api/sessions/:id", async ({ params, body }) => {
      const b = obj(body);
      if (b.title === undefined && b.askFirst === undefined) throw new HostError("bad_request", "title or askFirst is required");
      if (b.askFirst !== undefined) service.sessions.setAskFirst(params.id!, b.askFirst);
      return b.title !== undefined ? service.sessions.renameSession(params.id!, b.title) : service.store.getSession(params.id!)!;
    }, { remoteCopy: "forward" }),
    route("POST /api/sessions/latest", ({ body }) => service.sessions.latest(obj(body).ids)),
    route("GET /api/sessions/:id/items", ({ params, query }) => {
      // Not a number: as if not given, like the other two. 0 is one (nothing is before it).
      const before = Number(query.get("before") ?? NaN);
      return service.sessions.items(params.id!, Number(query.get("after") ?? 0) || 0, Number(query.get("tail") ?? 0) || 0, Number.isNaN(before) ? undefined : before);
    }),
    route("POST /api/sessions/:id/messages", ({ params, body }) => {
      const b = obj(body);
      const attachments = b.attachments ?? [];
      if (!Array.isArray(attachments) || attachments.some((a) => typeof a !== "string")) throw new HostError("bad_request", "attachments must be a list of ids");
      const annotations = b.annotations ?? [];
      if (!Array.isArray(annotations) || annotations.some((a) => typeof a !== "string")) throw new HostError("bad_request", "annotations must be a list of ids");
      if (b.now !== undefined && typeof b.now !== "boolean") throw new HostError("bad_request", "now must be true or false");
      const startOver = b.startOver === true;
      // 子会话设定 named in the message (2026-11-05): kept for this session's session_start before it reads the message.
      const setups = checkSetups(b.subsessions);
      if (setups.length) service.sessions.rememberSetups(params.id!, setups);
      return service.sessions.sendMessage(params.id!, b.text === undefined && (attachments.length || annotations.length) ? "" : str(b.text, "text"), attachments as string[], annotations as string[], { now: b.now === true, startOver, by: PERSON });
    }, { remoteCopy: "forward" }),
    // 立即发送 / 重新发送 (2026-11-02): on a copy, done on A, like a message.
    route("POST /api/sessions/:id/items/:itemId/send-now", async ({ params, body }) => (await service.sessions.sendNow(params.id!, params.itemId!, startsOver(body)), { ok: true }), { remoteCopy: "forward" }),
    route("POST /api/sessions/:id/items/:itemId/resend", ({ params, body }) => service.sessions.resend(params.id!, params.itemId!, startsOver(body)), { remoteCopy: "forward" }),
    // 撤回 a waiting message (R3-5, 2026-12-03): on a copy, done on A.
    route("POST /api/sessions/:id/items/:itemId/withdraw", async ({ params }) => (await service.sessions.withdrawWaiting(params.id!, params.itemId!), { ok: true }), { remoteCopy: "forward" }),
    route("POST /api/sessions/:id/wake", ({ params, body }) => service.sessions.setWakeChoice(params.id!, body)),
    // 打字时不插队 (2026-11-15): the composer says it was touched; the inbox holds what comes meanwhile (inbox.ts, typed).
    route("POST /api/sessions/:id/typing", ({ params, body }) => (service.sessions.inbox.typed(params.id!, (body as { active?: unknown } | null)?.active !== false), { ok: true })),
    route("POST /api/sessions/:id/interrupt", async ({ params }) => (await service.sessions.interrupt(params.id!), { ok: true }), { remoteCopy: "forward" }),
    // 远程分支 (2026-11-12): a copy's session is forked on A (RemoteCopies.fork), with A's list of its turns.
    route("POST /api/sessions/:id/fork", ({ params, body }) => service.sessions.fork(params.id!, body), { remoteCopy: "forward" }),
    route("GET /api/sessions/:id/fork-turns", ({ params }) => service.sessions.forkTurns(params.id!)),
    // 归档 / 恢复 one session of a copy (2026-10-30): done on A (RemoteCopies.archive); archiving the task deletes the copy.
    route("POST /api/sessions/:id/archive", ({ params }) => service.sessions.archive(params.id!), { remoteCopy: "forward" }),
    route("POST /api/sessions/:id/unarchive", ({ params }) => service.sessions.unarchive(params.id!), { remoteCopy: "forward" }),
    route("POST /api/sessions/:id/terminal", ({ params, body }) => service.sessions.terminal(params.id!, obj(body).launch === true)),
    route("POST /api/sessions/:id/reclaim", ({ params }) => service.sessions.reclaim(params.id!)),
    route("POST /api/sessions/:id/questions/:itemId/answer", async ({ params, body }) => (await service.sessions.answerQuestion(params.id!, params.itemId!, body), { ok: true }), { remoteCopy: "forward" }),
    route("POST /api/approvals/:approvalId", async ({ params, body }) => {
      const b = obj(body);
      await service.sessions.respondApproval(str(b.sessionId, "sessionId"), params.approvalId!, b.decision as never);
      return { ok: true };
    }),
  ];
}
