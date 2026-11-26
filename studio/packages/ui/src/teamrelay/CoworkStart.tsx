import { useEffect, useMemo, useState } from "react";
import type { CoworkStart, CoworkStartConfirm, ModelProfile } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { useHostState } from "../host/useHostState.js";
import { useLiveResource } from "../host/live.js";
import { Modal } from "../lib/Modal.js";
import { TitleMark, WindowControls, WindowPlaceholder } from "../shell/WindowControls.js";
import type { PickWorld } from "../sessionpick/rows.js";
import { SessionPickerFields, useSessionPicker } from "../sessionpick/SessionPicker.js";
import { coworkLeadFromChatVersion } from "../sessionpick/versions.js";

// 开启协作 (2026-11-26, plans/cowork.md「从对话里拉起协作」, the user: 策划先和一个普通 agent 聊要做什么；设计内容和基本框架定下来
// 后决定开始协作，这时 agent 加载协作的工具，由 agent 拉起协作；拉起时弹一个窗口让人确认开不开、选人). The AI's cowork_start draft
// in a window of its own (「这样比较好处理，而且这时可以选人」): title, goal, repository and branch, whom to bring in (the team,
// with a search; the AI's picks ticked with its why), the first sentence for them, and this side's 主控 — a new session
// by default (「协作任务肯定会单独配一个 Agent」), the conversation itself, or another. No 事项 here (「这波主要是先拉进来」).
// 开启 is the person's word: the Host makes it all and tells the AI; 取消 makes nothing (and tells the AI too).

const hashId = () => new URLSearchParams(location.hash.split("?")[1] ?? "").get("id");

function useStarts(link: HostLink | null, onAdded?: (id: string) => void): CoworkStart[] {
  const [starts] = useLiveResource<CoworkStart[]>(
    {
      load: link ? () => call(link, "GET /api/cowork/starts", {}) : null,
      initial: [],
      onEvent: (cur, e) => {
        if (e.type !== "cowork.starts.changed") return cur;
        if (e.added) onAdded?.(e.added);
        return e.starts;
      },
    },
    [link],
  );
  return starts;
}

/** The window (#cowork-start?id=…). */
export function CoworkStartApp() {
  const host = useHostState();
  const id = hashId();
  const link = host.kind === "ready" ? host.link : null;
  const starts = useStarts(link);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (!link) return;
    void call(link, "GET /api/cowork/starts", {})
      .then(() => setLoaded(true))
      .catch(() => setLoaded(true));
  }, [link]);
  useEffect(() => {
    document.title = "开启协作";
  }, []);
  if (host.kind !== "ready") return <WindowPlaceholder title="开启协作">{host.kind === "connecting" ? "正在连接 Host…" : `未连接：${host.reason}`}</WindowPlaceholder>;
  const start = starts.find((s) => s.id === id);
  if (!start)
    return (
      <WindowPlaceholder title="开启协作" testId="cowork-start-gone">
        {loaded ? "这份拉起协作的草稿已经处理过了（开启或取消了）。可以关掉这个窗口。" : "正在读取…"}
      </WindowPlaceholder>
    );
  const { state } = host;
  return (
    <div className="cstart-win" data-testid="cowork-start-window">
      <div className="cstart-bar titlebar">
        <TitleMark />
        <span className="cstart-title">开启协作</span>
        <span className="cstart-from">来自会话「{start.sessionTitle}」</span>
        <span className="spacer" />
        <WindowControls />
      </div>
      <div className="cstart-body">
        <CoworkStartForm key={`${start.id} ${start.at}`} link={host.link} start={start} world={{ tasks: state.tasks, sessions: state.sessions, workspaces: state.workspaces, topics: state.topics }} profiles={state.profiles} onDone={() => window.close()} />
      </div>
    </div>
  );
}

