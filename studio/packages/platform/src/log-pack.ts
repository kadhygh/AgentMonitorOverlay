import { readFileSync, statfsSync, statSync } from "node:fs";
import { cpus, homedir, release, totalmem, userInfo, version as windowsVersion } from "node:os";
import { basename, join } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import { amoFile, listCrashDumps, type Env } from "@amo-studio/account";
import { ask } from "@amo-studio/locate/processes";
import { rootDrive } from "./root-check.js";
import { tail } from "./studio-host.js";
import type { LogPackFile, StudioHostView } from "./view.js";

// 打包日志 (R4-12, 2026-12-08): what someone needs to see why a Studio hangs or does not open, in one zip on this computer
// (never sent anywhere), made by the platform so it works while Studio does not open at all. Only the files named here go
// in, every one as text through redact(): not the database, the tokens, account.json, attachments, conversations or crash
// dumps (a dump holds memory; its name and time are listed).

const HOST_LOG_MAX = 4 * 1024 * 1024;
const TRACE_MAX = 2 * 1024 * 1024;
/** Where the starts and exits are looked for: a longer way back than the log itself goes. */
const RECORDS_SCAN = 32 * 1024 * 1024;
const RECORDS_LINES = 400;
/** A longer line is an object printed with an error: its beginning says which. */
const LINE_MAX = 1000;

export interface LogPackInput {
  env: Env;
  dataDir: string | null;
  /** The platform's own Crashpad folder. */
  crashDumps: string | null;
  host: StudioHostView;
  /** One line each: what is installed, in which version. */
  versions: string[];
  /** The team account's name: masked as the Windows user name is. */
  accountName: string | null;
}

export interface PackedFile extends LogPackFile {
  text: string;
}

const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The names and secrets of this computer that are masked wherever they stand. */
export interface Secrets {
  users: string[];
  account: string | null;
  tokens: string[];
}

export function redact(text: string, secrets: Secrets): string {
  let out = text;
  for (const t of secrets.tokens) if (t.length >= 6) out = out.replaceAll(t, "〈口令〉");
  // Email addresses, also as a URL writes them; before the names, which may be part of one. From a run's beginning only:
  // a long run without an @ would be gone through once per letter.
  out = out.replace(/(?<![\p{L}\p{N}._%+'-])[\p{L}\p{N}._%+'-]+(?:@|%40)[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}/gu, "〈邮箱〉");
  out = out.replace(/\b(Bearer|Basic) +[\w.~+/=-]{6,}/gi, "$1 〈口令〉");
  out = out.replace(/\b(sk-|gh[pousr]_|github_pat_|AIza|ya29\.|xox[a-z]-|eyJ)[\w.~+/=-]{8,}/g, "〈口令〉");
  out = out.replace(/((?:api[_-]?key|access[_-]?key|token|secret|password|passwd|authorization|cookie|credential)s?["']?\s*[=:]\s*["']?)(?!〈)[^\s"',;&)}]{6,}/gi, "$1〈口令〉");
  out = out.replace(/(:\/\/[^\s/:@]+:)[^\s/@]+@/g, "$1〈口令〉@");
  // Anything else as long as a key and as random (a run of 40, with digits): a commit's id goes too.
  out = out.replace(/(?<![\w+=])(?=[\w+=]*\d)[A-Za-z0-9_+=]{40,}/g, "〈长串〉");
  const names: Array<[string, string]> = [...secrets.users.map((u): [string, string] => [u, "〈用户〉"]), ...(secrets.account ? [[secrets.account, "〈账号〉"] as [string, string]] : [])];
  for (const [name, mask] of names.sort((a, b) => b[0].length - a[0].length)) {
    // In a profile's path whatever its length; elsewhere only a name long enough not to be part of everything.
    if (mask === "〈用户〉") out = out.replace(new RegExp(`(Users(?:[\\\\/]+|-))${literal(name)}(?![\\p{L}\\p{N}])`, "giu"), `$1${mask}`);
    if (name.length >= (/^[\x20-\x7e]+$/.test(name) ? 3 : 2)) out = out.replace(new RegExp(/^[\x20-\x7e]+$/.test(name) ? `(?<![A-Za-z0-9])${literal(name)}(?![A-Za-z0-9])` : literal(name), "giu"), mask);
  }
  // Another profile's path (an administrator's, a short 8.3 name).
  return out.replace(/([\\/]Users[\\/]+)(?!〈)(?:[^\\/:*?"<>|\r\n]{1,64}(?=[\\/])|[^\\/:*?"<>|\s]+)/gi, "$1〈用户〉");
}

