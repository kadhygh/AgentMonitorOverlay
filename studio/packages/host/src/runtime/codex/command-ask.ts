import type { PermissionShell } from "@amo-studio/protocol";

// 审批规则 (R5-3): the command a Codex approval is about, when the request is for that command and nothing more.

/** Codex starts commands through a shell it names by path; the model can name one too, so only Windows' own count. */
const WRAPPED = /^(?:"(?:[a-z]:\\windows\\system32\\windowspowershell\\v1\.0|[a-z]:\\program files\\powershell\\[\w.-]+)\\(?:powershell|pwsh)\.exe"|(?:powershell|pwsh)(?:\.exe)?)\s+(?:-NoProfile\s+)?-Command\s+(?:'([^']*)'|([\w./:=-]+))$/i;

/**
 * The text as its shell reads it. `shell` null: not wrapped. Null for what the person has to see: network or other
 * extra access, input for a running command, part of a command, or a wrapper whose quoting is not plain.
 */
export function codexCommand(params: Record<string, unknown>): { text: string; shell: PermissionShell | null; cwd?: string } | null {
  if (typeof params.command !== "string" || (params.kind !== undefined && params.kind !== "command")) return null;
  if (params.networkApprovalContext || params.additionalPermissions || params.approvalId) return null;
  if (Array.isArray(params.proposedNetworkPolicyAmendments) && params.proposedNetworkPolicyAmendments.length) return null;
  if (params.environmentId && params.environmentId !== "local") return null;
  const command = params.command.trim();
  const cwd = typeof params.cwd === "string" ? { cwd: params.cwd } : {};
  const inner = WRAPPED.exec(command);
  if (inner) return { text: inner[1] ?? inner[2]!, shell: "powershell", ...cwd };
  // Another wrapper, or one quoted in a way not read here.
  return /^["']|^\S*(?:powershell|pwsh|cmd|bash|sh)(?:\.exe)?\s/i.test(command) ? null : { text: command, shell: null, ...cwd };
}
