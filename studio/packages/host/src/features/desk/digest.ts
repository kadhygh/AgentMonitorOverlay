import { digestText, type Id, type SquadDigest, type SquadRecap } from "@amo-studio/protocol";
import { personTyped, type SquadRecord } from "../../core/squads.js";
import type { Store } from "../../store/store.js";

// 进度摘要 (R5-27, 2026-12-13, plans/squad-plan.md「用户定的」5; the user: 人对领队说话时，Host 附一段摘要…纯代码算，不经过模型):
// what the 小队 did since its 领队 was last told, with the person's next message to it. From recapOf — what 小结 shows the
// person — and the questions of the 小队 still open. The plan engine (not built yet) is to add its steps and 待你验收 through
// `plan` (SquadDigest.steps / toAccept).

/** When the 领队 was last told its 小队's progress (kv, per 领队 session). */
const DIGEST_KEY = "desk-digest:";

/** What the plan engine adds, once there; nothing now. */
export type PlanDigest = Pick<SquadDigest, "toAccept" | "steps">;

/**
 * Since when the 领队 is told: the last digest it got, else the person's last message to it before this one (it had the
 * 小队 in mind then), else the 小队's start.
 */
export function digestSince(store: Store, squad: Pick<SquadRecord, "leadSessionId" | "createdAt">): string {
  const told = store.getKv(DIGEST_KEY + squad.leadSessionId)?.value;
  if (told) return told;
  const said = store.findItems(squad.leadSessionId, "user", {}, { newest: true, limit: 50 }).find((u) => personTyped(u) !== null);
  return said?.createdAt ?? squad.createdAt;
}

export function digestOf(recap: SquadRecap, open: number, since: string, plan?: PlanDigest): SquadDigest {
  return { since, done: recap.done, stuck: recap.stuck ?? [], asked: recap.asked, open, ...plan };
}

/** 「12-13 10:20」 in local time. */
const at = (iso: string): string => {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

/** The line the message carries (null: nothing happened, nothing open). */
export function digestLine(d: SquadDigest, reports: string): string | null {
  const text = digestText(d);
  return text ? `小队进度（你上次看过之后，${at(d.since)} 起；Studio 按回报算的，不经过模型）：${text}。细节在 ${reports} 当天的 .jsonl。` : null;
}

/** The 领队 was told up to `now`. */
export function digestTold(store: Store, leadId: Id, now: string): void {
  store.setKv(DIGEST_KEY + leadId, now);
}
