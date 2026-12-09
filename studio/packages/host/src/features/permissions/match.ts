import { isAbsolute, resolve } from "node:path";
import { permissionRuleLabel, type PermissionProposalPart, type PermissionRule, type PermissionRuleKind, type PermissionShell } from "@amo-studio/protocol";
import { pathKey, realKey, within } from "./project.js";
import { splitCommand, type Segment } from "./split.js";

// Whether the person's rules allow a command (plans/permissions.md 「规则」). Guards against slips, not against a model
// that sets out to get around it: one that may edit files can edit the script a rule allows.

/** Programs that run whatever they are given, or the project's own code: no rule with free arguments. */
const RUNNERS = new Set(
  (
    "python pythonw py node deno bun ruby perl php lua rscript java pwsh powershell cmd bash sh zsh dash fish wsl busybox " +
    "npx npm pnpm yarn corepack uv uvx pip pipx poetry dotnet msbuild make cmake ninja cargo go gradle gradlew mvn ant rake just task tsx ts-node " +
    "pytest vitest jest mocha playwright eslint electron docker podman kubectl ssh scp sftp rsync curl wget tar sed awk gawk vi vim nvim emacs less more man " +
    "xargs parallel env sudo su doas runas nohup timeout time watch nice start exec eval source . command builtin export declare typeset set alias hash enable trap return throw exit " +
    "wscript cscript mshta rundll32 regsvr32 wmic forfiles certutil bitsadmin msiexec installutil " +
    "invoke-expression iex invoke-command icm start-process saps start-job sajb foreach-object foreach invoke-item ii invoke-webrequest iwr invoke-restmethod irm " +
    "set-alias sal new-alias nal set-item si new-item ni set-variable sv import-module ipmo add-type new-object invoke-wmimethod invoke-cimmethod register-scheduledtask measure-command trace-command"
  ).split(" "),
);

/** Of those, the ones whose arguments are themselves commands: 总是问我 looks inside the text. */
const WRAPPERS = new Set("pwsh powershell cmd bash sh zsh dash fish wsl busybox xargs parallel env sudo su doas runas nohup timeout time watch nice start exec eval command builtin invoke-expression iex invoke-command icm start-process saps start-job foreach-object foreach forfiles return".split(" "));

/** Run a script file given as the first argument, the rest being the script's. Not PowerShell: 5.1 reads them as code. */
const SCRIPT_RUNNER = /^(?:python(?:\d(?:\.\d+)?)?|py|node|bash|sh|ruby|perl)$/;

/** Real programs (not .cmd files, which cmd.exe would read & | % in the arguments of). */
const KNOWN_EXE = new Set("git gh rg grep egrep fgrep findstr find fd ls cat head tail wc sort uniq cut tr diff cmp stat file du df pwd echo printf which where whoami basename dirname realpath date hostname tree jq cd".split(" "));

/** git's subcommands that run programs named in their arguments or in settings they change. */
const GIT_RUNNERS = new Set(["config", "bisect", "submodule", "filter-branch", "difftool", "mergetool", "hook", "daemon", "instaweb", "gui", "citool", "send-email", "credential"]);
const PROGRAM_WITH_SUBCOMMAND = new Set(["git", "gh"]);

export interface AskGroup {
  id: string;
  label: string;
  description: string;
  hit(program: string, args: string[]): boolean;
}

const has = (args: string[], ...any: string[]) => args.some((a) => any.includes(a));
/** The long option or a shortening of it (git and GNU tools take both). */
const long = (args: string[], ...names: string[]) =>
  args.some((a) => {
    const name = a.split("=")[0]!;
    return name.length >= 3 && name.startsWith("--") && names.some((n) => n.startsWith(name));
  });
/** The letter in a group of short options: -nO. */
const short = (args: string[], letters: RegExp) => args.some((a) => /^-[A-Za-z0-9]+/.test(a) && letters.test(/^-([A-Za-z0-9]+)/.exec(a)![1]!));
/** A git command may have options before its subcommand (git -C dir push). */
const gitWith = (program: string, args: string[], ...subs: string[]) => program === "git" && has(args, ...subs);

