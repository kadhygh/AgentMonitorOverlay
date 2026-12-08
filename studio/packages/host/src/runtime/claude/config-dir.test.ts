import { afterEach, expect, it } from "vitest";
import { withConfigDir } from "./transcripts.js";

const own = process.env.CLAUDE_CONFIG_DIR;
afterEach(() => {
  if (own === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = own;
});

// R4-18 (2026-12-08): two overlapping read each other's dir, and the Host was left with one of them.
it("two at once each read their own config dir, and the Host's own is back after, a failure too", async () => {
  for (const before of [undefined, "C:/mine"]) {
    if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = before;
    const read = (dir: string, ms: number, fail = false) =>
      withConfigDir({ dir, login: "local", explicit: true }, async () => {
        const first = process.env.CLAUDE_CONFIG_DIR;
        await new Promise((r) => setTimeout(r, ms));
        if (fail) throw new Error("unreadable");
        return [first, process.env.CLAUDE_CONFIG_DIR];
      });
    const [a, b, c] = await Promise.allSettled([read("C:/a", 30), read("C:/b", 5, true), read("C:/c", 10)]);
    expect(a).toEqual({ status: "fulfilled", value: ["C:/a", "C:/a"] });
    expect(b.status).toBe("rejected");
    expect(c).toEqual({ status: "fulfilled", value: ["C:/c", "C:/c"] });
    expect(process.env.CLAUDE_CONFIG_DIR).toBe(before);
  }
});
