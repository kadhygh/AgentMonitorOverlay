/// <reference lib="dom" />
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron, expect, type ElectronApplication, type Locator, type Page } from "@playwright/test";
import type { SessionItem, StateSnapshot } from "@amo-studio/protocol";
import { programLaunch } from "./packed.js";
import { fakeAcpAgent, fakeAgyAgent, keepStudioPort, MOCK_MODEL_CATALOG, removeTempDir, startMockAnthropic, startMockModel, type ClaudeMockServer, type MockModelServer } from "@amo-studio/testkit";

// Launch helper for Studio end-to-end tests: temp data dir, hidden window, attached Host on an ephemeral port, and by
// default the mock model as the only model (no budget, no real Codex home).

const here = dirname(fileURLToPath(import.meta.url));
export const studioRoot = resolve(here, "..", "..");

export interface Studio {
  app: ElectronApplication;
  page: Page;
  dataDir: string;
  /** Temp root; `workspace(name)` dirs live here. */
  root: string;
  mock: MockModelServer | null;
  claudeMock: ClaudeMockServer | null;
  /** Creates an empty project dir under the sandbox root. */
  workspace(name: string): string;
  /** Calls the Host API directly (setup and assertions), with the token from the data dir. */
  api<T = unknown>(method: string, path: string, body?: unknown): Promise<T>;
  /** `keepData` leaves the temp root in place so a second launch can reuse it (`launchStudio({ root })`). */
  close(options?: { keepData?: boolean }): Promise<void>;
}

