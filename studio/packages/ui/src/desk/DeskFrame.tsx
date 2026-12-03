import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DeskInfo } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { onHostEvent, onHostReconnect } from "../host/events.js";
import { whiteboardTheme } from "../whiteboard/frame.js";
import { deskEvents, deskFrameDoc, type DeskFrameMessage } from "./frame.js";

/**
 * page.html in its frame, answering the frame's window.amo and passing on what changed in the folder and in AMO. A file
 * of its own (12-03, plans/desk-windows.md) so the 工作台窗口 can show their HTML in the same frame with the same amo.
 */
export function DeskFrame({ link, info, onOpen }: { link: HostLink; info: DeskInfo; onOpen(taskId: string, sessionId?: string): void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [html, setHtml] = useState<string | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => {
    call(link, "GET /api/desk/file", {}, undefined, { path: "page.html" })
      .then((f) => {
        setHtml(f.text);
        setError("");
      })
      .catch((err) => setError(err instanceof HostApiError ? err.message : String(err)));
  }, [link]);
  useEffect(load, [load, info.folder]);
  useEffect(() => onHostReconnect(load), [load]);
  const doc = useMemo(() => (html === null ? null : deskFrameDoc(html, whiteboardTheme())), [html]);

  const post = (m: unknown) => frame.current?.contentWindow?.postMessage(m, "*");
  useEffect(
    () =>
      onHostEvent((e) => {
        if (e.type !== "desk.changed" || !e.paths.length) return;
        const { page, files, amo } = deskEvents(e.paths);
        if (page) return load();
        if (files.length) post({ type: "desk.event", event: "files", paths: files });
        if (amo) post({ type: "desk.event", event: "amo", paths: [] });
      }),
    [load],
  );
  // 深浅色 switched while the page is open: its variables follow (as a 白板 page's do).
  useEffect(() => {
    const mo = new MutationObserver(() => post({ type: "desk.theme", vars: whiteboardTheme() }));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => mo.disconnect();
  }, []);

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
      const str = (v: unknown) => (typeof v === "string" ? v : "");
      if (op.op === "read") answer(call(link, "GET /api/desk/file", {}, undefined, { path: str(op.path) }));
      else if (op.op === "write") answer(call(link, "PUT /api/desk/file", {}, { path: str(op.path), text: str(op.text) }));
      else if (op.op === "list") answer(call(link, "GET /api/desk/list", {}, undefined, { dir: str(op.dir) }));
      else if (op.op === "say") answer(call(link, "POST /api/desk/say", {}, { text: str(op.text) }));
      else if (op.op === "open") {
        onOpen(str(op.taskId), str(op.sessionId) || undefined);
        answer(Promise.resolve(null));
      } else answer(Promise.reject(new Error(`amo 没有 ${String(op.op)}`)));
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [link, onOpen]);

  return (
    <div className="desk-frame">
      {error && (
        <div className="desk-error" role="alert">
          {error}
        </div>
      )}
      {doc !== null && <iframe ref={frame} sandbox="allow-scripts allow-forms allow-modals" srcDoc={doc} title="工作台页面" data-testid="desk-frame" />}
    </div>
  );
}
