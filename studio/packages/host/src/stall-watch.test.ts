import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect, it } from "vitest";

// R4-11 (2026-12-08): a Host held for good left nothing in host.log. In a process of its own: its main thread is held.
it("says from another thread where a held event loop is, and lets it go on", async () => {
  const script = `
    import { watchStalls } from ${JSON.stringify(new URL("./stall-watch.ts", import.meta.url).href)};
    setInterval(watchStalls({ afterSeconds: [2] }), 100);
    function copyRows() { for (const end = Date.now() + 6000; Date.now() < end; ); }
    setTimeout(() => { copyRows(); console.log("went on"); setTimeout(() => process.exit(0), 300); }, 500);`;
  const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", script], { timeout: 30_000, windowsHide: true });
  expect(stdout).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d Host has been held for 2 s, in: copyRows /m);
  expect(stdout.trim().endsWith("went on")).toBe(true);
}, 40_000);