const DELETERS = new Set("rm del erase rd rmdir remove-item ri unlink shred clear-recyclebin clear-content clc rimraf".split(" "));
const SYSTEM = new Set("reg regedit setx netsh sc schtasks icacls takeown cacls bcdedit diskpart format shutdown dism powercfg set-executionpolicy set-itemproperty sp new-itemproperty remove-itemproperty rp set-service new-service stop-service set-acl stop-computer restart-computer".split(" "));

export const ASK_GROUPS: AskGroup[] = [
  {
    id: "delete",
    label: "删文件",
    description: "rm、del、rd、Remove-Item、git clean、find -delete",
    hit: (p, a) => DELETERS.has(p) || gitWith(p, a, "clean") || (p === "git" && a[0] === "rm") || (gitWith(p, a, "worktree") && has(a, "remove")) || (p === "find" && has(a, "-delete")),
  },
  {
    id: "force-push",
    label: "强推和删远程分支",
    description: "git push --force、-f、--force-with-lease、+分支、--delete、--mirror",
    hit: (p, a) => gitWith(p, a, "push") && (long(a, "--force", "--force-with-lease", "--force-if-includes", "--delete", "--mirror", "--prune") || short(a, /[fd]/) || a.some((x) => /^[+:]./.test(x))),
  },
  {
    id: "discard",
    label: "丢掉没提交的改动",
    description: "git reset --hard、git checkout -- / -f、git restore、git stash drop / clear",
    hit: (p, a) =>
      (gitWith(p, a, "reset") && long(a, "--hard", "--merge", "--keep")) ||
      gitWith(p, a, "restore") ||
      (gitWith(p, a, "checkout", "switch") && (has(a, "--", ".") || long(a, "--force", "--discard-changes") || short(a, /f/))) ||
      (gitWith(p, a, "stash") && has(a, "drop", "clear")),
  },
  { id: "system", label: "改系统设置", description: "reg、setx、netsh、sc、schtasks、icacls、Set-ExecutionPolicy 等", hit: (p) => SYSTEM.has(p) },
];

/** Options that make a command that looks harmless write a file or run a program: not covered by free arguments. */
function riskyOption(program: string, args: string[]): boolean {
  if (program === "git") {
    const sub = args[0] ?? "";
    if (long(args, "--output", "--ext-diff", "--exec", "--upload-pack", "--receive-pack", "--open-files-in-pager", "--config")) return true;
    if (sub === "grep" && short(args, /O/)) return true;
    if ((sub === "branch" || sub === "tag") && (short(args, /[dDmMfCc]/) || long(args, "--delete", "--force", "--move"))) return true;
    // Without -b it may be a file: its changes are gone.
    if (sub === "checkout" && args[1] !== "-b") return true;
    if (sub === "rebase" && short(args, /x/)) return true;
    if ((sub === "clone" || sub === "fetch" || sub === "pull") && (short(args, /[cu]/) || args.some((a) => a.includes("::")))) return true;
    return sub === "archive" && short(args, /o/);
  }
  if (program === "rg") return args.some((a) => /^--(?:pre|hostname-bin)(?:=|$)/.test(a));
  if (program === "find") return args.some((a) => /^-(?:exec|execdir|ok|okdir|delete|fprint.*|fls)$/.test(a));
  if (program === "fd") return short(args, /[xX]/) || args.some((a) => /^--exec/.test(a));
  if (program === "sort") return short(args, /o/) || long(args, "--output", "--compress-program");
  if (program === "tree") return short(args, /o/);
  // uniq's second file is written.
  if (program === "uniq") return args.filter((a) => !a.startsWith("-")).length > 1;
  return false;
}

