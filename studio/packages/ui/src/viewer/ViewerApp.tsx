import { useEffect, useMemo, useRef, useState } from "react";
import { REMOTE_ATTACHMENTS_FOLDER, REMOTE_TASK_FOLDER, type StateSnapshot, type Workspace } from "@amo-studio/protocol";
import { copyText, HostApiError, type HostLink } from "../host/client.js";
import { useHostState } from "../host/useHostState.js";
import { openInEditor, revealInExplorer, type FileRef } from "../lib/openin.js";
import { showToast } from "../lib/toast.js";
import { MarkTag } from "../lib/MarkTag.js";
import { useFitWidth } from "../lib/fitWidth.js";
import { FileContent, isHtmlText, isImage, isMarkdownText, RenderedToggle, useTextFile } from "../files/FilePreview.js";
import { useVsCode } from "../files/FileLinks.js";
import { fileName, folderOf } from "../files/paths.js";
import { ReviewPage } from "../gitreview/ReviewApp.js";
import { isWriting, useNotesReport } from "../gitreview/drafts.js";
import { useIsGitRepo } from "../gitreview/open.js";
import { typingIn, useSelectAll } from "../gitreview/selectAll.js";
import { goBack, hashArrived, isBackKey, startHistory, useCanGoBack } from "./history.js";
import { MarkButton } from "../marks/MarkButton.js";
import { sessionChoices } from "../gitreview/logic.js";
import { FileReview } from "./FileReview.js";
import { RenderedReview } from "./RenderedReview.js";
import { linesLabel, parseViewerHash, projectOf, type ViewerMode, type ViewerTarget } from "./logic.js";
import { fromAi, offer } from "./offer.js";
import { sessionLabel, windowTitle } from "./owner.js";
import { OfferBar, PinButtons, SessionTag } from "./ViewerParts.js";
import { PackViewer } from "../viewpacks/PackViewer.js";
import { RemoteViewer, type RemoteShown } from "./RemoteViewer.js";
import { RemoteReviewProvider, RemoteReviewScope, remoteViewLink, remoteWorkspace, type RemoteReview } from "../remote/reviewer.js";
import { TitleMark, WindowControls, WindowPlaceholder } from "../shell/WindowControls.js";

// The viewer window (查看器, stage 13; #viewer?path=…): a file opened from a conversation, a mark or a Review, in one
// of two modes. 文件: the file as it is now (code coloured, the asked line or range marked and scrolled to; Markdown
// rendered or as source; images). 改动: the project's Git Review at that file. The window is the preview one, reused
// for the next file, until 固定 keeps it. Stage 14 (S14-A): code in 文件 mode takes line comments like Review
// (FileReview), Ctrl+G goes to a line, Ctrl+F finds; the two modes stay laid out while hidden, so each keeps its place.
// R4-20 (2026-12-08): the window is one session's, whose name it carries. What an AI opens while a comment is being
// written here waits for the person's click.

export function ViewerApp() {
  return (
    <>
      <ViewerShown />
      <OfferBar />
    </>
  );
}

