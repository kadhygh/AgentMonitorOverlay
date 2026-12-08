import type { MailMessage, TeamSend } from "@amo-studio/protocol";
import type { Store } from "../store/store.js";

// What waits for the person's word before it goes on (R4-32, 2026-12-08): collab and teamrelay keep and settle it, and a
// 小队 says it of its sessions (features/desk/people.ts) without reaching into either.

export const TEAM_SENDS_KEY = "teamrelay.sends";

/** What sessions asked to send through 中转, decided ones too. */
export function readTeamSends(store: Pick<Store, "getKv">): TeamSend[] {
  try {
    return JSON.parse(store.getKv(TEAM_SENDS_KEY)?.value ?? "[]") as TeamSend[];
  } catch {
    return [];
  }
}

/** An unread message the person lets in or drops (等你放行): a 先问 one, or an agent's that did not go in by itself. */
export const waitsForPerson = (m: MailMessage): boolean => (!!m.ask || m.fromSessionId !== null) && m.withdrawnAt === undefined && m.via !== "background";
