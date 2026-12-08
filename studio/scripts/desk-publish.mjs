// 发布打包 from the 工作台 (R4-24, 2026-12-08, the user: 「给工作台的amo维护区域也加上发布打包功能」; plans/release.md).
// The 工作台's page runs in a sandbox and can only read and write its own folder, so two files there carry the word:
//   AMO维护/发布/请求.json  the page writes: { id, on, at } — a click (on) or its taking back
//   AMO维护/发布/状态.json  this writes: what was handled, 已请求发布 (the team server's, shared with 问题页), what waits
//                          to go out, the build going on or the last one (`skipped` instead: it ended with nothing sent
//                          and nothing wrong, R4-33; the page takes a `build` neither running nor failed for one that went out)
// 自动打包 (`release.mjs auto --if-due`, each minute) passes a click on to 问题页's own request and goes on as before: the
// server's request is the only one that counts. Best effort and silent: without Studio, a 工作台 or its AMO维护, and
// whatever goes wrong here, the build goes on as if this were not there.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { AREA, deskFolder } from "./desk-release.mjs";

/** An older click is not acted on: Studio closed overnight must not build as it is opened. */
const EXPIRES = 10 * 60_000;
/** A build that said nothing for this long is gone, whatever its pid says. */
const QUIET = 60 * 60_000;

const iso = (ms) => (typeof ms === "number" && Number.isFinite(ms) ? new Date(ms).toISOString() : null);
const oneLine = (s) => String(s ?? "").split("\n").map((l) => l.trim()).find(Boolean)?.slice(0, 300) ?? "";

function readJson(file) {
  try {
    const v = JSON.parse(readFileSync(file, "utf8").replace(/^﻿/, ""));
    return v && typeof v === "object" ? v : null;
  } catch {
    return null;
  }
}

/** When a process started (ms); NaN when that cannot be read. */
function startOf(pid) {
  if (process.platform !== "win32") return NaN;
  try {
    return Date.parse(execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `(Get-Process -Id ${pid}).StartTime.ToUniversalTime().ToString('o')`], { encoding: "utf8", windowsHide: true, timeout: 10_000, stdio: ["ignore", "pipe", "ignore"] }).trim());
  } catch {
    return NaN;
  }
}

/** The process of a build ({ pid, startedAt }) is there: Windows gives a pid to another program later, which then started after the build did. */
export function building(b) {
  if (b.pid === process.pid) return true;
  try {
    process.kill(b.pid, 0);
  } catch (err) {
    if (err.code !== "EPERM") return false;
  }
  return !(startOf(b.pid) > Date.parse(b.startedAt));
}

/** The two files of a 工作台 folder; null when it has no AMO 维护. */
export function publishFiles(folder, { now = Date.now } = {}) {
  const area = join(folder, AREA);
  if (!existsSync(area)) return null;
  const dir = join(area, "发布");
  const file = join(dir, "状态.json");
  const status = () => ({ version: 1, at: null, handled: null, requestedAt: null, waiting: [], build: null, skipped: null, error: null, ...readJson(file) });
  return {
    now,
    status,
    request: () => readJson(join(dir, "请求.json")),
    /**
     * Changes these fields; whether they are in the file now. Nothing new: not written (each write has the page
     * drawn again), unless `touch`: `at` is new then. Beside it and renamed; someone may be reading it just then, so a few tries.
     */
    async write(patch, { touch = false } = {}) {
      const was = status();
      const next = { ...was, ...patch, at: was.at };
      if (!touch && existsSync(file) && JSON.stringify(next) === JSON.stringify(was)) return true;
      const tmp = `${file}.${process.pid}.tmp`;
      for (let attempt = 1; ; attempt++) {
        try {
          // Taken away meanwhile: not made again.
          if (!existsSync(area)) return false;
          mkdirSync(dir, { recursive: true });
          writeFileSync(tmp, `${JSON.stringify({ ...next, at: iso(now()) }, null, 2)}\n`);
          renameSync(tmp, file);
          return true;
        } catch {
          if (attempt < 5) {
            await sleep(100);
            continue;
          }
          try {
            rmSync(tmp, { force: true });
          } catch {
            // left there; the 工作台 does not take *.tmp in
          }
          return false;
        }
      }
    },
  };
}

/** The running Studio's 工作台, as publishFiles; null without one. */
export async function openPublish({ env = process.env, fetch: f = fetch, now } = {}) {
  try {
    const { folder } = await deskFolder(env, f);
    return folder ? publishFiles(folder, { now }) : null;
  } catch {
    return null;
  }
}

