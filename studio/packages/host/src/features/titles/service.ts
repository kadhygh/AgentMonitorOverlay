import { AUTO_TITLE_LOCAL, isAutoTitleLocal, isCommon, titleFromText, type AutoTitleSettings, type Id, type Session, type SessionItem } from "@amo-studio/protocol";
import { HostError, sessionMoving } from "../../core/shared.js";
import { mergeAutoTitle } from "../../core/auto-title-settings.js";
import { Feature } from "../../core/feature.js";
import { askTitle, cleanTitle, namerInput, namerSystem, type NamerRound } from "./namer.js";

/** This computer's Claude Code or Codex starts a process first: more time than a request over HTTP. */
const LOCAL_TIMEOUT_MS = 60_000;

/** A short conversation to try the settings on (自动命名 → 试一下). */
const SAMPLE: NamerRound[] = [
  {
    user: "调查一下项目里的热更逻辑。现在有人反馈测试桶能行，但是正式桶拉不到。因为项目要 pull 的话内容太多了，有没有办法只看热更相关的部分",
    reply: "我先看了热更的入口 HotUpdateManager 和两个桶的配置：正式桶的地址在 release 配置里多了一个斜杠，导致拉清单时 404。改法有两种……",
  },
];

/**
 * 自动命名 (2026-12-01, plans/done/task-list.md): a weak model of one of the person's channels (设置 → 任务) names a task's
 * session — and the task — after its first turn, and a session from its ⋯ on its last 3 rounds. A title is only
 * replaced while it is still the one cut from the first message (titleFromText): one the person or an agent gave stays.
 */
export class TitlesFeature extends Feature<"config" | "sessions" | "tasks"> {
  private readonly movingBefore = new Map<Id, boolean>();
  /** Sessions already named (or tried) after their first turn, in this Host's life: one try each. */
  private readonly tried = new Set<Id>();

  watchFirstTurns(): void {
    for (const s of this.store.listSessions()) this.movingBefore.set(s.id, sessionMoving(s));
    this.host.on("event", (e) => {
      if (e.type !== "session.upserted") return;
      const s = e.session;
      const moving = sessionMoving(s);
      const before = this.movingBefore.get(s.id) ?? false;
      this.movingBefore.set(s.id, moving);
      if (before && !moving) void this.afterTurn(s).catch((err: unknown) => this.log(`auto-title: ${s.id} failed: ${err instanceof Error ? err.message : String(err)}`));
    });
  }

  /** A session stopped moving: when it was a task's main session ending its first turn, name it (and the task). */
  private async afterTurn(s: Session): Promise<void> {
    const cfg = this.f.config.autoTitle();
    if (!cfg.channelId || !cfg.afterFirstTurn || this.tried.has(s.id)) return;
    if (s.kind !== "main" || s.topicId || s.archivedAt || s.runtime === "remote") return;
    // A 小队's session has no task (R3-25): only itself to name.
    const task = s.taskId ? this.store.getTask(s.taskId) : null;
    if (s.taskId && (!task || task.archivedAt || task.remote)) return;
    const workspaceId = task?.workspaceId ?? s.workspaceId;
    const turns = this.store.findItems(s.id, "turn", {}, { limit: 2 });
    if (turns.length !== 1) {
      if (turns.length > 1) this.tried.add(s.id);
      return;
    }
    const rounds = roundsOf(this.store.listItems(s.id)).slice(0, 1);
    const first = rounds[0];
    if (!first) return;
    const auto = titleFromText(first.user);
    const sessionAuto = !!auto && s.title === auto;
    const taskAuto = !!task && !!auto && (task.title === auto || !task.title);
    if (!sessionAuto && !taskAuto) return;
    this.tried.add(s.id);
    const started = Date.now();
    const title = this.withPrefix(cfg, workspaceId, await this.ask(cfg, workspaceId, rounds));
    // Still the ones cut from the first message (the person may have renamed meanwhile).
    const named: string[] = [];
    if (sessionAuto && this.store.getSession(s.id)?.title === auto) {
      await this.f.sessions.renameSession(s.id, title);
      named.push("session");
    }
    const t = task ? this.store.getTask(task.id) : null;
    if (taskAuto && t && !t.archivedAt && (t.title === auto || !t.title)) {
      this.f.tasks.updateTask(t.id, { title });
      named.push("task");
    }
    this.log(`auto-title: ${s.id} after its first turn → ${named.join(" + ") || "nothing (renamed meanwhile)"} in ${Date.now() - started} ms`);
  }

