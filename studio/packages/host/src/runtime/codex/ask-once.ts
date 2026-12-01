import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lowerAgentPriority } from "../priority.js";
import type { AskOnceRequest } from "../runtime.js";
import type { CodexCommand } from "./command.js";

// 自动命名 on this computer's Codex login (2026-12-01, AUTO_TITLE_LOCAL.codex): one `codex exec` run, not a session —
// --ephemeral (no rollout kept), the person's config.toml and rules left out (no MCP servers, model or provider of
// theirs; the login in auth.json still counts), read-only, in an empty folder; the reply from --output-last-message.

/** The arguments of that run (exported for its test). */
export function askOnceArgs(cmd: CodexCommand, dir: string, out: string, model: string | null): string[] {
  return [...cmd.prefixArgs, "exec", "--ephemeral", "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules", "-s", "read-only", "--color", "never", "-C", dir, "-o", out, "-c", 'model_reasoning_effort="low"', ...(model ? ["-m", model] : []), "-"];
}

/** Asks Codex once; the prompt (what to do, then the conversation) goes in on stdin. Throws a reason the person can read. */
export function codexAskOnce(cmd: CodexCommand, env: NodeJS.ProcessEnv, req: AskOnceRequest): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "amo-codex-once-"));
  const out = join(dir, "reply.txt");
  return new Promise<string>((resolve, reject) => {
    const child = spawn(cmd.command, askOnceArgs(cmd, dir, out, req.model), { cwd: dir, env, stdio: ["pipe", "ignore", "pipe"], windowsHide: true });
    lowerAgentPriority(child.pid);
    let stderr = "";
    child.stderr?.on("data", (d: Buffer) => (stderr = (stderr + d.toString()).slice(-2000)));
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, req.timeoutMs);
    const done = (err: Error | null, text = "") => {
      clearTimeout(timer);
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
      if (err) reject(err);
      else resolve(text);
    };
    child.on("error", (err) => done(new Error(`没能启动 Codex：${err.message}`)));
    child.on("exit", (code) => {
      if (timedOut) return done(new Error(`${Math.round(req.timeoutMs / 1000)} 秒没有回答`));
      let text = "";
      try {
        text = readFileSync(out, "utf8");
      } catch {
        // none written: the run failed
      }
      if (code === 0 && text.trim()) return done(null, text);
      const why = stderr.trim().split(/\r?\n/).filter(Boolean).slice(-2).join(" ").slice(0, 300);
      done(new Error(`codex exec 没有回答（退出码 ${code ?? "?"}）${why ? `：${why}` : ""}`));
    });
    child.stdin?.end(`${req.system}\n\n${req.input}`);
  });
}
