// postinstall (2026-12-18, 自动打包 AMO Studio 0.9.152 停在「单测」): since Electron 44 `npm ci` leaves the electron
// package without its binary; the first `require("electron")` downloads it. After the 打包目录's `npm ci` that first
// require was dsh-asar.test.ts's, in the middle of the unit tests, and the freshly unpacked electron.exe's first start
// (Windows scans a new 246 MB exe) took longer than the test's 30 s, its retry too. Fetch it and start it once here,
// where nothing waits on a clock. Never fails the install: whatever goes wrong, the old lazy download is still there.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

if (process.platform === "win32" && !process.env.ELECTRON_SKIP_BINARY_DOWNLOAD) {
  try {
    const exe = createRequire(import.meta.url)("electron");
    const t = Date.now();
    const res = spawnSync(exe, ["-e", "0"], { stdio: "ignore", windowsHide: true, timeout: 180_000, env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } });
    const s = ((Date.now() - t) / 1000).toFixed(1);
    console.log(res.error ? `Electron 第一次启动没成功（${res.error.message}，${s} 秒），用到时再说` : `Electron 已就绪（第一次启动 ${s} 秒）`);
  } catch (err) {
    console.log(`Electron 没装好（${err?.message ?? err}），用到时再下载`);
  }
}
