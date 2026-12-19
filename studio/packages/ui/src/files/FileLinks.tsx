import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { PREVIEW_IMAGE_TYPES, remoteFileKind, type FileDiff } from "@amo-studio/protocol";
import { copyText, HostApiError, type HostLink } from "../host/client.js";
import { ActionMenu } from "../lib/ActionMenu.js";
import { MarkdownFileLinks } from "../lib/markdown.js";
import { isCommitId } from "../lib/mentions.js";
import { isWebPage, openInApps, openInDefault, openInEditor, rawFileUrl, revealInExplorer, type FileRef } from "../lib/openin.js";
import { canCopyImages, copyImage, saveFileAs } from "../lib/saveFile.js";
import { openReview } from "../gitreview/open.js";
import { markOrShow } from "../marks/open.js";
import { openViewer } from "../viewer/open.js";
import { useExistingCommit, useExistingPath } from "./exists.js";
import { showToast } from "../lib/toast.js";
import { fileName, parseInlinePath, parseLinkTarget } from "./paths.js";

// Files named in the conversation become links (stage 12, S12-C). Stage 13: a click opens the file in the viewer
// window (查看器; a change of this turn still opens in the quick look beside the conversation), Ctrl+click opens VS
// Code, and a right click offers 在查看器中打开 / 在侧栏预览 / 查看未提交的改动 / 用 VS Code 打开 / 在资源管理器中显示 /
// 复制路径 / 加书签, each with a letter (2026-10-28). A web page opens in the viewer too (2026-10-28; in the browser
// from 10-26), 用浏览器打开 on the menu. The page wraps its conversation in <FileLinks>; outside it, plain text.
// 2026-11-12: a picture's menu starts with 复制图片 / 另存为… (MenuImage), and the pictures in the person's own message
// (MessageImages) take this menu too — before, a right click on them did nothing.

/** What the quick look shows: a file (at a line or range), or a change to it first (本轮改动). */
export interface PreviewTarget {
  file: FileRef;
  line?: number;
  endLine?: number;
  column?: number;
  diff?: FileDiff;
  /** Where a relative name starts (a tool call's working directory), for a remote task's file (远程 step 3). */
  cwd?: string;
}

interface FileLinksValue {
  link: HostLink;
  workspaceId: string | null;
  /** Whose windows its files open in. */
  sessionId: string | null;
  vscode: boolean;
  /** A click: the viewer window, or the quick look for a change of this turn. */
  open(target: PreviewTarget): void;
  preview(target: PreviewTarget): void;
  editor(target: PreviewTarget): void;
  menu(e: MouseEvent, target: PreviewTarget, image?: MenuImage): void;
  /** A folder named in the conversation (R6-36): Explorer opens it, VS Code with `inEditor` (a click with Ctrl). Only opens. */
  folder(path: string, inEditor?: boolean): void;
  /** 远程 (step 2): the conversation's files are on another computer. */
  remote?: boolean;
  /** …this remote task's (远程 Reviewer, 2026-11-02: its 查看包 and Review open from there too). */
  remoteTask?: string;
}

const Ctx = createContext<FileLinksValue | null>(null);

/** The surrounding <FileLinks>, or null outside one. */
export const useFileLinks = () => useContext(Ctx);

/**
 * 2026-11-12: a picture the menu also acts on as a picture — 复制图片 and 另存为…, as the viewer's ImageView offers. A
 * picture the person sent (a thumbnail in their message) is an attachment in Studio's data folder: its file has
 * nothing in a project to review or bookmark, so those two are left out for it.
 */
export interface MenuImage {
  /** What an <img> loads it from (the Host). */
  url: string;
  /** What 另存为… offers. */
  name: string;
  /** The picture as the page drew it, when there is one (a kind the clipboard does not read is turned into PNG from it). */
  img?: HTMLImageElement | null;
  /** In the data folder (attachments/), not a project's file. */
  attachment?: boolean;
}