export async function launchStudio(
  options: {
    mockModel?: boolean;
    env?: Record<string, string>;
    root?: string;
    /** Behave as the portable build in this folder, with its saved data dir. */
    portable?: { dir: string; dataDir: string };
    /**
     * 工作步骤展示. Tests default to "verbose" (every work row shown, turns never fold) so they can reach tool rows and
     * answered approvals directly; chat-experience.spec.ts covers the folding views.
     */
    transcriptView?: "compact" | "standard" | "detailed" | "verbose";
    /** Whether the task page's right column (进度、批注…) starts shown; true unless a spec checks the default. */
    taskSidebar?: boolean;
    /** Adds the 「Mock DSH」 model, whose sessions run the scripted ACP agent (stage 17). */
    dsh?: boolean;
    /** Adds the Gemini (Antigravity) channel, whose sessions run the scripted stand-in for agy (2026-11-24). */
    agy?: boolean;
    /** Focus starts folded to its tile, as for people (2026-11-10); the specs that work in its panel start it open. */
    focusCollapsed?: boolean;
    /**
     * The page to start on (2026-12-01): the task list is the home page now; the specs written for the board before it
     * start there ("board", the default), task-list.spec.ts on the list.
     */
    home?: "list" | "board";
  } = {},
): Promise<Studio> {
  const root = options.root ?? mkdtempSync(join(tmpdir(), "amo-studio-e2e-"));
  const dataDir = options.portable?.dataDir ?? join(root, "data");
  const codexHome = join(root, "codex-home");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(codexHome, { recursive: true });
  // No plugin marketplace sync (2026-11-05): with a fresh CODEX_HOME every Codex app-server the test starts clones
  // github.com/openai/plugins in the background, and that git inherits the Electron process's stdio. When GitHub is
  // slow it outlives the app, so app.close() (which waits for those pipes to close) hung for the whole 90 s afterEach
  // timeout. The same switch as server-manager.test.ts.
  writeFileSync(join(codexHome, "config.toml"), "[features]\nplugins = false\n");
  // A Host on a port the spec names (nav-order.spec.ts reopens Studio at its first Host's address, 2026-12-03 R3-8): the
  // mocks below take theirs in this worker's slice of the spare range, and must not take that one first.
  const fixedPort = Number(options.env?.AMO_STUDIO_PORT);
  const letGo = fixedPort > 0 ? keepStudioPort(fixedPort) : () => undefined;
  const [mock, claudeMock] = await (async (): Promise<[MockModelServer | null, ClaudeMockServer | null]> => {
    try {
      return options.mockModel === false ? [null, null] : [await startMockModel(), await startMockAnthropic()];
    } finally {
      letGo();
    }
  })();
  const mockEnv: Record<string, string> = mock
    ? {
        AMO_STUDIO_TEST_PROVIDER_URL: mock.baseUrl,
        AMO_STUDIO_TEST_CATALOG: MOCK_MODEL_CATALOG,
        AMO_STUDIO_TEST_CODEX_HOME: codexHome,
        ...(claudeMock ? { AMO_STUDIO_TEST_CLAUDE_URL: claudeMock.baseUrl } : {}),
        ...(options.dsh ? { AMO_STUDIO_TEST_DSH_AGENT: fakeAcpAgent().args[0]! } : {}),
        ...(options.agy ? { AMO_STUDIO_TEST_AGY_AGENT: fakeAgyAgent().args[0]! } : {}),
      }
    : {};
  // A fixed port taken in the moment between the first Host letting it go and this one listening (R3-23, 2026-12-06):
  // another folder's vitest takes free ports anywhere in 47950–47999, and once in 48 runs with three such takers it took
  // this one (host.log: listen EADDRINUSE). Studio then says the port is taken (after waiting 2.5 s for it) and, in
  // tests, quits; launched again, a few times, only when this launch's host.log says that port was taken — every other
  // failure fails the test as before.
  const hostLog = join(dataDir, "host.log");
  const logSize = () => statSync(hostLog, { throwIfNoEntry: false })?.size ?? 0;
  const portTaken = (from: number) => {
    let text: string;
    try {
      text = readFileSync(hostLog).subarray(from).toString("utf8");
    } catch {
      return false;
    }
    return text.includes(`端口 ${fixedPort} 被别的程序占用`) || new RegExp(`EADDRINUSE[^\\n]*:${fixedPort}\\b`).test(text);
  };
  for (let attempt = 1; ; attempt++) {
    const from = logSize();
    try {
      return await openStudio();
    } catch (err) {
      if (!(fixedPort > 0 && attempt < 4 && portTaken(from))) throw err;
      console.warn(`launchStudio: port ${fixedPort} was taken by another program (host.log); launching again (${attempt})`);
      await new Promise((r) => setTimeout(r, 1000));
    }
  }

  async function openStudio(): Promise<Studio> {
    const app = await _electron.launch({
      ...programLaunch("app", join(studioRoot, "packages", "app", "dist", "main.js")),
      env: {
        ...withoutDataDir(process.env),
        AMO_STUDIO_TEST: "1",
        // This machine may have the DeepSeek Harness desktop app; tests set up their own DSH.
        AMO_STUDIO_DSH_DESKTOP: "",
        ...(options.portable ? { AMO_STUDIO_PORTABLE_DIR: options.portable.dir } : { AMO_STUDIO_DATA_DIR: dataDir }),
        AMO_STUDIO_PORT: "0",
        // The AMO platform's shared files (account.json, device.json…) of the test, never this machine's own: a login there
        // would connect the test's Host to the real team server (远程, 2026-10-29).
        AMO_HOME: join(root, "amo-home"),
        AMO_LOCAL_HOME: join(root, "amo-local"),
        ...mockEnv,
        ...options.env,
      },
    });
    try {
      return await ready(app);
    } catch (err) {
      // Gone already when its port was taken (in tests Studio quits then); closed before it is launched again.
      if (fixedPort > 0) await app.close().catch(() => undefined);
      throw err;
    }
  }

  async function ready(app: ElectronApplication): Promise<Studio> {
    const page = await app.firstWindow();
    await page.waitForLoadState("domcontentloaded");
    await page.evaluate(
      ({ view, sidebar, focusCollapsed }) => {
        localStorage.setItem("amo.transcriptView", view);
        window.dispatchEvent(new CustomEvent("amo:transcript-view", { detail: view }));
        // The task page's right column is off for people by default; most specs work in it, so it starts on here.
        localStorage.setItem("amo.taskSidebar", sidebar ? "1" : "0");
        localStorage.setItem("amo.focusCollapsed", focusCollapsed ? "1" : "0");
      },
      { view: options.transcriptView ?? "verbose", sidebar: options.taskSidebar ?? true, focusCollapsed: options.focusCollapsed ?? false },
    );
    // Only from the list: a relaunch that comes back to a task or the canvas stays there.
    if ((options.home ?? "board") === "board") {
      const tabs = page.locator(".view-tabs");
      await expect(tabs.getByRole("button", { name: "看板", exact: true })).toBeEnabled();
      // Saved as the place left and reloaded rather than clicked: a click would be a step that 后退 goes back over.
      if ((await tabs.getByRole("button", { name: "列表", exact: true }).getAttribute("aria-current")) === "page") {
        await page.evaluate(() => {
          const saved = JSON.parse(localStorage.getItem("amo.lastPlace") ?? "{}") as { scope?: unknown };
          localStorage.setItem("amo.lastPlace", JSON.stringify({ view: { kind: "board" }, scope: saved.scope ?? { kind: "all" } }));
        });
        await page.reload();
        await expect(tabs.getByRole("button", { name: "看板", exact: true })).toHaveAttribute("aria-current", "page");
        // R6-12 (2026-12-14): the tabs show the saved place while the page is still connecting to the Host too, with the
        // placeholder 「正在连接 Host…」 standing in the footer under the same test id `host-status` — a click on it right
        // after this did nothing and the 额度 list never opened (settings.spec 「额度栏 A」, 3 of 24 on master). Enabled
        // means connected, as before the reload.
        await expect(tabs.getByRole("button", { name: "看板", exact: true })).toBeEnabled();
      }
    }

    async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
      const info = JSON.parse(readFileSync(join(dataDir, "host.json"), "utf8")) as { url: string };
      const token = readFileSync(join(dataDir, "host-token"), "utf8").trim();
      const res = await fetch(`${info.url}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const data = (await res.json()) as T;
      if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${JSON.stringify(data)}`);
      return data;
    }

    return {
      app,
      page,
      dataDir,
      root,
      mock,
      claudeMock,
      workspace(name) {
        const dir = join(root, "workspaces", name);
        mkdirSync(dir, { recursive: true });
        return dir;
      },
      api,
      close: async ({ keepData = false } = {}) => {
        await app.close();
        await mock?.close();
        await claudeMock?.close();
        if (!keepData) removeTempDir(root);
      },
    };
  }
}

