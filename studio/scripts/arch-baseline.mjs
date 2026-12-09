#!/usr/bin/env node
// 架构调整的「四个数」（plans/core-plugins.md「看进度的四个数」，R5-23 0c，2026-12-10）：能量的现在就量，量不了的写明为什么。
//
//   node scripts/arch-baseline.mjs [--no-bytes] [--json]
//
// 1. 删一个功能要动几处：量最近一次「拿掉一个功能」的提交（现在是 R5-23 0a：全景和脉络），照它实际动了多少文件、多少处。
//    不是预测，是「上一次真的删一个功能花了多少」；下一次删功能后，把这里的提交标题换成那次的。
// 2. 空跑时发给模型的 Studio 加的文字：还没有空跑（第 1 版才做），写「还没有空跑」。
// 3. 日常的普通会话带的 AMO 工具说明（字节）：复用 packages/host/src/mcp/groups.test.ts 里卡着上限的那条测试的算法
//    （工具名、说明、参数的 JSON 逐个量字节，slim.ts 之后），跑那条测试、读它打出来的数，不另抄一份算法。
//    上限从测试源码里读（["普通任务的会话", session(plain), 18_400]），所以改了上限这里跟着变。要跑 vitest，约十几秒；--no-bytes 跳过。
// 4. 加一家模型要动几个文件：数 agy（Gemini，最后接进来的一家）在 runtime/ 和 features/ 里自己的文件，加上别处提到它的文件，
//    作为估计：别处里有些是 agy 独有的额外（平台装它的命令行、中转的设置），换一家不一定都要，所以是上限偏大的估计。
//    第 2 版（渠道接入成核心里的模块）之后，目标是这个数明显变小。
//
// 都是只读，不改任何文件；跑 vitest 时自己降到低优先级（AGENTS.md：重的任务 BelowNormal）。

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { constants, setPriority } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const STUDIO = resolve(fileURLToPath(import.meta.url), "..", "..");
const REMOVAL_SUBJECT = "R5-23 0a"; // 上一次「拿掉一个功能」的提交标题里的这段（下一次删功能后换成那次的）
const GROUPS_TEST = "packages/host/src/mcp/groups.test.ts";
const DAILY = "普通任务的会话";

const args = process.argv.slice(2);
const wantBytes = !args.includes("--no-bytes");
const asJson = args.includes("--json");
try {
  setPriority(constants.priority.PRIORITY_BELOW_NORMAL);
} catch {
  /* 设不了就照常跑 */
}

function run(cmd, cmdArgs, opts = {}) {
  const r = spawnSync(cmd, cmdArgs, { cwd: STUDIO, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...opts });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim(), err: (r.stderr ?? "").trim() };
}
const lines = (s) => (s ? s.split("\n").filter(Boolean) : []);

// 1. 删一个功能要动几处 ---------------------------------------------------------------------------------------
function removalCost() {
  const found = run("git", ["log", "--format=%H%x09%s", "--fixed-strings", `--grep=${REMOVAL_SUBJECT}`]);
  const hit = lines(found.out).map((l) => l.split("\t")).find(([, subject]) => subject.includes(REMOVAL_SUBJECT));
  if (!hit) return { note: `找不到标题里带「${REMOVAL_SUBJECT}」的提交（分支没合进来、或这次的提交标题改了）` };
  const [sha, subject] = hit;
  const status = lines(run("git", ["diff", "--relative", "--name-status", "--no-renames", `${sha}^`, sha, "--", "."]).out).map((l) => l.split("\t"));
  const isTest = (p) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(p) || /(^|\/)e2e\//.test(p);
  const isDoc = (p) => /\.md$/.test(p) || /(^|\/)docs\//.test(p) || /(^|\/)plans\//.test(p) || /HANDOFF/.test(p);
  const count = { deleted: 0, source: 0, tests: 0, docs: 0 };
  const sourceFiles = [];
  for (const [st, ...paths] of status) {
    const p = paths[paths.length - 1];
    if (st === "D") count.deleted++;
    else if (isTest(p)) count.tests++;
    else if (isDoc(p)) count.docs++;
    else {
      count.source++;
      sourceFiles.push(p);
    }
  }
  // 「处」：源码文件里的改动块（git diff 的 @@），一个块是连着的一段改动。
  const hunks = sourceFiles.length ? lines(run("git", ["diff", "--relative", "-U0", "--no-renames", `${sha}^`, sha, "--", ...sourceFiles]).out).filter((l) => l.startsWith("@@")).length : 0;
  return { commit: sha.slice(0, 8), subject, deletedFiles: count.deleted, sourceFilesChanged: count.source, sourceHunks: hunks, testFilesChanged: count.tests, docFilesChanged: count.docs };
}

