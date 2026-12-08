// The viewer windows (查看器, stage 13) as pure logic, so it can be tested without Electron: what address a request
// opens, and which window it goes to. One preview window per session (R4-20, 2026-12-08; one for all before, so several
// sessions took it from each other) is reused for every file it opens; 固定 (pin) keeps a window, and that session's
// next file opens in a new preview window. What no session opened (书签) shares one.

const ID = /^[\w-]{1,80}$/;
const MAX_PATH = 1000;

const line = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : null);

/**
 * `#viewer?path=…&workspace=…&line=…&end=…&mode=…&session=…&n=…` for a valid request, null otherwise. `n` makes every open a hash
 * change, so the same file asked for twice still scrolls the window back to its line.
 */
export function viewerHash(target: unknown, nonce: number): string | null {
  const t = target as { path?: unknown; pack?: unknown; item?: unknown; workspaceId?: unknown; line?: unknown; endLine?: unknown; mode?: unknown; sessionId?: unknown; remote?: unknown; cwd?: unknown; background?: unknown } | null;
  // Whose window it is (S14-A: also where comments written in the viewer go by default).
  const session = sessionIdOf(t);
  /** An AI asked: the page does not change under a comment being written (R4-20). */
  const last = (q: URLSearchParams) => {
    if (t?.background === true) q.set("bg", "1");
    q.set("n", String(nonce));
    return `#viewer?${q.toString()}`;
  };
  // 查看包 (2026-10-23): the window shows a pack by its id; it reads the pack itself.
  if (t && typeof t.pack === "string") {
    if (!ID.test(t.pack)) return null;
    // The item to show first (what the agent just added).
    const q = new URLSearchParams({ pack: t.pack });
    if (typeof t.item === "string" && ID.test(t.item)) q.set("item", t.item);
    // 远程 Reviewer (2026-11-02): a remote task's pack (its task's id), read from the computer it runs on.
    if (typeof t.remote === "string" && ID.test(t.remote)) q.set("remote", t.remote);
    if (session) q.set("session", session);
    return last(q);
  }
  if (typeof t?.path !== "string" || !t.path || t.path.length > MAX_PATH || /[\0\r\n]/.test(t.path)) return null;
  const q = new URLSearchParams({ path: t.path });
  if (typeof t.workspaceId === "string" && ID.test(t.workspaceId)) q.set("workspace", t.workspaceId);
  const start = line(t.line);
  if (start) {
    q.set("line", String(start));
    const end = line(t.endLine);
    if (end && end > start) q.set("end", String(end));
  }
  if (t.mode === "changes") q.set("mode", "changes");
  if (session) q.set("session", session);
  // 远程 step 3 (2026-10-29): a file of a remote task (its id), fetched from the computer it runs on first.
  if (typeof t.remote === "string" && ID.test(t.remote)) {
    q.set("remote", t.remote);
    if (typeof t.cwd === "string" && t.cwd && t.cwd.length <= MAX_PATH && !/[\0\r\n]/.test(t.cwd)) q.set("cwd", t.cwd);
  }
  return last(q);
}

/** The session a request names, when it is a valid id. */
export function sessionIdOf(target: unknown): string | null {
  const id = (target as { sessionId?: unknown } | null)?.sessionId;
  return typeof id === "string" && ID.test(id) ? id : null;
}

/**
 * Which windows are viewers, whose each is, and which are previews. `W` is the window type (BrowserWindow in the app,
 * anything in tests). `owner`: the session's id, "" for what no session opened. Closing a window must be reported with
 * `closed`.
 */
export class ViewerSet<W> {
  /** The preview window of each owner. */
  private readonly previews = new Map<string, W>();
  private readonly pinned = new Map<W, string>();

  /** Whose viewer `win` is; null when it is none. */
  ownerOf(win: W): string | null {
    for (const [owner, w] of this.previews) if (w === win) return owner;
    return this.pinned.get(win) ?? null;
  }

  /**
   * Where an open request goes: the window to reuse, or null to create a new one (then call `created`). A link followed
   * inside a viewer (`from`) stays in that window; inside a pinned one it goes to its owner's preview.
   */
  target(owner: string, from: W | null = null): { owner: string; reuse: W | null } {
    const own = from === null ? null : this.ownerOf(from);
    if (own === null) return { owner, reuse: this.previews.get(owner) ?? null };
    return { owner: own, reuse: this.pinned.has(from!) ? (this.previews.get(own) ?? null) : from };
  }

  /** A new window became its owner's preview. */
  created(win: W, owner: string): void {
    this.previews.set(owner, win);
  }

  /** 固定: the window is kept; its owner's next open makes a new preview. Returns whether `win` is a viewer at all. */
  pin(win: W): boolean {
    const owner = this.ownerOf(win);
    if (owner === null) return false;
    if (this.previews.get(owner) === win) this.previews.delete(owner);
    this.pinned.set(win, owner);
    return true;
  }

  isPinned(win: W): boolean {
    return this.pinned.has(win);
  }

  /** 关掉其他查看器: every viewer but `win` that is not pinned. */
  others(win: W): W[] {
    return [...this.previews.values()].filter((w) => w !== win);
  }

  closed(win: W): void {
    for (const [owner, w] of this.previews) if (w === win) this.previews.delete(owner);
    this.pinned.delete(win);
  }

  all(): W[] {
    return [...this.previews.values(), ...this.pinned.keys()];
  }
}

/** 另存为 (2026-11-11): the name offered in the save dialog — no folder parts, none of the characters Windows refuses. */
export function safeFileName(name: string): string {
  const base = String(name ?? "").split(/[\\/]/).pop() ?? "";
  // eslint-disable-next-line no-control-regex
  const clean = base.replace(/[<>:"|?*\u0000-\u001f]/g, "_").replace(/[. ]+$/, "").trim();
  return clean || "图片";
}
