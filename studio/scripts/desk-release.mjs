// 发完包记进工作台 (R3-2, 2026-12-06; plans/desk.md 第 4 步): AMO 维护's items live in the 工作台 folder, one JSON each
// (`AMO维护/items/R<轮>-<号>.json`, the format in that folder's AMO维护/README.md 「记录」). After a release, each item
// named at the head of a commit subject that went out gets the versions (「studio 0.9.116」), done → released, and a note
// by 「自动打包」. Before, the 领队 looked the tags up and wrote it by hand. Replaces scripts/maint.mjs (its local
// .git/amo-maint.json was never made on this machine).
// The folder is not written down here: the person can move it (设置 → 测试功能 → 工作台), and only the Host knows where
// (KV desk:folder): this asks a running Studio's Host (GET /api/desk), found the way 中转's client finds it
// (relay-app/src/studio-link.ts). Best effort: no Studio, no 工作台, no record — a line says so, the release goes on.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

/** The 工作台's area of AMO 维护, and its items under it. */
export const AREA = "AMO维护";
const ID = String.raw`R\d+-\d+`;
/**
 * The items a commit subject is about: the numbers at its head, after `type(scope): ` — 「R3-22 …」, 「R3-4 R3-5 …」,
 * 「R3-4/R3-5」, 「R3-4、R3-5」, 「R3-4 和 R3-5」. Not those further on: a subject is the whole first paragraph here and
 * mentions others in passing (ce5bc8df: 「R3-19 two e2e flakes … (R3-14's full run …」 is R3-19's only).
 */
export function itemIds(subject) {
  const head = new RegExp(String.raw`^(?:[\w-]+(?:\([^)]*\))?!?:\s*)?(${ID}(?:\s*(?:[,，、/+&]|和|and)?\s*${ID})*)(?![\w-])`).exec(subject.trim());
  return head ? [...new Set(head[1].match(new RegExp(ID, "g")))] : [];
}

/**
 * What went out, by item: releases = [{ tool, version, commits: [{ sha, subject }] }] (each tool's commits new in this
 * package) → Map id → { versions: ["studio 0.9.116"…], commits: [sha…] }, in the order met.
 */
export function byItem(releases) {
  const items = new Map();
  for (const r of releases)
    for (const c of r.commits)
      for (const id of itemIds(c.subject)) {
        const it = items.get(id) ?? { versions: [], commits: [] };
        const v = `${r.tool} ${r.version}`;
        if (!it.versions.includes(v)) it.versions.push(v);
        if (!it.commits.includes(c.sha)) it.commits.push(c.sha);
        items.set(id, it);
      }
  return items;
}

const short = (sha) => sha.slice(0, 8);
const stamp = (now) => now.toISOString().replace(/\.\d{3}Z$/, "Z");

/**
 * Writes what went out into the items under `folder` (the 工作台 folder); returns one line per item, said or skipped.
 * An item: its new versions added (one already there is not again), done → released (doing / asking / todo / parked
 * keep their status: more may come; released stays), a note by 自动打包, updatedAt. Dropped ones are left alone. The
 * file keeps its line ends and its last newline (the 领队 writes them with CRLF), and is written beside and renamed (the
 * Host's watcher skips *.tmp, so it never commits half a file).
 */
