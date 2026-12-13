import { useMemo, type ReactNode } from "react";
import { nameLine, type DecisionRequest, type Session, type SquadRecapLine, type SquadTold, type SquadView } from "@amo-studio/protocol";
import { useOriginWho } from "../chat/originWho.js";
import { FileLinks, MentionLink, useFileLinks } from "../files/FileLinks.js";
import { openReview } from "../gitreview/open.js";
import { goSession } from "../lib/goSession.js";
import { Markdown, MarkdownFileLinks } from "../lib/markdown.js";
import { isCommitId, linkTold } from "./toldLinks.js";
import { useStuckAcks } from "./ack.js";
import { readRecap, type Recap } from "./leadHere.js";
import { rowKey, toldRow } from "./leadTalk.js";
import { isStuck, leadAsks, squadNow } from "./model.js";

// 领队告诉你 and 小结 in the 领队's conversation (R4-14 第 3 步, plans/done/lead-talk.md).

/** Opens 小队动态 at a row (LeadFeed): `rows`, the first it has. */
export const OPEN_FEED_EVENT = "amo:lead-feed-open";
const openFeed = (leadId: string, rows: string[], item?: string) => window.dispatchEvent(new CustomEvent(OPEN_FEED_EVENT, { detail: { leadId, rows, item } }));

