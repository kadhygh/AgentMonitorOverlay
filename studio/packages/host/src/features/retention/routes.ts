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
  ];
}
