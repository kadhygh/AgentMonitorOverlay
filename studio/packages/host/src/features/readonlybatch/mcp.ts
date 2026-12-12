import { writeAsync, type AmoTool, type ToolContext } from "../../mcp/tool-kit.js";
import { readOnlyBatchInput } from "./service.js";

export function readonlyBatchTools({ service, caller, starting }: ToolContext): AmoTool[] {
  if (!(caller ? service.readonlyBatch.offered(caller.sessionId) : starting && service.readonlyBatch.eligible(starting))) return [];
  return [{
    name: "readonly_batch",
    title: "批量只读文件操作",
    description: "Batch up to 4 read-only operations in order. Use project-relative paths with forward slashes. read: whole file or startLine/endLine range; search: literal query in one named file; files: list a folder ('.' for project root). Reads use Host memory only. No Git or shell. Every item needs its existing approval rule; if any is not allowed, none run and use native Codex tools. Do not retry completed items. Output capped at 16 KiB per item and 64 KiB total; truncated reads say to continue natively.",
    inputSchema: readOnlyBatchInput.shape,
    readOnly: true,
    autoApprove: false,
    approvalNote: () => "在当前项目运行只读文件操作；每项仍须通过现有审批规则。",
    run: (args, signal) => writeAsync(caller, (c) => service.readonlyBatch.run(c.sessionId, args, signal)),
  }];
}