export function noteItems(folder, releases, now = new Date()) {
  const lines = [];
  const dir = join(folder, AREA, "items");
  if (!existsSync(dir)) return [`工作台没有 ${AREA}/items（${folder}）：版本没记`];
  for (const [id, got] of byItem(releases)) {
    const file = join(dir, `${id}.json`);
    if (!existsSync(file)) {
      lines.push(`${id}：工作台里没有这条记录，跳过`);
      continue;
    }
    try {
      const text = readFileSync(file, "utf8").replace(/^﻿/, "");
      const item = JSON.parse(text);
      if (item.status === "dropped") {
        lines.push(`${id}：记录是「不做了」，跳过`);
        continue;
      }
      const versions = Array.isArray(item.versions) ? item.versions : [];
      const fresh = got.versions.filter((v) => !versions.includes(v));
      if (!fresh.length) {
        lines.push(`${id}：${got.versions.join("、")} 已经记过`);
        continue;
      }
      item.versions = [...versions, ...fresh];
      const was = item.status;
      if (item.status === "done") item.status = "released";
      const at = stamp(now);
      item.notes = [...(Array.isArray(item.notes) ? item.notes : []), { at, by: "自动打包", text: `${fresh.join("、")} 带上了 ${got.commits.map(short).join("、")}` }];
      item.updatedAt = at;
      const eol = text.includes("\r\n") ? "\r\n" : "\n";
      const out = JSON.stringify(item, null, 2).replace(/\n/g, eol) + (/\r?\n$/.test(text) ? eol : "");
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, out);
      renameSync(tmp, file);
      lines.push(`${id}：记上 ${fresh.join("、")}${was !== item.status ? "，标成已发布" : ""}`);
    } catch (err) {
      lines.push(`${id}：没记上（${err.message}）`);
    }
  }
  return lines;
}

/** Studio's data folders to look in, as 中转's client does: AMO_STUDIO_DATA_DIR, the platform's, the running one's. */
function dataDirs(env) {
  const dirs = [];
  if (env.AMO_STUDIO_DATA_DIR) dirs.push(resolve(env.AMO_STUDIO_DATA_DIR));
  const read = (file, key) => {
    try {
      const v = JSON.parse(readFileSync(file, "utf8").replace(/^﻿/, ""))[key];
      if (typeof v === "string" && v.trim()) dirs.push(resolve(v.trim()));
    } catch {
      // not there
    }
  };
  const appData = env.APPDATA || join(homedir(), "AppData", "Roaming");
  read(join(env.AMO_HOME ? resolve(env.AMO_HOME) : join(appData, "AMO"), "platform.json"), "studioDataDir");
  read(join(env.AMO_STUDIO_HOME ? resolve(env.AMO_STUDIO_HOME) : join(appData, "AMO Studio"), "running.json"), "dataDir");
  return [...new Set(dirs)];
}

/** The 工作台 folder a running Studio has ({ folder } or { why } in words). */
export async function deskFolder(env = process.env, f = fetch) {
  for (const dir of dataDirs(env)) {
    let url;
    let token;
    try {
      url = JSON.parse(readFileSync(join(dir, "host.json"), "utf8")).url;
      token = readFileSync(join(dir, "host-token"), "utf8").trim();
    } catch {
      continue;
    }
    // Only a Host on this computer (the token is this Windows user's and stays in this process).
    if (typeof url !== "string" || !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/.test(url) || !token) continue;
    try {
      const res = await f(`${url.replace(/\/$/, "")}/api/desk`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(3000) });
      if (!res.ok) continue;
      const desk = await res.json();
      if (typeof desk.folder === "string" && desk.folder && existsSync(desk.folder)) return { folder: desk.folder };
      return { why: "Studio 里还没有工作台" };
    } catch {
      // not running (a host.json left behind)
    }
  }
  return { why: "找不到开着的 Studio" };
}

/**
 * After a release: the items in the 工作台 get what went out. Never throws; says each item in a line (自动打包's log keeps
 * them). Skipped as a whole, the line lists what was to be written, so the 领队 can add it by hand (the 领队 12-06).
 */
export async function noteDesk(releases, { env = process.env, fetch: f = fetch, log = console.log, now } = {}) {
  try {
    const items = byItem(releases);
    if (!items.size) return;
    const desk = await deskFolder(env, f);
    if (!desk.folder) return log(`（工作台没记版本：${desk.why}。要记的：${[...items].map(([id, it]) => `${id} ${it.versions.join("、")}（${it.commits.map(short).join("、")}）`).join("；")}）`);
    for (const line of noteItems(desk.folder, releases, now)) log(`工作台：${line}`);
  } catch (err) {
    log(`（工作台没记版本：${err.message}）`);
  }
}
