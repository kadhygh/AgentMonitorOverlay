import type { ViewDef } from "../shell/views.js";
import { SquadPage } from "./SquadPage.js";

/** 小队页 (R4-2, 2026-12-07, plans/squad-view.md 第 3 批): opened from the left column's 「小队」, the list, Focus, 「需要你」 and 搜索. There while 工作台 is on. */
export const squadView: ViewDef<"squad"> = {
  kind: "squad",
  experimental: "desk",
  render: (view, ctx) => <SquadPage key={view.squadId} view={view} ctx={ctx} />,
};
