import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { DESK_FILE_MAX, DESK_PAGE, DESK_SNAPSHOT_DIR, experimentalEnabled, inTurn, type DeskEntry, type DeskFile, type DeskInfo, type DeskMove, type HostEvent, type Id, type Session, type Task } from "@amo-studio/protocol";
import { HostError } from "../../core/shared.js";
import { Feature } from "../../core/feature.js";
import { agentsMd, CLAUDE_MD, GITIGNORE, PAGE_HTML, README_MD } from "./seed.js";
import { deskSnapshot } from "./snapshot.js";
import { isDesk, moveFolder, realFs, targetProblem, within, type MoveFs } from "./move.js";

/** Where the person put the folder (absent: the default). */
export const DESK_FOLDER_KEY = "desk:folder";
/** The 工作台主控 task. groups.ts reads it too: that task's sessions get the desk tools. */
export const DESK_TASK_KEY = "desk:task";

/** Waits after a change of AMO before _amo/ is written again, and after a file change before it is said and committed. */
const SNAPSHOT_DELAY = 1500;
const FILES_DELAY = 400;
const COMMIT_DELAY = 5000;
/** What the page cannot reach: git's own files. */
const HIDDEN = /^\.git(\/|$)/;
/**
 * A file being written: ours (`x.<pid>.tmp`) and the agents' (Claude writes `x.tmp.<pid>.<hash>` and renames it, seen in
 * the 12-02 real-model run, where they showed up in the commit message; DSH: `.x.<pid>.<uuid>.tmpdir/`). Not said, not
 * listed, not named in a commit.
 */
const WRITING = /\.tmp(dir)?(\.[\w.-]*)?(\/|$)/;

const posix = (p: string) => p.split(sep).join("/");

/**
 * 工作台 (2026-12-02, protocol/src/desk.ts, plans/desk.md): one for the whole of AMO, a folder on this computer. This
 * feature makes it ready (its git, its first files, the project 工作台 the 主控's sessions run in), keeps _amo/ as AMO
 * changes, says when the folder's files change and commits them, answers the page's bridge, and gives the 工作台主控 its
 * cross-task work (mcp.ts). All of it only while 设置 → 测试功能 「工作台」 is on (the user, 12-02: 做成测试功能…不要过度
 * 耦合，这样万一不好用方便我们随时回滚): off, it does nothing and the folder and the task stay as they are.
 */
export class DeskFeature extends Feature<"config" | "projects" | "sessions" | "tasks"> {
  private watcher: FSWatcher | null = null;
  private watching = "";
  private snapshotTimer: NodeJS.Timeout | null = null;
  private filesTimer: NodeJS.Timeout | null = null;
  private commitTimer: NodeJS.Timeout | null = null;
  private changed = new Set<string>();
  private committing: Promise<void> = Promise.resolve();

  enabled(): boolean {
    return experimentalEnabled(this.f.config.experimentalFeatures(), "desk");
  }

  private requireEnabled(): void {
    if (!this.enabled()) throw new HostError("bad_request", "工作台没有打开：在 设置 → 测试功能 里打开「工作台」");
  }

  /**
   * `desk` in Studio's data folder (R3-1, the user 12-02: 工作台功能正式开启时，默认用 amo 的 data 文件夹，但是可以设置成别的) —
   * beside the database, not the data folder itself (the database and host-token are there); an ASCII name. Before, it
   * was 文档\AMO 工作台, joined onto the home folder, which missed a 文档 the system had moved (D:\MyDoc\Doc). Tests and
   * e2e get their own place.
   */
  defaultFolder(): string {
    if (process.env.AMO_STUDIO_DESK_DIR) return process.env.AMO_STUDIO_DESK_DIR;
    if (this.store.path === ":memory:") return join(tmpdir(), `amo-studio-test-desk-${process.pid}`);
    return join(dirname(this.store.path), "desk");
  }

