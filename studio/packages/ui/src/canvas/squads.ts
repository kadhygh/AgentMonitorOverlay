import { useEffect, useState } from "react";
import type { Id } from "@amo-studio/protocol";
import { call, type HostLink } from "../host/client.js";
import { onHostEvent } from "../host/events.js";

/**
 * The names of archived 小队 whose cards are on a canvas (R5-10): the state has only the live ones. Asked for only when
 * such a card is there, and again when _amo/squads.json changes (one archived or restored meanwhile).
 */
export function useArchivedSquadNames(link: HostLink, ids: readonly Id[]): Map<Id, string> {
  const key = [...new Set(ids)].sort().join(",");
  const [names, setNames] = useState<Map<Id, string>>(() => new Map());
  const [tick, setTick] = useState(0);
  useEffect(() => onHostEvent((e) => e.type === "desk.changed" && e.paths.includes("_amo/squads.json") && setTick((n) => n + 1)), []);
  useEffect(() => {
    if (!key) return;
    let live = true;
    call(link, "GET /api/desk/squads")
      .then((d) => live && setNames(new Map(d.archived.map((q) => [q.id, q.name]))))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [link, key, tick]);
  return names;
}