type Menu = { x: number; y: number; target: PreviewTarget; image?: MenuImage } | null;

const isPicture = (path: string) => {
  const dot = path.lastIndexOf(".");
  return dot >= 0 && !!PREVIEW_IMAGE_TYPES[path.slice(dot).toLowerCase()];
};

/** 复制图片 for a picture the page may not have drawn (a file link names it): drawn first, so any kind can be copied. */
async function copyPicture(image: MenuImage): Promise<void> {
  let img = image.img ?? null;
  if (!img) {
    const drawn = new Image();
    drawn.src = image.url;
    img = await drawn.decode().then(
      () => drawn,
      () => null,
    );
  }
  await copyImage(image.url, img);
}

/** The menu's group for a picture: 复制图片, 另存为… (first, as in the viewer's picture menu). */
const pictureGroup = (image: MenuImage | null) =>
  image
    ? [canCopyImages() && { label: "复制图片", key: "I", title: "把这张图片复制到剪贴板，可以粘贴到微信、Word、画图里", run: () => void copyPicture(image) }, { label: "另存为…", key: "S", title: "选一个位置保存这张图片", run: () => void saveFileAs(image.url, image.name) }]
    : [];

const message = (err: unknown) => (err instanceof HostApiError ? err.message : String(err));

/** The viewer window at the file (and its line or range); relative names start from `workspaceId`'s folder. */
export function viewFile(t: PreviewTarget, workspaceId: string | null, sessionId: string | null = null): void {
  const ws = t.file.workspaceId ?? workspaceId;
  openViewer({
    path: t.file.path,
    ...(ws ? { workspaceId: ws } : {}),
    ...(t.line ? { line: t.line, ...(t.endLine ? { endLine: t.endLine } : {}) } : {}),
    // The conversation it was opened from: comments written in the viewer go back there by default (S14-A).
    ...(sessionId ? { sessionId } : {}),
  });
}

/**
 * 远程 step 3 (2026-10-29): a file of a remote task opens in the viewer, which fetches it from the computer the task
 * runs on — text, HTML, Markdown and images (2026-10-29: text too, as A's viewer opens what a page links to); a program or
 * another binary file says so here (that computer checks again, by the content).
 */
export function viewRemoteFile(t: PreviewTarget, taskId: string, sessionId: string | null = null): void {
  if (!remoteFileKind(t.file.path)) {
    showToast({ text: "远程任务不能看程序和二进制文件，只能看文本、HTML、Markdown 和图片；这个文件要在运行任务的那台电脑上打开。" });
    return;
  }
  openViewer({
    path: t.file.path,
    remote: taskId,
    ...(t.cwd ? { cwd: t.cwd } : {}),
    ...(t.line ? { line: t.line, ...(t.endLine ? { endLine: t.endLine } : {}) } : {}),
    ...(sessionId ? { sessionId } : {}),
  });
}