  /**
   * A 工作台 made before the default moved (R3-1) stays where it is: its folder — the project its 主控 task runs in, else
   * the old default when that one is set up — is kept as the person's choice. Once, at the Host's start.
   */
  private keepOldFolder(): void {
    if (this.store.getKv(DESK_FOLDER_KEY)?.value) return;
    const id = this.store.getKv(DESK_TASK_KEY)?.value;
    const task = id ? this.store.getTask(id) : undefined;
    let old = task ? this.store.getWorkspace(task.workspaceId)?.path : undefined;
    const legacy = join(homedir(), "Documents", "AMO 工作台");
    if (!old && !process.env.AMO_STUDIO_DESK_DIR && process.env.AMO_STUDIO_TEST !== "1" && isDesk(legacy)) old = legacy;
    if (old && resolve(old).toLowerCase() !== resolve(this.defaultFolder()).toLowerCase()) {
      this.store.setKv(DESK_FOLDER_KEY, old);
      this.log(`desk: kept the 工作台 where it is: ${old} (the default is ${this.defaultFolder()} now)`);
    }
  }

  folder(): string {
    return this.store.getKv(DESK_FOLDER_KEY)?.value || this.defaultFolder();
  }

  taskId(): Id | null {
    const id = this.store.getKv(DESK_TASK_KEY)?.value;
    const task = id ? this.store.getTask(id) : undefined;
    return task && !task.archivedAt ? task.id : null;
  }

  private workspaceId(): Id | null {
    const want = resolve(this.folder()).toLowerCase();
    return this.store.listWorkspaces().find((w) => !w.archivedAt && resolve(w.path).toLowerCase() === want)?.id ?? null;
  }

  info(): DeskInfo {
    const folder = this.folder();
    return { folder, defaultFolder: this.defaultFolder(), ready: existsSync(join(folder, ".git")) && existsSync(join(folder, "AGENTS.md")), workspaceId: this.workspaceId(), taskId: this.taskId() };
  }

  /** Tests: the file operations a move uses (failures put in). */
  moveFs: MoveFs = realFs;

