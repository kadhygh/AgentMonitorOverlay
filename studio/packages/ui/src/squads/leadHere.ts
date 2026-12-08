import { useEffect, useRef, useState } from "react";
import type { SquadRecap, SquadView } from "@amo-studio/protocol";
import { call, type HostLink } from "../host/client.js";
import { readStoredJson, writeStoredJson } from "../lib/stored.js";

// When the person was last at a 领队's conversation (R4-14 第 3 步, 2026-12-08, plans/done/lead-talk.md), for 小结 and for what of
// 领队告诉你 Focus still shows. Kept per machine, which the workbench, the session windows and Focus share. Being there is a
// click, key, wheel or move in a window in front that shows the conversation, not the window merely being open.

const KEY = "amo.leadHere";
const EVENT = "amo:lead-here";
export const AWAY_MS = 10 * 60_000;
/** How often being there is written down. */
const WRITE_MS = 15_000;

/** `from` / `to`: the time away whose 小结 is not read yet. */
export interface LeadHere {
  at: string;
  from?: string;
  to?: string;
}

const readAll = (): Record<string, LeadHere> => {
  const v = readStoredJson(KEY);
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, LeadHere>) : {};
};
const write = (leadId: string, here: LeadHere) => {
  const { [leadId]: _old, ...rest } = readAll();
  writeStoredJson(KEY, Object.fromEntries([...Object.entries(rest), [leadId, here]].slice(-100)));
  window.dispatchEvent(new Event(EVENT));
};

/** There now: after a time away long enough, that time is what 小结 is of (one not read yet goes on from where it began). */
export function arrive(here: LeadHere | undefined, now: string): LeadHere {
  if (!here) return { at: now };
  if (Date.parse(now) - Date.parse(here.at) <= AWAY_MS) return { ...here, at: now };
  return { at: now, from: here.from ?? here.at, to: now };
}

/** The time 小结 is of; while they are still away it has no end. */
export function awaySpan(here: LeadHere | undefined, now: number): { from: string; to?: string } | null {
  if (!here) return null;
  if (now - Date.parse(here.at) > AWAY_MS) return { from: here.from ?? here.at };
  return here.from && here.to ? { from: here.from, to: here.to } : null;
}

/** 知道了, or a message to the 领队. */
export const readRecap = (leadId: string): void => write(leadId, { at: new Date().toISOString() });

export function useLeadHere(): Record<string, LeadHere> {
  const [all, setAll] = useState(readAll);
  useEffect(() => {
    const again = () => setAll(readAll());
    const onStorage = (e: StorageEvent) => {
      if (e.key === KEY || e.key === null) again();
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener(EVENT, again);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(EVENT, again);
    };
  }, []);
  return all;
}

/** This window shows the 领队's conversation. `news`: changes with what it told the person, which counts as read at their next sign of being there. */
export function useBeingThere(leadId: string | null, news: string): void {
  useEffect(() => {
    if (!leadId) return;
    let last = 0;
    const mark = () => {
      if (document.visibilityState !== "visible" || !document.hasFocus() || Date.now() - last < WRITE_MS) return;
      last = Date.now();
      write(leadId, arrive(readAll()[leadId], new Date().toISOString()));
    };
    mark();
    const ACTS = ["focus", "pointerdown", "pointermove", "keydown", "wheel"] as const;
    for (const a of ACTS) window.addEventListener(a, mark, { capture: true, passive: true });
    return () => {
      for (const a of ACTS) window.removeEventListener(a, mark, { capture: true });
    };
  }, [leadId, news]);
}

const activity = (q: SquadView) => q.sessions.map((p) => `${p.sessionId} ${p.state} ${p.items.at(-1)?.handoffAt ?? ""}`).join("|");

export interface Recap {
  recap: SquadRecap;
  from: string;
  to?: string;
}

/** The 小结 of each of these 小队 the person has been away from, when there is something in it. */
export function useRecaps(link: HostLink | null, squads: readonly SquadView[]): Map<string, Recap> {
  const all = useLeadHere();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  const wanted = squads.flatMap((q) => {
    const span = awaySpan(all[q.lead.sessionId], Math.max(now, Date.now()));
    return span ? [{ q, span, key: `${q.id}|${span.from}|${span.to ?? activity(q)}` }] : [];
  });
  const [got, setGot] = useState<ReadonlyMap<string, SquadRecap>>(new Map());
  const asked = useRef(new Set<string>());
  useEffect(() => {
    if (!link) return;
    for (const { q, span, key } of wanted) {
      if (asked.current.has(key)) continue;
      asked.current.add(key);
      call(link, "GET /api/desk/squads/:id/recap", { id: q.id }, undefined, { since: span.from, ...(span.to ? { until: span.to } : {}) }).then(
        (recap) => setGot((m) => new Map([...m].slice(-20)).set(`${q.id}|${span.from}|${span.to ?? ""}`, recap)),
        () => asked.current.delete(key),
      );
    }
  }, [link, wanted.map((w) => w.key).join("\n")]); // eslint-disable-line react-hooks/exhaustive-deps -- by the keys
  return new Map(
    wanted.flatMap(({ q, span }) => {
      // Just back: what was there while away stands until the answer for the whole time comes.
      const recap = got.get(`${q.id}|${span.from}|${span.to ?? ""}`) ?? got.get(`${q.id}|${span.from}|`);
      return recap && (recap.done.length || recap.asked.length) ? [[q.id, { recap, ...span }] as const] : [];
    }),
  );
}
