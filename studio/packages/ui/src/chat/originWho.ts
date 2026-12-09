import { createContext, useContext } from "react";
import { itemKey, nameLine, type Session, type SquadView } from "@amo-studio/protocol";
import { personName } from "../squads/model.js";

// 是哪个队员 (R5-8, 2026-12-09, plans/done/lead-who.md; the user: 「回答我在队长那里回复时，包括回复后出现的留言，最好有办法能看出是哪个
// 队员的，并且能跳转回去」): who a message another session put in is from, by the id it came with (MessageOrigin.sessionId),
// never by its text; named the way its 小队 names it, and a way to it.

export interface OriginWho {
  /** A session as the person knows it: its work in a 小队 (「R5-4 · 归档子会话」), else its title. `member`: a 小队's, not its 领队. */
  name(sessionId: string): { name: string; member: boolean } | null;
  /** The 队员 on the work a card was about (DecisionSquad.item), when one is. */
  byItem(item: string): string | null;
  open(sessionId: string): void;
}

export const OriginWhoContext = createContext<OriginWho | null>(null);
export const useOriginWho = (): OriginWho | null => useContext(OriginWhoContext);

export function originWho(sessions: readonly Pick<Session, "id" | "title">[], squads: readonly SquadView[] | undefined, open: (sessionId: string) => void): OriginWho {
  const people = (squads ?? []).flatMap((q) => q.sessions);
  return {
    name: (id) => {
      const p = people.find((x) => x.sessionId === id);
      if (p) return { name: personName(p).main, member: p.role !== "lead" };
      const s = sessions.find((x) => x.id === id);
      return s ? { name: nameLine(s.title, "未命名会话"), member: false } : null;
    },
    byItem: (item) => {
      const key = itemKey(item);
      return people.find((p) => p.role !== "lead" && !!p.item && itemKey(p.item) === key)?.sessionId ?? null;
    },
    open,
  };
}