  /**
   * 设置 → 工作台文件夹 (R3-1, 2026-12-02): where the 工作台 is. Not set up yet: only remembered. Set up: moved there whole
   * (move.ts: its .git with it; nothing lost when it fails), or — when the place is a 工作台 already — that one is used
   * and neither is touched. Its project follows, AGENTS.md's path too. The sessions working in it ran in the old folder
   * (Claude keeps a conversation by the folder it ran in, Codex and DSH keep the folder in the thread): they are archived
   * first — which also closes their processes, which hold the folder on Windows — and the 主控 task goes on in a new
   * session on the model of its latest one, told where it is now. Refused while one of them is in a turn.
   */
  async setFolder(input: { folder?: unknown }): Promise<DeskInfo> {
    this.requireEnabled();
    const raw = input.folder;
    if (raw !== null && raw !== undefined && raw !== "" && (typeof raw !== "string" || !isAbsolute(raw.trim()))) throw new HostError("bad_request", "folder 要写完整路径，比如 D:\\AMO-Desk");
    const chosen = typeof raw === "string" && raw.trim() ? resolve(raw.trim()) : "";
    const from = resolve(this.folder());
    const to = resolve(chosen || this.defaultFolder());
    const remember = () => {
      if (chosen && chosen.toLowerCase() !== resolve(this.defaultFolder()).toLowerCase()) this.store.setKv(DESK_FOLDER_KEY, chosen);
      else this.store.deleteKv(DESK_FOLDER_KEY);
    };
    if (from.toLowerCase() === to.toLowerCase() || !isDesk(from)) {
      remember();
      this.publish({ type: "desk.changed", paths: [] });
      return this.info();
    }
    if (within(to, from) || within(from, to)) throw new HostError("bad_request", `新位置不能在现在的工作台文件夹里面，也不能是它的上一级：${to}`);
    const adopt = isDesk(to);
    const problem = adopt ? null : targetProblem(to);
    if (problem) throw new HostError("conflict", problem);
    const wsId = this.workspaceId();
    const taken = this.store.listWorkspaces().find((w) => !w.archivedAt && w.id !== wsId && resolve(w.path).toLowerCase() === to.toLowerCase());
    if (taken) throw new HostError("conflict", `${to} 已经是项目「${taken.name}」了：换一个文件夹`);
    const working = wsId ? this.store.listSessions().filter((x) => x.workspaceId === wsId && !x.archivedAt) : [];
    const moving = working.find((x) => inTurn(x.status));
    if (moving) throw new HostError("conflict", `主控的会话「${moving.title || moving.id}」还在跑：等这一轮做完，或者在对话里停下，再搬`);

    // The 主控 task's session to go on from: its latest main one.
    const taskId = this.taskId();
    const last = working.filter((x) => x.taskId === taskId && x.kind !== "sub").sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
    // Quiet: what is pending goes into the history first; no watcher, timer or git holds the folder.
    if (this.commitTimer) {
      clearTimeout(this.commitTimer);
      this.commitTimer = null;
      await this.commit("工作台：搬家前");
    }
    await this.committing;
    this.close();
    // Archived first: their processes close (on Windows a process's working folder cannot be renamed).
    const archived: Session[] = [];
    for (const x of working.filter((w) => w.kind !== "sub")) {
      if (this.store.getSession(x.id)?.archivedAt) continue;
      await this.f.sessions.archive(x.id);
      archived.push(x);
    }
    let leftover: string | null = null;
    try {
      if (!adopt) leftover = moveFolder(from, to, this.moveFs).leftover;
    } catch (err) {
      for (const x of archived) await this.f.sessions.unarchive(x.id).catch(() => undefined);
      this.startWatching();
      throw err;
    }
    if (wsId) this.publish({ type: "workspace.upserted", workspace: this.store.setWorkspacePath(wsId, to) });
    remember();
    if (!adopt) {
      // AGENTS.md names its folder (the first files were written with it): the new one now.
      const rules = join(to, "AGENTS.md");
      const text = readFileSync(rules, "utf8");
      if (text.includes(from)) writeFileSync(rules, text.split(from).join(to));
    }
    this.lastSnapshot.clear();
    this.writeSnapshot();
    this.startWatching();
    if (!adopt) await this.commit(`工作台：从 ${from} 搬到这里`);
    let sessionId: Id | null = null;
    if (taskId && last) {
      const { mcp: _mcp, ...options } = last.options ?? {};
      const said = [
        `【工作台搬家】工作台文件夹${adopt ? "换成了" : "从"} ${adopt ? to : `${from} 搬到了 ${to}`}${adopt ? `（原来在 ${from}）` : ""}。`,
        `之前的主控会话是在旧位置里开的，换了位置接不上，已经归档（在任务页还能看）：${archived.filter((x) => x.taskId === taskId).map((x) => `「${x.title || x.id}」`).join("、")}。`,
        "先读这个文件夹里的 AGENTS.md 和 README.md，看看各区域的记录，接着做；做完告诉人你接上了哪些事。",
      ].join("\n");
      const started = await this.f.tasks.addSession(taskId, { profileId: last.profileId, options, ...(last.title ? { title: last.title } : {}), text: said });
      sessionId = started.id;
    }
    this.publish({ type: "desk.changed", paths: [] });
    const moved: DeskMove = { from, to, adopted: adopt, archived: archived.map((x) => x.id), sessionId, leftover };
    this.log(`desk: moved ${from} -> ${to}${adopt ? " (a 工作台 was there: used as it is)" : ""}; archived ${archived.length}; new session ${sessionId ?? "-"}${leftover ? `; left ${leftover}` : ""}`);
    return { ...this.info(), moved };
  }

  /**
   * Makes the folder ready: the folder, its git, the first files where there are none (never over the person's),
   * _amo/, and the project 工作台 the 主控's sessions run in.
   */
  async setup(): Promise<DeskInfo> {
    this.requireEnabled();
    const folder = this.folder();
    mkdirSync(folder, { recursive: true });
    const seed: Array<[string, string]> = [
      ["AGENTS.md", agentsMd(folder)],
      ["CLAUDE.md", CLAUDE_MD],
      ["README.md", README_MD],
      [DESK_PAGE, PAGE_HTML],
      [".gitignore", GITIGNORE],
    ];
    for (const [name, text] of seed) if (!existsSync(join(folder, name))) writeFileSync(join(folder, name), text);
    this.writeSnapshot();
    if (!existsSync(join(folder, ".git"))) {
      await this.git(["init", "-q"]);
      await this.commit("工作台：开始");
    }
    const { workspace, added } = this.f.projects.ensureWorkspace({ path: folder, name: "工作台", description: "AMO 工作台的文件夹（设置 → 测试功能 「工作台」）：工作台主控在这里工作，规则在 AGENTS.md。" });
    if (added) this.publish({ type: "workspace.upserted", workspace });
    this.startWatching();
    this.publish({ type: "desk.changed", paths: [] });
    return this.info();
  }

