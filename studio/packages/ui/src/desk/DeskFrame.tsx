import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DeskData, DeskInfo, DeskService, Session } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { onHostEvent, onHostReconnect } from "../host/events.js";
import { whiteboardTheme } from "../whiteboard/frame.js";
import { deskEvents, deskFrameDoc, type DeskFrameMessage } from "./frame.js";
import { checkOpen, deskRelative, deskWinShell, htmlTitle, unwrap } from "./windows/shell.js";
import { deskCall, pageService } from "./frameCall.js";
import { ServiceApproval, startForPage } from "./ServicesPanel.js";
import { dataFiles, DeskPageData } from "./data.js";

/**
 * An HTML page of the 工作台 in its frame, answering the frame's window.amo and passing on what changed in the folder,
 * in AMO and in its windows: page.html on the 工作台 page, and (R3-6, 12-03, plans/done/desk-windows.md) the page of a
 * 工作台窗口 (`windowId`), whose `path` is the 工作台 folder's or an absolute path anywhere on this computer — the same
 * sandbox, the same amo. A file of its own so both use this one. `restricted` (R3-17, windows/shell.ts restrictedWindow):
 * a window's page outside the 工作台 folder not given trust — write and say refused here, where its calls arrive (the
 * frame reaches the Host only through these messages). `front` (R3-21 A): the 工作台 page is kept behind the other pages;
 * its page goes on running there and hears amo.on("visible"). Every page, a restricted one too (it may read _amo/ anyway),
 * gets what _amo/ holds with its document: amo.data (R3-21 B, data.ts). amo.services (R3-21 D): a service the person has not
 * allowed yet is asked about in AMO's dialog here, over the frame.
 */
