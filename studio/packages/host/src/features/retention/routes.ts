import type { HostService } from "../../service.js";
import { route, type Route, obj } from "../../http/route.js";

/** The HTTP routes of this feature (see protocol/src/retention.ts for each route's request and response). */
export function retentionRoutes(service: HostService): Route[] {
  return [
    route("GET /api/retention", () => service.retention.state()),
    route("POST /api/retention/preview", ({ body }) => service.retention.preview(obj(body).settings)),
    route("PUT /api/retention", ({ body }) => {
      const b = obj(body);
      return service.retention.save(b.settings, b.confirmed);
    }),
    route("POST /api/retention/notice", async ({ body }) => {
      await service.retention.notice(obj(body).undo);
      return { ok: true as const };
    }),
    route("PUT /api/retention/drafts", ({ body }) => {
      service.retention.drafts(obj(body).sessionIds);
      return { ok: true as const };
    }),
    // 归档做完的子会话 (R5-4). Not for a remote task's copy: its sessions are archived on its own computer.
    route("GET /api/sessions/:id/under", ({ params }) => ({ entries: service.retention.under.entries(params.id!) })),
    route("POST /api/sessions/:id/under/archive", ({ params, body }) => service.retention.under.archive(params.id!, obj(body))),
    route("POST /api/sessions/restore", ({ body }) => service.retention.under.restore(obj(body).ids)),
  ];
}