/** Whether this machine has VS Code (false until known). */
export function useVsCode(link: HostLink): boolean {
  const [vscode, setVscode] = useState(false);
  useEffect(() => {
    if (!link.url) return;
    let live = true;
    openInApps(link)
      .then((a) => live && setVscode(a.vscode))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [link]);
  return vscode;
}

export function FileLinks({
  link,
  workspaceId,
  sessionId: shown = null,
  windowSession,
  onPreview: preview,
  onError,
  remoteTask,
  children,
}: {
  link: HostLink;
  /** Relative names start from this project's folder. */
  workspaceId: string | null;
  /** The conversation's session (Review opened from a turn's changes sends comments back to it). */
  sessionId?: string | null;
  /** Whose windows its files open in (R4-20), when not its own: a subagent's main session. */
  windowSession?: string | null;
  onPreview(target: PreviewTarget): void;
  onError?(text: string): void;
  /**
   * 远程 (2026-10-29): the conversation is a copy of another computer's session (this remote task), whose files are
   * there — a click opens one in the viewer, which fetches it first (step 3); the menu has only that and 复制路径.
   */
  remoteTask?: string;
  children: ReactNode;
}) {
  const sessionId = windowSession ?? shown;
  const vscode = useVsCode(link);
  const [menu, setMenu] = useState<Menu>(null);
  const remote = useMemo<FileLinksValue | null>(() => {
    if (!remoteTask) return null;
    const open = (t: PreviewTarget) => viewRemoteFile(t, remoteTask, sessionId);
    return { link, workspaceId, sessionId, vscode: false, remote: true, remoteTask, open, preview: open, editor: open, folder: () => undefined, menu: (e, target, image) => setMenu({ x: e.clientX, y: e.clientY, target, ...(image ? { image } : {}) }) };
  }, [remoteTask, link, workspaceId, sessionId]);

  // The page makes these anew as it draws; the links get the same ones, or each piece of a streaming reply would draw
  // every file name in the conversation again (R4-5).
  const given = useRef({ preview, onError });
  given.current = { preview, onError };
  const onPreview = useCallback((t: PreviewTarget) => given.current.preview(t), []);
  const fail = useCallback((err: unknown) => given.current.onError?.(message(err)), []);
  const editor = useCallback(
    (t: PreviewTarget) => {
      if (!vscode) return viewFile(t, workspaceId, sessionId);
      openInEditor(link, t.file, t.line, t.column).catch(fail);
    },
    [vscode, link, workspaceId, sessionId, fail],
  );
  const browse = useCallback(
    (t: PreviewTarget) => {
      const ws = t.file.workspaceId ?? workspaceId;
      openInDefault(link, ws ? { path: t.file.path, workspaceId: ws } : { path: t.file.path }).catch(fail);
    },
    [link, workspaceId, fail],
  );
  const folder = useCallback(
    (path: string, inEditor?: boolean) => {
      (inEditor && vscode ? openInEditor(link, { path }) : revealInExplorer(link, { path })).catch(fail);
    },
    [vscode, link, fail],
  );
  // A web page too opens in the viewer (2026-10-28): rendered there, its passages take comments; the browser is on the menu.
  const open = useCallback((t: PreviewTarget) => (t.diff ? onPreview(t) : viewFile(t, workspaceId, sessionId)), [onPreview, workspaceId, sessionId]);
  const value = useMemo<FileLinksValue>(
    () => ({ link, workspaceId, sessionId, vscode, open, preview: onPreview, editor, folder, menu: (e, target, image) => setMenu({ x: e.clientX, y: e.clientY, target, ...(image ? { image } : {}) }) }),
    [link, workspaceId, sessionId, vscode, open, onPreview, editor, folder],
  );

  const t = menu?.target;
  const reviewIn = t ? (t.file.workspaceId ?? workspaceId) : null;
  const rendered = t && /\.(md|markdown|html?)$/i.test(t.file.path);
  // A picture: the one handed over (a thumbnail), or the picture file a link names (read from this computer's Host).
  const attachment = !!menu?.image?.attachment;
  const picture: MenuImage | null =
    menu?.image ?? (t && !remote && isPicture(t.file.path) ? { url: rawFileUrl(link, { path: t.file.path, ...(reviewIn ? { workspaceId: reviewIn } : {}) }), name: fileName(t.file.path) } : null);

  if (remote)
    return (
      <Ctx.Provider value={remote}>
        <MarkdownFileLinks.Provider value={MentionLink}>{children}</MarkdownFileLinks.Provider>
        {menu && t && remoteTask && (
          <ActionMenu
            label="文件"
            at={menu}
            testId="file-menu"
            onClose={() => setMenu(null)}
            // A picture sent in the person's message is this computer's copy (an attachment here): only the picture itself.
            groups={
              attachment
                ? [pictureGroup(picture)]
                : [
                    [{ label: "在查看器中打开", key: "O", title: "从运行任务的电脑取过来再打开（文本、HTML、Markdown 和图片）", run: () => viewRemoteFile(t, remoteTask, sessionId) }],
                    [{ label: "复制路径", key: "C", title: "那台电脑上的路径", run: () => void copyText(t.file.path) }],
                  ]
            }
          />
        )}
      </Ctx.Provider>
    );
  return (
    <Ctx.Provider value={value}>
      <MarkdownFileLinks.Provider value={MentionLink}>{children}</MarkdownFileLinks.Provider>
      {menu && t && (
        // 2026-10-28: ways to look at it, then Explorer, then the path and 书签; a letter for each.
        <ActionMenu
          label="文件"
          at={menu}
          testId="file-menu"
          onClose={() => setMenu(null)}
          groups={[
            pictureGroup(picture),
            [
              {
                label: "在查看器中打开",
                key: "O",
                title: rendered ? "单独的窗口，渲染显示，可以选中文字写批注（单击文件名也是这样打开）" : "单独的窗口，可以按行写批注（单击文件名也是这样打开）",
                run: () => viewFile(t, workspaceId, sessionId),
              },
              { label: "在侧栏预览", key: "P", title: "在对话右边打开，不离开这段对话", run: () => onPreview(t) },
              !attachment && {
                label: "查看未提交的改动",
                key: "D",
                disabled: !reviewIn,
                title: reviewIn ? "在这个项目的 Git Review 里看这个文件还没提交的改动" : "这段对话不属于任何项目",
                run: () => reviewIn && openReview({ workspaceId: reviewIn, ...(sessionId ? { sessionId } : {}), file: t.file.path }),
              },
              vscode && { label: "用 VS Code 打开", key: "V", title: "Ctrl+单击文件名也是这样打开", run: () => void openInEditor(link, t.file, t.line, t.column).catch(fail) },
              isWebPage(t.file.path) && { label: "用浏览器打开", key: "W", title: "在系统默认浏览器里打开", run: () => browse(t) },
            ],
            [{ label: "在资源管理器中显示", key: "E", run: () => void revealInExplorer(link, t.file).catch(fail) }],
            [
              { label: "复制路径", key: "C", run: () => void copyText(t.file.path) },
              !attachment && { label: "加书签", key: "B", run: () => void markOrShow(link, t.file, t.line, shown ?? undefined).catch(fail) },
            ],
          ]}
        />
      )}
    </Ctx.Provider>
  );
}

/**
 * A file name that becomes a link once the Host says the file exists (until then, and when it does not, `fallback`
 * or the children show as they are). `nested` renders a span for use inside a button (a tool row).
 */
export function FileLink({
  path,
  line,
  endLine,
  column,
  cwd,
  nested,
  folders,
  className,
  fallback,
  testId = "file-link",
  children,
}: {
  path: string;
  line?: number | undefined;
  /** The last line of a range (`a.cs:12-20`): the viewer marks them all. */
  endLine?: number | undefined;
  column?: number | undefined;
  /** Where a relative name starts, when not the project folder (a tool call's working directory). */
  cwd?: string | undefined;
  nested?: boolean;
  /** A folder is a link too (R6-36: opens in Explorer); else it shows as it is. */
  folders?: boolean;
  className?: string;
  fallback?: ReactNode;
  testId?: string;
  children: ReactNode;
}) {
  const ctx = useFileLinks();
  const checked = useExistingPath(ctx?.link ?? null, { workspaceId: ctx?.workspaceId ?? null, cwd }, ctx && !ctx.remote ? path : null);
  // A remote session's files are on its own computer: this one cannot tell whether they exist (a click fetches it).
  const found = ctx?.remote ? { path, dir: false } : checked;
  if (!ctx || !found) return <>{fallback ?? children}</>;
  if (found.dir) {
    if (!folders) return <>{fallback ?? children}</>;
    const openFolder = (e: MouseEvent | KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      ctx.folder(found.path, e.ctrlKey || e.metaKey);
    };
    return (
      <a
        className={`file-link file-link-folder${className ? ` ${className}` : ""}`}
        role="link"
        tabIndex={0}
        data-testid="folder-link"
        data-path={found.path}
        title={`${found.path}\n点击在资源管理器里打开${ctx.vscode ? " · Ctrl+点击用 VS Code 打开" : ""}`}
        onClick={openFolder}
        onKeyDown={(e) => {
          if (e.key === "Enter") openFolder(e);
        }}
      >
        {children}
      </a>
    );
  }
  const range = !!line && !!endLine && endLine > line;
  const target: PreviewTarget = { file: { path: found.path }, ...(line ? { line, ...(range ? { endLine } : {}) } : {}), ...(line && column ? { column } : {}), ...(ctx.remote && cwd ? { cwd } : {}) };
  const where = `${found.path}${line ? `:${line}${range ? `-${endLine}` : column ? `:${column}` : ""}` : ""}`;
  const open = (e: MouseEvent | KeyboardEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.ctrlKey || e.metaKey) ctx.editor(target);
    else ctx.open(target);
  };
  const props = {
    className: `file-link${className ? ` ${className}` : ""}`,
    role: "link",
    "data-testid": testId,
    "data-file-link": "",
    "data-path": found.path,
    title: `${where}\n点击在查看器里打开${ctx.vscode ? " · Ctrl+点击用 VS Code 打开" : ""} · 右键更多`,
    onClick: open,
    onContextMenu: (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      ctx.menu(e, target);
    },
  };
  return nested ? (
    <span {...props}>{children}</span>
  ) : (
    <a
      {...props}
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Enter") open(e);
      }}
    >
      {children}
    </a>
  );
}

