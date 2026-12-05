import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deskFolder, itemIds, noteDesk, noteItems } from "./desk-release.mjs";

// 发完包记进工作台 (R3-2): a made-up 工作台 in a temporary folder, never the real one.
let dir;
let desk;
const now = new Date("2026-12-06T08:00:00.123Z");
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "amo-desk-release-"));
  desk = join(dir, "desk");
  mkdirSync(join(desk, "AMO维护", "items"), { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const itemFile = (id) => join(desk, "AMO维护", "items", `${id}.json`);
/** As the 领队 writes them: CRLF, no last newline. */
function writeItem(id, fields = {}) {
  const item = { id, kind: "bug", title: `标题 ${id}`, status: "done", commits: [], versions: [], ask: null, notes: [{ at: "2026-12-05T11:19:28Z", by: "领队", text: "派活" }], createdAt: "2026-12-05T11:19:28Z", updatedAt: "2026-12-05T11:19:28Z", ...fields };
  writeFileSync(itemFile(id), JSON.stringify(item, null, 2).replace(/\n/g, "\r\n"));
}
const readItem = (id) => JSON.parse(readFileSync(itemFile(id), "utf8"));
const studio = (commits) => ({ tool: "studio", version: "0.9.116", commits });

describe("itemIds", () => {
  it("takes the numbers at the head of a subject only", () => {
    expect(itemIds("fix(studio): R3-22 what the person said goes with a report only once")).toEqual(["R3-22"]);
    expect(itemIds("docs(studio): R3-19 two e2e flakes written down — (R3-14's full run and R3-19's)")).toEqual(["R3-19"]);
    expect(itemIds("feat(studio): R3-4 R3-5 小队")).toEqual(["R3-4", "R3-5"]);
    expect(itemIds("fix: R3-4/R3-5、R3-6 和 R3-7 x")).toEqual(["R3-4", "R3-5", "R3-6", "R3-7"]);
    expect(itemIds("R12-3 修 Focus 闪烁")).toEqual(["R12-3"]);
    expect(itemIds("chore(release): test channel — AMO Studio 0.9.116")).toEqual([]);
    expect(itemIds("fix(studio): 问题 #37 R3-2 later on")).toEqual([]);
    expect(itemIds("fix(studio): R3-2x")).toEqual([]);
  });
});

describe("noteItems", () => {
  it("adds the version, done → released, a note by 自动打包, updatedAt; keeps CRLF and no last newline", () => {
    writeItem("R3-22", { commits: ["a3a0428d"] });
    const lines = noteItems(desk, [studio([{ sha: "a3a0428d1234567890", subject: "fix(studio): R3-22 what the person said" }, { sha: "181f5d16aaaa", subject: "docs(studio): R3-21 plans" }])], now);
    expect(lines).toEqual(["R3-22：记上 studio 0.9.116，标成已发布", "R3-21：工作台里没有这条记录，跳过"]);
    const item = readItem("R3-22");
    expect(item).toMatchObject({ status: "released", versions: ["studio 0.9.116"], commits: ["a3a0428d"], updatedAt: "2026-12-06T08:00:00Z", createdAt: "2026-12-05T11:19:28Z", title: "标题 R3-22" });
    expect(item.notes).toEqual([{ at: "2026-12-05T11:19:28Z", by: "领队", text: "派活" }, { at: "2026-12-06T08:00:00Z", by: "自动打包", text: "studio 0.9.116 带上了 a3a0428d" }]);
    const text = readFileSync(itemFile("R3-22"), "utf8");
    expect(text.includes("\r\n")).toBe(true);
    expect(text.replace(/\r\n/g, "").includes("\n")).toBe(false);
    expect(text.endsWith("}")).toBe(true);
    // Nothing left beside it.
    expect(readdirSync(join(desk, "AMO维护", "items"))).toEqual(["R3-22.json"]);
  });

  it("a commit naming two items writes both; one item in two tools gets both versions in one note", () => {
    writeItem("R3-4");
    writeItem("R3-5", { status: "doing" });
    const c = { sha: "1111111122222222", subject: "feat(studio): R3-4 R3-5 小队第二批" };
    const lines = noteItems(desk, [studio([c]), { tool: "notes", version: "0.4.2", commits: [c, { sha: "3333333344444444", subject: "fix(notes): R3-4 便签" }] }], now);
    expect(lines).toEqual(["R3-4：记上 studio 0.9.116、notes 0.4.2，标成已发布", "R3-5：记上 studio 0.9.116、notes 0.4.2"]);
    expect(readItem("R3-4")).toMatchObject({ status: "released", versions: ["studio 0.9.116", "notes 0.4.2"] });
    expect(readItem("R3-4").notes.at(-1).text).toBe("studio 0.9.116、notes 0.4.2 带上了 11111111、33333333");
    // Still being worked on: more may come, its status stays.
    expect(readItem("R3-5")).toMatchObject({ status: "doing", versions: ["studio 0.9.116", "notes 0.4.2"] });
  });

  it("an item already released gets the new version and stays released; the same version is not written twice", () => {
    writeItem("R3-19", { status: "released", versions: ["relay-service 0.7.26（已部署）"] });
    const c = [{ sha: "42818b82ffff", subject: "fix(cowork): R3-19 a question asked of me" }];
    expect(noteItems(desk, [{ tool: "studio", version: "0.9.116", commits: c }], now)).toEqual(["R3-19：记上 studio 0.9.116"]);
    expect(readItem("R3-19")).toMatchObject({ status: "released", versions: ["relay-service 0.7.26（已部署）", "studio 0.9.116"] });
    const before = readFileSync(itemFile("R3-19"), "utf8");
    expect(noteItems(desk, [{ tool: "studio", version: "0.9.116", commits: c }], new Date("2026-12-07T00:00:00Z"))).toEqual(["R3-19：studio 0.9.116 已经记过"]);
    expect(readFileSync(itemFile("R3-19"), "utf8")).toBe(before);
  });

  it("leaves a dropped item and one it cannot read, and goes on with the rest", () => {
    writeItem("R3-7", { status: "dropped" });
    writeFileSync(itemFile("R3-8"), "{ half");
    writeItem("R3-9");
    const lines = noteItems(desk, [studio(["R3-7", "R3-8", "R3-9"].map((id, i) => ({ sha: `${i}`.repeat(10), subject: `fix: ${id} x` })))], now);
    expect(lines[0]).toBe("R3-7：记录是「不做了」，跳过");
    expect(lines[1]).toMatch(/^R3-8：没记上（/);
    expect(lines[2]).toBe("R3-9：记上 studio 0.9.116，标成已发布");
    expect(readItem("R3-7").versions).toEqual([]);
    expect(readFileSync(itemFile("R3-8"), "utf8")).toBe("{ half");
  });

  it("a 工作台 without AMO 维护 is said and left alone", () => {
    rmSync(join(desk, "AMO维护"), { recursive: true });
    expect(noteItems(desk, [studio([{ sha: "a".repeat(10), subject: "fix: R3-1 x" }])], now)[0]).toMatch(/工作台没有 AMO维护\/items/);
    expect(existsSync(join(desk, "AMO维护"))).toBe(false);
  });
});

/** A Studio data folder with a Host that answers GET /api/desk. */
function studioData(folder, { url = "http://127.0.0.1:47123" } = {}) {
  const data = join(dir, "studio-data");
  mkdirSync(data, { recursive: true });
  writeFileSync(join(data, "host.json"), JSON.stringify({ url, pid: 1 }));
  writeFileSync(join(data, "host-token"), "tok\n");
  const calls = [];
  const fakeFetch = async (u, init) => {
    calls.push([u, init?.headers?.authorization]);
    if (folder === "down") throw new Error("ECONNREFUSED");
    return { ok: true, json: async () => ({ folder, ready: true }) };
  };
  return { data, calls, fakeFetch };
}
// No platform or running Studio of this machine's: only what the test gives.
const env = (more) => ({ APPDATA: join(dir, "appdata"), ...more });

describe("deskFolder / noteDesk", () => {
  it("asks the running Studio's Host where the 工作台 is, by the data folder the platform set", async () => {
    const s = studioData(desk);
    mkdirSync(join(dir, "appdata", "AMO"), { recursive: true });
    writeFileSync(join(dir, "appdata", "AMO", "platform.json"), `﻿${JSON.stringify({ studioDataDir: s.data })}`);
    expect(await deskFolder(env(), s.fakeFetch)).toEqual({ folder: desk });
    expect(s.calls).toEqual([["http://127.0.0.1:47123/api/desk", "Bearer tok"]]);
  });

  it("writes the items when the release names them", async () => {
    writeItem("R3-2");
    const s = studioData(desk);
    const log = [];
    await noteDesk([studio([{ sha: "abcdef0123456789", subject: "feat(studio): R3-2 发包后记版本" }])], { env: env({ AMO_STUDIO_DATA_DIR: s.data }), fetch: s.fakeFetch, log: (l) => log.push(l), now });
    expect(log).toEqual(["工作台：R3-2：记上 studio 0.9.116，标成已发布"]);
    expect(readItem("R3-2").status).toBe("released");
  });

  it("no Studio running, a Host not on this computer, no 工作台: one line, nothing written, never throws", async () => {
    writeItem("R3-2");
    const release = [studio([{ sha: "abcdef0123456789", subject: "feat(studio): R3-2 x" }])];
    const said = async (s, more = {}) => {
      const log = [];
      await noteDesk(release, { env: env(more), fetch: s.fakeFetch, log: (l) => log.push(l), now });
      return log;
    };
    // No data folder anywhere.
    expect(await said({ fakeFetch: async () => { throw new Error("not asked"); } })).toEqual(["（工作台没记版本：找不到开着的 Studio。要记的：R3-2 studio 0.9.116（abcdef01））"]);
    // host.json left behind, the Host is not there.
    let s = studioData("down");
    expect(await said(s, { AMO_STUDIO_DATA_DIR: s.data })).toEqual(["（工作台没记版本：找不到开着的 Studio。要记的：R3-2 studio 0.9.116（abcdef01））"]);
    // A Host elsewhere is never asked.
    s = studioData(desk, { url: "http://10.0.0.5:47120" });
    expect(await said(s, { AMO_STUDIO_DATA_DIR: s.data })).toEqual(["（工作台没记版本：找不到开着的 Studio。要记的：R3-2 studio 0.9.116（abcdef01））"]);
    expect(s.calls).toEqual([]);
    // Studio without a 工作台 folder.
    s = studioData(join(dir, "nowhere"));
    expect(await said(s, { AMO_STUDIO_DATA_DIR: s.data })).toEqual(["（工作台没记版本：Studio 里还没有工作台。要记的：R3-2 studio 0.9.116（abcdef01））"]);
    expect(readItem("R3-2")).toMatchObject({ status: "done", versions: [] });
  });

  it("a release naming no item does not look for Studio at all", async () => {
    const log = [];
    await noteDesk([studio([{ sha: "a".repeat(10), subject: "chore: deps" }]), { tool: "notes", version: "0.4.2", commits: [] }], { env: env(), fetch: async () => { throw new Error("not asked"); }, log: (l) => log.push(l) });
    expect(log).toEqual([]);
  });
});
