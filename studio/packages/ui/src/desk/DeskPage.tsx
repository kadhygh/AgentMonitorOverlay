import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DeskInfo, StateSnapshot } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { onHostEvent, onHostReconnect } from "../host/events.js";
import { whiteboardTheme } from "../whiteboard/frame.js";
import type { View } from "../shell/views.js";
import { deskEvents, deskFrameDoc, type DeskFrameMessage } from "./frame.js";
import { openDeskLead } from "./LeadPop.js";
import { SquadsButton } from "./SquadsPanel.js";
import { useDesk } from "./useDesk.js";

/**
 * 工作台 (设置 → 测试功能, 2026-12-02, plans/desk.md): the 工作台主控's page.html, the whole page. Its conversation is not
 * beside it any more but the 主控弹窗 (LeadPop.tsx), called up here by 「主控对话」 and anywhere by 「主控」 or Ctrl J (the
 * user 12-02: 主控会话应该有个单独的弹板). Without a 主控 yet it says where to make one.
 */
export function DeskPage({ link, state, setView }: { link: HostLink; state: StateSnapshot; setView(view: View): void }) {
  const info = useDesk(link, true);
  const task = info?.taskId ? state.tasks.find((t) => t.id === info.taskId && !t.archivedAt) : undefined;

  if (!info) return <div className="placeholder">正在读取工作台…</div>;
  if (!task)
    return (
      <div className="placeholder desk-empty" data-testid="desk-empty">
        <p>还没有工作台主控。工作台是整个 AMO 的：主控在 <code>{info.folder}</code> 里工作，写这一页，替你在各个项目里派活。</p>
        <button type="button" className="btn-primary" onClick={() => setView({ kind: "new", desk: true, back: { kind: "desk" } })} data-testid="desk-new">
          新建工作台主控
        </button>
      </div>
    );
  return (
    <section className="desk-page" aria-label="工作台" data-testid="desk-page">
      <div className="desk-main">
        <div className="page-head desk-head">
          <span className="page-crumb desk-title">工作台</span>
          <code className="desk-folder" title="工作台的文件夹：页面、各块区域的文件和规则都在这里，带本机 git 历史">
            {info.folder}
          </code>
          <span className="spacer" />
          <SquadsButton link={link} onOpenTask={(taskId, sessionId) => setView({ kind: "task", taskId, ...(sessionId ? { sessionId } : {}), back: { kind: "desk" } })} />
          <button type="button" className="btn-ghost small" onClick={openDeskLead} title="和主控对话（任何页面都可以按 Ctrl J 或点「+ 新任务」旁边的「主控」）" data-testid="desk-chat-open">
            主控对话
          </button>
        </div>
        <DeskFrame link={link} info={info} onOpen={(taskId, sessionId) => setView({ kind: "task", taskId, ...(sessionId ? { sessionId } : {}), back: { kind: "desk" } })} />
      </div>
    </section>
  );
}

/** page.html in its frame, answering the frame's window.amo and passing on what changed in the folder and in AMO. */
function DeskFrame({ link, info, onOpen }: { link: HostLink; info: DeskInfo; onOpen(taskId: string, sessionId?: string): void }) {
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
