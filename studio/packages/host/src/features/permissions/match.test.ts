import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { removeTempDir } from "@amo-studio/testkit";
import type { PermissionRule, PermissionRuleKind, PermissionShell } from "@amo-studio/protocol";
import { ASK_GROUPS, matchCommand, matchRead, proposalsFor, ruleProblem } from "./match.js";
import { inProject, projectKey, realKey, remotePath } from "./project.js";

// 审批规则 (R5-3): what the person's rules let through, and — the longer list — what looks like it and must be asked.

const CHECK = "G:/book/scripts/check_chapter.py";
let n = 0;
const rule = (kind: PermissionRuleKind, text: string, effect: "allow" | "ask" = "allow"): PermissionRule => ({ id: `r${++n}`, effect, kind, text, project: null, enabled: true, offIn: [], createdAt: "", used: 0 });
const RULES = [
  ...["git diff", "git log", "git grep", "git branch", "git push", "git checkout", "git fetch", "rg", "find", "sort", "echo", "tsc", "Get-ChildItem", "Select-String", "Select-Object", "Get-Content", "Where-Object", "vue-tsc", "cat"].map((t) => rule("prefix", t)),
  rule("exact", "npm test"),
  rule("exact", 'python -c "print(1)"'),
  rule("exact", "python -"),
  rule("exact", "rm -rf out"),
  rule("script", `python "${CHECK}"`),
  rule("prefix", "gh release", "ask"),
  rule("exact", "gh --repo x release create"),
];
const PLACE = { cwd: "G:/book", inside: (p: string) => /^g:[\\/]book(?:[\\/]|$)/i.test(p) };
const run = (command: string, shell: PermissionShell | null, rules = RULES) => matchCommand(command, { shell, rules, groups: new Set(ASK_GROUPS.map((g) => g.id)), ...PLACE });

const B = "bash" as const;
const P = "powershell" as const;

describe("let through", () => {
  const cases: [string, PermissionShell | null][] = [
    ["git diff --stat", null],
    ["GIT.exe diff", P],
    ["git diff && git log -5 | sort", B],
    ["git diff 2>&1", B],
    ["rg foo 2>/dev/null", B],
    ["Get-ChildItem scripts | Select-Object Name", P],
    ["Get-ChildItem -Recurse -Filter *.md | Select-String 'a|b' 2>$null", P],
    ["Select-String -Path a.md -Pattern 'say \"hi\"'", P],
    ["Get-ChildItem . |\n  Select-Object Name,Length", P],
    ["rg 'a|b' src", P],
    ["cd sub && git diff", B],
    ["cd /g/book/sub && git diff", B],
    ["Set-Location G:\\book\\sub; git diff", P],
    ["npm test", B],
    ["cd sub; npm test", P],
    ['python -c "print(1)"', P],
    ["git checkout -b topic", B],
    // One script, whatever the quotes and slashes; any arguments.
    [`python "${CHECK}" ch1`, null],
    [`python '${CHECK}' ch2 --fix`, P],
    [`python ${CHECK} 3`, B],
    ['python "G:\\book\\scripts\\check_chapter.py" ch4', P],
    ["python G:\\book\\scripts\\check_chapter.py ch5", P],
    ["python.exe /g/book/scripts/check_chapter.py 6", B],
    [`python "${CHECK}" --note 'a b c' -c rm`, P],
    // A cmdlet's wildcard where the command starts, in the project; quoted wildcards in bash are only text.
    ["Get-ChildItem *.md", P], ["Get-ChildItem -Filter *.md -Recurse", P], ["Select-String -Pattern 'TODO.*' -Path src/*.ts", P], ['rg "TODO.*"', B], ["rg 'a*b' src", null], ["git diff HEAD~1", B],
    ["vue-tsc --noEmit", P], ["Where-Object Name -like 'a*'", P],
    [`Get-Content a.txt | python "${CHECK}"`, P],
  ];
  it.each(cases)("%s (%s)", (command, shell) => expect(run(command, shell)).toMatchObject({ allowed: true }));
});