export function DeskFrame({ link, info, sessions, onOpen, path = "page.html", windowId, onTitle, restricted = false, front = true }: { link: HostLink; info: DeskInfo; /** For amo.window.open({ session }): there and not archived. */ sessions: readonly Session[]; onOpen(taskId: string, sessionId?: string): void; path?: string; windowId?: string; onTitle?(title: string): void; restricted?: boolean; front?: boolean }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [html, setHtml] = useState<string | null>(null);
  const [error, setError] = useState("");
  // Inside the 工作台 folder: read there, and loaded again when it changes; outside: read-only, looked at again when the
  // window gets the focus (the Host watches only the 工作台 folder).
  const rel = deskRelative(info.folder, path);
  const mtime = useRef<number | null>(null);
  const load = useCallback(() => {
    const read =
      rel !== null
        ? call(link, "GET /api/desk/file", {}, undefined, { path: rel })
        : call(link, "GET /api/desk/html", {}, undefined, { path, ...(mtime.current !== null ? { known: String(mtime.current) } : {}) });
    read
      .then((f) => {
        mtime.current = f.mtime;
        if (f.text !== null) setHtml(f.text);
        setError("");
      })
      .catch((err) => {
        if (windowId && err instanceof HostApiError && err.code === "not_found") return setError(`这个文件不在了：${path}`);
        setError(err instanceof HostApiError ? err.message : String(err));
      });
  }, [link, rel, path, windowId]);
  useEffect(load, [load, info.folder]);
  useEffect(() => onHostReconnect(load), [load]);
  useEffect(() => {
    if (rel !== null) return;
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, [rel, load]);
  // amo.data: read beside the page's HTML; the document waits for both, so the page's first script has it.
  const [hasData, setHasData] = useState(false);
  const linkNow = useRef(link);
  linkNow.current = link;
  const [data] = useState(() => new DeskPageData((files) => call(linkNow.current, "GET /api/desk/snapshot", {}, undefined, files ? { files: files.join(",") } : {}), (changed) => post({ type: "desk.event", event: "data", data: changed })));
  useEffect(() => void data.refresh(null).then(() => setHasData(true)), [data, link]);
  useEffect(() => onHostReconnect(() => void data.refresh(null)), [data]);
  const given = useRef<DeskData>({});
  const doc = useMemo(() => {
    if (html === null || !hasData) return null;
    given.current = data.current;
    return deskFrameDoc(html, whiteboardTheme(), data.current);
  }, [html, hasData, data]);
  const sessionsNow = useRef(sessions);
  sessionsNow.current = sessions;
  const titled = useRef(onTitle);
  titled.current = onTitle;
  useEffect(() => {
    if (html !== null) titled.current?.(htmlTitle(html));
  }, [html]);

  const post = (m: unknown) => frame.current?.contentWindow?.postMessage(m, "*");
  useEffect(
    () =>
      onHostEvent((e) => {
        if (e.type !== "desk.changed" || !e.paths.length) return;
        const { files, amo } = deskEvents(e.paths);
        // amo.data first: what a page draws from it on "amo" is already new.
        if (amo) void data.refresh(dataFiles(e.paths)).then(() => post({ type: "desk.event", event: "amo", paths: [] }));
        if (rel !== null && e.paths.includes(rel)) return load();
        if (files.length) post({ type: "desk.event", event: "files", paths: files });
      }),
    [load, rel, data],
  );
  // A service changed: amo.on("services") with all of them. Read again, as the event has no tokens; only the newest answer
  // is told.
  const servicesAsked = useRef(0);
  useEffect(() => {
    const tell = () => {
      const n = ++servicesAsked.current;
      call(link, "GET /api/desk/services")
        .then((list) => n === servicesAsked.current && post({ type: "desk.event", event: "services", data: list.map((s) => pageService(s, restricted)) }))
        .catch(() => undefined);
    };
    const offs = [onHostEvent((e) => void (e.type === "desk.services" && tell())), onHostReconnect(tell)];
    return () => offs.forEach((off) => off());
  }, [link, restricted]);
  // The approval a page's amo.services.start asks for: one at a time, only while the page is in front.
  const [asking, setAsking] = useState<{ s: DeskService; answer(ok: boolean): void } | null>(null);
  const askingNow = useRef<typeof asking>(null);
  const approval = useCallback((next: typeof asking) => {
    askingNow.current = next;
    setAsking(next);
  }, []);
  const frontNow = useRef(front);
  frontNow.current = front;
  const askPerson = useCallback(
    (s: DeskService) => {
      if (!frontNow.current) return Promise.reject(new Error("工作台页面现在不在前面，没法问你：切回来再启动"));
      if (askingNow.current) return Promise.reject(new Error(`正在等你答「${askingNow.current.s.title}」能不能启动`));
      return new Promise<boolean>((done) => approval({ s, answer: (ok) => (approval(null), done(ok)) }));
    },
    [approval],
  );
  useEffect(() => {
    if (!front) askingNow.current?.answer(false);
  }, [front]);
  // 深浅色 switched while the page is open: its variables follow (as a 白板 page's do).
  useEffect(() => {
    const mo = new MutationObserver(() => post({ type: "desk.theme", vars: whiteboardTheme() }));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => mo.disconnect();
  }, []);
  // Windows opened, closed, changed (the person pinned one, closed one): amo.on("window").
  useEffect(() => deskWinShell()?.onEvent((data) => post({ type: "desk.event", event: "window", data })), []);
  // What another window sent this page (amo.window.send, batch 3): amo.on("message"), { from, data }.
  useEffect(() => deskWinShell()?.onMessage((data) => post({ type: "desk.event", event: "message", data })), []);
  // The 工作台 page here (amo.window.send("page") reaches it) and gone (another page in front, page.html loaded again): the
  // windows it opened and did not pin go with it — as before it was kept (R3-21 A), though it still runs behind.
  useEffect(() => {
    if (windowId || doc === null || !front) return;
    void deskWinShell()?.pageHere();
    return () => void deskWinShell()?.pageGone();
  }, [windowId, doc, front]);
  // Behind another page, and in front again: amo.on("visible"). Loaded while behind (page.html changed): told once loaded.
  const told = useRef(front);
  const tellFront = () => {
    told.current = front;
    post({ type: "desk.event", event: "visible", data: front });
  };
  const loaded = () => {
    // What changed between making the document and its script listening.
    const late = data.since(given.current);
    if (Object.keys(late).length) post({ type: "desk.event", event: "data", data: late });
    if (!front) tellFront();
  };
  useEffect(() => {
    if (told.current === front) return;
    tellFront();
    // amo.open pressed in the page leaves the keyboard in it.
    if (!front && document.activeElement === frame.current) frame.current?.blur();
  }, [front]);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow || !e.data) return;
      const m = e.data as DeskFrameMessage;
      if (m.type === "desk.error") return setError(`页面的脚本出错了：${m.message}`);
      if (m.type !== "desk.call") return;
      const op = m.op;
      const answer = (p: Promise<unknown>) =>
        p.then(
          (value) => post({ type: "desk.result", id: m.id, ok: true, value }),
          (err) => post({ type: "desk.result", id: m.id, ok: false, error: err instanceof Error ? err.message : String(err) }),
        );
      answer(
        deskCall(op, restricted, {
          read: (path) => call(link, "GET /api/desk/file", {}, undefined, { path }),
          write: (path, text) => call(link, "PUT /api/desk/file", {}, { path, text }),
          list: (dir) => call(link, "GET /api/desk/list", {}, undefined, { dir }),
          say: (text) => call(link, "POST /api/desk/say", {}, { text }),
          open: onOpen,
          services: () => call(link, "GET /api/desk/services"),
          startService: (name) => startForPage(link, name, askPerson),
          stopService: (name) => call(link, "POST /api/desk/services/:name/stop", { name }),
          win: (o) => windowOp(link, info.folder, sessionsNow.current, o),
        }),
      );
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [link, onOpen, info.folder, restricted, askPerson]);

  return (
    <div className="desk-frame">
      {error && (
        <div className="desk-error" role="alert" data-testid="desk-frame-error">
          {error}
        </div>
      )}
      {doc !== null && <iframe ref={frame} onLoad={loaded} sandbox="allow-scripts allow-forms allow-modals" srcDoc={doc} title={windowId ? "工作台窗口" : "工作台页面"} data-testid="desk-frame" />}
      {asking && <ServiceApproval key={asking.s.name} s={asking.s} onAnswer={asking.answer} />}
    </div>
  );
}