const clock = (iso: string) => {
  const d = new Date(iso);
  const day = d.toDateString() === new Date().toDateString() ? "" : `${d.getMonth() + 1}-${d.getDate()} `;
  return `${day}${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

/** What a card shows of its 队员 (R5-20): drawn again when a name changes or one is archived. */
export const toldWhoKey = (t: SquadTold, sessions: readonly Session[]): string =>
  (t.who ?? []).map((w) => {
    const s = sessions.find((x) => x.id === w.sessionId);
    return `${w.sessionId}:${s?.title ?? w.title}:${s ? !!s.archivedAt : w.archived}`;
  }).join(",");

/**
 * A card of the 领队's (R5-20): its 队员 beside its name, by id (SquadTold.who) and named as they are called now; its
 * commits and files open in the first one's project, else the 领队's.
 */
export function ToldCard({ told, leadId, sessions = [] }: { told: SquadTold; leadId: string; sessions?: readonly Session[] }) {
  const who = useOriginWho();
  const files = useFileLinks();
  const workspaceId = told.who?.[0]?.workspaceId ?? sessions.find((s) => s.id === leadId)?.workspaceId ?? files?.workspaceId ?? null;
  const people = (told.who ?? []).map((w) => {
    const s = sessions.find((x) => x.id === w.sessionId);
    return { id: w.sessionId, name: nameLine(s?.title ?? w.title, "队员"), archived: s ? !!s.archivedAt : w.archived };
  });
  // A live one where the 小队 shows it (as its page does); an archived one is on no page of its 小队: where the workbench puts it.
  const open = (p: (typeof people)[number]) => (p.archived || !who ? goSession(p.id) : who.open(p.id));
  const text = <Markdown source={linkTold(told.text)} />;
  const sessionId = files?.sessionId ?? null;
  // The same one while they stay: a new one each time would draw its links anew.
  const links = useMemo(() => (props: LinkProps) => <ToldLink {...props} workspaceId={workspaceId} sessionId={sessionId} />, [workspaceId, sessionId]);
  const body = <MarkdownFileLinks.Provider value={links}>{text}</MarkdownFileLinks.Provider>;
  return (
    <section className="lead-told" aria-label={`领队告诉你：${told.item}`} data-testid="lead-told" data-item={told.key}>
      <div className="lead-told-top">
        <b>{told.item}</b>
        {people.map((p) => (
          <button key={p.id} type="button" className="link-btn primary lead-told-who" onClick={() => open(p)} title={`打开「${p.name}」的对话${p.archived ? "（归档了）" : ""}`} data-testid="lead-told-who" data-session={p.id}>
            {p.name}
            {p.archived && <span className="lead-told-archived">归档了</span>}
          </button>
        ))}
        <span>
          领队告诉你 · {clock(told.at)}
          {told.before.length > 0 && " 更新"}
        </span>
        {told.before.length > 0 && (
          <button type="button" className="link-btn" onClick={() => openFeed(leadId, [toldRow(told.key)], told.key)} data-testid="lead-told-before">
            之前说的
          </button>
        )}
      </div>
      {/* Its files from the 队员's project (the conversation's links start from the 领队's). */}
      {files && workspaceId && workspaceId !== files.workspaceId ? (
        <FileLinks link={files.link} workspaceId={workspaceId} sessionId={files.sessionId} onPreview={files.preview}>
          {body}
        </FileLinks>
      ) : (
        body
      )}
    </section>
  );
}

/** Code in a card: a commit id opens Reviewer on it (in the card's project); a file, the viewer, as in the conversation. */
type LinkProps = { kind: "code" | "link"; target: string; children: ReactNode; fallback: ReactNode };

function ToldLink({ kind, target, children, fallback, workspaceId, sessionId }: LinkProps & { workspaceId: string | null; sessionId: string | null }) {
  const commit = target.trim();
  if (kind === "code" && workspaceId && isCommitId(commit)) {
    const go = () => openReview({ workspaceId, commit, ...(sessionId ? { sessionId } : {}) });
    return (
      <a
        className="file-link file-link-code"
        role="link"
        tabIndex={0}
        title={`${commit}\n点击在 Reviewer 里看这个提交`}
        data-testid="lead-told-commit"
        onClick={(e) => {
          e.preventDefault();
          go();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") go();
        }}
      >
        {children}
      </a>
    );
  }
  return (
    <MentionLink kind={kind} target={target} fallback={fallback}>
      {children}
    </MentionLink>
  );
}

/** What the 小队 did while the person was away, at the end of the chat until 知道了 or their next message. */
export function RecapCard({ got, squad, sessions, decisions }: { got: Recap; squad: SquadView; sessions: readonly Session[]; decisions: readonly DecisionRequest[] }) {
  const acked = useStuckAcks();
  const now = squadNow(squad, sessions, acked);
  const stuck = now.people.filter((x) => isStuck(x) && x.p.role !== "lead").length;
  const all = leadAsks(now, decisions);
  const waits = all.filter((a) => a.wait).length;
  const asks = all.length - waits;
  const leadId = squad.lead.sessionId;
  const lines = (list: readonly SquadRecapLine[]) =>
    list.map((l) => (
      <button key={`${l.sessionId} ${l.at}`} type="button" onClick={() => openFeed(leadId, [rowKey(squad, l.sessionId, l.at)])} title="在小队动态里看全文" data-testid="lead-recap-line">
        <b>{l.name}</b>
        {l.text && `：${l.text}`}
      </button>
    ));
  return (
    <section className="lead-recap" aria-label="你不在的时候" data-testid="lead-recap">
      <div className="lead-recap-top">
        <b>你不在的时候</b>
        <span className="sq-time">
          {clock(got.from)} – {got.to ? clock(got.to) : "现在"}
        </span>
        <button type="button" className="btn-ghost small" onClick={() => readRecap(leadId)} data-testid="lead-recap-ack">
          知道了
        </button>
      </div>
      <dl>
        {got.recap.done.length > 0 && (
          <>
            <dt className="done">✓ 做完 {got.recap.done.length}</dt>
            <dd>{lines(got.recap.done)}</dd>
          </>
        )}
        {got.recap.asked.length > 0 && (
          <>
            <dt>? 问过领队 {got.recap.asked.length}</dt>
            <dd>{lines(got.recap.asked)}</dd>
          </>
        )}
        {/* R5-27: from the same reports as the 领队's 进度摘要 (stuck at its last word in that time). */}
        {!!got.recap.stuck?.length && (
          <>
            <dt className="stuck">! 卡住过 {got.recap.stuck.length}</dt>
            <dd>{lines(got.recap.stuck)}</dd>
          </>
        )}
      </dl>
      {stuck + all.length > 0 && <p>{[stuck ? `卡住 ${stuck} 件` : "", asks ? `${asks} 个问题等你回答` : "", waits ? `${waits} 条消息等你点头` : ""].filter(Boolean).join("、")}，在输入框上面。</p>}
    </section>
  );
}