  /** The task just made in the 工作台 project becomes the 工作台主控: remembered, and pinned at the top of the list. */
  markTask(input: { taskId?: unknown }): DeskInfo {
    this.requireEnabled();
    if (typeof input.taskId !== "string") throw new HostError("bad_request", "taskId is required");
    const task = this.requireTask(input.taskId);
    if (task.workspaceId !== this.workspaceId()) throw new HostError("bad_request", "工作台主控的任务要建在项目「工作台」（工作台文件夹）里");
    this.store.setKv(DESK_TASK_KEY, task.id);
    const pinned = this.f.config.settings().pinnedTasks ?? [];
    if (!pinned.includes(task.id)) this.f.config.updateSettings({ pinnedTasks: [task.id, ...pinned] });
    this.publish({ type: "desk.changed", paths: [] });
    return this.info();
  }

  // ---- the page's bridge

  /** A path of the folder from the page or an agent: inside it, not git's own files. */
  private inside(path: unknown): { abs: string; rel: string } {
    if (typeof path !== "string") throw new HostError("bad_request", "path is required");
    const root = resolve(this.folder());
    const abs = resolve(root, path.replace(/^[\\/]+/, ""));
    const rel = posix(relative(root, abs));
    if (rel.startsWith("..") || isAbsolute(rel) || HIDDEN.test(rel)) throw new HostError("bad_request", `${path} 不在工作台文件夹里`);
    return { abs, rel };
  }

  readFile(path: unknown): DeskFile {
    this.requireEnabled();
    const { abs, rel } = this.inside(path);
    if (!existsSync(abs) || !statSync(abs).isFile()) throw new HostError("not_found", `工作台里没有 ${rel}`);
    const st = statSync(abs);
    if (st.size > DESK_FILE_MAX) throw new HostError("bad_request", `${rel} 太大（${st.size} 字节）`);
    return { path: rel, text: readFileSync(abs, "utf8"), mtime: st.mtimeMs };
  }

  writeFile(input: { path?: unknown; text?: unknown }): DeskFile {
    this.requireEnabled();
    const { abs, rel } = this.inside(input.path);
    if (rel === "" || rel.startsWith(`${DESK_SNAPSHOT_DIR}/`) || rel === DESK_SNAPSHOT_DIR) throw new HostError("bad_request", `${DESK_SNAPSHOT_DIR}/ 是 Studio 写的，只读`);
    if (typeof input.text !== "string") throw new HostError("bad_request", "text is required");
    if (Buffer.byteLength(input.text) > DESK_FILE_MAX) throw new HostError("bad_request", "text is too long");
    mkdirSync(resolve(abs, ".."), { recursive: true });
    const tmp = `${abs}.${process.pid}.tmp`;
    writeFileSync(tmp, input.text);
    renameSync(tmp, abs);
    return { path: rel, text: input.text, mtime: statSync(abs).mtimeMs };
  }

  list(dir: unknown): DeskEntry[] {
    this.requireEnabled();
    const { abs, rel } = this.inside(typeof dir === "string" ? dir : "");
    if (!existsSync(abs) || !statSync(abs).isDirectory()) throw new HostError("not_found", `工作台里没有文件夹 ${rel || "/"}`);
    return readdirSync(abs, { withFileTypes: true })
      .filter((e) => e.name !== ".git" && !WRITING.test(e.name))
      .map((e) => {
        const st = statSync(join(abs, e.name));
        return { name: e.name, path: rel ? `${rel}/${e.name}` : e.name, dir: e.isDirectory(), size: e.isDirectory() ? 0 : st.size, mtime: st.mtimeMs };
      })
      .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
  }

  /** The page's 「对主控说」: into the 工作台 task's latest main session, marked as from the page. */
  async say(input: { text?: unknown }): Promise<{ sessionId: Id }> {
    this.requireEnabled();
    const text = typeof input.text === "string" ? input.text.trim() : "";
    if (!text) throw new HostError("bad_request", "text is required");
    if (text.length > 20_000) throw new HostError("bad_request", "text is too long");
    const taskId = this.taskId();
    if (!taskId) throw new HostError("conflict", "还没有工作台主控：在新建任务页的「工作台」选项卡里建一个");
    const session = this.latestMain(taskId);
    if (!session) throw new HostError("conflict", "工作台主控还没有会话：在它的任务里开一个");
    await this.f.sessions.sendMessage(session.id, `【来自工作台页面】${text}`);
    return { sessionId: session.id };
  }

