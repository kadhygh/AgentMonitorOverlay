import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstatSync, realpathSync, statSync } from "node:fs";
import { open } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { codexOnPath } from "@amo-studio/locate";
import { experimentalEnabled, type Id } from "@amo-studio/protocol";
import { z } from "zod";
import type { ApprovalAsk, ApprovalRules } from "../../core/approval-rules.js";
import type { ToolsSubject } from "../../mcp/groups.js";
import { npmNativeCommand } from "../../runtime/codex/command.js";
import { Feature } from "../../core/feature.js";
import { isRemoteCopy } from "../../core/shared.js";
import { sensitive } from "../permissions/match.js";
import { pathKey, realKey, remotePath, within } from "../permissions/project.js";

const pathInput = z.string().min(1).max(1024);
const operation = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("search"), path: pathInput, query: z.string().min(1).max(256) }).strict(),
  z.object({ kind: z.literal("files"), path: pathInput }).strict(),
  z.object({ kind: z.literal("read"), path: pathInput, startLine: z.number().int().min(1).optional(), endLine: z.number().int().min(1).optional() }).strict()
    .refine(({ startLine, endLine }) => startLine === undefined ? endLine === undefined : endLine !== undefined && startLine <= endLine),
]);
export const readOnlyBatchInput = z.object({ commands: z.array(operation).min(1).max(4) }).strict();
export type ReadOnlyBatchCommand = z.infer<typeof operation>;

const MAX_TOTAL_OUTPUT = 64 * 1024;
const MAX_ITEM_OUTPUT = 16 * 1024;
const MAX_READ_BYTES = 4 * 1024 * 1024;
const MAX_COMMAND_TIME = 10_000;
const MAX_COMMAND_LENGTH = 8_000;
const READ_ONLY_PERMISSIONS = new Set(["read-only", "plan"]);

type RunResult = { output: string; truncated: boolean; exitCode: number | null; error?: string; continuation?: string };
type Row = { kind: ReadOnlyBatchCommand["kind"]; path: string } & RunResult;
export type ReadOnlyBatchResult =
  | { status: "native"; reason: string }
  | { status: "completed"; results: Row[] }
  | { status: "interrupted"; reason: string; results: Row[] };

// Use the rg shipped next to Codex, never a program resolved relative to the agent's project.
function bundledRg(root: string): string | null {
  try {
    const cli = codexOnPath();
    const base = realKey(root);
    if (!cli || !isAbsolute(cli) || remotePath(cli) || !base || within(pathKey(cli), base)) return null;
    const exe = cli.endsWith(".cmd") ? npmNativeCommand(join(dirname(cli), "node_modules"))?.command : cli;
    if (!exe) return null;
    const rg = realpathSync.native(join(dirname(exe), "..", "codex-path", "rg.exe"));
    return !remotePath(rg) && !within(pathKey(rg), base) && statSync(rg).isFile() ? rg : null;
  } catch {
    return null;
  }
}