/** The environment without a data dir, so a portable launch picks its own. */
export function withoutDataDir(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined && k !== "AMO_STUDIO_DATA_DIR") out[k] = v;
  return out;
}

/** Launches the app as the portable build's first run (setup window only; it exits once setup is done). */
export async function launchFirstRun(portableDir: string): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await _electron.launch({
    ...programLaunch("app", join(studioRoot, "packages", "app", "dist", "main.js")),
    env: { ...withoutDataDir(process.env), AMO_STUDIO_TEST: "1", AMO_STUDIO_PORTABLE_DIR: portableDir },
  });
  return { app, page: await app.firstWindow() };
}

/** Which window: the workbench, the Focus window (#focus), the scratchpad window (#scratchpad), a Git Review window (#review?…), the file marks window (#marks…) or a viewer window (#viewer?…). */
export type WindowKind = "main" | "focus" | "scratchpad" | "review" | "marks" | "viewer" | "canvas-mini" | "plan" | "round" | "cowork-start" | "desk-win";

/** Saves a PNG of the (hidden) main window, or another window, to studio/screenshots/<stage>/<name>.png. */
/** 分支 (2026-11-10): from ⋯ at the latest turn, with the dialog as it opens (a fork under the session). */
export async function forkLatest(page: Page): Promise<void> {
  await page.getByTestId("session-more").click();
  await page.getByTestId("session-fork").click();
  await expect(page.getByTestId("fork-submit")).toBeEnabled();
  await page.getByTestId("fork-submit").click();
  await expect(page.getByTestId("fork-dialog")).toHaveCount(0);
}

export async function screenshot(app: ElectronApplication, stage: string, name: string, page?: Page, which: WindowKind = "main"): Promise<string> {
  if (page) await settlePaint(page);
  // Entrance animations (popups, notices) finish first; endless ones (spinners) are left alone. At most 2 s: one in a
  // turn just scrolled out of view is paused there (content-visibility) and would never finish (2026-10-24).
  if (page)
    await page.evaluate(() =>
      Promise.race([
        Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))),
        new Promise((r) => setTimeout(r, 2000)),
      ]),
    );
  // Several windows of a kind (viewers): the one showing `page`.
  const exact = page && which !== "main" ? page.url() : null;
  const base64 = await app.evaluate(async ({ BrowserWindow }, [kind, url]) => {
    const kindOf = (url: string) => (url.endsWith("#focus") ? "focus" : url.endsWith("#scratchpad") ? "scratchpad" : url.includes("#review") ? "review" : url.includes("#marks") ? "marks" : url.includes("#viewer") ? "viewer" : url.includes("#canvas-mini") ? "canvas-mini" : url.includes("#plan") ? "plan" : url.includes("#round") ? "round" : url.includes("#cowork-start") ? "cowork-start" : url.includes("#desk-win") ? "desk-win" : "main");
    const all = BrowserWindow.getAllWindows();
    const win = (url && all.find((w) => w.webContents.getURL() === url)) || all.find((w) => kindOf(w.webContents.getURL()) === kind)!;
    return (await win.webContents.capturePage()).toPNG().toString("base64");
  }, [which, exact] as const);
  const file = join(studioRoot, "screenshots", stage, `${name}.png`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, Buffer.from(base64, "base64"));
  return file;
}