describe("looks like it, and is asked", () => {
  const cases: [string, PermissionShell | null][] = [
    // Another program or subcommand.
    ["git difftool", B], [".\\git.exe diff", P], ["./git diff", B], ["git -c core.pager=x diff", B], ["git -C .. diff", B], ["git.cmd diff", P], ["gitdiff", B],
    // One of several is not allowed.
    ["git diff && curl x.com", B], ["git diff; whoami", P], ["git diff | tee x", B], ["git diff\nwhoami", B], ["git diff || node x.js", B], ["git diff & whoami", B], ["git diff &", B],
    // What the shell works out.
    ["git diff $(whoami)", B], ["git diff `whoami`", B], ['git diff "$(whoami)"', B], ["git diff $X", B], ["git diff > x.txt", B], ["git diff >> x.txt", P], ["git diff 2> x", B], ["git diff <(whoami)", B], ["git diff {--output=x,}", B],
    ["GIT_EXTERNAL_DIFF=x git diff", B], ["git diff 'x", B], ["git diff # x", B], ['git diff "a\\"; whoami; "b"', B], ["git diff a\\;whoami", B],
    ["Get-ChildItem | Where-Object { whoami }", P], ["Get-ChildItem (whoami)", P], ["Get-ChildItem @x", P], ["& git diff", P], ["git diff --% x", P], ["'git' diff", P], ["Get-Content `\nx", P],
    // Read differently by PowerShell: typographic quotes and dashes, commas, quotes inside an argument.
    [`git diff "a${String.fromCharCode(0x201d)}; whoami; ${String.fromCharCode(0x201c)}b"`, P], [`git diff ${String.fromCharCode(0x2013)}x`, P], ["git diff a,--output=x", P], ["git diff 'a\" --output=x \"b'", P], ["rg 'a b\\' x", P],
    [`git diff${String.fromCharCode(0x202e)} x`, B], [`git diff${String.fromCharCode(0xa0)}x`, P],
    // Options that write files or run programs.
    ["git diff --output=x", B], ["git diff --outp x", B], ["git diff --ext-diff", B], ["git grep -O x", B], ["git grep -nOless x", B], ["git branch -D x", B], ["git fetch --upload-pack=x", B], ["git checkout src/a.ts", B],
    ["rg --pre cat x", B], ["rg --pre=cat x", B], ["find . -exec whoami +", B], ["find . -fprint x", B], ["sort -o a b", B], ["sort -ro a b", B], ["sort --out=a b", B],
    // A .cmd file's arguments are read by cmd.exe.
    ["tsc 'a&whoami'", P], ["tsc '%PATH%'", B],
    // Interpreters: only to the letter, or with the script's full path first.
    ['python -c "print(2)"', P], [`python -i "${CHECK}"`, P], [`python -m pdb "${CHECK}"`, P], ["python scripts/check_chapter.py", P], ["python G:/book/scripts/../scripts/check_chapter.py", P], ["python G:/book/scripts/check_chapter.py.", P], [`${"python"} "${CHECK}:x"`, P], [`node "${CHECK}"`, P], [`.\\python "${CHECK}"`, P], ["python G:/book/scripts/check_chapter2.py", P], ["python /g/book/scripts/check_chapter.py", P],
    [`powershell "${CHECK}"`, P], ["npm test -- --x", B], ["npm  test", B], ["npm test; npm publish", P],
    // Fed by a pipe, the text is the program: the whole pipeline has to be the saved one.
    ["echo x | python -", B], ["git diff |\npython -", B],
    // Folders outside the project.
    ["cd .. && git diff", B], ["cd ~ && git diff", B], ["cd && git diff", B], ["cd HKCU:/ ; git diff", P], ["cd - && git diff", B], ["cd sub", B],
    // Login files, keys, environment variables, network shares.
    ["Get-Content C:/Users/a/.gemini/oauth_creds.json", P], ["Get-Content C:\\Users\\a\\.ssh\\id_rsa", P], ["Get-ChildItem Env:", P], ["Get-Content .env", P], ["Get-Content \\\\host\\share\\x", P], ["rg x ~/.claude", B],
    // 总是问我, even with a rule that allows it.
    ["rm -rf out", B], ["git push -f", B], ["git push origin +main", B], ["git push --force-with-lease", B], ["git push --delete origin x", B], ["git -C x push --force", B], ["git checkout -- .", B], ["gh --repo x release create", B], ["git diff; Remove-Item x", P],
    // The review of 2026-12-09. Wildcards bash expands (a file named --pre=python becomes an option), and a program's
    // own expansion in PowerShell.
    ["rg TODO *", B], ["rg TODO *", null], ["git grep -n TODO -- *.ts", B], ["rg TODO ?", B], ["rg TODO [ab]", B], ["cat ~/.ss?/id_*", B], ["sort *", P], ["find . -name *.py", P],
    // A cmdlet's wildcard that may lead out of the project.
    ["Get-Content ~\\.ss*\\id_*", P], ["Get-ChildItem ../*", P], ["Get-ChildItem C:/Users/*/.ssh", P], ["Get-ChildItem -Path:C:/Users/*", P],
    // ~ and 8.3 short names hide where a path leads; more login files.
    ["rg x ~/notes", B], ["Get-Content ~/notes.md", P], ["cat C:/Users/a/SSH~1/id_rsa", P], ["rg x C:/PROGRA~1/x", P],
    ["Get-Content C:/Users/a/.config/gh/hosts.yml", P], ["rg token C:/Users/a/.pgpass", P], ["Get-Content C:/Users/a/.cargo/credentials.toml", P],
    // PowerShell's -Path:value.
    ["Get-Content -Path:\\\\host\\share\\x", P], ["Get-ChildItem -Path:Env:X", P],
    // A script's arguments that cmd.exe would read (python as a .cmd wrapper), or that hide a path.
    [`python "${CHECK}" 'a&calc'`, P], [`python "${CHECK}" --note 'a "b" c'`, P], [`python "${CHECK}" '%PATH%'`, P], [`python "${CHECK}" ~/.ssh/id_rsa`, B],
    // A program with a hyphen is no cmdlet: its arguments are checked as a program's.
    ["vue-tsc 'a&calc'", P], ["vue-tsc '%PATH%'", P],
    // git's settings from the environment or the command line.
    ["$env:GIT_EXTERNAL_DIFF='x'; git diff", P], ["GIT_DIR=x git log", B], ["git -c core.pager=x log", B], ["git --config-env=core.pager=X diff", B], ["git diff --config-env=x=y", B],
    // The re-review of 2026-12-09. Windows' namesakes take options starting with / (sort.exe /o writes a file).
    ["sort.exe /o C:/Users/a/Documents/WindowsPowerShell/profile.ps1 notes.txt", P], ["sort /output x notes.txt", P], ["find /v x a.txt", P], ["find /c/Users/a -name x", B],
    // NT's own names for a share; a cmdlet's wildcard beside a path elsewhere (-Filter applies to it).
    ["rg x \\??\\UNC\\attacker\\s", P], ["rg x --file=\\??\\UNC\\host\\s", P], ["Get-ChildItem C:/Users/a -Recurse -Filter id_*", P], ["Get-ChildItem -Path:C:/Users/a -Filter *.key", P],
    // A script's arguments that name a share or a device, in any of its writings (the re-review #1451).
    [`python "${CHECK}" \\??\\UNC\\host\\s`, P], [`python "${CHECK}" '\\??\\UNC\\host\\s'`, B], [`python "${CHECK}" --in=\\??\\UNC\\host\\s`, P], [`python "${CHECK}" -i:\\\\?\\UNC\\host\\s`, P],
    [`python "${CHECK}" //?/UNC/host/s`, B], [`python "${CHECK}" /??/UNC/host/s`, B], [`python "${CHECK}" \\\\host\\s\\x`, P], [`python "${CHECK}" C:/x/CON`, P], [`python "${CHECK}" --log=nul.txt`, P], [`python "${CHECK}" \\\\.\\pipe\\x`, P],
  ];
  it.each(cases)("%s (%s)", (command, shell) => expect(run(command, shell)).toMatchObject({ allowed: false }));

  it("lets a cmdlet's wildcard through only where the command starts in the project", () => {
    expect(matchCommand("Get-ChildItem *.md", { shell: P, rules: RULES, groups: new Set(), cwd: "G:/other", inside: () => false })).toMatchObject({ allowed: false });
    expect(matchCommand("Get-ChildItem *.md", { shell: P, rules: RULES, groups: new Set(), cwd: null, inside: () => false })).toMatchObject({ allowed: false });
  });

  it.each([
    ["rm x", B], ["C:/git/usr/bin/rm.exe x", B], ["find . -delete", B], ["git clean -fd", B], ["git -C x reset --hard", B], ["git restore .", B], ["git stash drop", B], ["git worktree remove x", B],
    ["xargs rm", B], ["bash -c 'git diff; rm x'", B], ["cmd /c 'del x'", P], ["powershell -Command 'Remove-Item x'", P], ["Set-ExecutionPolicy Bypass", P], ["reg add x", P], ["gh --repo x release create", B],
  ] as [string, PermissionShell][])("总是问我 names its group: %s", (command, shell) => expect(run(command, shell)).toMatchObject({ allowed: false, asked: true }));

  it("a group switched off no longer stops an exact rule", () => {
    expect(matchCommand("rm -rf out", { shell: B, rules: RULES, groups: new Set(), cwd: null, inside: () => false })).toMatchObject({ allowed: true });
  });
});