function canonicalPath(root: string, { path: raw, kind }: ReadOnlyBatchCommand): string | null {
  const parts = raw === "." ? [] : raw.split("/");
  if (!isAbsolute(root) || sensitive(root) || sensitive(raw) || /[':\\*?\u0000-\u001f]/.test(raw) || parts.some((part) => !part || part.startsWith(".") || /[. ]$/.test(part))) return null;
  try {
    const base = realKey(root);
    if (!base || sensitive(base)) return null;
    let target = realpathSync.native(root);
    for (const part of parts) {
      target = resolve(target, part);
      if (lstatSync(target).isSymbolicLink()) return null;
    }
    target = realpathSync.native(target);
    if (!within(pathKey(target), base) || sensitive(target) || target.split(/[\\/]/).some((part) => part.startsWith("."))) return null;
    const info = statSync(target);
    if (kind === "files" ? !info.isDirectory() : !info.isFile() || info.nlink !== 1) return null;
    return target;
  } catch {
    return null;
  }
}

function quote(value: string): string {
  if (value.includes("'")) throw new Error("unsupported quote");
  return `'${value}'`;
}

export function commandFor(command: ReadOnlyBatchCommand, path: string): { args: string[]; text: string } {
  if (command.kind === "read") return { args: [], text: path };
  const rulePath = path.replace(/\\/g, "/");
  if (command.kind === "files") {
    const args = ["--no-config", "--files", "--", path];
    return { args, text: `rg --no-config --files -- ${quote(rulePath)}` };
  }
  if (/[\u0000-\u001f]/.test(command.query)) throw new Error("unsupported query");
  const args = ["--no-config", "--fixed-strings", "--line-number", "--max-count", "100", "-e", command.query, "--", path];
  return { args, text: `rg --no-config --fixed-strings --line-number --max-count 100 -e ${quote(command.query)} -- ${quote(rulePath)}` };
}

export async function runReadOnlyBatch(input: {
  sessionId: Id;
  root: string;
  commands: ReadOnlyBatchCommand[];
  executable: string | null;
  preview: ApprovalRules;
  signal?: AbortSignal;
  runOne?: typeof executeOne;
}): Promise<ReadOnlyBatchResult> {
  const { commands, root, sessionId, preview, signal } = input;
  const results: Row[] = [];
  const interrupted = (reason: string): ReadOnlyBatchResult => ({ status: "interrupted", reason: `${reason}；不要重跑已完成的项。`, results });
  if (signal?.aborted) return interrupted("请求已取消");
  if (!input.executable && commands.some((command) => command.kind !== "read")) return { status: "native", reason: "本地只读搜索程序不可用。请用 Codex 原生工具执行。" };
  const prepare = (command: ReadOnlyBatchCommand) => {
    const path = canonicalPath(root, command);
    if (!path) return null;
    try {
      const built = commandFor(command, path);
      if (built.text.length > MAX_COMMAND_LENGTH) return null;
      const ask: ApprovalAsk = { sessionId, approvalId: `readonly-batch:${randomUUID()}`, kind: command.kind === "read" ? "read" : "command", text: built.text, shell: null, cwd: root };
      if (!preview(ask)?.length) return null;
      return { command, path, args: built.args };
    } catch {
      return null;
    }
  };
  const plan = commands.map(prepare);
  if (plan.some((item) => item === null)) return { status: "native", reason: "路径不支持或审批规则未放行，整批未执行。请改用 Codex 原生工具。" };
  const exe = input.executable;
  const runOne = input.runOne ?? executeOne;
  const maxBytes = Math.min(MAX_ITEM_OUTPUT, Math.floor(MAX_TOTAL_OUTPUT / commands.length));
  for (const item of plan) {
    if (signal?.aborted) return interrupted("请求已取消");
    // A preceding await may have changed the session, rules, or a link in the path.
    if (!item || (results.length && prepare(item.command)?.path !== item.path)) return interrupted("命令不再符合条件");
    const { kind, path } = item.command;
    const result = item.command.kind === "read"
      ? await readFileOutput(item.path, item.command, maxBytes, signal)
      : await runOne(exe!, item.args, root, signal, maxBytes);
    if (result.truncated && !result.continuation) result.continuation = `输出在 ${Buffer.byteLength(result.output)} 字节处截断，请用 Codex 原生工具缩小搜索或目录范围后继续。`;
    results.push({ kind, path, ...result });
    if (signal?.aborted || result.error || (!result.truncated && result.exitCode !== 0 && result.exitCode !== 1)) return interrupted(result.error ?? "命令中断");
  }
  return { status: "completed", results };
}

async function readFileOutput(path: string, command: Extract<ReadOnlyBatchCommand, { kind: "read" }>, maxBytes: number, signal?: AbortSignal): Promise<RunResult> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    if (signal?.aborted || realpathSync.native(path) !== path) return { output: "", truncated: false, exitCode: null, error: "请求已取消或文件路径已变化" };
    const before = statSync(path, { bigint: true });
    handle = await open(path, "r");
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile() || opened.nlink !== 1n || opened.dev !== before.dev || opened.ino !== before.ino) return { output: "", truncated: false, exitCode: null, error: "文件路径已变化" };
    // Count LF bytes before decoding, retaining only the requested bytes and one byte of lookahead.
    const start = command.startLine ?? 1;
    const selected = Buffer.alloc(maxBytes + 1);
    const chunk = Buffer.alloc(16 * 1024);
    let offset = 0, line = 1, size = 0, firstByte = 0;
    let finished = false;
    while (!finished && offset < MAX_READ_BYTES && size <= maxBytes) {
      if (signal?.aborted) return { output: "", truncated: false, exitCode: null, error: "请求已取消" };
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, offset);
      if (!bytesRead) { finished = true; break; }
      for (let i = 0; i < bytesRead; i++, offset++) {
        const byte = chunk[i]!;
        if (line >= start) {
          if (byte === 10 && line === command.endLine) {
            if (size && selected[size - 1] === 13) size--;
            finished = true;
            break;
          }
          if (!size) firstByte = offset;
          selected[size++] = byte;
          if (size > maxBytes) break;
        }
        if (byte === 10) line++;
      }
    }
    const scanLimit = !finished && offset >= MAX_READ_BYTES && opened.size > BigInt(offset);
    const truncated = size > maxBytes || scanLimit;
    const output = new TextDecoder("utf8", { fatal: true, ignoreBOM: true }).decode(selected.subarray(0, Math.min(size, maxBytes)), { stream: truncated });
    if (!truncated) return { output, truncated, exitCode: 0 };
    const nextLine = start + output.split("\n").length - 1;
    const position = size ? `文件字节偏移 ${firstByte + Buffer.byteLength(output)}` : `扫描到 ${offset} 字节，尚未到起始行`;
    return { output, truncated, exitCode: 0, continuation: `${position}；请用 Codex 原生读取工具从第 ${nextLine} 行继续，若行未读完则重读该行。` };
  } catch {
    return { output: "", truncated: false, exitCode: null, error: "读取文件失败" };
  } finally {
    await handle?.close();
  }
}