/** The form, in the window or (a browser, no window to open) in a dialog over the workbench. */
export function CoworkStartForm({ link, start, world, profiles, onDone }: { link: HostLink; start: CoworkStart; world: PickWorld; profiles: readonly ModelProfile[]; onDone(): void }) {
  const d = start.draft;
  const [title, setTitle] = useState(d.title);
  const [goal, setGoal] = useState(d.goal);
  const [repo, setRepo] = useState(d.repo);
  const [branch, setBranch] = useState(d.branch);
  const [invite, setInvite] = useState(d.invite);
  const [picked, setPicked] = useState<string[]>(() => d.people.map((p) => p.name));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const version = useMemo(() => coworkLeadFromChatVersion({ coworkTitle: d.title || "协作", firstMessage: d.leadBrief }), [d.title, d.leadBrief]);
  const picker = useSessionPicker({ link, world, profiles, version, currentSessionId: start.sessionId });
  const people = usePeople(link, start.id);

  const act = async (what: "confirm" | "cancel") => {
    const lead = what === "confirm" ? picker.picked() : null;
    if (what === "confirm" && (!lead || !title.trim())) return;
    setBusy(true);
    setError(null);
    try {
      if (what === "cancel") await call(link, "POST /api/cowork/starts/:id/cancel", { id: start.id });
      else {
        const body: CoworkStartConfirm = { title, goal, repo, branch, people: picked, invite, lead: lead!.kind === "new" ? { kind: "new", start: lead!.target } : { kind: lead!.kind, sessionId: lead!.sessionId } };
        await call(link, "POST /api/cowork/starts/:id/confirm", { id: start.id }, body);
      }
      onDone();
    } catch (err) {
      setError(err instanceof HostApiError ? err.message : String(err));
      setBusy(false);
    }
  };

  return (
    <div className="cstart" data-testid="cowork-start">
      <span className="settings-hint">AI 按你们聊定的设计填好了，改完点「开启协作」：协作用你的账号建好，选的人收到邀请；这一方的主控按下面选的加入。取消就什么都不建。</span>
      <div className="fork-field">
        <span className="fork-label">标题</span>
        <input className="fork-input" value={title} maxLength={200} disabled={busy} onChange={(e) => setTitle(e.target.value)} aria-label="协作标题" data-testid="cstart-title" />
      </div>
      <div className="fork-field">
        <span className="fork-label">目标</span>
        <textarea className="fork-input cstart-goal" rows={6} value={goal} disabled={busy} onChange={(e) => setGoal(e.target.value)} aria-label="目标说明" placeholder="要做成什么样：从聊定的设计里摘，所有人都看得到" data-testid="cstart-goal" />
      </div>
      <div className="fork-field">
        <span className="fork-label">仓库分支</span>
        <div className="cstart-where">
          <input className="fork-input" value={repo} disabled={busy} onChange={(e) => setRepo(e.target.value)} aria-label="仓库" placeholder="仓库" data-testid="cstart-repo" />
          <input className="fork-input" value={branch} disabled={busy} onChange={(e) => setBranch(e.target.value)} aria-label="分支" placeholder="分支（设计文档先进分支，协作里放讨论和指针）" data-testid="cstart-branch" />
        </div>
      </div>
      <div className="fork-field">
        <span className="fork-label">拉谁</span>
        <PeoplePicker people={people} draft={d.people} picked={picked} onChange={setPicked} disabled={busy} />
      </div>
      <div className="fork-field">
        <span className="fork-label">给对方</span>
        <div>
          <textarea className="fork-input" rows={3} value={invite} disabled={busy} onChange={(e) => setInvite(e.target.value)} aria-label="给对方的第一句话" placeholder="他们收到邀请时看到的：想让他们做什么" data-testid="cstart-invite" />
          <span className="settings-hint">他们在中转里看到邀请：谁拉的、目标、想让他们做什么（就是这句话）；点「让我的主控接手」才把他们自己的 AI 拉进来。</span>
        </div>
      </div>
      <div className="cstart-lead">
        <span className="spick-step">这一方的主控</span>
        <SessionPickerFields picker={picker} link={link} profiles={profiles} busy={busy} onSubmit={() => void act("confirm")} testId="cstart-lead" />
      </div>
      {error && (
        <span className="form-error" role="alert">
          {error}
        </span>
      )}
      <div className="description-dialog-actions cstart-actions">
        <span className="settings-hint">{picked.length ? `拉 ${picked.length} 个人` : "还没选人：只有你自己"}</span>
        <span className="spacer" />
        <button type="button" className="btn-ghost" disabled={busy} onClick={() => void act("cancel")} data-testid="cstart-cancel">
          取消
        </button>
        <button type="button" className="btn-primary" disabled={busy || !picker.ready || !title.trim()} onClick={() => void act("confirm")} data-testid="cstart-confirm">
          {busy ? "正在开启…" : "开启协作"}
        </button>
      </div>
    </div>
  );
}

type Person = { name: string; nick: string; role: string; online: boolean };

