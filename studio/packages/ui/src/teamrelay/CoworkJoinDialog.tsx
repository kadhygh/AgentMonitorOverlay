import { useCallback, useEffect, useMemo, useState } from "react";
import { nameLine, refId, type CoworkChoice, type CoworkJoin, type CoworkRoleChoices, type Session } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { Modal } from "../lib/Modal.js";
import { relativeTime } from "../lib/status.js";
import { SearchList } from "../sessionpick/SearchList.js";
import type { Found } from "../sessionpick/rows.js";

// 拉进协作 (2026-11-23; reordered 2026-11-26, plans/cowork.md「gemini优化」第 4 条 — the user: 先选方式，再选内容。方式有两种：
// 作为某个协作这一方的主控；作为某个协作里某件事项的执行。选择协作和会话时用「列表 + 搜索框」). Before, a list of 协作 and a
// group of roles were stacked, which to pick first was unclear, the 事项 only showed once a 协作 was picked, and the 协作
// already joined or ended took up room. Now: first the way (two cards), then what — the 协作 this side has no 主控 in
// yet, or 「协作 › 事项」 of this side's open 事项 — each with a search box; those already joined, ended, or (事项) of the
// other side are folded under 「显示其余的」. Opened from elsewhere with the way (and the 协作) known, it starts at the second step.

type How = "lead" | "worker";

interface CoworkRow {
  id: string;
  cowork: CoworkChoice;
  roles: CoworkRoleChoices | null;
}

interface MatterRow {
  /** `<coworkId> <matterId>`. */
  id: string;
  cowork: CoworkChoice;
  matter: CoworkRoleChoices["openMatters"][number];
}

const words = (texts: readonly string[], q: string) => {
  const hay = texts.join("\n").toLowerCase();
  return q
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => hay.includes(w));
};

/** By 协作标题、人、项目、分支、目标; a pasted 协作 reference (cowork:<id>) picks it. */
function findCoworks(rows: readonly CoworkRow[], query: string): Found<CoworkRow> {
  const q = query.trim();
  if (!q) return { rows: [...rows], picked: null, note: null };
  if (/cowork:/.test(q)) {
    const id = refId(q, "cowork");
    const row = rows.find((r) => r.id === id);
    return row ? { rows: [row], picked: row.id, note: `认出了协作引用：「${row.cowork.title}」` } : { rows: [], picked: null, note: "你参加的协作里没有这一个" };
  }
  return { rows: rows.filter((r) => words([r.cowork.title, r.cowork.members.join(" "), r.cowork.repo, r.cowork.branch, r.cowork.goal], q)), picked: null, note: null };
}

/** By 事项标题、「事项 N」、协作标题. */
function findMatters(rows: readonly MatterRow[], query: string): Found<MatterRow> {
  const q = query.trim();
  if (!q) return { rows: [...rows], picked: null, note: null };
  return { rows: rows.filter((r) => words([r.matter.title, `事项 ${r.matter.no}`, `事项${r.matter.no}`, r.cowork.title, r.matter.side], q)), picked: null, note: null };
}