/**
 * Login files, keys, environment variables and network shares: never let through by a rule with free arguments or a
 * folder, whatever the rule says. By the writing, so a slip is caught, not someone who hides the name.
 */
export function sensitive(text: string): boolean {
  const t = text.replace(/\\/g, "/").toLowerCase();
  if (/^\/\/|=\/\/|^env:|^(?:hklm|hkcu|cert|registry|wsman):/.test(t) || /(?:filesystem|registry|environment|certificate|variable|function|alias)::/.test(t)) return true;
  if (/(?:^|[/=:])\.(?:ssh|aws|azure|gnupg|kube|docker|claude(?:\.json)?|codex|netrc|npmrc|pypirc|git-credentials|env(?:\.[\w.-]+)?)(?:\/|$)/.test(t)) return true;
  if (/(?:^|[/=:])\.gemini(?:-accounts)?(?:\/|$)/.test(t) && !/\/antigravity-cli\/brain\/[^/]/.test(t)) return true;
  if (/(?:^|[/=:])\.git\/(?:config|credentials)/.test(t) || /\/appdata\/(?:roaming|local)\/(?!temp\/)/.test(t)) return true;
  return /(?:credential|oauth_creds|id_rsa|id_ed25519|account\.json)/.test(t) || /\.(?:pem|pfx|p12|key|kdbx)$/.test(t);
}

