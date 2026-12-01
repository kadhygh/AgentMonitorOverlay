import type { HostService } from "../../service.js";
import { route, type Route, obj } from "../../http/route.js";

/** The HTTP routes of this feature (see protocol/src/api.ts for each route's request and response). */
export function agyRoutes(service: HostService): Route[] {
  const a = service.agy;
  return [
    route("GET /api/agy", () => a.status()),
    route("PUT /api/agy", ({ body }) => a.update(obj(body))),
    route("POST /api/agy/check", () => a.check()),
    route("POST /api/agy/login", () => a.login()),
    route("POST /api/agy/accounts", ({ body }) => a.add(obj(body).label, obj(body).signIn)),
    route("PUT /api/agy/accounts/current", ({ body }) => a.switchTo(obj(body).id)),
    route("PATCH /api/agy/accounts/:id", ({ params, body }) => a.rename(params.id!, obj(body).label)),
    route("DELETE /api/agy/accounts/:id", ({ params }) => a.remove(params.id!)),
    route("POST /api/agy/accounts/:id/login", ({ params, body }) => a.login(params.id!, obj(body).fresh === true)),
    route("POST /api/agy/accounts/:id/logout", ({ params }) => a.logout(params.id!)),
    route("POST /api/agy/accounts/:id/check", ({ params }) => a.check(params.id!)),
  ];
}
