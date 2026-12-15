import type { RemoteDecision, RemoteDecisionPage } from "@amo-studio/protocol";
import { HostError } from "../../core/shared.js";
import type { Store } from "../../store/store.js";

/** A page leaves room for the relay envelope in a 1 MiB frame. A single card has at most ten bounded questions. */
export function decisionPage(store: Store, after: unknown): RemoteDecisionPage {
  const open = store.listDecisions({ state: "open" });
  const start = after === undefined ? 0 : open.findIndex((d) => d.id === after) + 1;
  if (after !== undefined && !start) throw new HostError("conflict", "卡片有变化，请刷新");
  const cards: RemoteDecision[] = [];
  let bytes = 0;
  for (const d of open.slice(start)) {
    const source = d.squad ? [d.squad.name, d.squad.role, d.squad.item].filter(Boolean).join(" · ")
      : (d.taskId && store.getTask(d.taskId)?.title) || (d.topicId && store.getTopic(d.topicId)?.title) || store.getSession(d.sessionId)?.title || "未命名会话";
    const card: RemoteDecision = {
      id: d.id, revision: d.editedAt ?? d.createdAt, source: source.slice(0, 500), notice: !!d.notice,
      questions: d.questions?.length ? d.questions : [{ text: d.question, options: d.options }],
    };
    bytes += Buffer.byteLength(JSON.stringify(card)) + 1;
    if (cards.length && bytes > 800 * 1024) return { cards, after: cards[cards.length - 1]!.id };
    cards.push(card);
  }
  return { cards };
}