describe("what can be saved", () => {
  it.each([
    ["prefix", "python"], ["prefix", "npm test"], ["prefix", "git"], ["prefix", "git -c x"], ["prefix", "git config"], ["prefix", "./build"], ["prefix", "rm"], ["prefix", "git diff | sort"], ["prefix", "gh api"], ["prefix", "ForEach-Object"], ["prefix", "curl"],
    ["script", "python check.py"], ["script", `python -i "${CHECK}"`], ["script", `powershell "${CHECK}"`], ["script", `python "${CHECK}" ch1`], ["script", "python //host/x.py"],
    ["exact", "echo $X"], ["read", "docs"], ["read", "C:/"], ["read", "//host/share"], ["read", "Z:/none/x"],
  ] as [PermissionRuleKind, string][])("not %s: %s", (kind, text) => expect(ruleProblem({ effect: "allow", kind, text })).toBeTruthy());

  const proposed = (command: string, shell: PermissionShell | null) => {
    const v = run(command, shell, []);
    return v.allowed ? [] : proposalsFor(v.missing, v.shell, PLACE).map((p) => p.choices.map((c) => `${c.kind}: ${c.text}`));
  };
  it("suggests the script first, then the command's first words, then the exact command", () => {
    expect(proposed('python "G:\\book\\scripts\\check_chapter.py" ch1', P)).toEqual([[`script: python "${CHECK}"`, 'exact: python "G:\\book\\scripts\\check_chapter.py" ch1']]);
    expect(proposed("python /g/book/scripts/check_chapter.py ch1", B)).toEqual([[`script: python "g:/book/scripts/check_chapter.py"`, "exact: python /g/book/scripts/check_chapter.py ch1"]]);
    expect(proposed("git diff --stat | sort", B)).toEqual([["prefix: git diff", "exact: git diff --stat"], ["exact: sort", "prefix: sort"]]);
    expect(proposed("echo x | python -", B)).toEqual([["prefix: echo", "exact: echo x"], ["exact: echo x | python -"]]);
    expect(proposed("git diff --output=x", B)).toEqual([["exact: git diff --output=x"]]);
    expect(proposed("rm x", B)).toEqual([]);
  });

  it("suggests 一字不差 first for a program not known to only read, with a note; git's with a note on its settings", () => {
    const v = run('sqlite3 x.db "select 1"', B, []);
    const parts = v.allowed ? [] : proposalsFor(v.missing, v.shell, PLACE);
    expect(parts[0]!.choices.map((c) => c.kind)).toEqual(["exact", "prefix"]);
    expect(parts[0]!.choices[1]!.note).toContain("不在 Studio 认得的只读程序里");
    for (const command of ["aws s3 ls", "explorer x.exe", "winget list", "Remove-Variable x", "Format-Volume -DriveLetter D", "Test-ComputerSecureChannel -Repair", "Get-Credential", "sort notes.txt"]) {
      const w = run(command, P, []);
      expect(w.allowed ? [] : proposalsFor(w.missing, w.shell, PLACE)[0]?.choices[0]?.kind, command).not.toBe("prefix");
    }
    const g = run("git status", B, []);
    expect((g.allowed ? [] : proposalsFor(g.missing, g.shell, PLACE))[0]!.choices.every((c) => c.note?.includes(".git/hooks"))).toBe(true);
    const r = run("Get-ChildItem src", P, []);
    expect((r.allowed ? [] : proposalsFor(r.missing, r.shell, PLACE))[0]!.choices[0]).toEqual({ kind: "prefix", text: "Get-ChildItem" });
  });
});