/** Window state used to assert the red line: test windows never take focus and stay off every display. */
export function windowState(app: ElectronApplication, which: WindowKind = "main") {
  return app.evaluate(({ BrowserWindow, screen }, kind) => {
    const kindOf = (url: string) => (url.endsWith("#focus") ? "focus" : url.endsWith("#scratchpad") ? "scratchpad" : url.includes("#review") ? "review" : url.includes("#marks") ? "marks" : url.includes("#viewer") ? "viewer" : url.includes("#canvas-mini") ? "canvas-mini" : url.includes("#plan") ? "plan" : url.includes("#round") ? "round" : url.includes("#cowork-start") ? "cowork-start" : url.includes("#desk-win") ? "desk-win" : "main");
    const win = BrowserWindow.getAllWindows().find((w) => kindOf(w.webContents.getURL()) === kind)!;
    const b = win.getBounds();
    const onScreen = screen.getAllDisplays().some((d) => {
      const a = d.bounds;
      return b.x < a.x + a.width && b.x + b.width > a.x && b.y < a.y + a.height && b.y + b.height > a.y;
    });
    return {
      visible: win.isVisible(),
      focused: win.isFocused(),
      anyFocused: BrowserWindow.getFocusedWindow() !== null,
      onScreen,
      focusable: win.isFocusable(),
      alwaysOnTop: win.isAlwaysOnTop(),
    };
  }, which);
}

/**
 * Clicks what closes its own window, and waits for the window to be gone. The window can go before Playwright hears that
 * the click was done: the click then fails with 「Target page … has been closed」 though it did its work (R4-4, 2026-12-07:
 * 1 of 480 ×s of 书签's window). Only a click already under way is forgiven: a window gone before it still fails.
 */
export async function clickClosing(win: Page, target: Locator): Promise<void> {
  const closed = win.waitForEvent("close");
  await target.click().catch((err: Error) => {
    if (!/has been closed[^]*performing click action/.test(err.message)) throw err;
  });
  await closed;
}

/** Waits until the renderer has painted the current state, so capturePage does not return a stale frame. */
export async function settlePaint(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
}

/**
 * Shows the main window, without taking focus. Tests keep it hidden, where every turn is drawn; shown, as for a person,
 * turns off screen are drawn only once in view and stand in at 300px before (chat.css), which jumps must follow.
 */
export async function showMainWindow(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().includes("#"))?.showInactive());
}

/** A long message (the mock model echoes it back): a turn far taller than the 300px of a turn not drawn yet. */
export const longTurn = (n: number) => [`第 ${n} 轮`, ...Array.from({ length: 40 }, (_, i) => `第 ${n} 轮第 ${i + 1} 段，一段占一行的说明文字。`)].join("\n\n");

/** 书签说明 (2026-10-20): the note asked for when a bookmark is added, filled (or left empty) and confirmed. */
export async function confirmBookmarkNote(page: Page, note = ""): Promise<void> {
  const dialog = page.getByTestId("bookmark-note");
  await expect(dialog).toBeVisible();
  if (note) await dialog.getByTestId("bookmark-note-text").fill(note);
  await dialog.getByTestId("bookmark-note-ok").click();
  await expect(dialog).toHaveCount(0);
}

/**
 * Waits for the session's turn to be over, with `replies` replies in all. Its reply shows a moment before the turn ends: a
 * message sent on seeing it goes into that turn, where Codex does not have the tools amo_tools just loaded (it lists them
 * from the next one) — topic-groups' question never came (R4-36, 2026-12-09: 11 of 12 when sent at once).
 */
export async function turnOver(studio: Studio, sessionId: string, replies: number): Promise<void> {
  const now = async () => {
    const session = (await studio.api<StateSnapshot>("GET", "/api/state")).sessions.find((s) => s.id === sessionId);
    const items = await studio.api<SessionItem[]>("GET", `/api/sessions/${sessionId}/items`);
    return { running: session?.status === "running", replies: items.filter((i) => i.type === "agent" && !i.streaming).length };
  };
  await expect.poll(now, { timeout: 60_000 }).toEqual({ running: false, replies });
}
