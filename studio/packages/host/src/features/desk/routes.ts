import type { HostService } from "../../service.js";
import { route, type Route, obj } from "../../http/route.js";

/** The HTTP routes of 工作台 (see protocol/src/api.ts for each route's request and response; plans/desk.md). */
export function deskRoutes(service: HostService): Route[] {
  return [
    route("GET /api/desk", () => service.desk.info()),
    route("PUT /api/desk", ({ body }) => service.desk.setFolder(obj(body))),
    route("POST /api/desk/setup", () => service.desk.setup()),
    route("POST /api/desk/task", ({ body }) => service.desk.markTask(obj(body))),
    route("GET /api/desk/file", ({ query }) => service.desk.readFile(query.get("path"))),
    route("PUT /api/desk/file", ({ body }) => service.desk.writeFile(obj(body))),
    route("GET /api/desk/list", ({ query }) => service.desk.list(query.get("dir") ?? "")),
    route("POST /api/desk/say", ({ body }) => service.desk.say(obj(body))),
    route("GET /api/desk/squads", () => service.desk.squadsView()),
    route("PATCH /api/desk/squads/:id", ({ params, body }) => {
      service.desk.updateSquad(null, params.id, obj(body));
      return service.desk.squadsView();
    }),
  ];
}