// 3. 日常普通会话带的 AMO 工具说明（字节） --------------------------------------------------------------------
function dailyBytes() {
  const src = readFileSync(resolve(STUDIO, GROUPS_TEST), "utf8");
  const limitHit = src.match(new RegExp(`\\["${DAILY}",[^\\]]*?,\\s*([0-9_]+)\\]`));
  const limit = limitHit ? Number(limitHit[1].replaceAll("_", "")) : null;
  if (!wantBytes) return { note: "用了 --no-bytes，没量", limit };
  const r = run(process.execPath, [resolve(STUDIO, "node_modules/vitest/vitest.mjs"), "run", GROUPS_TEST, "-t", "keeps what each kind of session is given under its limit", "--reporter=verbose", "--maxWorkers=1"]);
  const all = `${r.out}\n${r.err}`;
  const m = all.match(/AMO tools by kind of session \(bytes\): (\{.*\})/);
  if (!m) return { note: `没读到测试打出来的数（vitest 退出 ${r.ok ? "正常" : "出错"}）：${all.split("\n").slice(-8).join(" | ").slice(0, 400)}`, limit };
  const measured = JSON.parse(m[1]);
  return { measured, daily: measured[DAILY], limit, general: measured.instructions, dailyRoleCard: measured[`${DAILY}：角色卡`], testPassed: r.ok };
}

// 4. 加一家模型要动几个文件（以 agy 为例） --------------------------------------------------------------------
function addAModel() {
  const own = ["packages/host/src/runtime/agy", "packages/host/src/features/agy"];
  const ownFiles = lines(run("git", ["ls-files", "--", ...own]).out);
  const pattern = "\\bagy\\b|agy-|AgyRuntime|\"agy\"";
  const mention = lines(run("git", ["grep", "-l", "-i", "-E", pattern, "--", "packages", "e2e", "scripts", ...own.map((d) => `:!${d}`)]).out);
  const isTest = (p) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(p) || /(^|\/)e2e\//.test(p);
  const byPackage = {};
  for (const f of mention) {
    const key = f.startsWith("packages/") ? f.split("/").slice(0, 2).join("/") : f.split("/")[0];
    byPackage[key] = (byPackage[key] ?? 0) + 1;
  }
  return { ownFiles: ownFiles.length, elsewhere: mention.length, elsewhereNonTest: mention.filter((f) => !isTest(f)).length, elsewhereTest: mention.filter(isTest).length, byPackage, estimate: ownFiles.length + mention.length };
}

const result = { removal: removalCost(), emptyRun: "还没有空跑（第 1 版做出来之后才有）", dailyTools: dailyBytes(), addModel: addAModel() };

if (asJson) {
  console.log(JSON.stringify(result, null, 2));
} else {
  const r = result.removal;
  console.log("【1】删一个功能要动几处（目标 1 到 2）");
  if (r.note) console.log(`  ${r.note}`);
  else console.log(`  按 ${r.commit}「${r.subject}」：删了 ${r.deletedFiles} 个文件；别处改了 ${r.sourceFilesChanged} 个源码文件、${r.sourceHunks} 处改动块；另有测试 ${r.testFilesChanged} 个、文档 ${r.docFilesChanged} 个。`);
  console.log("【2】空跑时发给模型的 Studio 加的文字（字节，目标 0）");
  console.log(`  ${result.emptyRun}`);
  const d = result.dailyTools;
  console.log("【3】日常的普通会话带的 AMO 工具说明（字节，目标：不涨）");
  if (d.note) console.log(`  ${d.note}${d.limit ? `；测试卡着的上限 ${d.limit}` : ""}`);
  else {
    console.log(`  ${DAILY}：${d.daily}，上限 ${d.limit}${d.testPassed ? "" : "（那条测试没过：超了上限或别的）"}`);
    console.log(`  通用说明 ${d.general}，${DAILY}的角色卡 ${d.dailyRoleCard}（都另算，不在上面那个数里）`);
    console.log(`  各种会话：${Object.entries(d.measured).filter(([k]) => !k.includes("：") && k !== "instructions").map(([k, v]) => `${k} ${v}`).join("；")}`);
  }
  const a = result.addModel;
  console.log("【4】加一家模型要动几个文件（以 agy 为例的估计，第 2 版后再定目标）");
  console.log(`  agy 自己的文件夹 ${a.ownFiles} 个（runtime/agy、features/agy）；别处提到它的 ${a.elsewhere} 个（非测试 ${a.elsewhereNonTest}、测试 ${a.elsewhereTest}）；合计约 ${a.estimate} 个`);
  console.log(`  别处按包：${Object.entries(a.byPackage).sort((x, y) => y[1] - x[1]).map(([k, v]) => `${k} ${v}`).join("；")}`);
  console.log("  （别处里有 agy 独有的额外，如平台装它的命令行、中转的设置，换一家不一定都要：这是偏大的估计）");
}
