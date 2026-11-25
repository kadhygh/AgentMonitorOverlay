import type { AmoTool, ToolResult } from "./tool-kit.js";

// The AMO tools as a Gemini session on agy gets them (2026-11-25, gemini优化 事项 3). agy showed its model 66 of the 69
// tools; the 3 left out were the 3 largest definitions (session_start 4242, cowork_matter 3794, cowork_post 2880 bytes
// as agy caches them; the largest one shown, duty_save, 2632) — and also the 3 with the most top-level parameters. Which
// of the two it is was not known yet (out/agy-tools-probe tells them apart); the definitions are made short here, and
// only for agy: Claude, Codex and DSH sessions keep the long descriptions their 主控 lean on.

/** The largest tool definition agy is known to show (duty_save's, on ybf's machine); every tool for agy stays at most this. */
export const AGY_TOOL_BYTES = 2632;

/**
 * The tools for an agy session: a tool with a `brief` is described by it, and amo_guide's collab section ends with the
 * whole descriptions of those tools, which the briefs point to.
 */
export function agyTools(tools: readonly AmoTool[]): AmoTool[] {
  const briefed = tools.filter((t) => t.brief);
  if (!briefed.length) return [...tools];
  const full = `\n\n## 这几个工具的完整说明（Gemini 会话里工具只带了简短说明）\n\n${briefed.map((t) => `### ${t.name}\n\n${t.description}`).join("\n\n")}`;
  return tools.map((t) => {
    if (t.brief) return { ...t, description: t.brief };
    if (t.name !== "amo_guide") return t;
    return {
      ...t,
      description: `${t.description} The collab section also has the whole descriptions of ${briefed.map((b) => b.name).join(", ")}.`,
      run: async (args) => {
        const r = await t.run(args);
        return args.section === "collab" && !r.isError ? withText(r, full) : r;
      },
    };
  });
}

function withText(r: ToolResult, more: string): ToolResult {
  const last = r.content.at(-1);
  if (last?.type !== "text") return { ...r, content: [...r.content, { type: "text", text: more.trimStart() }] };
  return { ...r, content: [...r.content.slice(0, -1), { type: "text", text: last.text + more }] };
}
