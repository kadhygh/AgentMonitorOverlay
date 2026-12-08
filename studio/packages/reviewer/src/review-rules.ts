// The Git Review windows' addresses and which window a request goes to, as pure logic (tested without Electron).

const ID = /^[\w-]{1,80}$/;
/** A commit, abbreviated or full. */
const COMMIT = /^[0-9a-f]{7,64}$/;
/** A full commit id: the base 外部打开 Review gives (2026-10-18). */
const FULL = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

let opened = 0;

/**
 * `#review?workspace=…&session=…` (or `&commit=…`) for a valid target, null otherwise; `key` names the window: the
 * project's, or the project's commit's. A commit that is not 7–64 hex digits makes the target invalid. Stage 13:
 * `file` (absolute, or relative to the project) selects that file (用 git diff 看), with a nonce `n` so asking for it
 * again still reaches the page. `bySession` (R4-20, in Studio): a session has windows of its own; what no session
 * opened keeps one per project. `bg`: an AI asked (the page does not change under a comment being written).
 */
export function reviewHash(target: unknown, bySession = false): { key: string; hash: string; session: string | null } | null {
  const t = target as { workspaceId?: unknown; sessionId?: unknown; commit?: unknown; file?: unknown; base?: unknown; baseLabel?: unknown; remote?: unknown; background?: unknown } | null;
  if (typeof t?.workspaceId !== "string" || !ID.test(t.workspaceId)) return null;
  if (t.commit !== undefined && (typeof t.commit !== "string" || !COMMIT.test(t.commit))) return null;
  // 外部打开 Review: a base (full id) to compare with, and how the caller named it.
  if (t.base !== undefined && (typeof t.base !== "string" || !FULL.test(t.base))) return null;
  const base = typeof t.base === "string" ? t.base : null;
  const label = base && typeof t.baseLabel === "string" && t.baseLabel && t.baseLabel.length <= 100 && !/[\0\r\n]/.test(t.baseLabel) ? t.baseLabel : null;
  const commit = typeof t.commit === "string" ? t.commit : null;
  const file = typeof t.file === "string" && t.file && t.file.length <= 1000 && !/[\0\r\n]/.test(t.file) ? t.file : null;
  // 远程 Reviewer (2026-11-02): a remote task's project (the task's id), read from the computer it runs on — a window of its own.
  const remote = typeof t.remote === "string" && ID.test(t.remote) ? t.remote : null;
  const session = typeof t.sessionId === "string" && ID.test(t.sessionId) ? t.sessionId : null;
  const own = `${bySession && session ? `${session}/` : ""}${remote ? `${remote}:` : ""}`;
  if (commit) {
    const q = new URLSearchParams({ workspace: t.workspaceId, commit });
    if (base) q.set("base", base);
    if (file) {
      q.set("file", file);
      q.set("n", String(++opened));
    }
    if (remote) q.set("remote", remote);
    if (bySession && session) q.set("session", session);
    return { key: `${own}${t.workspaceId}@${base ? `${base}..` : ""}${commit}`, hash: `#review?${q.toString()}`, session };
  }
  const q = new URLSearchParams({ workspace: t.workspaceId });
  if (session) q.set("session", session);
  if (base) q.set("base", base);
  if (label) q.set("label", label);
  q.set("n", String(++opened));
  if (file) {
    q.set("file", file);
  }
  if (remote) q.set("remote", remote);
  if (t.background === true) q.set("bg", "1");
  return { key: `${own}${t.workspaceId}`, hash: `#review?${q.toString()}`, session };
}

/** A commit's window may show another commit of the same project (and session) instead, nothing else. */
export const canSwitch = (was: string, to: string): boolean => was.includes("@") && to.includes("@") && was.split("@")[0] === to.split("@")[0];