/** host.log besides: titles and names stand in 「」, a 工作台 service's command may carry anything. */
export const withoutContent = (log: string) => log.replace(/「[^」\r\n]*」?/g, "「〈略〉」").replace(/(desk: service .*? approved: ).*/g, "$1〈略〉");

const shortLines = (text: string) => text.replace(/[^\r\n]+/g, (l) => (l.length > LINE_MAX ? `${l.slice(0, LINE_MAX)}〈后面 ${l.length - LINE_MAX} 字略〉` : l));

const size = (bytes: number) => (bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : bytes >= 1024 ** 2 ? `${(bytes / 1024 ** 2).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`);
const local = (ms: number) => new Date(ms).toLocaleString("sv-SE");
const known = (v: string | number | null) => (v === null ? "不知道" : String(v));

const KIND: Record<StudioHostView["kind"], string> = {
  "no-dir": "平台里没设 Studio 数据目录",
  none: "没启动",
  starting: "正在启动",
  ok: "正常",
  waiting: "没有回应（还不到半分钟）",
  silent: "没反应",
  foreign: "没启动（锁里的进程号是别的程序）",
  unsure: "没有回应，核对不了锁里的进程号是不是后台",
};

/** The fields of a small JSON file that say what started and ended; nothing else of it. */
function fields(file: string, keys: string[]): string {
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    return keys.flatMap((k) => (typeof v[k] === "string" || typeof v[k] === "number" ? [`${k}=${String(v[k])}`] : [])).join("  ") || "（空）";
  } catch {
    return "没有，或读不了";
  }
}

async function diskLines(dataDir: string): Promise<string[]> {
  const letter = /^([A-Za-z]):/.exec(dataDir)?.[1];
  const drive = await rootDrive(dataDir).catch(() => "unknown" as const);
  const kind = { local: "本机", network: "网络盘", removable: "可移动", unknown: "不知道" }[drive];
  const media = letter && drive === "local" && process.platform === "win32" ? (await ask(`try { Get-Partition -DriveLetter ${letter} -ErrorAction Stop | Get-Disk | Get-PhysicalDisk | Select-Object -First 1 | ForEach-Object { "$($_.MediaType) $($_.BusType)" } } catch {}`, 10_000))?.trim() : "";
  let free = "不知道";
  try {
    const s = statfsSync(dataDir);
    free = `${size(s.bavail * s.bsize)}（共 ${size(s.blocks * s.bsize)}）`;
  } catch {
    // gone, or not a drive of its own
  }
  return [`数据目录所在的盘：${kind}，类型 ${media || "不知道"}，剩余 ${free}`];
}