function executeOne(executable: string, args: string[], cwd: string, signal: AbortSignal | undefined, maxBytes: number): Promise<RunResult> {
  return new Promise((resolveResult) => {
    if (signal?.aborted) return resolveResult({ output: "", truncated: false, exitCode: null, error: "请求已取消" });
    const child = spawn(executable, args, {
      cwd,
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
      env: { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, PATH: dirname(executable) },
    });
    const chunks: Buffer[] = [];
    let bytes = 0;
    let truncated = false;
    let timedOut = false;
    let settled = false;
    const finish = (value: RunResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      resolveResult(value);
    };
    const abort = () => child.kill();
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, MAX_COMMAND_TIME);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    child.stdout?.on("data", (chunk: Buffer) => {
      const remaining = maxBytes - bytes;
      if (chunk.length > remaining) {
        if (remaining > 0) chunks.push(chunk.subarray(0, remaining));
        bytes = maxBytes;
        truncated = true;
        child.kill();
      } else {
        chunks.push(chunk);
        bytes += chunk.length;
      }
    });
    child.once("error", () => finish({ output: "", truncated, exitCode: null, error: "搜索进程出错" }));
    child.once("close", (code) => {
      const error = timedOut ? "单条命令超过 10 秒" : signal?.aborted ? "请求已取消" : undefined;
      try {
        const output = error ? "" : new TextDecoder("utf8", { fatal: true }).decode(Buffer.concat(chunks), { stream: truncated });
        finish({ output, truncated, exitCode: code, ...(error ? { error } : {}) });
      } catch {
        finish({ output: "", truncated, exitCode: code, error: "输出不是 UTF-8" });
      }
    });
  });
}

export class ReadonlyBatchFeature extends Feature<"config" | "permissions"> {
  eligible(s: ToolsSubject): boolean {
    return process.platform === "win32" && s.runtime === "codex" && s.kind === "main" && !READ_ONLY_PERMISSIONS.has(s.permission ?? "") && experimentalEnabled(this.f.config.experimentalFeatures(), "readonly-batch");
  }

  offered(sessionId: Id): boolean {
    const session = this.store.getSession(sessionId);
    return !!session && !session.archivedAt && !isRemoteCopy(session) && this.eligible({ ...session, permission: session.options.permission });
  }

  async run(sessionId: Id, raw: unknown, signal?: AbortSignal): Promise<ReadOnlyBatchResult> {
    const parsed = readOnlyBatchInput.safeParse(raw);
    if (!parsed.success) return { status: "native", reason: "输入不是支持的只读操作。请用 Codex 原生工具执行。" };
    const session = this.store.getSession(sessionId);
    const workspace = session?.workspaceId ? this.store.getWorkspace(session.workspaceId) : undefined;
    if (!this.offered(sessionId) || !workspace || signal?.aborted) return { status: "native", reason: "功能已关闭、会话已变化或请求已取消。请用 Codex 原生工具执行。" };
    const executable = parsed.data.commands.some((c) => c.kind !== "read") ? bundledRg(workspace.path) : null;
    return runReadOnlyBatch({
      sessionId,
      root: workspace.path,
      commands: parsed.data.commands,
      executable,
      signal,
      preview: (ask) => this.offered(sessionId) && this.store.getSession(sessionId)?.workspaceId === workspace.id && this.store.getWorkspace(workspace.id)?.path === workspace.path ? this.f.permissions.preview(ask) : null,
    });
  }
}
