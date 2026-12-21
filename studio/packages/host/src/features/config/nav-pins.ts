import { isCommon, MAX_PINNED_TASKS, type AttentionMap, type NavPin, type NavPinChange } from "@amo-studio/protocol";
import { readMembers, readSquads } from "../../core/squads.js";
import { HostError, NAV_PINS_KEY } from "../../core/shared.js";
import type { Store } from "../../store/store.js";

// A pin added by 追踪 alone leaves with 追踪. Removing it in the sidebar never changes the attention setting.
type SavedPin = NavPin & { viaTrack?: true };
interface SavedPins {
  items: SavedPin[];
  migrated: boolean;
}

const valid = (p: unknown): p is NavPin => {
  if (!p || typeof p !== "object") return false;
  const { kind, id } = p as NavPin;
  return ["project", "task", "squad", "session"].includes(kind) && typeof id === "string" && !!id;
};
const same = (a: NavPin, b: NavPin) => a.kind === b.kind && a.id === b.id;

/** Resolve squad membership from the records, even while the 工作台 feature is switched off. */
function liveIn(store: Store) {
  let squads: ReturnType<typeof readSquads> | undefined;
  let members: ReturnType<typeof readMembers> | undefined;
  return ({ kind, id }: NavPin) => {
    if (kind === "project") {
      const w = store.getWorkspace(id);
      return !!w && !w.archivedAt && !isCommon(w);
    }
    if (kind === "task") {
      const t = store.getTask(id);
      return !!t && !t.archivedAt;
    }
    squads ??= readSquads(store).filter((q) => !q.endedAt);
    if (kind === "squad") return squads.some((q) => q.id === id);
    members ??= readMembers(store);
    const seen = new Set<string>();
    let s = store.getSession(id);
    while (s && !s.archivedAt && !seen.has(s.id)) {
      seen.add(s.id);
      const sessionId = s.id;
      const squadId = s.squadId ?? members[sessionId]?.squad;
      if (squads.some((q) => q.leadSessionId === sessionId || q.id === squadId)) return true;
      const parent = s.parentId ?? s.startedBy;
      s = parent ? store.getSession(parent) : undefined;
    }
    return false;
  };
}

function add(items: SavedPin[], pin: NavPin, viaTrack = false) {
  const existing = items.find((p) => same(p, pin));
  if (!existing) items.push({ kind: pin.kind, id: pin.id, ...(viaTrack ? { viaTrack: true } : {}) });
  else if (!viaTrack) delete existing.viaTrack;
}

const tracked = (store: Store, id: string): NavPin => ({ kind: store.getTask(id) ? "task" : "session", id });

/** Only seed from legacy keys before the first write. A missing item afterwards may be an intentional unpin. */
export function readNavPins(store: Store, tasks: readonly string[], attention: AttentionMap): SavedPins {
  const raw = store.getKv(NAV_PINS_KEY)?.value;
  if (raw) {
    try {
      const state = JSON.parse(raw) as SavedPins;
      if (Array.isArray(state.items)) return { items: state.items.filter(valid).filter(liveIn(store)), migrated: state.migrated === true };
    } catch { /* unreadable: recover the old pins */ }
  }
  const items: SavedPin[] = [];
  for (const id of tasks) add(items, { kind: "task", id });
  for (const [id, level] of Object.entries(attention)) if (level === "track") add(items, tracked(store, id), true);
  return { items: items.filter(liveIn(store)), migrated: false };
}

/** Apply just the change, against the Host's current order. Other windows and hidden sections keep their pins. */
export function changeNavPins(store: Store, before: { tasks: string[]; attention: AttentionMap }, tasks: string[], attention: AttentionMap, input: unknown) {
  const state = readNavPins(store, before.tasks, before.attention);
  let { items } = state;
  for (const id of before.tasks) {
    if (tasks.includes(id)) continue;
    const pin = items.find((p) => p.kind === "task" && p.id === id);
    if (pin && attention[id] === "track") pin.viaTrack = true;
    else items = items.filter((p) => p !== pin);
  }
  for (const id of tasks) add(items, { kind: "task", id });
  items = items.filter((p) => !p.viaTrack || attention[p.id] === "track");
  for (const [id, level] of Object.entries(attention)) {
    if (level === "track" && before.attention[id] !== "track") add(items, tracked(store, id), true);
  }
  const live = liveIn(store);
  if (input !== undefined) {
    const change = input as NavPinChange;
    if (change?.action === "migrate") {
      if (!Array.isArray(change.projects) || change.projects.some((id) => typeof id !== "string")) throw new HostError("bad_request", "projects must be a list of ids");
      if (!state.migrated) for (const id of change.projects) add(items, { kind: "project", id });
      state.migrated = true;
    } else {
      if (!valid(change?.pin)) throw new HostError("bad_request", "invalid nav pin");
      const pin = change.pin;
      if (change.action === "add") {
        if (!live(pin)) throw new HostError("bad_request", "这个条目已失效，不能置顶");
        add(items, pin);
        if (pin.kind === "task" && !tasks.includes(pin.id)) tasks.push(pin.id);
      } else if (change.action === "remove") {
        items = items.filter((p) => !same(p, pin));
        if (pin.kind === "task") tasks = tasks.filter((id) => id !== pin.id);
      } else if (change.action === "move" && valid(change.target) && typeof change.after === "boolean") {
        const from = items.find((p) => same(p, pin));
        const to = items.find((p) => same(p, change.target));
        if (from && to && from !== to) {
          items.splice(items.indexOf(from), 1);
          items.splice(items.indexOf(to) + Number(change.after), 0, from);
        }
      } else throw new HostError("bad_request", "invalid nav pin change");
    }
  }
  if (tasks.length > MAX_PINNED_TASKS) throw new HostError("bad_request", `最多钉住 ${MAX_PINNED_TASKS} 个任务`);
  return { tasks, state: { items: items.filter(live), migrated: state.migrated } };
}
