import type { DeskInfo } from "@amo-studio/protocol";
import { call, type HostLink } from "../host/client.js";
import { useLiveResource } from "../host/live.js";

/**
 * 工作台's state (its folder, whether it is ready, its project and its 主控 task), while 测试功能 「工作台」 is on (`on`);
 * null otherwise and until read. Read again when the Host says the 工作台 changed and when a task or project changes
 * (the 主控 task archived).
 */
export function useDesk(link: HostLink, on: boolean): DeskInfo | null {
  const [info] = useLiveResource<DeskInfo | null>(
    {
      load: on ? () => call(link, "GET /api/desk") : null,
      initial: null,
      reloadOn: (e) => (e.type === "desk.changed" && e.paths.length === 0) || e.type === "workspace.upserted" || (e.type === "task.upserted" && !!e.task.archivedAt),
      reloadDelay: 300,
      reset: true,
    },
    [link, on],
  );
  return on ? info : null;
}