describe("projects and folders", () => {
  const root = mkdtempSync(join(tmpdir(), "amo-permissions-"));
  afterAll(() => removeTempDir(root));
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, windowsHide: true, stdio: "pipe" });

  it("worktrees are one project; another clone, a forged .git file and a plain folder are not", { timeout: 60_000 }, () => {
    const main = join(root, "main");
    mkdirSync(join(main, "sub"), { recursive: true });
    git(main, "init", "-q");
    git(main, "commit", "-q", "--allow-empty", "-m", "x");
    git(main, "worktree", "add", "-q", join(root, "tree"));
    git(root, "clone", "-q", main, join(root, "clone"));
    const key = projectKey(main)!;
    expect(key).toMatch(/^git:.*\/main\/\.git$/);
    expect(projectKey(join(root, "tree"))).toBe(key);
    expect(inProject(join(main, "sub"), key)).toBe(true);
    expect(inProject(join(root, "tree"), key)).toBe(true);
    // A folder inside the repository is a folder of its own as a Studio project: nothing is found by looking upwards.
    expect(projectKey(join(main, "sub"))).toBe(`dir:${join(main, "sub").replace(/\\/g, "/").toLowerCase()}`);
    expect(projectKey(join(root, "clone"))).not.toBe(key);
    const forged = join(root, "forged");
    mkdirSync(forged);
    writeFileSync(join(forged, ".git"), `gitdir: ${join(main, ".git", "worktrees", "tree")}\n`);
    expect(projectKey(forged)).not.toBe(key);
    // The review of 2026-12-09: a .git file naming the main .git folder (no commondir there) is no submodule of its own.
    const claims = join(root, "claims");
    mkdirSync(claims);
    writeFileSync(join(claims, ".git"), `gitdir: ${join(main, ".git")}\n`);
    expect(projectKey(claims)).toBe(`dir:${claims.replace(/\\/g, "/").toLowerCase()}`);
    expect(inProject(claims, key)).toBe(false);
    const plain = join(root, "plain");
    mkdirSync(plain);
    symlinkSync(main, join(plain, "link"), "junction");
    expect(inProject(join(plain, "link"), `dir:${plain.replace(/\\/g, "/").toLowerCase()}`)).toBe(false);
    expect(inProject(join(root, "gone"), key)).toBe(false);
  });

  it("never looks at a network share or a device: asked without reaching out", () => {
    for (const p of ["\\\\host\\share\\x", "//host/share", "\\\\?\\C:\\x", "\\\\.\\pipe\\x", "C:/proj/CON", "C:/proj/nul.txt", "COM1"]) {
      expect(remotePath(p), p).toBe(true);
      expect(realKey(p), p).toBeNull();
    }
    expect(remotePath("C:/proj/console.md")).toBe(false);
    // NT's own names (the re-review of 2026-12-09): \??\UNC\host\s is a share.
    for (const p of ["\\??\\UNC\\host\\s", "\\??\\C:\\x", "/??/UNC/host/s"]) expect(remotePath(p), p).toBe(true);
    expect(matchRead("\\\\host\\share\\a.md", [rule("read", root)])).toBeNull();
  });

  it("a link in the project is followed: to login files, or out of it, it is asked (the re-review of 2026-12-09)", () => {
    const proj = join(root, "proj");
    mkdirSync(join(proj, "docs"), { recursive: true });
    mkdirSync(join(root, "home", ".ssh"), { recursive: true });
    mkdirSync(join(root, "elsewhere"));
    writeFileSync(join(root, "home", ".ssh", "config"), "x");
    writeFileSync(join(proj, "docs", "a.md"), "x");
    symlinkSync(join(root, "home", ".ssh"), join(proj, "keys"), "junction");
    symlinkSync(join(root, "elsewhere"), join(proj, "out"), "junction");
    symlinkSync(join(proj, "docs"), join(proj, "docs2"), "junction");
    const key = projectKey(proj)!;
    const ctx = { shell: P, rules: RULES, groups: new Set<string>(), cwd: proj, inside: (p: string) => inProject(p, key) };
    for (const c of ["Get-Content keys\\id_*", "Get-Content keys/config", "Get-Content -Path:keys/config", "Get-Content k*", "Get-ChildItem out\\*.md", "Get-Content *\\a.md", "rg x keys", "rg x out", "cat keys/config", `python "${CHECK}" keys/config`])
      expect(matchCommand(c, c.startsWith("python") ? { ...ctx, rules: [rule("script", `python "${CHECK}"`)] } : ctx), c).toMatchObject({ allowed: false });
    for (const c of ["Get-Content docs2/a.md", "Get-Content docs\\*.md", "Get-Content docs2\\*.md", "Get-ChildItem *.md", "Get-Content d*", "rg x docs2", "Get-Content gone/x"]) expect(matchCommand(c, ctx), c).toMatchObject({ allowed: true });
    // The same link by its full path: still login files.
    expect(matchCommand(`Get-Content ${join(proj, "keys", "config")}`, ctx)).toMatchObject({ allowed: false });
  });

  it("R5-9: where it runs is not known (a sub-agent): a script rule by where the script is, with full paths after it", () => {
    const book = join(root, "book");
    mkdirSync(join(book, "scripts"), { recursive: true });
    mkdirSync(join(book, "chapters"), { recursive: true });
    const check = join(book, "scripts", "check_chapter.py").replace(/\\/g, "/");
    const chapter = join(book, "chapters", "001.md").replace(/\\/g, "/");
    writeFileSync(check, "x");
    writeFileSync(chapter, "x");
    const scriptRuleOf = rule("script", `python "${check}"`);
    const byScript = [scriptRuleOf, rule("prefix", "rg"), rule("exact", `python "${check}" chapters/001.md`)];
    const asked: string[] = [];
    // Only the session's rules that ask; what allows comes from where the script is.
    const ctx = { shell: P, rules: [] as PermissionRule[], groups: new Set(ASK_GROUPS.map((g) => g.id)), cwd: null, inside: () => false, unplaced: true, scriptRules: (p: string) => (asked.push(p), byScript) };
    for (const c of [`python "${check}" "${chapter}"`, `python ${check} ${chapter} 12 ch1 --fix`, `python "${check}" --out=${chapter}`])
      expect(matchCommand(c, ctx), c).toMatchObject({ allowed: true, rules: [scriptRuleOf] });
    expect(asked.every((p) => p === realKey(check))).toBe(true);
    // A file in a folder nobody knows, a prefix or exact rule, a cd: asked.
    for (const c of [`python "${check}" chapters/001.md`, `python "${check}" 001.md`, `python "${check}" ./x`, "rg x", `rg x ${chapter}`, `cd ${book}; python "${check}" "${chapter}"`, `python "${check}" ~/x`])
      expect(matchCommand(c, ctx), c).toMatchObject({ allowed: false });
    // Another script, or one that is not there: no rule from where it is.
    expect(matchCommand(`python "${join(book, "scripts", "gone.py")}" "${chapter}"`, ctx)).toMatchObject({ allowed: false });
    // What would let it through: only the script rule.
    const v = matchCommand(`python "${check}" "${chapter}"`, { ...ctx, scriptRules: () => [] });
    expect(v.allowed ? [] : proposalsFor(v.missing, v.shell, { cwd: null, inside: () => false, unplaced: true }).map((p) => p.choices.map((c) => c.kind))).toEqual([["script"]]);
    // Where it is known, only the rules given count: not looked for by where the script is (the re-review #1451).
    asked.length = 0;
    expect(matchCommand(`python "${check}" chapters/001.md`, { ...ctx, unplaced: false, cwd: book, inside: (p: string) => inProject(p, projectKey(book)!) })).toMatchObject({ allowed: false });
    expect(asked).toEqual([]);
  });

  it("读文件夹: only what is really in it, and no login files", () => {
    const docs = join(root, "docs");
    const other = join(root, "other");
    for (const d of [docs, other, join(root, "docs2")]) mkdirSync(d);
    for (const f of [join(docs, "a.md"), join(docs, "id_rsa"), join(other, "b.md"), join(root, "docs2", "c.md")]) writeFileSync(f, "x");
    symlinkSync(other, join(docs, "link"), "junction");
    const rules = [rule("read", docs)];
    expect(matchRead(join(docs, "a.md"), rules)).toBeTruthy();
    for (const p of [join(docs, "id_rsa"), join(docs, "link", "b.md"), `${docs}\\..\\other\\b.md`, join(root, "docs2", "c.md"), join(docs, "gone.md"), "a.md"]) expect(matchRead(p, rules), p).toBeNull();
  });
});