function ViewerShown() {
  const host = useHostState();
  const [target, setTarget] = useState<ViewerTarget | null>(() => {
    const { hash } = fromAi(location.hash);
    startHistory(hash);
    return parseViewerHash(hash);
  });
  useNotesReport();
  // The preview window is reused: another file arrives as a new hash; the one it replaces is kept for ← (2026-11-06).
  useEffect(() => {
    const on = () => {
      const { ai, hash } = fromAi(location.hash);
      const next = parseViewerHash(hash);
      const show = () => {
        hashArrived(hash);
        setTarget(next);
      };
      if (ai && next && isWriting()) return offer({ text: `AI 打开了${next.pack ? "新的查看包" : ` ${fileName(next.path)}`}。这里有没写完的批注，先没换过去`, open: show });
      show();
    };
    const onKey = (e: KeyboardEvent) => {
      if (isBackKey(e) && !typingIn(e.target) && goBack()) e.preventDefault();
    };
    // The mouse's back button (button 3).
    const onMouse = (e: MouseEvent) => {
      if (e.button === 3 && goBack()) e.preventDefault();
    };
    window.addEventListener("hashchange", on);
    window.addEventListener("keydown", onKey);
    window.addEventListener("mouseup", onMouse);
    return () => {
      window.removeEventListener("hashchange", on);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mouseup", onMouse);
    };
  }, []);

  if (host.kind !== "ready") return <WindowPlaceholder title="查看器">{host.kind === "connecting" ? "正在连接 Host…" : `未连接：${host.reason}`}</WindowPlaceholder>;
  if (!target) return <WindowPlaceholder title="查看器">没有要查看的文件。</WindowPlaceholder>;
  // 查看包 (2026-10-23): the same window, showing a pack.
  // 远程 Reviewer (2026-11-02): a remote task's pack (`remote`), read through this Host from the computer it runs on.
  if (target.pack)
    return (
      <RemoteReviewScope link={host.link} state={host.state} taskId={target.remote} gone={<WindowPlaceholder title="查看包">这个远程任务已经不在这台电脑上了。</WindowPlaceholder>}>
        {(link, remote) => <PackViewer link={link} state={host.state} packId={target.pack!} focus={target.item ?? null} nonce={target.nonce ?? ""} sessionId={target.sessionId ?? null} remote={remote} />}
      </RemoteReviewScope>
    );
  // 远程 step 3 (2026-10-29): a remote task's file is fetched from its computer first, then shown as any other.
  if (target.remote) return <RemoteViewer link={host.link} state={host.state} target={target} render={(t, remote) => <ViewerPage link={host.link} state={host.state} target={t} remote={remote} />} />;
  return <ViewerPage link={host.link} state={host.state} target={target} />;
}

const MODES: { id: ViewerMode; label: string; hint: string }[] = [
  { id: "file", label: "文件", hint: "文件现在的样子" },
  { id: "changes", label: "改动", hint: "这个项目未提交的改动（Git Review），选中这个文件" },
];

