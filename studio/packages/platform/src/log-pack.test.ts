import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildLogPack, redact, withoutContent, zip } from "./log-pack.js";
import { hostNotSeen } from "./studio-host.js";

let dir = "";
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});
const none = { users: [], account: null, tokens: [] };

describe("redact (R4-12)", () => {
  it.each([
    ["quota of default (some.one+x@example.com, in use)", /some|example/],
    ["org=some.one@example.com's Organization", /some|example/],
    ["u=some%40example.co.uk&x=1", /some|example/],
    ["mailto 张三@例子.公司 x", /张三|例子/],
    ["Authorization: Bearer abc.DEF-123456", /abc/],
    ["key sk-ant-api03-abcDEF_123-xyz", /abcDEF/],
    ['{"token":"shortish1"}', /shortish1/],
    ["password=hunter22 next", /hunter22/],
    ["http://me:pw123@127.0.0.1/", /pw123/],
    [`x ${"a1B2".repeat(12)} y`, /a1B2/],
    ["C:\\Users\\Somebody Else\\.claude", /Somebody|Else/],
    ['"C:\\\\Users\\\\somebody\\\\x"', /somebody/],
    ["/c/Users/somebody", /somebody/],
  ])("%s", (text, gone) => expect(redact(text, none)).not.toMatch(gone));

  it("the user's name as a whole word and in Claude's folder names, a short one only in paths; the account's name; a token as it is in the file", () => {
    const s = { users: ["Kim"], account: "小王", tokens: ["tok-123"] };
    expect(redact("C--Users-Kim-code kim KIMONO 小王说 tok-123", s)).toBe("C--Users-〈用户〉-code 〈用户〉 KIMONO 〈账号〉说 〈口令〉");
    expect(redact("C:\\Users\\a\\x a b", { ...s, users: ["a"] })).toBe("C:\\Users\\〈用户〉\\x a b");
  });

  it("leaves what a log is read for", () => {
    const line = "2026-12-08 11:43:09 s-4334611a-1b35-46f9-8071-6c36fe532d7d: pid 60888 exited code 1 at D:\\work\\packages\\host\\dist\\bin.js:120:33 (@amo-studio/host@0.9.118)";
    expect(redact(line, none)).toBe(line);
    expect(withoutContent("协作「新功能怎么做」的确认「要不要」记不回协作")).toBe("协作「〈略〉」的确认「〈略〉」记不回协作");
  });

  it("a long run without an @ does not hold the platform", () => {
    const began = performance.now();
    redact("ab.".repeat(200_000), none);
    expect(performance.now() - began).toBeLessThan(2000);
  });
});

it("the pack: these files and no others; no token, email, user name, title or dump in it; Windows unpacks it", async () => {
  dir = mkdtempSync(join(tmpdir(), "amo-log-pack-"));
  const data = join(dir, "data");
  const home = join(dir, "home");
  for (const d of [data, home, join(data, "logs"), join(data, "electron", "Crashpad", "reports")]) mkdirSync(d, { recursive: true });
  const user = basename(homedir());
  const put = (f: string, text: string) => writeFileSync(join(data, f), text);
  put("host-token", "host-secret-1");
  put("mcp-token", "mcp-secret-2");
  put("studio.db", "SECRET CONVERSATION");
  put("host.lock", "4242");
  put("host.json", JSON.stringify({ pid: 4242, port: 1, startedAt: "2026-12-08T01:00:00Z", extra: "EXTRA" }));
  const start = "2026-12-01 10:00:00 AMO Studio Host 0.9.118 starting (pid 4242, Node 24)\n";
  put("host.log", `${start}${"2026-12-08 10:00:00 claude account: quota of default (some.one@example.com, in use): 5 小时 1%\n".repeat(50_000)}协作「悄悄话」 C:\\Users\\${user}\\x host-secret-1 mcp-secret-2 ${"z ".repeat(2000)}END\n`);
  put("logs/resize-trace.log", "trace\n");
  put("electron/Crashpad/reports/one.dmp", "MEMORY");
  writeFileSync(join(home, "platform.log"), "platform line\n");
  writeFileSync(join(home, "account.json"), "ACCOUNT");

  const files = await buildLogPack({ env: { AMO_HOME: home }, dataDir: data, crashDumps: null, host: hostNotSeen(data), versions: ["AMO Studio 0.9.118"], accountName: "小王" });
  const names = ["host.log", "resize-trace.log", "platform.log", "records.txt", "system.txt"];
  expect(files.map((f) => f.name)).toEqual(names);
  const text = (n: string) => files.find((f) => f.name === n)!.text;
  expect(files[0]!.note).toContain("只取最近 4.0 MB");
  expect(text("host.log")).toContain("〈邮箱〉, in use");
  // The start is further back than the log goes: in the records all the same.
  expect(text("host.log")).not.toContain("starting (pid 4242");
  expect(text("records.txt")).toContain("starting (pid 4242");
  expect(text("records.txt")).toContain("one.dmp");
  expect(text("system.txt")).toMatch(/AMO Studio 0\.9\.118[\s\S]*Windows：[\s\S]*studio\.db：1 KB[\s\S]*进行中的会话 不知道/);

  const file = join(dir, "包.zip");
  const out = join(dir, "out");
  mkdirSync(out);
  writeFileSync(file, zip(files));
  if (process.platform === "win32") {
    execFileSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe"), ["-xf", file, "-C", out]);
    expect(readdirSync(out).sort()).toEqual([...names].sort());
    for (const n of names) expect(readFileSync(join(out, n), "utf8")).toBe(text(n));
  }
  // What was found, not the text: a failure would print megabytes.
  for (const f of files) {
    expect(/some.one|@example|secret-[12]|悄悄话|SECRET|MEMORY|ACCOUNT|EXTRA|END/.exec(f.text)?.[0]).toBeUndefined();
    expect(f.text.toLowerCase().split(/[^a-z0-9]+/).includes(user.toLowerCase())).toBe(false);
  }
}, 60_000);

it("no data dir: the platform's part still goes in", async () => {
  dir = mkdtempSync(join(tmpdir(), "amo-log-pack-"));
  const files = await buildLogPack({ env: { AMO_HOME: dir }, dataDir: null, crashDumps: null, host: hostNotSeen(null), versions: [], accountName: null });
  expect(files.map((f) => f.name)).toEqual(["records.txt", "system.txt"]);
});