/** A build that stopped without saying so (Studio closed, the computer restarted) is not shown as going on for ever. */
function settled(s, now) {
  const b = s.build;
  if (b?.state !== "running" || (now - Date.parse(s.at) < QUIET && building(b))) return b;
  return { ...b, state: "failed", endedAt: s.at, error: "没有报结束（被打断了？）" };
}

/** When a click counts from: itself; during a build nobody looks at the file, so one made then counts from its end. */
function countsFrom(at, build) {
  const end = Date.parse(build?.endedAt);
  return at >= Date.parse(build?.startedAt) && at <= end ? end : at;
}

/**
 * Each minute: passes on a click not handled yet, and writes how things stand. `waiting`: the tools to go out;
 * `server`: { signedIn, requestedAt (ms or null) } or { signedIn, why } when it did not answer; `ask(on)`: 问题页's request
 * or its taking back → requestedAt. Returns the server's requestedAt as it is now (null when not known). Never throws.
 */
export async function syncPublish(files, { waiting, server, ask }) {
  let requestedAt = server.requestedAt ?? null;
  try {
    const now = files.now();
    const was = files.status();
    const build = settled(was, now);
    // Not reached: as last known, so the file does not change back and forth with the network.
    const base = { waiting, build, requestedAt: server.signedIn && !server.why ? iso(requestedAt) : was.requestedAt };
    const r = files.request();
    if (typeof r?.id !== "string" || !r.id || r.id === was.handled) {
      await files.write(base);
      return requestedAt;
    }
    const at = Date.parse(r.at);
    const done = (error) => files.write({ ...base, handled: r.id, error });
    if (typeof r.on !== "boolean" || !Number.isFinite(at)) await done("请求的内容不对，没处理");
    else if (now - countsFrom(at, build ?? was.skipped) > EXPIRES) await done(`${r.on ? "发布请求" : "取消"}过期了：10 分钟内没能执行`);
    // Taken back with nothing asked for (the click was never passed on: the page keeps only the newest request).
    else if (!r.on && !base.requestedAt) await done(null);
    else if (!server.signedIn) await files.write({ ...base, error: "没登录 AMO 平台" });
    else if (server.why) await files.write({ ...base, error: `团队服务器没有回应：${oneLine(server.why)}` });
    // Only the server knows of a version that did not go out (release.mjs unsent), so not before it answered. Not asked
    // for at all; one asked for on 问题页 stays as it is.
    else if (r.on && !waiting.length) await done("没有要发的改动");
    // Marked before it is passed on: when the file cannot be written, one click would count again each minute.
    else if (await files.write({ ...base, handled: r.id, error: null, requestedAt: r.on ? iso(now) : null })) {
      try {
        requestedAt = (await ask(r.on)) ?? null;
        await files.write({ requestedAt: iso(requestedAt) });
      } catch (err) {
        await files.write({ ...base, handled: was.handled, error: `团队服务器没接受：${oneLine(err.message)}` });
      }
    }
  } catch {
    // The build goes on as without a 工作台.
  }
  return requestedAt;
}

/**
 * The build's reports ({ start: { label, steps } }, { step }, { end: { ok, message } }, as 问题页 gets them) written to the
 * file as well. Every `beat` ms of a long step the file's `at` is new: the page takes one 30 minutes old for a build cut
 * off. Never throws.
 */
export function publishReporter(files, { beat = 10 * 60_000 } = {}) {
  let build = null;
  let steps = [];
  let timer;
  return async (report) => {
    if (!files) return;
    try {
      const at = iso(files.now());
      if (report.start) {
        steps = report.start.steps;
        build = { state: "running", step: steps[0], startedAt: at, endedAt: null, tools: report.start.label.split("、"), error: null, pid: process.pid };
        clearInterval(timer);
        timer = setInterval(() => files.write({ build }, { touch: true }).catch(() => undefined), beat);
        timer.unref();
      }
      if (!build) return;
      if (report.step !== undefined) build = { ...build, step: steps[report.step] };
      if (report.end) {
        clearInterval(timer);
        if (report.end.ok === null) {
          await files.write({ build: null, skipped: { startedAt: build.startedAt, endedAt: at, tools: build.tools, message: oneLine(report.end.message) } });
          return;
        }
        build = { ...build, state: report.end.ok ? "done" : "failed", endedAt: at, error: report.end.ok ? null : `${build.step}：${oneLine(report.end.message)}` };
      }
      await files.write({ build, skipped: null });
    } catch {
      // not shown, then
    }
  };
}
