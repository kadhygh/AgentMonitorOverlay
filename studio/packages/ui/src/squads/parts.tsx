import { useEffect, useState } from "react";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { showToast } from "../lib/toast.js";
import type { DecisionRequest, SessionLatest, SquadSession } from "@amo-studio/protocol";
import { lasted, personName, squadWords, STAND_LABEL, STAND_MARK, STAND_TONE, type Person, type SquadNow } from "./model.js";

/** As long as a 小队's name may be (the Host cuts it there). */
export const SQUAD_NAME_MAX = 60;

/** 改名 (R4-6, 2026-12-08), from its page's head and the left column: every window hears of it from the Host. */
export function renameSquad(link: HostLink, id: string, name: string): void {
  call(link, "PATCH /api/desk/squads/:id", { id }, { name }).catch((err: unknown) => showToast({ text: err instanceof HostApiError ? err.message : String(err), error: true }));
}

/** Ticks for the 「跑了 6 分钟」 times while shown. */
export function useNow(every = 30_000): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(t);
  }, [every]);
  return now;
}

/** How a session stands: a mark and its word, never the colour alone. */
export function StandWord({ x, word = true }: { x: Person; word?: boolean }) {
  const label = STAND_LABEL[x.stand];
  return (
    <span className={`sq-stand ${STAND_TONE[x.stand]}`} title={label} {...(word ? {} : { "aria-label": label, role: "img" })}>
      <span className="sq-mark" aria-hidden="true">
        {STAND_MARK[x.stand]}
      </span>
      {word && label}
    </span>
  );
}

/** 追踪着 (R4-30): the target of the 追踪 button, filled. */
export function TrackedMark({ title = "追踪中：置顶在 Focus 最上面" }: { title?: string }) {
  return (
    <svg className="sq-tracked" viewBox="0 0 16 16" width="12" height="12" role="img" aria-label="追踪中" data-testid="squad-tracked">
      <title>{title}</title>
      <circle cx="8" cy="8" r="5.6" />
      <circle cx="8" cy="8" r="2.1" className="dot" />
      <path d="M8 .9v2.2M8 12.9v2.2M.9 8h2.2M12.9 8h2.2" />
    </svg>
  );
}

/** 当前事项, then the session's own title small. */
export function PersonName({ p }: { p: SquadSession }) {
  const { main, small } = personName(p);
  return (
    <span className="sq-name" title={[p.role === "lead" ? "领队" : "", main, small ? `会话「${small}」` : ""].filter(Boolean).join("\n")}>
      {p.role === "lead" && <span className="sq-tag">领队</span>}
      <span className="sq-main">{main}</span>
      {small && <span className="sq-small">{small}</span>}
    </span>
  );
}

export function SquadWords({ now, brief = false }: { now: SquadNow; brief?: boolean }) {
  return (
    <span className="sq-words" data-testid="squad-words">
      {squadWords(now, brief).map((w) => (
        <span key={w.text} className={`sq-stand ${w.tone}`}>
          {w.text}
        </span>
      ))}
    </span>
  );
}

const WHO: Partial<Record<SessionLatest["kind"], string>> = { reply: "AI：", user: "你：" };

/** What the sessions with an open decision_request asked (their last words are the tool's answer, not the question). */
export const askedBy = (decisions: readonly Pick<DecisionRequest, "sessionId" | "question">[]): ReadonlyMap<string, string> => new Map(decisions.map((d) => [d.sessionId, d.question]));

/** 最后动静 in a line after how it stands: its question, the command it waits for, else what it waits for, does or last said. */
export function doingText(x: Person, latest: SessionLatest | undefined, now: number, asked: ReadonlyMap<string, string>): string {
  const question = x.stand === "asking" ? asked.get(x.p.sessionId) : undefined;
  if (question) return question;
  if (x.stand === "stuck" && x.p.stuck) return x.p.stuck;
  const cmd = x.stand === "background" ? x.p.background.at(-1) : undefined;
  if (cmd) return `${cmd.description || cmd.command} · ${lasted(cmd.startedAt, now)}${x.p.background.length > 1 ? ` · 共 ${x.p.background.length} 个` : ""}`;
  return latest && latest.kind !== "none" && latest.text !== STAND_LABEL[x.stand] ? `${WHO[latest.kind] ?? ""}${latest.text}` : "";
}