/** amo.window.*: checked here, the file looked for, then asked of the shell (which checks it all again). */
async function windowOp(link: HostLink, folder: string, sessions: readonly Session[], op: { op: string; [k: string]: unknown }): Promise<unknown> {
  const shell = deskWinShell();
  if (!shell) throw new Error("这里开不了窗口：要在 AMO Studio 里（浏览器里打开的界面没有窗口）");
  const id = typeof op.id === "string" ? op.id : null;
  // There and readable (the session there, not archived), before a window opens on nothing.
  const lookFor = async (what: { path: string } | { session: string }) => {
    if ("session" in what) {
      const s = sessions.find((x) => x.id === what.session);
      if (!s) throw new Error(`没有这个会话：${what.session}`);
      if (s.archivedAt) throw new Error(`这个会话归档了：${s.title || what.session}`);
      return;
    }
    const rel = deskRelative(folder, what.path);
    await (rel !== null ? call(link, "GET /api/desk/file", {}, undefined, { path: rel }) : call(link, "GET /api/desk/html", {}, undefined, { path: what.path }));
  };
  if (op.op === "win.open") {
    await lookFor(checkOpen(op.spec));
    return unwrap(shell.open(op.spec));
  }
  if (op.op === "win.close") return unwrap(shell.close(id));
  if (op.op === "win.focus") return unwrap(shell.focus(id ?? ""));
  if (op.op === "win.update") {
    const patch = op.patch as { path?: unknown; session?: unknown } | undefined;
    if (patch && (patch.path !== undefined || patch.session !== undefined)) await lookFor(checkOpen({ path: patch.path, session: patch.session }));
    return unwrap(shell.update(id, op.patch));
  }
  if (op.op === "win.list") return unwrap(shell.list());
  if (op.op === "win.self") return unwrap(shell.self());
  if (op.op === "win.send") return unwrap(shell.send(id ?? "", op.data));
  throw new Error(`amo.window 没有 ${op.op.slice(4)}`);
}
