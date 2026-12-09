import type { Id, Timestamp } from "./entities.js";

// 审批规则 (R5-3, 2026-12-09, plans/permissions.md): when a model asks whether it may run a command, the Host looks at the
// rules the person saved first and approves what they allow. Only the person makes rules: no MCP tool writes them.

export type PermissionShell = "bash" | "powershell";

/**
 * How a rule reads its `text`. `prefix`: the command's first words, anything after them. `exact`: the command as
 * written. `script`: an interpreter and a script's full path, any arguments. `read`: reading files in a folder (Gemini
 * asks for files outside its project). `workflow`: Gemini's run_workflow of the script file at that full path, any
 * arguments (the lead, 2026-12-09: the person's workflows are saved files; one written on the spot is asked about).
 * A `script` rule and a `workflow` rule of the same file are two things: one does not let the other through.
 */
export type PermissionRuleKind = "prefix" | "exact" | "script" | "read" | "workflow";

export interface PermissionRule {
  id: Id;
  effect: "allow" | "ask";
  kind: PermissionRuleKind;
  text: string;
  /** The project it is for (PermissionProject.key); null: 全局. */
  project: string | null;
  enabled: boolean;
  /** 全局 允许: the projects it is switched off in. */
  offIn: string[];
  createdAt: Timestamp;
  used: number;
  lastUsedAt?: Timestamp;
  /** The last request it let through. */
  lastText?: string;
}

/** A group of 总是问我 that Studio brings: can be switched off, not deleted. */
export interface PermissionGroup {
  id: string;
  label: string;
  description: string;
  enabled: boolean;
}

/** A project as rules see it: one per git repository (its worktrees share the rules), else one per folder. */
export interface PermissionProject {
  key: string;
  label: string;
  /** The folders of Studio's projects that are this one. */
  paths: string[];
}

export interface PermissionsState {
  rules: PermissionRule[];
  groups: PermissionGroup[];
  projects: PermissionProject[];
}

export interface PermissionRuleInput {
  effect: "allow" | "ask";
  kind: PermissionRuleKind;
  text: string;
  project: string | null;
}

/** What could be saved for one command of a request; the first choice is the suggested one. */
export interface PermissionProposalPart {
  raw: string;
  /** `note`: what the person should know before saving this one (a program not known to only read, git's settings). */
  choices: { kind: PermissionRuleKind; text: string; note?: string }[];
}

/** 「这类以后都允许…」 on an approval card. `why`: nothing can be saved for this request, and the reason. */
export interface PermissionProposal {
  project: PermissionProject | null;
  projects: PermissionProject[];
  parts: PermissionProposalPart[];
  why?: string;
}

/** 试一条命令. */
export interface PermissionTrial {
  allowed: boolean;
  why: string;
  rules: PermissionRuleRef[];
}

/** The rule that let a request through, as its row in the conversation names it. */
export interface PermissionRuleRef {
  id: Id;
  label: string;
}

/** A rule as people read it: 「git diff …」. */
export function permissionRuleLabel(rule: { kind: PermissionRuleKind; text: string }): string {
  return rule.kind === "exact" ? rule.text : rule.kind === "read" ? `读 ${rule.text}` : rule.kind === "workflow" ? `工作流 ${rule.text} …` : `${rule.text} …`;
}

export interface PermissionRoutes {
  "GET /api/permissions": { req: void; res: PermissionsState };
  /** Saves all or none. `approval`: the request they were made from; it is approved, and so are waiting ones they allow. */
  "POST /api/permissions/rules": { req: { rules: PermissionRuleInput[]; approval?: { sessionId: Id; approvalId: string } }; res: PermissionsState };
  "PATCH /api/permissions/rules/:id": { req: { enabled?: boolean; offIn?: string[]; rule?: PermissionRuleInput }; res: PermissionsState };
  "DELETE /api/permissions/rules/:id": { req: void; res: PermissionsState };
  "PATCH /api/permissions/groups/:id": { req: { enabled: boolean }; res: PermissionsState };
  "POST /api/permissions/try": { req: { command: string; project: string | null; shell?: PermissionShell }; res: PermissionTrial };
  "GET /api/sessions/:id/approvals/:approvalId/proposal": { req: void; res: PermissionProposal };
}
