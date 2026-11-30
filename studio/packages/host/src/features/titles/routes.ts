import type { HostService } from "../../service.js";
import { route, type Route } from "../../http/route.js";

/** 自动命名 (2026-12-01): a session's name from its last 3 rounds, and 试一下 of the settings. Not for remote copies. */
export function titlesRoutes(service: HostService): Route[] {
  return [
    route("POST /api/sessions/:id/auto-title", ({ params }) => service.titles.nameSession(params.id!)),
    route("POST /api/auto-title/try", ({ body }) => service.titles.tryOut(body)),
  ];
}