function usePeople(link: HostLink, id: string): { members: Person[] | null; error: string | null } {
  const [out, setOut] = useState<{ members: Person[] | null; error: string | null }>({ members: null, error: null });
  useEffect(() => {
    let alive = true;
    call(link, "GET /api/cowork/starts/:id/people", { id })
      .then((r) => alive && setOut({ members: r.members, error: null }))
      .catch((err: unknown) => alive && setOut({ members: [], error: err instanceof HostApiError ? err.message : String(err) }));
    return () => void (alive = false);
  }, [link, id]);
  return out;
}

/** The team as a list with a search box; ticked = brought in. The AI's picks come first, with its why. */
function PeoplePicker({ people, draft, picked, onChange, disabled }: { people: { members: Person[] | null; error: string | null }; draft: CoworkStart["draft"]["people"]; picked: readonly string[]; onChange(next: string[]): void; disabled: boolean }) {
  const [query, setQuery] = useState("");
  const why = new Map(draft.map((p) => [p.name, p.why]));
  const all = people.members ?? [];
  const ordered = [...all.filter((m) => why.has(m.name)), ...all.filter((m) => !why.has(m.name))];
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = ordered.filter((m) => words.every((w) => `${m.name} ${m.nick} ${m.role}`.toLowerCase().includes(w)));
  const toggle = (name: string) => onChange(picked.includes(name) ? picked.filter((n) => n !== name) : [...picked, name]);
  return (
    <div className="spick-search">
      <input className="fork-input" type="search" value={query} placeholder="搜名字、昵称、角色（程序、美术…）" aria-label="搜索：团队成员" disabled={disabled} onChange={(e) => setQuery(e.target.value)} data-testid="cstart-people-search" />
      {people.error && (
        <span className="spick-note" role="alert">
          ! 读不到团队成员：{people.error}
        </span>
      )}
      <div className="spick-list cstart-people" role="group" aria-label="团队成员">
        {shown.map((m) => {
          const on = picked.includes(m.name);
          const w = why.get(m.name);
          return (
            <label key={m.name} className={`spick-row cstart-person${on ? " on" : ""}`} data-testid="cstart-person" data-name={m.name}>
              <span className="cstart-person-top">
                <input type="checkbox" checked={on} disabled={disabled} onChange={() => toggle(m.name)} />
                <span className="spick-main">{m.nick ? `${m.nick}（${m.name}）` : m.name}</span>
                <span className="spick-sub">{[m.role, m.online ? "在线" : "不在线"].filter(Boolean).join(" · ")}</span>
              </span>
              {w !== undefined && (
                <span className="cstart-why" data-testid="cstart-why">
                  AI 建议{w ? `：${w}` : ""}
                </span>
              )}
            </label>
          );
        })}
        {people.members === null && <span className="settings-hint spick-empty">正在读取团队成员…</span>}
        {people.members !== null && !all.length && !people.error && <span className="settings-hint spick-empty">团队里还没有别人</span>}
        {all.length > 0 && !shown.length && <span className="settings-hint spick-empty">没找到：换个词</span>}
      </div>
    </div>
  );
}

/**
 * In the workbench: a start an AI just asked for opens its window; while some wait, a line says so with 打开 (a window
 * closed by mistake, or Studio started again). Without the desktop shell (a browser) the form opens over the page.
 */
export function CoworkStarts({ link, world, profiles }: { link: HostLink; world: PickWorld; profiles: readonly ModelProfile[] }) {
  const [inPage, setInPage] = useState<string | null>(null);
  const open = (id: string) => {
    if (window.amo?.openCoworkStart) void window.amo.openCoworkStart({ id });
    else setInPage(id);
  };
  const starts = useStarts(link, open);
  const shown = inPage ? starts.find((s) => s.id === inPage) : undefined;
  if (!starts.length) return null;
  return (
    <>
      <div className="cstart-waiting" role="status" data-testid="cowork-start-waiting">
        {starts.map((s) => (
          <span key={s.id} className="cstart-waiting-row">
            <span>
              会话「{s.sessionTitle}」拉起了协作「{s.draft.title}」，等你确认开启
            </span>
            <button type="button" className="btn-ghost small" onClick={() => open(s.id)} data-testid="cowork-start-open">
              打开
            </button>
          </span>
        ))}
      </div>
      {shown && (
        <Modal className="cowork-dialog spick-dialog cstart-dialog" label="开启协作" testId="cowork-start-dialog" busy={false} onClose={() => setInPage(null)}>
          <span className="modal-title">开启协作</span>
          <CoworkStartForm link={link} start={shown} world={world} profiles={profiles} onDone={() => setInPage(null)} />
        </Modal>
      )}
    </>
  );
}