/**
 * Inline code, a Markdown link or a bare path in a reply (R6-36): a link when it names something there — a file (the
 * viewer, at its line), a folder (Explorer), or a commit of the project (Reviewer). What is not there shows as written.
 */
export function MentionLink({ kind, target, children, fallback, bare }: { kind: "code" | "link"; target: string; children: ReactNode; fallback: ReactNode; bare?: boolean }) {
  const ctx = useFileLinks();
  // A remote task cannot tell whether a name in plain prose is there (its files are on the other computer): only what the model marked as code or a link.
  if (bare && ctx?.remote) return <>{fallback}</>;
  const commit = target.trim();
  if (kind === "code" && ctx && !ctx.remote && ctx.workspaceId && isCommitId(commit)) return <CommitLink id={commit} ctx={ctx} fallback={fallback}>{children}</CommitLink>;
  const mention = kind === "code" ? parseInlinePath(target) : parseLinkTarget(target);
  // A remote task's files are on the other computer: no Explorer there, and it cannot tell a folder from a file.
  if (!mention || (ctx?.remote && /[\\/]$/.test(mention.path))) return <>{fallback}</>;
  return (
    <FileLink path={mention.path} line={mention.line} endLine={mention.endLine} column={mention.column} folders fallback={fallback} className={kind === "code" ? "file-link-code" : "md-link"}>
      {children}
    </FileLink>
  );
}

/** A commit id once the Host says the project's repository has it: Reviewer opens on that commit. */
function CommitLink({ id, ctx, fallback, children }: { id: string; ctx: FileLinksValue; fallback: ReactNode; children: ReactNode }) {
  const found = useExistingCommit(ctx.link, ctx.workspaceId, id);
  if (!found) return <>{fallback}</>;
  const go = () => openReview({ workspaceId: ctx.workspaceId!, commit: id, ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}) });
  return (
    <a
      className="file-link file-link-code"
      role="link"
      tabIndex={0}
      title={`${id}\n点击在 Reviewer 里看这个提交`}
      data-testid="commit-link"
      data-commit={id}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        go();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") go();
      }}
    >
      {children}
    </a>
  );
}