export async function buildLogPack(input: LogPackInput): Promise<PackedFile[]> {
  const { env, dataDir, host } = input;
  const tokens = ["host-token", "mcp-token"].flatMap((f) => {
    try {
      return dataDir ? [readFileSync(join(dataDir, f), "utf8").trim()] : [];
    } catch {
      return [];
    }
  });
  const users = new Set([basename(homedir()), ...(env.USERNAME ? [env.USERNAME] : [])]);
  try {
    users.add(userInfo().username);
  } catch {
    // Windows does not say: the two above
  }
  const secrets: Secrets = { users: [...users].filter(Boolean), account: input.accountName, tokens };
  const files: PackedFile[] = [];
  const add = (name: string, what: string, text: string, note: string | null = null) => {
    const clean = shortLines(redact(text, secrets));
    files.push({ name, what, note, size: Buffer.byteLength(clean), text: clean });
  };
  const log = (file: string, name: string, what: string, max: number, clean: (s: string) => string = (s) => s) => {
    const t = tail(file, max);
    if (t) add(name, what, clean(t.text), t.cut ? `原文件 ${size(t.size)}，只取最近 ${size(max)}` : null);
    return t !== null;
  };

  const missing: string[] = [];
  const dumps = [...(dataDir ? [["Studio", join(dataDir, "electron", "Crashpad")]] : []), ...(input.crashDumps ? [["平台", input.crashDumps]] : [])].flatMap(([who, dir]) => listCrashDumps(dir!).map((d) => `${who}  ${basename(d.path)}  ${local(d.mtimeMs)}  ${size(d.size)}`));
  if (dataDir) {
    if (!log(join(dataDir, "host.log"), "host.log", "Studio 后台的日志", HOST_LOG_MAX, withoutContent)) missing.push("host.log");
    if (!log(join(dataDir, "logs", "resize-trace.log"), "resize-trace.log", "Studio 窗口的日志", TRACE_MAX, withoutContent)) missing.push("logs\\resize-trace.log");
  }
  if (!log(amoFile("platform.log", env), "platform.log", "平台的日志", 256 * 1024)) missing.push("platform.log");

  const starts = dataDir ? (tail(join(dataDir, "host.log"), RECORDS_SCAN)?.text ?? "").split(/\r?\n/).filter((l) => /AMO Studio Host |Host start: |Host pid \d+ ended|Asked to stop|host\.lock names|data (backed up|upgraded)|Host has been held/.test(l)) : [];
  add(
    "records.txt",
    "启动和退出记录",
    [
      ...(dataDir
        ? [
            `host.lock        ${lockLine(join(dataDir, "host.lock"))}`,
            `host.json        ${fields(join(dataDir, "host.json"), ["pid", "port", "startedAt"])}`,
            `host-owner.json  ${fields(join(dataDir, "host-owner.json"), ["pid", "exe", "version", "at"])}`,
            `host-exit.json   ${fields(join(dataDir, "host-exit.json"), ["pid", "reason", "at"])}`,
            `shell.json       ${fields(join(dataDir, "shell.json"), ["pid", "exe", "version", "startedAt"])}`,
          ]
        : ["平台里没设 Studio 数据目录"]),
      "",
      `host.log 里启动、退出、卡住的行（最近 ${RECORDS_LINES} 行以内）：`,
      ...starts.slice(-RECORDS_LINES),
      "",
      "崩溃转储（只列名字，文件没有放进来）：",
      ...(dumps.length ? dumps : ["没有"]),
      "",
    ].join("\n"),
  );

  const bytes = (f: string) => {
    const s = dataDir ? statSync(join(dataDir, f), { throwIfNoEntry: false }) : undefined;
    return s ? `${size(s.size)}（${local(s.mtimeMs)} 改过）` : "没有";
  };
  add(
    "system.txt",
    "版本、系统、磁盘、后台状态",
    [
      `打包时间：${local(Date.now())}`,
      "",
      ...input.versions,
      "",
      `Windows：${windowsVersion()} ${release()}`,
      `处理器：${cpus()[0]?.model.trim() ?? "不知道"}，${cpus().length} 线程；内存 ${size(totalmem())}`,
      "",
      `Studio 数据目录：${dataDir ?? "平台里没设"}`,
      ...(dataDir ? [...(await diskLines(dataDir)), `studio.db：${bytes("studio.db")}`, `studio.db-wal：${bytes("studio.db-wal")}`] : []),
      "",
      `后台：${KIND[host.kind]}`,
      `进程号 ${known(host.pid)}${host.name ? `（${host.name}）` : ""}，版本 ${known(host.version)}，${host.since ? `${local(host.since)} 起` : "开始时间不知道"}，进行中的会话 ${known(host.sessions)}`,
      ...(host.step ? [`启动到：${host.step}`] : []),
      ...(host.silentSince ? [`平台从 ${local(host.silentSince)} 起问不到它`] : []),
      ...(missing.length ? ["", `没有找到：${missing.join("、")}`] : []),
      "",
    ].join("\n"),
  );
  return files;
}

function lockLine(file: string): string {
  try {
    return `${readFileSync(file, "utf8").trim().slice(0, 40) || "（空）"}  ${local(statSync(file).mtimeMs)} 写的`;
  } catch {
    return "没有";
  }
}

/** A plain zip (deflate, names in ASCII): Windows opens it, and nothing has to be run to make it. */
export function zip(files: ReadonlyArray<{ name: string; text: string }>, now = new Date()): Buffer {
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const parts: Buffer[] = [];
  const entries: Buffer[] = [];
  let at = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, "ascii");
    const data = Buffer.from(f.text, "utf8");
    const packed = deflateRawSync(data);
    // Shared by both headers: version 2.0, no flags, deflate, time, date, crc, sizes, the name's length, no extra.
    const common = Buffer.alloc(26);
    [20, 0, 8, time, date].forEach((v, i) => common.writeUInt16LE(v, i * 2));
    [crc32(data), packed.length, data.length].forEach((v, i) => common.writeUInt32LE(v, 10 + i * 4));
    common.writeUInt16LE(name.length, 22);
    parts.push(Buffer.from("PK\x03\x04", "latin1"), common, name, packed);
    const rest = Buffer.alloc(14);
    rest.writeUInt32LE(at, 10);
    entries.push(Buffer.from("PK\x01\x02\x14\x00", "latin1"), common, rest, name);
    at += 30 + name.length + packed.length;
  }
  const directory = Buffer.concat(entries);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", "latin1");
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, directory, end]);
}
