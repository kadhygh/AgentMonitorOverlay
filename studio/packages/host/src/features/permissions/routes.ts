import type { HostService } from "../../service.js";
import { obj, route, type Route } from "../../http/route.js";

/** The HTTP routes of this feature (see protocol/src/permissions.ts). Only Studio's windows call them: no MCP tools. */
export function permissionsRoutes(service: HostService): Route[] {
  return [
    route("GET /api/permissions", () => service.permissions.state()),
    route("POST /api/permissions/rules", ({ body }) => service.permissions.create(obj(body))),
    route("PATCH /api/permissions/rules/:id", ({ params, body }) => service.permissions.update(params.id!, obj(body))),
    route("DELETE /api/permissions/rules/:id", ({ params }) => service.permissions.remove(params.id!)),
    route("PATCH /api/permissions/groups/:id", ({ params, body }) => service.permissions.setGroup(params.id!, obj(body))),
    route("POST /api/permissions/try", ({ body }) => service.permissions.trial(obj(body))),
    route("GET /api/sessions/:id/approvals/:approvalId/proposal", ({ params }) => service.permissions.proposal(params.id!, params.approvalId!)),
  ];
}