/** A program as rules compare it: no .exe, no case; one given by a path stays that path. */
const programOf = (word: string) => (/[\\/]/.test(word) ? pathKey(word) : word.toLowerCase()).replace(/\.exe$/, "");
const nameOf = (word: string) => programOf(word).replace(/^.*\//, "").replace(/\.(?:cmd|bat|ps1|com)$/, "");
const isRunner = (name: string) => RUNNERS.has(name) || SCRIPT_RUNNER.test(name);

/** A script's path written in full, as one form whatever the slashes; null when it is not a plain full path. */
function scriptPath(word: string, shell: PermissionShell | null): string | null {
  let p = word.replace(/\\/g, "/");
  if (shell !== "powershell" && /^\/[a-z]\//i.test(p)) p = `${p[1]}:${p.slice(2)}`;
  const full = process.platform === "win32" ? /^[a-z]:\/[^:*?"<>|]+$/i : /^\/[^/]/;
  if (!full.test(p) || p.split("/").some((part, i) => i > 0 && (part === "" || /^\.+$/.test(part) || /[. ]$/.test(part)))) return null;
  return pathKey(p);
}

/** Interpreter and script of `python "G:/x.py" …`. An option before the script: not this form. */
function scriptOf(words: string[], shell: PermissionShell | null): { program: string; path: string } | null {
  if (words.length < 2 || !SCRIPT_RUNNER.test(nameOf(words[0]!))) return null;
  // A relative path to the interpreter means another program in another folder.
  if (/[\\/]/.test(words[0]!) && !scriptPath(words[0]!, shell)) return null;
  const path = scriptPath(words[1]!, shell);
  return path ? { program: programOf(words[0]!), path } : null;
}

/** The words of a rule's text (quotes taken off); null when it is not one plain command. */
function ruleWords(text: string): string[] | null {
  for (const shell of ["powershell", "bash"] as const) {
    const s = splitCommand(text, shell);
    if (s.ok && s.segments.length === 1) return s.segments[0]!.words;
  }
  return null;
}

/** Why a rule cannot be saved like this, or null. */
export function ruleProblem(rule: { effect: "allow" | "ask"; kind: PermissionRuleKind; text: string }): string | null {
  if (!rule.text.trim()) return "没有写内容";
  if (rule.kind === "read") {
    if (rule.effect === "ask") return "「读文件夹」只能是允许";
    if (!isAbsolute(rule.text) || /^[\\/]{2}/.test(rule.text)) return "文件夹要写完整路径";
    const real = realKey(rule.text);
    if (!real) return "没有这个文件夹";
    if (real.split("/").filter(Boolean).length < 2) return "不能是整个盘";
    if (/^[a-z]:\/users(?:\/[^/]+)?$/i.test(real)) return "不能是整个用户文件夹";
    return sensitive(`${real}/`) || sensitive(real) ? "这里放着登录信息或密钥，不能存" : null;
  }
  if (rule.kind === "workflow") {
    if (rule.effect === "ask") return "「工作流脚本」只能是允许";
    return workflowPath(rule.text) ? null : "要写工作流脚本的完整路径，例如 G:/项目/scripts/run_batch_workflow.py";
  }
  if (rule.kind === "exact") return splitCommand(rule.text, "powershell").ok || splitCommand(rule.text, "bash").ok ? null : "这条命令看不清会做什么（有变量、重定向之类），存了也不会放行";
  const words = ruleWords(rule.text);
  if (!words) return "要写成一条简单的命令：不带变量、重定向，也不拼几条";
  if (rule.effect === "ask") return rule.kind === "script" ? "「总是问我」写命令开头就行" : null;
  if (rule.kind === "script") return words.length === 2 && scriptOf(words, null) ? null : "要写成：解释器加脚本的完整路径，例如 python \"G:/项目/check.py\"";
  const name = nameOf(words[0]!);
  if (isRunner(name)) return `${words[0]} 能跑任意代码，只能「一字不差」${SCRIPT_RUNNER.test(name) ? "，或者写上脚本的完整路径" : ""}`;
  if (/[\\/]/.test(words[0]!)) return "用路径写的程序只能「一字不差」";
  if (PROGRAM_WITH_SUBCOMMAND.has(name) && (!words[1] || words[1].startsWith("-"))) return `${name} 后面要写上子命令，例如 ${name} ${name === "git" ? "diff" : "pr view"}`;
  if (name === "git" && GIT_RUNNERS.has(words[1]!)) return `git ${words[1]} 能跑别的程序，只能「一字不差」`;
  if (name === "gh" && ["api", "alias", "extension", "auth", "config", "codespace"].includes(words[1]!)) return `gh ${words[1]} 能做的事太多，只能「一字不差」`;
  if (ASK_GROUPS.some((g) => g.hit(name, words.slice(1)))) return "这类在「总是问我」里，存了也不会放行";
  return null;
}

/** With free arguments, what reaches the program has to be what was read here. */
function argumentsClear(seg: Segment, shell: PermissionShell): boolean {
  const name = programOf(seg.words[0]!);
  const args = seg.words.slice(1);
  if (args.some(sensitive)) return false;
  if (/^[a-z]+-[a-z]+$/.test(name) && shell === "powershell") return true;
  // Windows PowerShell hands a program its arguments without escaping the quotes in them: one can become several.
  if (shell === "powershell" && args.some((a) => a.includes('"') || (/\s/.test(a) && a.endsWith("\\")))) return false;
  return KNOWN_EXE.has(name) || !args.some((a) => /[&|<>^%"\n]/.test(a));
}

/** What an 一字不差 rule holds: for a program that runs what a pipe feeds it, the whole pipeline. */
const exactText = (seg: Segment) => (seg.piped && isRunner(nameOf(seg.words[0]!)) ? seg.piped : seg.raw);

function allows(rule: PermissionRule, seg: Segment, shell: PermissionShell): boolean {
  if (rule.kind === "read" || rule.kind === "workflow") return false;
  if (rule.kind === "exact") return rule.text.trim() === exactText(seg);
  // Checked again, not only when it was saved: a later version may know more programs that run anything.
  if (ruleProblem(rule)) return false;
  const want = ruleWords(rule.text)!;
  if (rule.kind === "script") {
    const a = scriptOf(want, null);
    const b = scriptOf(seg.words, shell);
    return !!a && !!b && a.program === b.program && a.path === b.path;
  }
  if (programOf(want[0]!) !== programOf(seg.words[0]!) || want.slice(1).some((w, i) => seg.words[i + 1] !== w)) return false;
  return argumentsClear(seg, shell) && !riskyOption(programOf(seg.words[0]!), seg.words.slice(1));
}

/** Read loosely, unlike 允许: the program by its name wherever it is, the other words anywhere in their order. */
function asks(rule: PermissionRule, seg: Segment): boolean {
  if (rule.kind === "exact") return rule.text.trim() === seg.raw;
  const want = ruleWords(rule.text) ?? [rule.text.trim()];
  if (nameOf(want[0]!) !== nameOf(seg.words[0]!)) return false;
  let at = 1;
  for (const w of want.slice(1)) {
    const found = seg.words.findIndex((x, i) => i >= at && x.toLowerCase() === w.toLowerCase());
    if (found < 0) return false;
    at = found + 1;
  }
  return true;
}

export interface MatchContext {
  shell: PermissionShell | null;
  /** The rules that count here: the project's and 全局, switched on. */
  rules: PermissionRule[];
  /** Groups of 总是问我 switched on. */
  groups: ReadonlySet<string>;
  /** Where the command starts; null when not known: then `cd` needs a rule too. */
  cwd: string | null;
  /** A folder is in the session's project. */
  inside: (path: string) => boolean;
}

export type Verdict = { allowed: true; rules: PermissionRule[] } | { allowed: false; why: string; asked: boolean; missing: Segment[]; shell: PermissionShell | null };

export function matchCommand(command: string, ctx: MatchContext): Verdict {
  if (ctx.shell) return matchIn(command, ctx.shell, ctx);
  const bash = matchIn(command, "bash", ctx);
  const ps = matchIn(command, "powershell", ctx);
  if (!bash.allowed) return { ...bash, shell: null, missing: ps.allowed || ps.missing.length ? bash.missing : [] };
  if (!ps.allowed) return { ...ps, shell: null };
  return { allowed: true, rules: [...new Set([...bash.rules, ...ps.rules])] };
}

function matchIn(command: string, shell: PermissionShell, ctx: MatchContext): Verdict {
  const no = (why: string, asked = false, missing: Segment[] = []): Verdict => ({ allowed: false, why, asked, missing, shell });
  const split = splitCommand(command, shell);
  if (!split.ok) return no(`看不清这条命令会做什么：${split.why}`);
  for (const seg of split.segments) {
    const hit = askedBy(seg, ctx, shell);
    if (hit) return no(`「总是问我」：${hit}`, true);
  }
  const used = new Set<PermissionRule>();
  const missing: Segment[] = [];
  let cwd = ctx.cwd;
  for (const seg of split.segments) {
    const to = changesFolder(seg, shell);
    if (to !== null && cwd) {
      const next = resolve(cwd, to);
      if (!sensitive(to) && ctx.inside(next)) {
        cwd = next;
        continue;
      }
    }
    const rule = ctx.rules.find((r) => r.effect === "allow" && allows(r, seg, shell));
    if (rule) used.add(rule);
    else missing.push(seg);
  }
  if (missing.length) return no(`没有规则允许：${missing.map((s) => s.raw).join("、")}`, false, missing);
  // Only `cd`: nothing to let through by a rule.
  if (!used.size) return no("没有规则允许");
  return { allowed: true, rules: [...used] };
}

function askedBy(seg: Segment, ctx: MatchContext, shell: PermissionShell): string | null {
  const found = (s: Segment): string | null => {
    const group = ASK_GROUPS.find((g) => ctx.groups.has(g.id) && g.hit(nameOf(s.words[0]!), s.words.slice(1)));
    if (group) return group.label;
    const rule = ctx.rules.find((r) => r.effect === "ask" && asks(r, s));
    return rule ? permissionRuleLabel(rule) : null;
  };
  const own = found(seg);
  if (own || !WRAPPERS.has(nameOf(seg.words[0]!)) || scriptOf(seg.words, shell)) return own;
  // xargs rm, cmd /c "del x": the command is in the arguments; every word may start it.
  const inner = seg.words.slice(1).flatMap((w) => w.split(/[\s;|&(){}'"]+/)).filter(Boolean);
  for (let i = 0; i < inner.length; i++) {
    const hit = found({ words: inner.slice(i), raw: inner.slice(i).join(" ") });
    if (hit) return hit;
  }
  return null;
}

/** The folder of a plain `cd folder`, as a Windows path; null for anything else. */
function changesFolder(seg: Segment, shell: PermissionShell): string | null {
  if (seg.words.length !== 2 || !/^(?:cd|set-location|sl|chdir)$/.test(seg.words[0]!.toLowerCase())) return null;
  const to = seg.words[1]!;
  if (!to || /^[-+~]|[*?[\]]|^\w{2,}:/.test(to)) return null;
  return shell === "bash" && /^\/[a-z](?:\/|$)/i.test(to) ? `${to[1]}:${to.slice(2) || "/"}` : to;
}

const quote = (word: string) => (/^[\w./:\\+=@-]+$/.test(word) ? word : `"${word}"`);

/** What could be saved so these commands pass next time, the suggested form first; empty when one of them cannot be. */
export function proposalsFor(missing: Segment[], shell: PermissionShell | null): PermissionProposalPart[] {
  const parts = new Map<string, PermissionProposalPart>();
  for (const seg of missing) {
    const choices: PermissionProposalPart["choices"] = [];
    const script = scriptOf(seg.words, shell);
    if (script) choices.push({ kind: "script", text: `${seg.words[0]} "${seg.words[1]!.replace(/\\/g, "/").replace(/^\/([a-z])\//i, (all, d: string) => (shell === "powershell" ? all : `${d}:/`))}"` });
    const lead = seg.words.slice(0, nameOf(seg.words[0]!) === "git" ? 2 : nameOf(seg.words[0]!) === "gh" ? 3 : 1);
    choices.push({ kind: "prefix", text: lead.map(quote).join(" ") }, { kind: "exact", text: exactText(seg) });
    // Only what would really let this command through.
    const ok = choices.filter((c) => !ruleProblem({ effect: "allow", ...c }) && (["bash", "powershell"] as const).every((s) => (shell && s !== shell) || allows({ effect: "allow", ...c } as PermissionRule, seg, s)));
    if (!ok.length) return [];
    parts.set(ok.map((c) => c.text).join("\n"), { raw: seg.raw, choices: ok });
  }
  return [...parts.values()];
}

/** Reading one file: allowed when its real place (links followed) is in a folder a rule names. */
export function matchRead(path: string, rules: PermissionRule[]): PermissionRule | null {
  const real = readable(path);
  if (!real) return null;
  return rules.find((r) => {
    if (r.effect !== "allow" || r.kind !== "read" || ruleProblem(r)) return false;
    return within(real, realKey(r.text)!);
  }) ?? null;
}

/**
 * A workflow script's path as rules compare it (slashes and case aside, like a script rule's), or null: not a plain full
 * path, or one where login files and keys are kept.
 */
export function workflowPath(path: string): string | null {
  const p = path.trim().replace(/^"(.*)"$/, "$1");
  return sensitive(p) ? null : scriptPath(p, null);
}

/** Gemini starting the workflow script at `path`: allowed when a 工作流脚本 rule names that file. */
export function matchWorkflow(path: string, rules: PermissionRule[]): PermissionRule | null {
  const want = workflowPath(path);
  if (!want) return null;
  return rules.find((r) => r.effect === "allow" && r.kind === "workflow" && workflowPath(r.text) === want) ?? null;
}

/** The real place of a file that rules may speak about; null when it is not there or holds secrets. */
export function readable(path: string): string | null {
  if (!isAbsolute(path) || /^[\\/]{2}/.test(path) || sensitive(path)) return null;
  const real = realKey(path);
  return real && !real.startsWith("//") && !sensitive(real) ? real : null;
}