function ViewerPage({ link, state, target, remote }: { link: HostLink; state: StateSnapshot; target: ViewerTarget; remote?: RemoteShown }) {
  // A remote task's file is a copy in this computer's data folder: no project of this computer's (its comments: `notes`).
  const workspace = remote ? null : projectOf(target.path, state.workspaces, target.workspaceId);
  const file: FileRef = { path: target.path, ...(target.workspaceId && workspace?.id === target.workspaceId ? { workspaceId: target.workspaceId } : {}) };
  const repo = useIsGitRepo(link, workspace?.id);
  const vscode = useVsCode(link);
  const [mode, setMode] = useState<ViewerMode>(target.mode ?? "file");
  // 改动 stays mounted once shown (a comment being written survives a look at the file).
  const [changesShown, setChangesShown] = useState(target.mode === "changes");
  const [rendered, setRendered] = useState(!target.line);
  const [reload, setReload] = useState(0);
  const [copied, setCopied] = useState(false);
  const head = useRef<HTMLElement>(null);
  useFitWidth(head);

  // r 重新载入 in 文件 mode, as 刷新 in Git Review (2026-10-23; 改动 has Git Review's own keys).
  useEffect(() => {
    if (mode !== "file") return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.key.toLowerCase() !== "r" || e.ctrlKey || e.metaKey || e.altKey || el?.closest?.("input, textarea, select, [contenteditable]")) return;
      e.preventDefault();
      if (remote) remote.reload();
      else setReload((n) => n + 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mode, remote]);
  // Every open is a fresh read, including the same path after the agent saved another edit.
  const readVersion = `${reload}:${target.nonce ?? ""}`;
  const loaded = useTextFile(link, file, !isImage(file.path), readVersion);
  const absolute = loaded.state === "ok" ? loaded.file.path : file.path;
  /** A remote file as its computer has it, without that computer's own folder (任务文件夹/…). */
  const remotePath = remote ? (remote.rel.startsWith(`${REMOTE_ATTACHMENTS_FOLDER}/`) ? remote.rel : `${REMOTE_TASK_FOLDER}/${remote.rel}`) : "";
  // 远程 Reviewer 的批注 (2026-11-02): a file of the task's folder takes comments, kept on this computer (as in its 查看包):
  // they go through the remote Reviewer's link to this Host, on a stand-in of the task's project; the file is named by
  // its place in 任务文件夹. Attachments of the conversation are not in the folder: no comments.
  const notes = useMemo<{ link: HostLink; workspace: Workspace; review: RemoteReview } | null>(
    () => (remote && !remote.rel.startsWith(`${REMOTE_ATTACHMENTS_FOLDER}/`) ? { link: remoteViewLink(link, remote.taskId), workspace: remoteWorkspace(remote.taskId, remote.device), review: { taskId: remote.taskId, device: remote.device, host: link, key: remote.key } } : null),
    [link, remote?.taskId, remote?.device, remote?.key, remote?.rel], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const markdown = isMarkdownText(file.path, loaded);
  // Markdown and HTML show rendered, their passages taking comments (2026-10-28), or as source.
  const html = isHtmlText(file.path, loaded);
  const renderable = markdown || html;

  // Another file (or the same one again): back to its mode, its line, rendered unless a line was asked for.
  const openKey = `${target.path}\u0000${target.line ?? ""}\u0000${target.endLine ?? ""}\u0000${target.nonce ?? ""}`;
  useEffect(() => {
    const m = target.mode ?? "file";
    setMode(m);
    if (m === "changes") setChangesShown(true);
    setRendered(!target.line);
  }, [openKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const session = sessionLabel(state, target.sessionId);
  useEffect(() => {
    document.title = windowTitle(session, `${fileName(remote?.rel ?? target.path)} · 查看器`);
  }, [target.path, remote?.rel, session]);

  const fail = (err: unknown) => showToast({ text: err instanceof HostApiError ? err.message : String(err), error: true });
  const pick = (m: ViewerMode) => {
    setMode(m);
    if (m === "changes") setChangesShown(true);
  };
  const where = linesLabel(target.line, target.endLine);
  // Code (not an image, not Markdown or HTML shown rendered) is drawn by FileReview: comments, Ctrl+G, Ctrl+F.
  const code = loaded.state === "ok" && !isImage(file.path) && !loaded.file.binary && !loaded.file.tooLarge && loaded.file.text !== undefined && !(renderable && rendered);
  // Comments go to the conversation that opened the file, else the project's most recently active session; fixed
  // per open, so sessions updating does not move the choice.
  const defaultSession = useMemo(
    () => target.sessionId ?? (workspace ? (sessionChoices(state, workspace.id)[0]?.id ?? null) : null),
    [openKey, workspace?.id], // eslint-disable-line react-hooks/exhaustive-deps
  );
  // Ctrl+A in what is neither code nor rendered (an image, a file too large, a message): what is shown there, not the
  // window's buttons (2026-11-05); FileReview and RenderedReview keep it to their own text.
  const plain = useRef<HTMLDivElement>(null);
  useSelectAll(mode === "file" && !code && !(renderable && rendered && loaded.state === "ok"), () => plain.current);
  const back = useCanGoBack();

  return (
    <div className="vw-app" data-testid="viewer" data-mode={mode}>
      {/* The window's title bar (2026-10-29): it drags the window and ends with the window buttons. */}
      <header className="vw-head titlebar" ref={head}>
        <TitleMark />
        {back && (
          <button type="button" className="btn-ghost small vw-back" title="返回上一个文件（Alt+←）" aria-label="返回上一个文件" onClick={() => goBack()} data-testid="viewer-back">
            ←
          </button>
        )}
        <div className="gr-seg" role="group" aria-label="查看方式">
          {MODES.map((m) => {
            const off = m.id === "changes" && (!workspace || !repo);
            return (
              <button
                key={m.id}
                type="button"
                aria-pressed={mode === m.id}
                disabled={off}
                title={off ? (remote ? "远程任务的文件只能看现在的样子；改动要在运行任务的电脑上看" : workspace ? `${workspace.name} 不是 git 仓库` : "这个文件不在任何项目里") : m.hint}
                onClick={() => pick(m.id)}
                data-testid={`viewer-mode-${m.id}`}
              >
                {m.label}
              </button>
            );
          })}
        </div>
        <div className="vw-title">
          <span className="vw-name" title={remote ? remotePath : absolute} data-testid="viewer-name">
            {fileName(remote?.rel ?? target.path)}
          </span>
          {where && mode === "file" && !(renderable && rendered) && (
            <span className="vw-lines" data-testid="viewer-lines">
              {where}
            </span>
          )}
          <SessionTag name={session} />
          {remote ? (
            <span className="vw-dir vw-dir-remote" title={`从 ${remote.device} 取来的，存在这台电脑上：${absolute}`} data-testid="viewer-remote-where">
              <MarkTag id="remote" label="远程" /> {remote.device} · {folderOf(remotePath)}
            </span>
          ) : (
            <span className="vw-dir" title={absolute}>
              {workspace ? `${workspace.name} · ` : ""}
              {folderOf(absolute)}
            </span>
          )}
        </div>
        {/* The file's actions in 文件 mode; 改动 has its own on the file's head. */}
        <div className="vw-actions">
          {mode === "file" && (
            <>
              {renderable && <RenderedToggle rendered={rendered} onChange={setRendered} label={html ? "HTML" : "Markdown"} />}
              {code && (
                <button
                  type="button"
                  className="btn-ghost small dim"
                  title="跳到行（Ctrl+G）；查找（Ctrl+F）"
                  onClick={() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "g", ctrlKey: true }))}
                  data-testid="viewer-goto"
                >
                  跳到行
                </button>
              )}
              {/* A remote task's file: no VS Code, Explorer or 书签 here (they would be this computer's copy). */}
              {vscode && !remote && (
                <button type="button" className="btn-ghost small" onClick={() => openInEditor(link, file, target.line).catch(fail)} aria-label="VS Code 打开" data-testid="viewer-vscode">
                  <span>VS Code<span className="vw-long"> 打开</span></span>
                </button>
              )}
              {!remote && (
                <button type="button" className="btn-ghost small" onClick={() => revealInExplorer(link, file).catch(fail)} aria-label="在资源管理器中显示" data-testid="viewer-reveal">
                  <span><span className="vw-long">在</span>资源管理器<span className="vw-long">中显示</span></span>
                </button>
              )}
              <button
                type="button"
                className="btn-ghost small"
                title={remote ? `在 ${remote.device} 的任务文件夹里的位置` : undefined}
                onClick={() =>
                  void copyText(remote ? remotePath : absolute).then(() => {
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1200);
                  })
                }
              >
                {copied ? "已复制" : "复制路径"}
              </button>
              {!remote && <MarkButton link={link} file={file} line={target.line ?? null} sessionId={target.sessionId ?? null} />}
              <button type="button" className="btn-ghost small dim" title={remote ? `从 ${remote.device} 重新取一次（R）` : "重新读取文件（R）"} onClick={() => (remote ? remote.reload() : setReload((n) => n + 1))} data-testid="viewer-reload">
                重新载入
                <kbd className="gr-key">R</kbd>
              </button>
            </>
          )}
          <PinButtons what="点开的文件" />
        </div>
        {/* 2026-10-31, 问题 #3: 固定 is called 锁定 now, and 置顶 sits left of 最小化. */}
        <WindowControls pin />
      </header>
      {remote?.stale && (
        <div className="vw-stale" role="status" data-testid="viewer-remote-stale">
          {remote.stale}
        </div>
      )}
      <main className="vw-body">
        <div className="vw-file" hidden={mode !== "file"} data-testid="viewer-file">
          <RemoteReviewProvider value={notes?.review ?? null}>
          {code && loaded.state === "ok" ? (
            <FileReview
              key={`${loaded.file.path}#${reload}`}
              link={notes?.link ?? link}
              state={state}
              workspace={notes?.workspace ?? workspace}
              file={notes ? { ...loaded.file, path: remotePath } : loaded.file}
              line={target.line}
              endLine={target.endLine}
              openKey={openKey}
              defaultSession={defaultSession}
              active={mode === "file"}
            />
          ) : renderable && rendered && loaded.state === "ok" ? (
            <RenderedReview
              key={`${loaded.file.path}#${readVersion}`}
              link={notes?.link ?? link}
              workspace={notes?.workspace ?? workspace}
              file={notes ? { ...loaded.file, path: remotePath } : loaded.file}
              kind={html ? "html" : "markdown"}
              active={mode === "file"}
              sessionId={defaultSession}
              {...(remote ? { remote: { taskId: remote.taskId, rel: remote.rel, key: remote.key, host: link } } : {})}
            />
          ) : (
            <div className="vw-content" ref={plain}>
              <FileContent link={link} file={file} loaded={loaded} line={target.line} endLine={target.endLine} rendered={rendered} reload={readVersion} />
            </div>
          )}
          </RemoteReviewProvider>
        </div>
        {changesShown && workspace && (
          <div className="vw-changes" hidden={mode !== "changes"}>
            <ReviewPage
              key={workspace.id}
              link={link}
              state={state}
              workspace={workspace}
              sessionId={defaultSession}
              select={{ path: absolute, nonce: target.nonce ?? "" }}
              embedded
              inactive={mode !== "changes"}
            />
          </div>
        )}
      </main>
    </div>
  );
}
