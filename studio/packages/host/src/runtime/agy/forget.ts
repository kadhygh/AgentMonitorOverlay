import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";

/**
 * Deletes a conversation of agy's (R4-19) with its own command, which takes only the ids it is given (1.5.20, tried
 * 2026-12-08: none, or one it does not know, is an error and deletes nothing). It leaves the agent's notes (brain/<id>),
 * so those go here. `ref`: the conversation's id, or `<parent>/agent/<id>` for a workflow's agent.
 */
export async function forgetAgyConversation(geminiDir: string, ref: string, run: (args: string[]) => Promise<unknown>): Promise<void> {
  const id = ref.split("/").at(-1)!;
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return;
  const dir = join(geminiDir, "antigravity-cli");
  const file = join(dir, "conversations", `${id}.db`);
  if (existsSync(file)) await run(["conversations", "clean", "--yes", id]);
  if (existsSync(file)) throw new Error("agy did not delete the conversation");
  rmSync(join(dir, "brain", id), { recursive: true, force: true });
}
