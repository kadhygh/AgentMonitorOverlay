import { describe, expect, it } from "vitest";
import { codexCommand } from "./command-ask.js";

// 审批规则 (R5-3): which Codex approvals a rule may answer, and the command as its shell reads it.

const PS = String.raw`"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe"`;

describe("codexCommand", () => {
  it("unwraps Windows PowerShell's own wrapper, and takes a plain command as it is", () => {
    expect(codexCommand({ command: `${PS} -Command 'git diff --stat'`, cwd: "C:/w" })).toEqual({ text: "git diff --stat", shell: "powershell", cwd: "C:/w" });
    expect(codexCommand({ command: `${PS} -NoProfile -Command 'Select-String "a b" x.md'` })).toEqual({ text: 'Select-String "a b" x.md', shell: "powershell" });
    expect(codexCommand({ command: "pwsh -Command git" })).toEqual({ text: "git", shell: "powershell" });
    expect(codexCommand({ command: "git status" })).toEqual({ text: "git status", shell: null });
  });

  it.each([
    [{ command: String.raw`"C:\evil\powershell.exe" -Command 'git diff'` }],
    [{ command: `${PS} -Command "git diff"` }],
    [{ command: `${PS} -Command 'git diff' 'x'` }],
    [{ command: `${PS} -EncodedCommand ZwBpAHQA` }],
    [{ command: String.raw`"C:\Windows\system32\cmd.exe" /c 'git diff'` }],
    [{ command: "bash -lc 'git diff'" }],
    [{ command: "git diff", networkApprovalContext: { host: "x" } }],
    [{ command: "git diff", additionalPermissions: { network: true } }],
    [{ command: "git diff", approvalId: "sub-1" }],
    [{ command: "git diff", kind: "stdin" }],
    [{ command: "git diff", proposedNetworkPolicyAmendments: [{ host: "x" }] }],
    [{ command: "git diff", environmentId: "remote" }],
    [{ command: null }],
  ])("leaves to the person: %j", (params) => expect(codexCommand(params as Record<string, unknown>)).toBeNull());
});
