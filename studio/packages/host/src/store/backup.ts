import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, renameSync, rmSync, statfsSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { MIGRATIONS } from "./migrations.js";

// 升级数据前先备份 (R3-25, 2026-12-07, plans/squad-view.md): an older Studio refuses data a newer one migrated
// (StoreTooNewError), so before any migration the whole database is copied to <data dir>/backups/ — the way back for
// someone whose new version goes wrong. SQLite's own backup: page by page, with what is still only in the WAL, off the
// event loop. No copy, no migration: the data stays as the older Studio left it and the 启动窗口 says why.

/** How many backups stay, and for how long: each is as big as the database (816 MB on the biggest one seen). */
export const BACKUPS_KEPT = 2;
export const BACKUP_DAYS = 30;
/** Left free besides the copy: the migration writes to the WAL too. */
const SPARE_BYTES = 200 * 1024 * 1024;
const BACKUP_NAME = /^studio-before-.+-db\d+-\d{8}-\d{6}\.db$/;
const HOWTO = "怎么退回旧版.txt";

/** The data could not be upgraded. Its message is for the person as it is (启动窗口, bin.ts). */
export class StoreUpgradeError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "StoreUpgradeError";
  }
}

export interface UpgradeBackup {
  file: string;
  bytes: number;
  ms: number;
  /** The database's version before, and the one this Studio brings it to. */
  from: number;
  to: number;
}

export const backupsDir = (dbPath: string): string => join(dirname(dbPath), "backups");

/** The migrations this database still needs, or null (no database yet, up to date, or newer than this Studio: the Store says that). */
export function pendingUpgrade(dbPath: string): { from: number; to: number } | null {
  if (!existsSync(dbPath)) return null;
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("PRAGMA busy_timeout = 2000;");
    const from = versionOf(db);
    return from > 0 && from < MIGRATIONS.length ? { from, to: MIGRATIONS.length } : null;
  } finally {
    db.close();
  }
}

function versionOf(db: DatabaseSync): number {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get()) return 0;
  return Number((db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as { v: number | null }).v ?? 0);
}

/** What the copy is compared by: the version and the rows of the tables everything else hangs on. */
function countsOf(db: DatabaseSync): string {
  const n = (table: string) => Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);
  return JSON.stringify({ version: versionOf(db), workspaces: n("workspaces"), tasks: n("tasks"), sessions: n("sessions"), items: n("items"), kv: n("kv") });
}

/**
 * Copies the database before it is migrated, and checks the copy. Throws StoreUpgradeError when that cannot be done
 * (nothing half-written is left). `version`: the Studio that upgrades it, for the name.
 */
export async function backupBeforeUpgrade(dbPath: string, options: { version: string; now?: () => Date; freeBytes?: (dir: string) => number }): Promise<UpgradeBackup> {
  const began = performance.now();
  const dir = backupsDir(dbPath);
  const now = (options.now ?? (() => new Date()))();
  let part: string | null = null;
  let db: DatabaseSync | null = null;
  try {
    mkdirSync(dir, { recursive: true });
    // A copy a killed Host left half-way.
    for (const name of readdirSync(dir)) if (name.endsWith(".db.part") || name.includes(".db.part-")) rmSync(join(dir, name), { force: true });
    const need = sizeOf(dbPath) + sizeOf(`${dbPath}-wal`) + SPARE_BYTES;
    const free = (options.freeBytes ?? freeOn)(dir);
    if (free < need) throw new StoreUpgradeError(`磁盘空间不够：备份要 ${size(need)}，这个盘还剩 ${size(free)}`);
    db = new DatabaseSync(dbPath);
    db.exec("PRAGMA busy_timeout = 2000;");
    const from = versionOf(db);
    const file = join(dir, `studio-before-${options.version.replace(/[^\w.-]+/g, "-")}-db${from}-${stamp(now)}.db`);
    part = `${file}.part`;
    await backup(db, part, { rate: 2000 });
    const copy = new DatabaseSync(part);
    try {
      // One plain file: in WAL mode opening it to look would leave a -wal and a -shm beside it. The Store turns WAL on again.
      copy.exec("PRAGMA journal_mode = DELETE;");
      if (countsOf(copy) !== countsOf(db)) throw new StoreUpgradeError("备份和原来的数据对不上");
    } finally {
      copy.close();
    }
    const fd = openSync(part, "r+");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(part, file);
    part = null;
    // Tried again (the migration failed last time): this copy takes the place of the one from that try.
    const same = basename(file).slice(0, -18);
    for (const other of listBackups(dbPath)) if (other !== file && basename(other).slice(0, -18) === same) rmSync(other, { force: true });
    writeHowto(dbPath);
    return { file, bytes: sizeOf(file), ms: Math.round(performance.now() - began), from, to: MIGRATIONS.length };
  } catch (err) {
    throw new StoreUpgradeError(
      `这个版本的 AMO Studio 要先升级数据，升级前会自动备份一份，但备份没做成，所以没有升级，数据还是原来的样子。\n原因：${reasonOf(err)}。\n备份放在：${dir}\n解决后点「重试」；也可以先装回旧版继续用。`,
      { cause: err },
    );
  } finally {
    db?.close();
    if (part) for (const f of [part, `${part}-journal`, `${part}-wal`, `${part}-shm`]) rmSync(f, { force: true });
  }
}

