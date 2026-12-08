/** What 设置 → 模型 shows: a channel, 快速选择 or 常用预设. */
export type ModelView = { kind: "channel"; id: string } | { kind: "quick" } | { kind: "presets" };

/** What was open last: 设置 opens on it again (for this window). */
export const lastModelView: { view: ModelView | null } = { view: null };

/** The channel 设置 → 模型 opens on next (左下角's 去登录, a link from another page of 设置). */
export function showModelChannel(id: string): void {
  lastModelView.view = { kind: "channel", id };
}
