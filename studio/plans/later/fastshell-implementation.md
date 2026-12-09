> 别人那份 AMO 里的实现，用户 2026-12-09 拿来，原样放在这里；仓库里没有对应的代码（文中指向 `packages/host/src/features/fastshell/`、`fastshell-eval.md`、`spikes/fastshell-eval/` 的链接在这个仓库里都不存在）。评估和以后怎么推进见 [fastshell.md](fastshell.md)。

# 快速命令实现交接

状态为交接参考。目标是在 Windows 本地 AI 工具宿主里增加 `shell_run` 和 `shell_batch`，保留 Git Bash 的命令语义，让独立命令能并行，也让连续短命令复用已经启动的 Bash。本文包含可提取编译的 AMO 核心源码、宿主接入契约和验收方法。

## 做成什么样

Host 按会话管理快速命令池。一次 MCP 调用可以提交一条命令，也可以提交一批在同一目录下互不依赖的命令。每个会话最多同时跑四条，批量结果按输入顺序返回。脚本由实际 Git Bash 解释。设置开关默认关闭，并沿用宿主的会话权限与取消机制。

这项设计沿用 AMO 的 Git Bash 执行核心，原版 fastsh 作为独立对照。固定任务实测中，三组用相同 Codex 模型、同一份源码和相同的 126 条命令。Codex 原生用时 **8 分 24 秒**，AMO 和原版 fastsh 都用时 **4 分 43 秒**。工具卡累计耗时分别为 **18.37、4.17、2.55 秒**。每组真模型只跑过一次，原版 fastsh 组最后一段的模型输出有一处 JSON 语法错误。工具卡累计包含并行重叠，整项耗时以实际任务结束时间为准。完整数据见 [固定任务三组实测](fastshell-eval.md#固定任务的三组真-codex-横向对比)。

## 接口和默认值

```ts
export interface RunInput {
  cmd: string;
  cwd?: string;
  timeout_ms?: number;
  max_output_bytes?: number;
}

export interface BatchInput {
  cmds: string[];
  cwd?: string;
}

export interface ShellResult {
  exitCode: number | null;
  timedOut: boolean;
  error?: string;
  output: string;
  truncated: boolean;
  outputFile?: string;
}

export interface FastShellApi {
  run(sessionId: string, input: RunInput, signal?: AbortSignal): Promise<ShellResult>;
  batch(sessionId: string, input: BatchInput, signal?: AbortSignal): Promise<{ results: ShellResult[] }>;
}
```

| 项目 | 行为 |
| --- | --- |
| CWD | 省略时使用当前工作区。相对路径以工作区为基准。目录必须存在 |
| 脚本 | 非交互 Bash，拒绝空白脚本和 NUL。单条脚本长度最多 16,384 个 JavaScript 字符串代码单元 |
| 单条时限 | 默认 30 秒，Host 参数上限 600 秒，DSH 上限 45 秒。单次还受客户端时限影响 |
| 批次 | 1 至 16 条，每会话最多四条同时运行。每条运行上限 30 秒，整个批次上限 45 秒且包含预检和排队 |
| 内联输出 | 标准输出和标准错误合并为 UTF-8。批次合计默认 8,800 字节，单条可调到 128 KiB |
| 截断 | 返回 `truncated: true` 和宿主管理的 `outputFile`。使用宿主的文件读取与授权能力读取。最多保留最近 32 个截断文件 |
| 结果 | 命令正常退出时返回退出码，包含非零退出码。超时或取消时退出码为 `null`。超时用 `timedOut`，其他异常用 `error` |

测试过一条 580 秒的命令可经延长等待时限的 HTTP 客户端跑完。同一个项目里的多次调用也能持续超过 5 分钟。本机 Codex 对单次 MCP `tools/call` 实测在 300 秒取消，所以对模型说明单条长命令受客户端时限约束。长构建走宿主已有的后台任务和状态查询，或原生命令长任务机制。

## 代码放在哪里

| 模块 | 职责 | AMO 对照实现 |
| --- | --- | --- |
| `worker.ts` | Bash 工作者，完成帧、运行计时和停止 | [worker.ts](../packages/host/src/features/fastshell/worker.ts) |
| `pool.ts` | 每会话四个槽位、取消、采集、截断和文件生命周期 | [pool.ts](../packages/host/src/features/fastshell/pool.ts) |
| `windows-jobs.ts` | 进程树挂载和清理，常驻 Windows Broker | [windows-jobs.ts](../packages/host/src/features/fastshell/windows-jobs.ts) |
| `environment.ts` | 定位实际 Git Bash，构造安全的执行环境 | [environment.ts](../packages/host/src/features/fastshell/environment.ts) |
| `permission.ts` | 会话授权、CWD、受限模式白名单和受限环境 | [permission.ts](../packages/host/src/features/fastshell/permission.ts) |
| `service.ts` | 会话池、功能开关、取消信号、预热和统计 | [service.ts](../packages/host/src/features/fastshell/service.ts) |
| `mcp.ts` | 两个工具的参数校验、可见性和调用入口 | [mcp.ts](../packages/host/src/features/fastshell/mcp.ts) |

### 1. 常驻进程和采集

1. 直接定位 Git for Windows 的实际 `usr/bin/bash.exe`，用 `--noprofile --norc` 启动。为进程配置 CWD 和宿主明确允许的环境。清除 `BASH_ENV`、`ENV`、`SHELLOPTS`、`BASHOPTS`、`CDPATH`、导出的 Bash 函数、宿主专用认证变量。绝对路径定位二进制，实际搜索逻辑可沿用上表的 `environment.ts`。
2. 工作进程初始等在 stdin。Windows 先等 Job Object 挂载成功，再下发命令。每个工作进程只服务一个正在执行的请求。
3. 每条命令生成随机结束标记和独立日志路径。用 Bash 的括号子 shell 隔离 `cd`、环境修改和 `exit`。命令 stdin 接 `/dev/null`，stdout 和 stderr 接它自己的日志文件。父 Bash 在控制管道上打印 `RS + token + exitCode + US + LF`。Host 匹配整帧的随机 token 和退出码。前台返回由完成帧决定，因此后台进程续写旧日志时，下一条命令可以正常开始。
4. 每个会话的单条和批次请求共享四个槽位。优先取 CWD 匹配的空闲 Bash，然后取空槽，同目录没有可用进程时按需替换空闲进程。分配时同步把槽标忙。队列收到取消或关池时唤醒，检查信号后再启动命令。逐项采集异常并保持输入顺序。
5. 先取文件大小，再给小输出分足预算，把剩余字节分给仍需输出的项。内联只读取受预算限制的一段，截断处保留完整 UTF-8 字符。返回的临时文件只属于对应会话的授权范围。会话结束先停进程树，再清理日志目录。

### 2. Windows 进程树和预热

- 常驻 Broker 通过 stdin 接收 `P`、`A <pid>`、`K <pid>`。`P` 在服务已启动后回应，`A` 创建带 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` 的 Job Object，将 Bash 挂入，`K` 关闭对应 Job 句柄。后台子孙进程由同一 Job 覆盖。Broker 的控制管道关闭时释放所有句柄。
- 工作进程超时、取消或意外退出时，停止对应 Job 并将槽标为不可复用。下一条请求重新建工作进程。挂载失败时返回执行异常，不下发脚本。Broker 断开或请求超过 15 秒时结束所等待的挂载或清理请求。
- 启用功能或启动时已经开启的 Host 先启动 Broker。收到符合权限的主会话 `turn.started` 时，在默认工作目录预热最多四个空闲 Bash。全 Host 同时只预备一个尚未使用的会话池。首条请求命中后转成正常会话池，整轮未使用就回收预备池。设置关闭、会话归档或停止、权限或工作区变更、命令环境修改、Host 退出时主动释放相应资源。

### 3. 宿主和 MCP 接入

将下面的入口代码和 `RunInput`、`BatchInput` 定义放在同一个宿主模块。`prepare` 和 `releasedSignal` 由宿主适配层提供，分别承担下面列出的授权和生命周期职责。附录中的 `ShellPool` 可直接作为 `pool`。接入 DSH 时在进入公共入口前拒绝超过 45 秒的参数，并合并 50 秒的宿主请求总时限。

```ts
import type { ShellPool } from "./pool.js";

type Prepared = { pool: ShellPool; cwd: string; scripts: string[] };

type FastShellDependencies = {
  prepare(sessionId: string, commands: string[], cwd: string | undefined, signal: AbortSignal): Promise<Prepared>;
  releasedSignal(sessionId: string): AbortSignal;
};

export function createFastShell(deps: FastShellDependencies) {
  async function execute(
    sessionId: string, commands: string[], cwd: string | undefined,
    timeoutMs: number, outputBytes: number, signals: AbortSignal[],
  ): Promise<ShellResult[]> {
    const signal = AbortSignal.any([deps.releasedSignal(sessionId), ...signals]);
    signal.throwIfAborted();
    const plan = await deps.prepare(sessionId, commands, cwd, signal);
    signal.throwIfAborted();
    const items = await plan.pool.runMany(plan.cwd, plan.scripts, timeoutMs, outputBytes, signal);
    return items.map(({ result }) => result);
  }

  return {
    async run(sessionId: string, input: RunInput, rpc?: AbortSignal): Promise<ShellResult> {
      const [result] = await execute(sessionId, [input.cmd], input.cwd,
        input.timeout_ms ?? 30_000, input.max_output_bytes ?? 8_800, rpc ? [rpc] : []);
      return result!;
    },
    async batch(sessionId: string, input: BatchInput, rpc?: AbortSignal) {
      const deadlines = [AbortSignal.timeout(45_000)];
      if (rpc) deadlines.push(rpc);
      return { results: await execute(sessionId, input.cmds, input.cwd, 30_000, 8_800, deadlines) };
    },
  };
}
```

`prepare` 按以下顺序实现。

1. 从宿主认证上下文取会话身份。MCP 参数中不接收 `sessionId`、`permission` 或任何 Host 内部凭据。开关关闭、未知身份、远程副本、只读或已归档会话拒绝调用。连接建立时的临时身份可用于工具列表，执行时必须重新绑定到真实会话并查实时权限。
2. 参数校验在发现无效输入时拒绝整个调用。受限模式检查工作区和 CWD 的规范真实路径，路径包含关系使用 `relative` 和路径段，覆盖父目录、其他盘符、符号链接和 Windows junction。完整模式只有在宿主明确授予完整终端权限时才允许原样 Bash。
3. 受限模式复用 `permission.ts` 的按工具、选项和路径校验。安全的只读支持从固定的 Git `status/diff/log/show` 选项、`rg`、`fd` 和少量文件读取开始。在这个路径中使用可信可执行文件的绝对路径，逐个参数按字面值引用并隔离可执行程序的用户配置。遇到组合脚本、网络、插件、项目脚本、Git 自定义过滤器或超出工作区的访问时交给宿主该会话的原生命令和审批。配置受限功能时必须接上现有权限校验和测试。
4. 异步预检完成后核对会话、工作区、权限和功能开关仍与开始时一致，再选池。批次的所有命令必须验证通过后才开始任何一条。会话池按 `sessionId` 保存，并绑定当前工作区与权限类型。`releasedSignal` 在取消会话/回合、调用身份撤销或关闭功能时取消。回收时取消正在预检的请求，再关闭已建立的池。

MCP 注册时把两项工具标成可执行命令，保持 Host 的审批逻辑。`shell_batch` 的描述应明确「同一目录、只批量放相互独立的命令、结果按输入顺序」。完成态区分权限拒绝、超时、结果非零和客户端取消。可以向模型提示改用原生工具，但已下发的命令不自动重跑，避免副作用执行两次。日志记录 `sessionId`、`callId`、批次序号、命令类别、从收到调用起的 `durationMs`、向 Bash 发命令起的 `executionMs`、退出码、超时与截断。日志省去命令正文、输出和路径。

### 4. 验收和交付

- [ ] 单条检查工作目录、包含空格及单引号的路径、中文输出、管道和多行脚本。连续调用验证 `cd`、环境变量、shell 选项和 `exit` 只影响当前命令，退出码 `7` 原样返回。
- [ ] 批次混跑快慢命令，返回顺序与输入一致，多个批次共享同一会话并发上限。取消后队列中的命令没有执行，已启动命令的子孙进程被清掉。
- [ ] 用后台任务先打印前台确认、延迟写入独立文件。首个工具调用应先回来，下一条命令输出里没有旧任务数据。关池后后台任务不再运行。输出超过上限时可读截断文件，中文字符在字节边界不损坏。
- [ ] 只读和身份未绑定的会话无法执行。验证禁止的路径、Git 配置、脚本和权限变更。批次任意一条不合格，全批不启动。功能关闭、归档、停止和 Broker 异常退出都要验证进程和临时文件回收。
- [ ] 记录首次和暖进程的时间，检查启用之前没有 Broker，关闭后原有 Broker 退出。使用同一工作区目录比较，另测改用不同 CWD 时的行为。
- [ ] 真模型比较使用同一源码快照、模型与推理强度、同一任务正文和同一套实际命令。每组用自己的工作区和会话。固定批次顺序，查调用记录是否漏跑、重复或回退，逐项验收输出。分别记录整项耗时、工具调用数、工具计时和结果正确性，再比较三种入口。可复用 [三组真模型用例](../spikes/fastshell-eval/codex-long-threeway.mjs)。

AMO 仓库中可从 `studio/` 执行 `npx vitest run packages/host/src/features/fastshell --maxWorkers=6` 验证核心和宿主集成。按仓库规则降低重任务优先级。现有用例在 [进程池测试](../packages/host/src/features/fastshell/worker.test.ts) 和 [宿主/MCP 测试](../packages/host/src/features/fastshell/fastshell.test.ts)。

## 附录　可复制的核心实现

把下面三个代码块分别保存为 `worker.ts`、`pool.ts`、`windows-jobs.ts`，同目录放置。它们是 AMO 实际使用的进程执行核心，仅依赖 Node 内置模块。建议用 Node 22 或以上、TypeScript 的 `NodeNext` 模式和 `@types/node` 编译。在 Windows 上传入可信 Git Bash 的绝对路径。提取后可先运行下方独立验证，再按第 3 节配权限、会话和 MCP。

```ts
import { ShellPool } from "./pool.js";

const bash = process.argv[2];
if (!bash) throw new Error("请传入 Git Bash 可执行文件的绝对路径");
const pool = new ShellPool(bash, process.env);
try {
  pool.prewarm(process.cwd());
  const items = await pool.runMany(process.cwd(), ["printf left", "printf right"], 5_000, 8_800);
  const outputs = items.map(({ result }) => [result.exitCode, result.output]);
  if (JSON.stringify(outputs) !== JSON.stringify([[0, "left"], [0, "right"]])) {
    throw new Error(JSON.stringify(outputs));
  }
  console.log("快速命令核心验证通过");
} finally {
  await pool.close();
}
```

代码块可保存为 `smoke.mts`。在目录中用 `package.json` 设置 `"type": "module"`。安装 TypeScript 和 `@types/node` 后与三个核心文件一起执行 `npx tsc --strict --target es2022 --module nodenext --types node --outDir dist worker.ts pool.ts windows-jobs.ts smoke.mts`，再用 `node dist/smoke.mjs <Git Bash路径>` 运行。这个独立验证执行的是代码中固定的两条 `printf`，MCP 对外接入时按上文走宿主授权。


### `worker.ts`

```ts
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { performance } from "node:perf_hooks";
import type { WindowsJobs } from "./windows-jobs.js";

export const quoteBash = (value: string): string => "'" + value.replaceAll("'", "'\\''") + "'";
const bashPath = (path: string): string => quoteBash(process.platform === "win32" ? path.replaceAll("\\", "/") : path);

export interface CommandEnd {
  exitCode: number | null;
  timedOut: boolean;
  error?: string;
}

export const cancelled = (signal?: AbortSignal): CommandEnd => signal?.reason instanceof DOMException && signal.reason.name === "TimeoutError"
  ? { exitCode: null, timedOut: true }
  : { exitCode: null, timedOut: false, error: "快速命令已停止。" };

interface ActiveCommand {
  token: string;
  end(result: CommandEnd): void;
}

export interface WorkerResult extends CommandEnd {
  executionMs?: number;
}

export class ShellWorker {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly ready: Promise<void>;
  private active?: ActiveCommand;
  private stopping?: Promise<void>;
  private exited = false;

  constructor(bash: string, readonly cwd: string, env: NodeJS.ProcessEnv, private readonly jobs?: WindowsJobs) {
    const child = spawn(bash, ["--noprofile", "--norc"], { cwd, env, detached: process.platform !== "win32", windowsHide: true });
    this.child = child;
    createInterface({ input: child.stdout }).on("line", (line) => {
      const active = this.active;
      if (!active || !line.startsWith(active.token)) return;
      const code = /^(\d{1,3})\x1f$/.exec(line.slice(active.token.length));
      if (code) active.end({ exitCode: Number(code[1]), timedOut: false });
    });
    child.stderr.resume();
    let exited: () => void;
    const exit = new Promise<void>((resolve) => { exited = resolve; });
    const lost = () => {
      this.exited = true;
      exited();
      this.active?.end({ exitCode: null, timedOut: false, error: "Git Bash 意外退出。下次调用会启动新进程。" });
      if (!this.stopping) void this.stop();
    };
    child.once("exit", lost);
    child.once("error", lost);
    child.stdin.on("error", () => {
      this.active?.end({ exitCode: null, timedOut: false, error: "无法向 Git Bash 发送命令。" });
      void this.stop();
    });
    this.exit = exit;
    this.ready = child.pid && jobs ? jobs.attach(child.pid) : Promise.resolve();
    void this.ready.catch(() => { void this.stop(); });
  }

  private readonly exit: Promise<void>;

  get alive(): boolean {
    return !this.exited && !this.stopping;
  }

  async run(cmd: string, outputFile: string, timeoutMs: number, signal?: AbortSignal): Promise<WorkerResult> {
    try {
      await this.ready;
    } catch (error) {
      return { exitCode: null, timedOut: false, error: String(error) };
    }
    if (signal?.aborted) return cancelled(signal);
    if (!this.alive) return { exitCode: null, timedOut: false, error: "Git Bash 已关闭。下次调用会启动新进程。" };
    const frame = `AMO_${randomUUID().replaceAll("-", "")}:`;
    return new Promise((resolve) => {
      const start = performance.now();
      const finish = (result: CommandEnd) => {
        this.active?.end(result);
        void this.stop();
      };
      const timeout = setTimeout(() => finish({ exitCode: null, timedOut: true }), timeoutMs);
      const abort = () => finish(cancelled(signal));
      signal?.addEventListener("abort", abort, { once: true });
      this.active = {
        token: "\x1e" + frame,
        end: (result) => {
          clearTimeout(timeout);
          signal?.removeEventListener("abort", abort);
          this.active = undefined;
          resolve({ ...result, executionMs: Math.round(performance.now() - start) });
        },
      };
      // The marker goes out on the control pipe. Every command gets its own output file and
      // subshell, so redirects, exit, cwd/env changes and late background output stay local.
      this.child.stdin.write(`( builtin cd -- ${bashPath(this.cwd)} && builtin eval -- ${quoteBash(cmd)} ) </dev/null >${bashPath(outputFile)} 2>&1; builtin printf '\\036${frame}%d\\037\\n' "$?"\n`);
    });
  }

  stop(): Promise<void> {
    if (!this.stopping) this.stopping = this.stopTree();
    return this.stopping;
  }

  private async stopTree(): Promise<void> {
    this.active?.end({ exitCode: null, timedOut: false, error: "快速命令已停止。" });
    const pid = this.child.pid;
    await this.ready.catch(() => undefined);
    if (pid && this.jobs) await this.jobs.kill(pid);
    if (pid && !this.jobs) {
      try { process.kill(-pid, "SIGKILL"); } catch { /* The whole group is already gone. */ }
    }
    if (!this.exited) this.child.kill();
    await this.exit;
  }
}
```

### `pool.ts`

```ts
import { randomUUID } from "node:crypto";
import { closeSync, mkdtempSync, openSync, readSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { StringDecoder } from "node:string_decoder";
import { ShellWorker, cancelled, type CommandEnd, type WorkerResult } from "./worker.js";
import { WindowsJobs } from "./windows-jobs.js";

export const WORKER_LIMIT = 4;
const KEPT_OUTPUTS = 32;
const poolClosed = (signal?: AbortSignal): Capture => ({ ...cancelled(signal), size: 0, finishedAt: performance.now() });
export interface ShellResult extends CommandEnd {
  output: string;
  truncated: boolean;
  outputFile?: string;
}

interface Slot {
  worker?: ShellWorker;
  busy: boolean;
}
interface Capture extends WorkerResult {
  size: number;
  file?: string;
  finishedAt: number;
}
interface TimedResult {
  result: ShellResult;
  finishedAt: number;
  executionMs?: number;
}

export class ShellPool {
  private readonly outputDir = mkdtempSync(join(tmpdir(), "amo-fastshell-"));
  private readonly slots: Slot[] = Array.from({ length: WORKER_LIMIT }, () => ({ busy: false }));
  private readonly waiting = new Set<() => void>();
  private readonly active = new Set<Promise<unknown>>();
  private readonly kept: string[] = [];
  private readonly jobs: WindowsJobs | undefined;
  private readonly ownsJobs: boolean;
  private closed?: Promise<void>;

  constructor(private readonly bash: string, private readonly env: NodeJS.ProcessEnv, jobs?: WindowsJobs) {
    this.ownsJobs = process.platform === "win32" && !jobs;
    this.jobs = jobs ?? (this.ownsJobs ? new WindowsJobs() : undefined);
  }

  prewarm(cwd: string): void {
    if (this.closed) return;
    for (const slot of this.slots) {
      if (!slot.busy && !slot.worker) slot.worker = new ShellWorker(this.bash, cwd, this.env, this.jobs);
    }
  }

  runMany(cwd: string, commands: string[], timeoutMs: number, totalBytes: number, signal?: AbortSignal): Promise<TimedResult[]> {
    const operation = this.collect(cwd, commands, timeoutMs, totalBytes, signal);
    this.active.add(operation);
    void operation.then(() => this.active.delete(operation), () => this.active.delete(operation));
    return operation;
  }

  private async collect(cwd: string, commands: string[], timeoutMs: number, totalBytes: number, signal?: AbortSignal): Promise<TimedResult[]> {
    const wake = () => this.notify();
    signal?.addEventListener("abort", wake, { once: true });
    const captures = await Promise.all(commands.map(async (cmd): Promise<Capture> => {
      try {
        return await this.execute(cwd, cmd, timeoutMs, signal);
      } catch (error) {
        return { exitCode: null, timedOut: false, size: 0, finishedAt: performance.now(), error: message(error) };
      }
    }));
    signal?.removeEventListener("abort", wake);
    const limits = shareOutput(captures, totalBytes);
    return captures.map(({ size, file, finishedAt, executionMs, ...end }, index) => {
      try {
        const limit = limits[index]!;
        const output = file && size ? readOutput(file, size, limit) : { output: "", truncated: false };
        if (file && output.truncated) {
          this.kept.push(file);
          if (this.kept.length > KEPT_OUTPUTS) removeOutput(this.kept.shift()!);
        } else if (file) {
          removeOutput(file);
        }
        return { result: { ...end, ...output }, finishedAt, executionMs };
      } catch (error) {
        return { result: { ...end, output: "", truncated: false, error: message(error) }, finishedAt, executionMs };
      }
    });
  }

  close(): Promise<void> {
    return this.closed ??= this.shutdown();
  }

  private async shutdown(): Promise<void> {
    this.notify();
    await Promise.all(this.slots.map((slot) => slot.worker?.stop()));
    await Promise.allSettled(this.active);
    if (this.ownsJobs) this.jobs?.close();
    rmSync(this.outputDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 });
  }

  private async execute(cwd: string, cmd: string, timeoutMs: number, signal?: AbortSignal): Promise<Capture> {
    let slot: Slot | undefined;
    while (!this.closed && !signal?.aborted) {
      const idle = this.slots.filter((candidate) => !candidate.busy);
      slot = idle.find((candidate) => candidate.worker?.alive && candidate.worker.cwd === cwd)
        ?? idle.find((candidate) => !candidate.worker?.alive) ?? idle[0];
      if (slot) break;
      await new Promise<void>((resolve) => this.waiting.add(resolve));
    }
    if (!slot || this.closed || signal?.aborted) return poolClosed(signal);
    slot.busy = true;
    try {
      if (!slot.worker?.alive || slot.worker.cwd !== cwd) {
        if (slot.worker) await slot.worker.stop();
        if (this.closed || signal?.aborted) return poolClosed(signal);
        slot.worker = new ShellWorker(this.bash, cwd, this.env, this.jobs);
      }
      const file = join(this.outputDir, `${randomUUID()}.log`);
      const end = await slot.worker.run(cmd, file, timeoutMs, signal);
      const finishedAt = performance.now();
      if (!slot.worker.alive) await slot.worker.stop();
      return { ...end, finishedAt, file, size: statSync(file, { throwIfNoEntry: false })?.size ?? 0 };
    } finally {
      slot.busy = false;
      this.notify();
    }
  }

  private notify(): void {
    for (const resume of this.waiting) resume();
    this.waiting.clear();
  }
}

function shareOutput(captures: Capture[], limit: number): number[] {
  const sizes = captures.map(({ size }, index) => ({ size, index })).sort((a, b) => a.size - b.size);
  const limits: number[] = [];
  for (const [position, { size, index }] of sizes.entries()) {
    const bytes = Math.min(size, Math.floor(limit / (sizes.length - position)));
    limits[index] = bytes;
    limit -= bytes;
  }
  return limits;
}

function readOutput(file: string, size: number, limit: number): Pick<ShellResult, "output" | "truncated" | "outputFile"> {
  const fd = openSync(file, "r");
  try {
    const bytes = Buffer.alloc(Math.min(size, limit));
    const n = readSync(fd, bytes, 0, bytes.length, 0);
    const truncated = size > n;
    const text = bytes.subarray(0, n);
    return truncated ? { output: new StringDecoder("utf8").write(text), truncated, outputFile: file } : { output: text.toString("utf8"), truncated };
  } finally {
    closeSync(fd);
  }
}

function message(error: unknown): string {
  const code = (error as NodeJS.ErrnoException).code ?? "unknown";
  return `快速命令执行器出错（${code}）。可以用原生命令工具重试。`;
}

function removeOutput(file: string): void {
  try { rmSync(file, { force: true }); } catch { /* A background command may still hold it. The pool will clean it up. */ }
}
```

### `windows-jobs.ts`

```ts
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";

// A single broker owns the Windows job handles. A Bash worker is attached before it reads a command.
// A job covers grandchildren even after the intermediate shell exits. Closing the broker's stdin
// (including when the Host dies) closes every job and its remaining processes.
const BROKER = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class AmoShellJobs {
    [StructLayout(LayoutKind.Sequential)]
    struct BasicLimits {
        public long PerProcess, PerJob;
        public uint Flags;
        public UIntPtr MinWorkingSet, MaxWorkingSet;
        public uint ActiveProcesses;
        public UIntPtr Affinity;
        public uint Priority, Scheduling;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ExtendedLimits {
        public BasicLimits Basic;
        public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
        public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }
    [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr attrs, IntPtr name);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job, int info, ref ExtendedLimits limits, uint length);
    [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr handle);
    public static int Attach(int pid, out IntPtr job) {
        job = CreateJobObject(IntPtr.Zero, IntPtr.Zero);
        if (job == IntPtr.Zero) return Marshal.GetLastWin32Error();
        var limits = new ExtendedLimits();
        limits.Basic.Flags = 0x2000;
        if (!SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(limits))) return Marshal.GetLastWin32Error();
        IntPtr process = OpenProcess(0x0101, false, pid);
        if (process == IntPtr.Zero) return Marshal.GetLastWin32Error();
        try { return AssignProcessToJobObject(job, process) ? 0 : Marshal.GetLastWin32Error(); }
        finally { CloseHandle(process); }
    }
}
'@
$jobs = @{}
while ($line = [Console]::ReadLine()) {
    if ($line -eq 'P') {
        [Console]::WriteLine(0)
        continue
    }
    if ($line -notmatch '^([AK]) (\d+)$') { break }
    $key = $Matches[2]
    $errorCode = 0
    if ($Matches[1] -eq 'A') {
        $job = [IntPtr]::Zero
        $errorCode = [AmoShellJobs]::Attach([int]$key, [ref]$job)
        if ($errorCode -eq 0) { $jobs[$key] = $job }
        elseif ($job -ne [IntPtr]::Zero) { [void][AmoShellJobs]::CloseHandle($job) }
    } elseif ($jobs.ContainsKey($key)) {
        [void][AmoShellJobs]::CloseHandle($jobs[$key])
        $jobs.Remove($key)
    }
    [Console]::WriteLine($errorCode)
}
foreach ($job in $jobs.Values) { [void][AmoShellJobs]::CloseHandle($job) }
`;

type Reply = (error: number | null) => void;

export class WindowsJobs {
  private child?: ChildProcessWithoutNullStreams;
  private readonly pending: Reply[] = [];

  prewarm(): void {
    if (!this.child) void this.ask("P");
  }

  async attach(pid: number): Promise<void> {
    const code = await this.ask(`A ${pid}`);
    if (code !== 0) throw new Error(code === null ? "Windows 进程清理服务未能启动" : `无法为命令建立 Windows Job Object（Win32 ${code}）`);
  }

  async kill(pid: number): Promise<void> {
    if (this.child) await this.ask(`K ${pid}`);
  }

  close(): void {
    this.child?.stdin.end();
  }

  private ask(request: string): Promise<number | null> {
    const child = this.child ?? this.start();
    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        child.kill();
        this.lost(child);
      }, 15_000);
      this.pending.push((code) => {
        clearTimeout(timeout);
        resolve(code);
      });
      child.stdin.write(`${request}\n`);
    });
  }

  private start(): ChildProcessWithoutNullStreams {
    const powershell = join(process.env.SystemRoot ?? "C:/Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const child = spawn(powershell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(BROKER, "utf16le").toString("base64")], { windowsHide: true });
    this.child = child;
    child.stderr.resume();
    createInterface({ input: child.stdout }).on("line", (line) => {
      if (this.child === child) this.pending.shift()?.(/^\d+$/.test(line) ? Number(line) : null);
    });
    child.stdin.on("error", () => this.lost(child));
    child.on("error", () => this.lost(child));
    child.on("exit", () => this.lost(child));
    return child;
  }

  private lost(child: ChildProcessWithoutNullStreams): void {
    if (this.child !== child) return;
    this.child = undefined;
    for (const reply of this.pending.splice(0)) reply(null);
  }
}
```
