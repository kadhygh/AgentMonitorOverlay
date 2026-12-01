import { AUTO_TITLE_EXTRA_MAX, AUTO_TITLE_MAX_CHARS, isAutoTitleLocal, type AutoTitleSettings } from "@amo-studio/protocol";
import { HostError } from "./shared.js";

// 自动命名 (设置 → 任务, 2026-12-01, plans/done/task-list.md): a change of the setting checked over the saved one. Pure, so
// config and the 试一下 route share it and it is tested without a Host.

export function mergeAutoTitle(saved: AutoTitleSettings, patch: Record<string, unknown>, isChannel: (id: string) => boolean): AutoTitleSettings {
  const next: AutoTitleSettings = { ...saved };
  if (patch.channelId !== undefined) {
    const id = patch.channelId;
    // This computer's Claude Code or Codex login (AUTO_TITLE_LOCAL), or a channel of 设置 → 模型.
    if (id !== null && (typeof id !== "string" || !(isAutoTitleLocal(id) || isChannel(id)))) throw new HostError("bad_request", "自动命名要选 设置 → 模型 里建的一个渠道，或者本机的 Claude Code / Codex");
    next.channelId = id;
  }
  if (patch.model !== undefined) {
    const m = patch.model;
    if (m !== null && (typeof m !== "string" || m.trim().length > 100)) throw new HostError("bad_request", "model must be a model name or null");
    next.model = typeof m === "string" && m.trim() ? m.trim() : null;
  }
  for (const key of ["afterFirstTurn", "projectPrefix"] as const) {
    if (patch[key] === undefined) continue;
    if (typeof patch[key] !== "boolean") throw new HostError("bad_request", `${key} must be true or false`);
    next[key] = patch[key];
  }
  if (patch.maxChars !== undefined) {
    const n = patch.maxChars;
    if (typeof n !== "number" || !Number.isInteger(n) || n < AUTO_TITLE_MAX_CHARS.min || n > AUTO_TITLE_MAX_CHARS.max) throw new HostError("bad_request", `标题最多几个字：${AUTO_TITLE_MAX_CHARS.min} 到 ${AUTO_TITLE_MAX_CHARS.max}`);
    next.maxChars = n;
  }
  if (patch.extra !== undefined) {
    if (typeof patch.extra !== "string" || patch.extra.length > AUTO_TITLE_EXTRA_MAX) throw new HostError("bad_request", `补充要求最多 ${AUTO_TITLE_EXTRA_MAX} 个字`);
    next.extra = patch.extra.trim();
  }
  return next;
}
