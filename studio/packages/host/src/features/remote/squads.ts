import { createHash } from "node:crypto";
import { MEMBER_ROLE_LABEL, SQUAD_MODE_LABEL, SQUAD_STATE_LABEL, type RemoteSquad, type RemoteSquadPage, type RemoteSquadPerson, type SquadSession, type SquadView } from "@amo-studio/protocol";
import { HostError } from "../../core/shared.js";

// R6-17，用户 2026-12-15：只看状态和领队告诉你。逐字段取，不能把路径、后台命令或领队对话带到手机。
function person(p: SquadSession): RemoteSquadPerson {
  return {
    sessionId: p.sessionId, title: p.title.slice(0, 500), role: p.role, item: p.item?.slice(0, 1000) ?? null,
    state: p.state, stateLabel: SQUAD_STATE_LABEL[p.state], ...(p.stuck ? { stuck: p.stuck.slice(0, 1000) } : {}),
    mode: p.mode ? SQUAD_MODE_LABEL[p.mode] : "", preset: p.preset ? MEMBER_ROLE_LABEL[p.preset] : "",
    relay: p.waits?.filter((w) => w.kind === "relay").length ?? 0, mail: p.waits?.filter((w) => w.kind === "mail").length ?? 0,
  };
}

const toldOf = (s: SquadView) => (s.lead.told ?? []).map(({ item, text, at }) => ({ item, text, at })).reverse();

function summary(s: SquadView): RemoteSquad {
  const people = s.sessions.map(person);
  const told = toldOf(s);
  return {
    id: s.id, name: s.name.slice(0, 500), mode: SQUAD_MODE_LABEL[s.mode], members: people.filter((p) => p.role === "member").length,
    working: people.filter((p) => p.state === "running" || p.state === "background").length,
    waiting: people.filter((p) => p.state === "approval" || p.state === "asking" || p.mail || p.relay).length,
    stuck: people.filter((p) => p.state === "stuck").length, toldCount: told.length,
    // R6-17（2026-12-15）：另一支队有变化时，手机不用重新下载打开的这支队的全部领队消息。
    revision: createHash("sha256").update(JSON.stringify([people, told])).digest("hex"),
  };
}

function page<T>(rows: T[], id: (row: T) => string, after: unknown, bytes = 0) {
  const start = after === undefined ? 0 : rows.findIndex((row) => id(row) === after) + 1;
  if (after !== undefined && !start) throw new HostError("conflict", "小队有变化，请刷新");
  for (let i = start; i < rows.length; i++) {
    bytes += Buffer.byteLength(JSON.stringify(rows[i])) + 1;
    if (bytes > 800 * 1024) {
      if (i === start) throw new HostError("bad_request", "小队内容过长");
      return { rows: rows.slice(start, i), after: id(rows[i - 1]!) };
    }
  }
  return { rows: rows.slice(start) };
}

export function squadPage(views: SquadView[], body: Record<string, unknown>): RemoteSquadPage {
  if (body.squadId === undefined) {
    const { rows, ...next } = page(views.map(summary), (s) => s.id, body.after);
    return { squads: rows, ...next };
  }
  const squad = views.find((s) => s.id === body.squadId);
  if (!squad) throw new HostError("not_found", "小队已归档或不存在");
  // R6-17（2026-12-15）：最多 50 条、每条 2000 字，只放首页，算进中转帧的预算。
  const told = body.after === undefined ? toldOf(squad) : [];
  const { rows, ...next } = page(squad.sessions.map(person), (p) => p.sessionId, body.after, Buffer.byteLength(JSON.stringify(told)));
  return { people: rows, told, ...next };
}