/** A migration that failed after its backup: what the person can do. Each migration is one transaction, so nothing is half-done. */
export function migrationFailed(err: unknown, made: UpgradeBackup): StoreUpgradeError {
  return new StoreUpgradeError(`升级数据时出错，Studio 没有启动。\n原因：${reasonOf(err)}。\n升级前的数据备份在：${made.file}\n可以点「重试」；不行就按同一个文件夹里的「${HOWTO}」退回旧版。`, { cause: err });
}

/** The backups here, the newest first. */
export function listBackups(dbPath: string): string[] {
  const dir = backupsDir(dbPath);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((n) => BACKUP_NAME.test(n))
    .sort((a, b) => b.slice(-18).localeCompare(a.slice(-18)))
    .map((n) => join(dir, n));
}

/** After the data opened: the newest BACKUPS_KEPT stay, for BACKUP_DAYS. Only files named as ours; a failure is left for the next start. */
export function pruneBackups(dbPath: string, now: Date = new Date()): string[] {
  const gone: string[] = [];
  try {
    listBackups(dbPath).forEach((file, i) => {
      const m = /-(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)\.db$/.exec(file)!;
      const made = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
      if (i < BACKUPS_KEPT && now.getTime() - made.getTime() < BACKUP_DAYS * 86_400_000) return;
      rmSync(file, { force: true });
      gone.push(file);
    });
  } catch (err) {
    console.error("old backups could not be removed:", err);
  }
  return gone;
}

/** Beside the backups, where someone whose Studio does not start finds it. */
function writeHowto(dbPath: string): void {
  const dir = dirname(dbPath);
  const db = basename(dbPath);
  const text = [
    "怎么退回旧版 AMO Studio",
    "",
    "新版 Studio 升级过数据以后，旧版打不开它。这个文件夹里是升级前自动备份的数据，",
    "文件名的意思：studio-before-<升级到的版本>-db<升级前的数据库版本>-<日期>-<时间>.db",
    "",
    "注意：升级之后新聊的内容、新建的任务不在备份里，退回旧版后看不到。",
    "",
    "1. 托盘里右键 AMO Studio 图标，点「完全退出」（只关窗口不行，后台还开着）。Studio 起不来时，启动窗口点「退出」。",
    `2. 打开数据文件夹：${dir}`,
    `   把 ${db}、${db}-wal、${db}-shm 移到别的文件夹（后两个可能没有）。先别删，里面是升级之后的内容。`,
    `3. 把这里要用的那份备份复制到数据文件夹，改名成 ${db}。`,
    "4. 打开 AMO 平台，在 AMO Studio 那一栏点「⋯」→「回到 <旧版本>」。之后先别点更新，不然数据会再升级一次。",
    "   升级之后又更新过 Studio 的，「回到」的那一版也会升级数据：在平台设置里换到「稳定通道」，再点「⋯」→「换成 <版本>」。",
    "5. 打开 Studio。",
    "",
    `备份最多留 ${BACKUPS_KEPT} 份，${BACKUP_DAYS} 天后 Studio 启动时自动删掉。要长期留着就复制到别处。`,
    "",
  ].join("\r\n");
  try {
    // With a BOM: Notepad and older editors read it as UTF-8.
    writeFileSync(join(backupsDir(dbPath), HOWTO), `\ufeff${text}`, "utf8");
  } catch {
    // The backup is what counts.
  }
}

const sizeOf = (file: string): number => (existsSync(file) ? statSync(file).size : 0);
const freeOn = (dir: string): number => {
  const s = statfsSync(dir);
  return s.bavail * s.bsize;
};
const size = (bytes: number): string => (bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`);
const two = (n: number): string => String(n).padStart(2, "0");
const stamp = (d: Date): string => `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;

function reasonOf(err: unknown): string {
  if (err instanceof StoreUpgradeError) return err.message;
  const e = err as { code?: string; errcode?: number; message?: string };
  // SQLITE_FULL
  if (e.code === "ENOSPC" || e.errcode === 13) return "磁盘满了";
  if (e.code === "EACCES" || e.code === "EPERM") return `没有权限写这个文件夹（${e.message ?? e.code}）`;
  if (e.code === "EEXIST") return "那个位置有一个同名的文件，不是文件夹";
  return e.message ?? String(err);
}