export function CoworkJoinDialog({ link, session, taskTitle, joined, how: howGiven, coworkId: coworkGiven, onClose, onJoined }: { link: HostLink; session: Session; taskTitle: string; joined: readonly CoworkJoin[]; how?: How; coworkId?: string; onClose(): void; onJoined(j: CoworkJoin): void }) {
  const [list, setList] = useState<{ me: string; coworks: CoworkChoice[] } | null>(null);
  const [roles, setRoles] = useState<Record<string, CoworkRoleChoices | { error: string }>>({});
  const [error, setError] = useState<string | null>(null);
  const [how, setHow] = useState<How | null>(howGiven ?? null);
  const [pick, setPick] = useState(howGiven === "lead" && coworkGiven ? coworkGiven : "");
  const [showRest, setShowRest] = useState(false);
  // 会话名带换行 (「gemini优化」第 5 条): the name it goes by there is one line.
  const [label, setLabel] = useState((nameLine(session.title) || nameLine(taskTitle) || "会话").slice(0, 60));
  const [busy, setBusy] = useState(false);
  const inIt = useMemo(() => new Set(joined.filter((j) => j.sessionId === session.id).map((j) => j.coworkId)), [joined, session.id]);

  useEffect(() => {
    let alive = true;
    call(link, "GET /api/cowork/coworks", {}).then(
      (v) => {
        if (!alive) return;
        setList(v);
        // The roles of each 协作 it could join, side by side (a person is in a handful).
        for (const c of v.coworks.filter((x) => !x.ended && !inIt.has(x.id)))
          call(link, "GET /api/cowork/:id/roles", { id: c.id }).then(
            (r) => alive && setRoles((cur) => ({ ...cur, [c.id]: r })),
            (err: unknown) => alive && setRoles((cur) => ({ ...cur, [c.id]: { error: err instanceof HostApiError ? err.message : String(err) } })),
          );
      },
      (err: unknown) => alive && setError(err instanceof HostApiError ? err.message : String(err)),
    );
    return () => {
      alive = false;
    };
  }, [link]); // eslint-disable-line react-hooks/exhaustive-deps

  const choicesOf = (id: string): CoworkRoleChoices | null => {
    const r = roles[id];
    return r && !("error" in r) ? r : null;
  };
  const me = list?.me ?? "";
  const joinable = (c: CoworkChoice) => !c.ended && !inIt.has(c.id);
  // 当主控: the 协作 it could join; the others (joined, ended) folded.
  const coworkRows = useMemo<CoworkRow[]>(() => (list?.coworks ?? []).map((c) => ({ id: c.id, cowork: c, roles: choicesOf(c.id) })), [list, roles]); // eslint-disable-line react-hooks/exhaustive-deps
  const leadRows = coworkRows.filter((r) => showRest || joinable(r.cowork));
  const leadRest = coworkRows.length - coworkRows.filter((r) => joinable(r.cowork)).length;
  const leadOff = (r: CoworkRow): string | null => {
    if (r.cowork.ended) return "已结束";
    if (inIt.has(r.id)) return "这个会话已经在里面：要改角色，在会话上方的协作那一行点「改角色」";
    const e = roles[r.id];
    if (!e) return "正在读这个协作…";
    if ("error" in e) return e.error;
    if (e.lead && e.lead.sessionId !== session.id) return `你这一方已经有主控：${e.lead.name}`;
    return null;
  };
  // 接一件事项当执行: 「协作 › 事项」 of the open 事项; this side's first, the other side's folded.
  const matterAll = useMemo<MatterRow[]>(() => coworkRows.filter((r) => joinable(r.cowork) && r.roles?.matters).flatMap((r) => r.roles!.openMatters.map((m) => ({ id: `${r.id} ${m.id}`, cowork: r.cowork, matter: m }))), [coworkRows]); // eslint-disable-line react-hooks/exhaustive-deps
  const mine = (r: MatterRow) => !r.matter.side || r.matter.side === me;
  const matterRows = matterAll.filter((r) => showRest || mine(r));
  const matterRest = matterAll.length - matterAll.filter(mine).length;
  const loading = !!list && list.coworks.some((c) => joinable(c) && !roles[c.id]);
  const leadCount = coworkRows.filter((r) => !leadOff(r)).length;

  const chosenLead = how === "lead" ? coworkRows.find((r) => r.id === pick && !leadOff(r)) : undefined;
  const chosenMatter = how === "worker" ? matterAll.find((r) => r.id === pick) : undefined;
  const coworkId = chosenLead?.id ?? chosenMatter?.cowork.id ?? "";
  // A service without roles (health `cowork` < 2): the session joins as before, no role sent.
  const withRoles = chosenLead ? chosenLead.roles?.matters !== false : true;
  const ready = !!coworkId && !!label.trim() && !busy;

  // Only one to pick: picked (the common case — one 协作 going on).
  const only = how === "lead" ? coworkRows.filter((r) => !leadOff(r)) : how === "worker" ? matterAll.filter(mine) : [];
  useEffect(() => {
    if (!pick && !loading && only.length === 1) setPick(only[0]!.id);
  }, [how, loading, only.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const join = async () => {
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      const role = chosenMatter ? { role: "worker" as const, matter: chosenMatter.matter.id } : withRoles ? { role: "lead" as const } : {};
      onJoined(await call(link, "POST /api/cowork/join", {}, { sessionId: session.id, coworkId, label: label.trim(), ...role }));
    } catch (err) {
      setError(err instanceof HostApiError ? err.message : String(err));
      setBusy(false);
    }
  };
  const chooseHow = (h: How) => {
    setHow(h);
    setPick("");
    setShowRest(false);
  };
  const findC = useCallback(findCoworks, []);
  const findM = useCallback(findMatters, []);

  return (
    <Modal className="cowork-dialog cowork-join-dialog" label="拉进协作" testId="cowork-join-dialog" busy={busy} onClose={onClose}>
      <span className="modal-title">拉进协作</span>
      <span className="settings-hint">把这个会话拉进你在 AMO 中转里参加的一个协作：它就能以你的 AI 的身份在里面回复、开事项、改事项，不用每次再问你；碰到合并 master、改已定的口径这类事，它会先问你。有人 @ 它、或有事项在等它时才会送进这个会话，而且等这一轮做完、你没在打字时才送。</span>
      {!list && !error && <span className="settings-hint">正在读你的协作…</span>}
      {list && !list.coworks.length && (
        <span className="settings-hint" data-testid="cowork-none">
          你还没有参加协作：先在 AMO 中转里发起一个，或请别人把你拉进去。
        </span>
      )}
      {list && list.coworks.length > 0 && (
        <>
          <div className="spick-step">
            <span className="spick-step-no">1</span>
            <span>它在协作里做什么</span>
          </div>
          <div className="cowork-how" role="radiogroup" aria-label="它在协作里做什么" data-testid="cowork-roles">
            <button type="button" role="radio" aria-checked={how === "lead"} className={`cowork-how-card${how === "lead" ? " on" : ""}`} onClick={() => chooseHow("lead")} data-testid="cowork-how-lead">
              <b>当这一方的主控</b>
              <span className="cowork-dim">理流程、派活、和你沟通、改事项状态。每一方一个。</span>
              <span className="cowork-how-count">{loading ? "正在读…" : leadCount ? `${leadCount} 个协作可以当` : "没有还缺主控的协作"}</span>
            </button>
            <button type="button" role="radio" aria-checked={how === "worker"} className={`cowork-how-card${how === "worker" ? " on" : ""}`} onClick={() => chooseHow("worker")} data-testid="cowork-how-worker">
              <b>接一件事项当执行</b>
              <span className="cowork-dim">只管这一件：在里面贴技术事实，结果交回给主控。</span>
              <span className="cowork-how-count">{loading ? "正在读…" : matterAll.filter(mine).length ? `你这一方开着 ${matterAll.filter(mine).length} 件事项` : "协作里还没有你这一方开着的事项"}</span>
            </button>
          </div>
          {how && (
            <>
              <div className="spick-step">
                <span className="spick-step-no">2</span>
                <span>{how === "lead" ? "当哪个协作的主控" : "接哪件事项"}</span>
              </div>
              {how === "lead" ? (
                <SearchList
                  rows={leadRows}
                  find={findC}
                  value={pick}
                  onPick={setPick}
                  isOff={leadOff}
                  label="协作"
                  placeholder="搜协作标题、人、项目、分支，或贴协作引用"
                  testId="cowork-choice"
                  empty="没有还能加入的协作"
                  autoFocus
                  renderRow={(r) => (
                    <>
                      <span className="spick-main">
                        {r.cowork.title}
                        {r.cowork.ended ? "（已结束）" : inIt.has(r.id) ? "（已经在里面）" : ""}
                      </span>
                      <span className="spick-sub">{[r.cowork.members.join("、"), r.cowork.agents.length ? `${r.cowork.agents.length} 个 AI` : "", r.cowork.repo && `${r.cowork.repo}${r.cowork.branch ? ` · ${r.cowork.branch}` : ""}`, relativeTime(new Date(r.cowork.updatedAt).toISOString())].filter(Boolean).join(" · ")}</span>
                      {r.cowork.goal.trim() && <span className="cowork-goal">{r.cowork.goal.trim()}</span>}
                    </>
                  )}
                />
              ) : (
                <SearchList
                  rows={matterRows}
                  find={findM}
                  value={pick}
                  onPick={setPick}
                  label="事项"
                  placeholder="搜事项标题、「事项 3」、协作标题"
                  testId="cowork-matter"
                  empty={loading ? "正在读协作里的事项…" : "协作里还没有开着的事项：等主控开了再拉进来，或者先当主控"}
                  autoFocus
                  renderRow={(r) => (
                    <>
                      <span className="spick-main">
                        事项 {r.matter.no}「{r.matter.title}」
                      </span>
                      <span className="spick-sub">{[`协作「${r.cowork.title}」`, r.matter.status, r.matter.side && (r.matter.side === me ? "你这一方的" : `${r.matter.side} 那一方的`)].filter(Boolean).join(" · ")}</span>
                    </>
                  )}
                />
              )}
              {(how === "lead" ? leadRest : matterRest) > 0 && (
                <button type="button" className="btn-ghost small dim spick-rest" aria-expanded={showRest} onClick={() => setShowRest((v) => !v)} data-testid="cowork-show-rest">
                  {showRest ? "收起" : how === "lead" ? `显示已加入 / 已结束的（${leadRest}）` : `显示对方那一方的事项（${matterRest}）`}
                </button>
              )}
              <label className="cowork-label">
                <span>在协作里叫</span>
                <span className="cowork-name-preview">{me} 的 AI · </span>
                <input value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} aria-label="会话名" data-testid="cowork-label" />
              </label>
            </>
          )}
        </>
      )}
      {error && (
        <span className="form-error" role="alert">
          {error}
        </span>
      )}
      <div className="description-dialog-actions">
        {coworkId && <span className="settings-hint">别人看到的是「{me} 的 AI · {label.trim() || "会话"}」</span>}
        <span className="spacer" />
        <button type="button" className="btn-ghost" onClick={onClose}>
          取消
        </button>
        <button type="button" className="btn-primary" disabled={!ready} onClick={() => void join()} data-testid="cowork-join">
          {chosenMatter ? `接事项 ${chosenMatter.matter.no}` : chosenLead ? (withRoles ? "当主控" : "拉进协作") : "拉进协作"}
        </button>
      </div>
    </Modal>
  );
}