  /** 自动命名 from the session's ⋯: its last 3 rounds name it (only the session). */
  async nameSession(sessionId: Id): Promise<Session> {
    const s = this.requireSession(sessionId);
    if (s.archivedAt) throw new HostError("read_only", "归档的会话不能改名");
    if (s.runtime === "remote") throw new HostError("read_only", "远程任务的会话在原来那台电脑上命名");
    const cfg = this.f.config.autoTitle();
    if (!cfg.channelId) throw new HostError("conflict", "还没选起名用的模型：在 设置 → 任务 → 自动命名 里选一个渠道");
    const rounds = roundsOf(this.store.listLastItems(sessionId, 600)).slice(-3);
    if (!rounds.length) throw new HostError("conflict", "这个会话还没有对话，没法起名");
    const workspaceId = (s.taskId ? this.store.getTask(s.taskId)?.workspaceId : undefined) ?? s.workspaceId;
    const title = this.withPrefix(cfg, workspaceId, await this.ask(cfg, workspaceId, rounds));
    return this.f.sessions.renameSession(sessionId, title);
  }

  /** 试一下: the settings (saved, with the draft over them) on a sample conversation. */
  async tryOut(patch: unknown): Promise<{ title: string; ms: number }> {
    const draft = patch && typeof patch === "object" && !Array.isArray(patch) ? (patch as Record<string, unknown>) : {};
    const cfg = mergeAutoTitle(this.f.config.autoTitle(), draft, (id) => !!this.options.channels?.isChannel(id));
    if (!cfg.channelId) throw new HostError("bad_request", "先选一个渠道");
    const started = Date.now();
    const title = await this.ask(cfg, null, SAMPLE, "survivor_io");
    return { title: cfg.projectPrefix ? `survivor_io · ${title}` : title, ms: Date.now() - started };
  }

  private async ask(cfg: AutoTitleSettings, workspaceId: Id | null, rounds: readonly NamerRound[], projectName?: string): Promise<string> {
    const ws = workspaceId ? this.store.getWorkspace(workspaceId) : undefined;
    const project = projectName ?? (ws && !isCommon(ws) ? ws.name : null);
    const system = namerSystem(cfg.maxChars, cfg.extra);
    const input = namerInput(project, rounds);
    if (isAutoTitleLocal(cfg.channelId)) {
      const runtime = cfg.channelId === AUTO_TITLE_LOCAL.claude ? "claude" : "codex";
      if (!this.runtime.askOnce) throw new HostError("conflict", "这个 Studio 不能用本机的 Claude Code / Codex 起名");
      try {
        const title = cleanTitle(await this.runtime.askOnce(runtime, { system, input, model: cfg.model, timeoutMs: LOCAL_TIMEOUT_MS }), cfg.maxChars);
        if (!title) throw new Error("模型没有给出标题（回答里没有文字）");
        return title;
      } catch (err) {
        throw new HostError("runtime_error", `自动命名没成功（本机 ${runtime === "claude" ? "Claude Code" : "Codex"}）：${err instanceof Error ? err.message : String(err)}`);
      }
    }
    const target = this.options.channels?.directCall(cfg.channelId!, cfg.model);
    if (!target) throw new HostError("conflict", "这个渠道没有保存 Key 或没有模型：在 设置 → 模型 里看一下");
    try {
      return await askTitle(target, system, input, cfg.maxChars);
    } catch (err) {
      throw new HostError("runtime_error", `自动命名没成功：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** 「项目名 · 标题」 when the setting says so and the task has a project. */
  private withPrefix(cfg: AutoTitleSettings, workspaceId: Id, title: string): string {
    if (!cfg.projectPrefix) return title;
    const ws = this.store.getWorkspace(workspaceId);
    return ws && !isCommon(ws) ? `${ws.name} · ${title}` : title;
  }
}

/** A session's rounds from its items, oldest first: each message of the person (or put in for them) and the replies after it. */
export function roundsOf(items: readonly SessionItem[]): NamerRound[] {
  const rounds: NamerRound[] = [];
  for (const item of items) {
    if (item.type === "user") rounds.push({ user: item.text, reply: "" });
    else if (item.type === "agent" && rounds.length) {
      const r = rounds[rounds.length - 1]!;
      r.reply = r.reply ? `${r.reply}\n${item.markdown}` : item.markdown;
    }
  }
  return rounds.filter((r) => r.user.trim());
}
