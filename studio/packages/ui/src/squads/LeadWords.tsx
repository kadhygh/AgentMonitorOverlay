import type { DecisionRequest, Session, SquadRecapLine, SquadTold, SquadView } from "@amo-studio/protocol";
import { Markdown } from "../lib/markdown.js";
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

export function ToldCard({ told, leadId }: { told: SquadTold; leadId: string }) {
  return (
    <section className="lead-told" aria-label={`领队告诉你：${told.item}`} data-testid="lead-told" data-item={told.key}>
      <div className="lead-told-top">
        <b>{told.item}</b>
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
      <Markdown source={told.text} />
    </section>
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
      </dl>
      {stuck + all.length > 0 && <p>{[stuck ? `卡住 ${stuck} 件` : "", asks ? `${asks} 个问题等你回答` : "", waits ? `${waits} 条消息等你点头` : ""].filter(Boolean).join("、")}，在输入框上面。</p>}
    </section>
  );
}
