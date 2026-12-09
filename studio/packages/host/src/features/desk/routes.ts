import type { HostService } from "../../service.js";
import { HostError } from "../../core/shared.js";
import { route, type Route, obj } from "../../http/route.js";
import { readHtmlAnywhere } from "./windows.js";

/** The HTTP routes of 工作台 (see protocol/src/api.ts for each route's request and response; plans/desk.md). */
export function deskRoutes(service: HostService): Route[] {
  return [
    route("GET /api/desk", () => service.desk.info()),
    route("PUT /api/desk", ({ body }) => service.desk.setFolder(obj(body))),
    route("POST /api/desk/setup", () => service.desk.setup()),
    route("POST /api/desk/task", ({ body }) => service.desk.markTask(obj(body))),
    route("GET /api/desk/file", ({ query }) => service.desk.readFile(query.get("path"))),
    route("PUT /api/desk/file", ({ body }) => service.desk.writeFile(obj(body))),
    // 工作台窗口 (R3-6): an HTML file anywhere on this computer, read-only, for a window to show (windows.ts).
    route("GET /api/desk/html", ({ query }) => {
      if (!service.desk.enabled()) throw new HostError("bad_request", "工作台没有打开：在 设置 → 测试功能 里打开「工作台」");
      return readHtmlAnywhere(query.get("path"), query.get("known") ?? undefined);
    }),
    route("GET /api/desk/list", ({ query }) => service.desk.list(query.get("dir") ?? "")),
    route("GET /api/desk/snapshot", ({ query }) => service.desk.snapshot(query.get("files"))),
    route("POST /api/desk/say", ({ body }) => service.desk.say(obj(body))),
    route("GET /api/desk/services", () => service.desk.serviceKeeper().list()),
    route("POST /api/desk/services/:name/start", ({ params }) => service.desk.serviceKeeper().start(params.name)),
    route("POST /api/desk/services/:name/stop", ({ params }) => service.desk.serviceKeeper().stop(params.name)),
    route("POST /api/desk/services/:name/restart", ({ params }) => service.desk.serviceKeeper().restart(params.name)),
    route("POST /api/desk/services/:name/approve", ({ params }) => service.desk.serviceKeeper().approve(params.name)),
    route("GET /api/desk/services/:name/log", ({ params, query }) => service.desk.serviceKeeper().logTail(params.name, query.get("tail"))),
    route("GET /api/desk/squads", () => service.desk.squadsView()),
    route("POST /api/desk/squads", ({ body }) => service.desk.startSquadByPerson(obj(body))),
    route("PATCH /api/desk/squads/:id", async ({ params, body }) => {
      const input = obj(body);
      // R5-10: 加到专题 / 移出专题, on its own (the 领队's desk_* tools go through updateSquad and cannot).
      if ("topic" in input) service.desk.setSquadTopic(params.id, input.topic);
      else await service.desk.updateSquad(null, params.id, input);
      return service.desk.squadsView();
    }),
    route("GET /api/desk/squads/:id/recap", ({ params, query }) => service.desk.recap(params.id, query.get("since"), query.get("until"))),
    route("GET /api/desk/members/:sessionId/given", ({ params }) => service.desk.given(params.sessionId)),
    route("PATCH /api/desk/members/:sessionId", ({ params, body }) => {
      service.desk.updateMember(params.sessionId, obj(body));
      return service.desk.squadsView();
    }),
  ];
}