  /** A task's latest main session not archived (where a word to the task goes). */
  latestMain(taskId: Id): Session | undefined {
    return this.store
      .listSessions({ taskId })
      .filter((s) => !s.archivedAt && s.kind === "main" && !s.parentId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  }

  // ---- the 工作台主控's cross-task work (mcp.ts; the user, 12-01: 跨任务不用每次同意)

  /**
   * Whether a session is listed the desk tools: a main session of the 工作台 project. By project, not by task: the task's
   * first session asks for its tools before the new-task page has marked the task (markTask comes after it is made).
   */
  listedFor(sessionId: Id): boolean {
    const s = this.store.getSession(sessionId);
    const ws = s ? this.workspaceId() : null;
    return !!s && !!ws && s.workspaceId === ws && s.kind !== "sub";
  }

  /** The caller, when it is a session of the 工作台主控 task. */
  lead(sessionId: Id): Session {
    this.requireEnabled();
    const s = this.store.getSession(sessionId);
    const taskId = this.taskId();
    if (!s || !taskId || s.taskId !== taskId || s.kind === "sub") throw new HostError("bad_request", "只有工作台主控（工作台任务里的会话）能用 desk_* 工具");
    return s;
  }

  async createTask(fromId: Id, input: { project?: unknown; title?: unknown; description?: unknown; text?: unknown; model?: unknown; effort?: unknown; permission?: unknown; report?: unknown; sessionTitle?: unknown }): Promise<{ task: Task; session: Session | null }> {
    this.lead(fromId);
    if (typeof input.project !== "string" || !input.project.trim()) throw new HostError("bad_request", "project is required: a project's name, id or folder (_amo/projects.json lists them)");
    const workspace = this.f.sessions.workspaceByRef(input.project);
    if (workspace.id === this.workspaceId()) throw new HostError("bad_request", "工作台自己的项目里不另建任务：派活去别的项目");
    const title = typeof input.title === "string" ? input.title.trim().slice(0, 200) : "";
    if (!title) throw new HostError("bad_request", "title is required");
    let { task } = await this.f.tasks.createTask({ title, workspaceId: workspace.id });
    if (typeof input.description === "string" && input.description.trim()) task = this.f.tasks.updateTask(task.id, { description: input.description });
    const text = typeof input.text === "string" ? input.text.trim() : "";
    const session = text ? await this.startSession(fromId, { taskId: task.id, text, model: input.model, effort: input.effort, permission: input.permission, report: input.report, title: input.sessionTitle }) : null;
    return { task: this.requireTask(task.id), session };
  }

  async startSession(fromId: Id, input: { taskId?: unknown; text?: unknown; model?: unknown; effort?: unknown; permission?: unknown; report?: unknown; title?: unknown }): Promise<Session> {
    const from = this.lead(fromId);
    if (typeof input.taskId !== "string") throw new HostError("bad_request", "taskId is required");
    const task = this.requireTask(input.taskId);
    if (task.archivedAt) throw new HostError("read_only", `任务「${task.title}」已归档`);
    if (task.remote) throw new HostError("bad_request", "远程任务的会话在它自己的电脑上开");
    const { taskId: _t, ...rest } = input;
    return this.f.sessions.startPeer(from.id, rest, task.id);
  }

  async message(fromId: Id, input: { taskId?: unknown; sessionId?: unknown; text?: unknown }): Promise<{ sessionId: Id; mode: string }> {
    const from = this.lead(fromId);
    const text = typeof input.text === "string" ? input.text.trim() : "";
    if (!text) throw new HostError("bad_request", "text is required");
    let target: Session | undefined;
    if (typeof input.sessionId === "string" && input.sessionId) target = this.store.getSession(input.sessionId) ?? undefined;
    else if (typeof input.taskId === "string" && input.taskId) target = this.latestMain(this.requireTask(input.taskId).id);
    else throw new HostError("bad_request", "taskId or sessionId is required");
    if (!target) throw new HostError("not_found", "找不到要传话的会话（任务还没有会话时，用 desk_session_start 开一个）");
    if (target.archivedAt) throw new HostError("read_only", `会话「${target.title}」已归档`);
    if (target.id === from.id) throw new HostError("bad_request", "不用给自己传话");
    const { mode } = await this.f.sessions.sendMessage(target.id, `【工作台主控「${from.title || "工作台"}」传话：要回复它，用 mailbox_send 给会话 ${from.id}】\n${text}`);
    return { sessionId: target.id, mode };
  }

  async archiveSession(fromId: Id, input: { sessionId?: unknown; stop?: unknown }): Promise<Session[]> {
    const from = this.lead(fromId);
    if (typeof input.sessionId !== "string") throw new HostError("bad_request", "sessionId is required");
    const s = this.store.getSession(input.sessionId);
    if (!s) throw new HostError("not_found", `没有会话 ${input.sessionId}`);
    if (s.id === from.id) throw new HostError("bad_request", "不能归档你自己");
    if (s.archivedAt) throw new HostError("bad_request", `会话「${s.title}」已经归档了`);
    if (inTurn(s.status)) {
      if (input.stop !== true) throw new HostError("conflict", `会话「${s.title || s.id}」还在跑（${s.status}）：等它做完，或者带 stop: true 停掉再归档`);
      await this.f.sessions.interrupt(s.id).catch(() => undefined);
    }
    return this.f.sessions.archive(s.id);
  }

  async archiveTask(fromId: Id, input: { taskId?: unknown; stop?: unknown }): Promise<Task> {
    this.lead(fromId);
    if (typeof input.taskId !== "string") throw new HostError("bad_request", "taskId is required");
    const task = this.requireTask(input.taskId);
    if (task.id === this.taskId()) throw new HostError("bad_request", "不能归档工作台主控自己的任务");
    if (task.archivedAt) throw new HostError("bad_request", `任务「${task.title}」已经归档了`);
    const moving = this.store.listSessions({ taskId: task.id }).filter((s) => !s.archivedAt && inTurn(s.status));
    if (moving.length) {
      if (input.stop !== true) throw new HostError("conflict", `任务「${task.title}」还有 ${moving.length} 个会话在跑：等它们做完，或者带 stop: true 停掉再归档`);
      for (const s of moving) await this.f.sessions.interrupt(s.id).catch(() => undefined);
    }
    return this.f.tasks.archiveTask(task.id);
  }

  // ---- keeping the folder

  /** Started with the Host: _amo/ follows AMO, and the folder is watched while 工作台 is on and the folder ready. */
  watch(): void {
    this.keepOldFolder();
    this.host.on("event", (e: HostEvent) => {
      if (e.type === "settings.updated") return this.startWatching();
      if (e.type === "task.upserted" || e.type === "session.upserted" || e.type === "workspace.upserted" || e.type === "topic.upserted" || e.type === "workspace.removed") this.scheduleSnapshot();
    });
    this.startWatching();
  }

  private scheduleSnapshot(): void {
    if (this.snapshotTimer || !this.watcher) return;
    this.snapshotTimer = setTimeout(() => {
      this.snapshotTimer = null;
      try {
        // The page hears of it as a change of _amo/ (its amo.on("amo")) — only when what it says changed.
        const paths = this.writeSnapshot();
        if (paths.length) this.publish({ type: "desk.changed", paths });
      } catch (err) {
        this.log(`desk: _amo/ not written: ${String(err)}`);
      }
    }, SNAPSHOT_DELAY);
    this.snapshotTimer.unref?.();
  }

  private lastSnapshot = new Map<string, string>();

  /** _amo/: what AMO knows now (snapshot.ts). Answers the files whose content changed (generatedAt aside). */
  writeSnapshot(): string[] {
    const dir = join(this.folder(), DESK_SNAPSHOT_DIR);
    mkdirSync(dir, { recursive: true });
    const files = deskSnapshot({ workspaces: this.store.listWorkspaces(), topics: this.store.listTopics(), tasks: this.store.listTasks(), sessions: this.store.listSessions(), profiles: this.profiles });
    const changed: string[] = [];
    for (const [name, value] of Object.entries(files)) {
      const { generatedAt: _at, ...rest } = value as { generatedAt?: string };
      const key = `${dir}|${name}`;
      const same = JSON.stringify(rest);
      if (this.lastSnapshot.get(key) === same && existsSync(join(dir, name))) continue;
      this.lastSnapshot.set(key, same);
      changed.push(`${DESK_SNAPSHOT_DIR}/${name}`);
      const tmp = join(dir, `${name}.${process.pid}.tmp`);
      writeFileSync(tmp, `${JSON.stringify(value, null, 1)}\n`);
      renameSync(tmp, join(dir, name));
    }
    return changed;
  }

  /** Watches the folder while 工作台 is on and the folder ready; stops otherwise (and when the folder moved). */
  private startWatching(): void {
    const folder = this.folder();
    const want = this.enabled() && existsSync(join(folder, ".git"));
    if (this.watcher && (!want || this.watching !== folder)) {
      this.watcher.close();
      this.watcher = null;
    }
    if (!want || this.watcher) return;
    try {
      this.watcher = watch(folder, { recursive: true }, (_kind, name) => {
        if (!name) return;
        const rel = posix(String(name));
        if (HIDDEN.test(rel) || WRITING.test(rel) || rel.startsWith(`${DESK_SNAPSHOT_DIR}/`) || rel === DESK_SNAPSHOT_DIR) return;
        this.changed.add(rel);
        this.scheduleFiles();
      });
      this.watcher.on("error", () => {
        this.watcher?.close();
        this.watcher = null;
      });
      this.watching = folder;
      this.scheduleSnapshot();
    } catch (err) {
      this.log(`desk: cannot watch ${folder}: ${String(err)}`);
    }
  }

  private scheduleFiles(): void {
    if (this.filesTimer) clearTimeout(this.filesTimer);
    this.filesTimer = setTimeout(() => {
      this.filesTimer = null;
      const paths = [...this.changed].sort();
      this.changed.clear();
      if (!paths.length) return;
      this.publish({ type: "desk.changed", paths });
      this.scheduleCommit(paths);
    }, FILES_DELAY);
    this.filesTimer.unref?.();
  }

  private pendingCommit = new Set<string>();
  private scheduleCommit(paths: string[]): void {
    for (const p of paths) this.pendingCommit.add(p);
    if (this.commitTimer) clearTimeout(this.commitTimer);
    this.commitTimer = setTimeout(() => {
      this.commitTimer = null;
      // Named only what is still there (a file written and renamed away within the wait is gone).
      const done = [...this.pendingCommit].filter((p) => existsSync(join(this.folder(), p)));
      this.pendingCommit.clear();
      const names = done.slice(0, 5).join("、") + (done.length > 5 ? ` 等 ${done.length} 个` : "");
      void this.commit(`工作台：${names}`);
    }, COMMIT_DELAY);
    this.commitTimer.unref?.();
  }

  /** Everything changed, one commit; one at a time. Nothing to commit is fine. */
  private commit(message: string): Promise<void> {
    this.committing = this.committing.then(async () => {
      try {
        await this.git(["add", "-A"]);
        await this.git(["-c", "user.name=AMO 工作台", "-c", "user.email=desk@amo.local", "commit", "-q", "--no-verify", "-m", message]);
      } catch (err) {
        const text = String(err);
        if (!/nothing to commit|nothing added|no changes added/i.test(text)) this.log(`desk: commit failed: ${text.slice(0, 300)}`);
      }
    });
    return this.committing;
  }

  private git(args: string[]): Promise<string> {
    return new Promise((done, fail) => {
      execFile("git", args, { cwd: this.folder(), windowsHide: true, encoding: "utf8" }, (err, stdout, stderr) => (err ? fail(new Error(`${stderr || stdout || err.message}`)) : done(stdout)));
    });
  }

  /** Stops watching and the timers (tests; and before the folder moves). */
  close(): void {
    this.watcher?.close();
    this.watcher = null;
    for (const t of [this.snapshotTimer, this.filesTimer, this.commitTimer]) if (t) clearTimeout(t);
    this.snapshotTimer = this.filesTimer = this.commitTimer = null;
    this.changed.clear();
    this.pendingCommit.clear();
  }
}
