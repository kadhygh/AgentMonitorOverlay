import { useCallback, useEffect, useRef, useState } from "react";
import { experimentalEnabled, type HostEvent, type StateSnapshot } from "@amo-studio/protocol";
import { call, discoverHost, loadState, type HostLink } from "./client.js";
import { emitHostEvent, emitHostFirstOpen, emitHostReconnect } from "./events.js";
import { noteRestored } from "../lib/sessionSeen.js";

// Board-level state: the snapshot plus live workspace/task/session updates from the Host event stream.
// Session items are loaded per task page (S1-11).

export type HostState =
  | { kind: "connecting" }
  | { kind: "offline"; reason: string }
  | { kind: "ready"; link: HostLink; state: StateSnapshot; live: boolean };

function upsert<T extends { id: string }>(list: readonly T[], item: T): T[] {
  const i = list.findIndex((x) => x.id === item.id);
  if (i < 0) return [...list, item];
  const next = list.slice();
  next[i] = item;
  return next;
}

export function applyEvent(state: StateSnapshot, e: HostEvent): StateSnapshot {
  const next = { ...state, eventSeq: Math.max(state.eventSeq, e.seq) };
  switch (e.type) {
    case "workspace.upserted":
      return { ...next, workspaces: upsert(state.workspaces, e.workspace) };
    case "workspace.removed":
      return { ...next, workspaces: state.workspaces.filter((w) => w.id !== e.workspaceId) };
    case "task.upserted":
      return { ...next, tasks: upsert(state.tasks, e.task) };
    case "topic.upserted":
      return { ...next, topics: upsert(state.topics, e.topic) };
    case "session.upserted":
      return { ...next, sessions: upsert(state.sessions, e.session) };
    case "profiles.updated":
      return { ...next, profiles: e.profiles };
    case "data.purged": {
      const gone = new Set([...e.workspaceIds, ...e.topicIds, ...e.taskIds, ...e.sessionIds]);
      const keep = <T extends { id: string }>(list: readonly T[]) => list.filter((x) => !gone.has(x.id));
      return { ...next, workspaces: keep(state.workspaces), topics: keep(state.topics), tasks: keep(state.tasks), sessions: keep(state.sessions) };
    }
    default:
      // Not board state (items, deltas, marks…): the same object, so the windows do not re-render on every streamed
      // token (2026-10-20). eventSeq is only read when connecting, and a reconnect loads a fresh snapshot.
      return state;
  }
}

export function useHostState() {
  const [host, setHost] = useState<HostState>({ kind: "connecting" });
  const socket = useRef<WebSocket | null>(null);
  const connectedOnce = useRef(false);
  // Archived sessions by id, to tell when one is restored.
  const archived = useRef(new Set<string>());
  const deskOn = useRef(false);

  const connect = useCallback(async () => {
    try {
      const link = await discoverHost();
      if (!link) throw new Error("没有找到 Host（请从 AMO Studio 应用打开）");
      const state = await loadState(link);
      archived.current = new Set(state.sessions.filter((s) => s.archivedAt).map((s) => s.id));
      deskOn.current = !!state.squads;
      setHost({ kind: "ready", link, state, live: false });

      const ws = new WebSocket(`${link.url.replace(/^http/, "ws")}/api/events?token=${encodeURIComponent(link.token)}&since=${state.eventSeq}`);
      socket.current = ws;
      ws.onopen = () => {
        setHost((h) => (h.kind === "ready" ? { ...h, live: true } : h));
        if (connectedOnce.current) emitHostReconnect();
        else emitHostFirstOpen(); // what loaded before the socket was open reads again (events.ts)
        connectedOnce.current = true;
      };
      ws.onmessage = (msg) => {
        const event = JSON.parse(String(msg.data)) as HostEvent;
        // Out of the archive: not new finished work (lib/sessionSeen.ts noteRestored).
        if (event.type === "session.upserted") {
          if (event.session.archivedAt) archived.current.add(event.session.id);
          else if (archived.current.delete(event.session.id)) noteRestored(event.session);
        }
        setHost((h) => {
          if (h.kind !== "ready") return h;
          const state = applyEvent(h.state, event);
          return state === h.state ? h : { ...h, state };
        });
        // The 小队 (R3-25): read again when what they show changed.
        // 工作台 turned on or off here (R4-2): the 小队 come and go with it, as in a fresh snapshot.
        const desk = event.type === "settings.updated" ? experimentalEnabled(event.settings.experimentalFeatures, "desk") : null;
        if (desk === false)
          setHost((h) => {
            if (h.kind !== "ready" || !h.state.squads) return h;
            const { squads: _off, ...state } = h.state;
            return { ...h, state };
          });
        if (desk === true && !deskOn.current) void call(link, "GET /api/desk/squads").then(({ squads }) => setHost((h) => (h.kind === "ready" ? { ...h, state: { ...h.state, squads } } : h)), () => undefined);
        if (desk !== null) deskOn.current = desk;
        if (event.type === "desk.changed" && event.paths.includes("_amo/squads.json"))
          void call(link, "GET /api/desk/squads").then(({ squads }) => setHost((h) => (h.kind === "ready" ? { ...h, state: { ...h.state, squads } } : h)), () => undefined);
        emitHostEvent(event);
      };
      ws.onclose = () => {
        if (socket.current !== ws) return;
        setHost((h) => (h.kind === "ready" ? { ...h, live: false } : h));
        // Reconnect with a fresh snapshot; the Host may have restarted.
        setTimeout(() => void connect(), 2000);
      };
    } catch (err) {
      setHost({ kind: "offline", reason: err instanceof Error ? err.message : String(err) });
      setTimeout(() => void connect(), 3000);
    }
  }, []);

  useEffect(() => {
    void connect();
    return () => {
      const ws = socket.current;
      socket.current = null;
      ws?.close();
    };
  }, [connect]);

  return host;
}
