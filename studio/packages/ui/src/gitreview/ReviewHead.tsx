import { GIT_RANGES, type GitChangedFile, type GitCommitChanges, type GitRange, type GitStatus } from "@amo-studio/protocol";
import type { HostLink } from "../host/client.js";
import { formatWhen } from "../attach/refs.js";
import { MarkButton } from "../marks/MarkButton.js";
import { openViewer } from "../viewer/open.js";
import { remoteProjectPath, useRemoteReview } from "../remote/reviewer.js";
import { useEffect, useRef, useState } from "react";
import { useFitWidth } from "../lib/fitWidth.js";
import { THEME_LABELS, type ThemePref } from "../lib/theme.js";
import { inAmo } from "../lib/where.js";
import { TitleMark, WindowControls } from "../shell/WindowControls.js";
import { SessionTag } from "../viewer/ViewerParts.js";
import { countLabel, STATUS_NAME, type DiffMode } from "./logic.js";

// The Review window's bars (stage 16 split out of ReviewApp.tsx): the head (what is compared, and how it shows) and
// the head of the file in front.

const MODES: { id: DiffMode; label: string; key: string }[] = [
  { id: "changes", label: "只看改动", key: "A" },
  { id: "full", label: "完整文件", key: "D" },
];

const LAYOUTS: { split: boolean; label: string; hint: string }[] = [
  { split: false, label: "单栏", hint: "新旧行上下排在一栏里" },
  { split: true, label: "左右对照", hint: "左边旧版，右边新版，两边一起滚动" },
];

const short = (sha: string | null) => (sha ? sha.slice(0, 7) : "");

const NEXT_THEME: Record<ThemePref, ThemePref> = { light: "dark", dark: "system", system: "light" };

/**
 * 主题 of the AMO Reviewer program alone (2026-10-29, the user: every tool both; it has no settings page): one button
 * going 浅色 → 深色 → 跟随系统; the program sets it for all its windows. In Studio the windows follow Studio's 设置.
 */
function ThemeButton() {
  const [theme, setTheme] = useState<ThemePref | null>(null);
  useEffect(() => {
    void window.amo?.theme?.().then(setTheme);
  }, []);
  if (inAmo() || !theme || !window.amo?.setTheme) return null;
  const next = NEXT_THEME[theme];
  return (
    <button type="button" className="btn-ghost small" title={`主题：${THEME_LABELS[theme]}，点一下换成${THEME_LABELS[next]}（所有 Reviewer 窗口一起变）`} onClick={() => void window.amo?.setTheme?.(next).then(() => setTheme(next))} data-testid="review-theme">
      {THEME_LABELS[theme]}
    </button>
  );
}

/** The window's head: the commit or the branch, 历史, the range, 只看改动 / 完整文件, 单栏 / 左右对照, 刷新. */
export function ReviewHead({
  workspaceName,
  session,
  commit,
  shownCommit,
  status,
  range,
  mode,
  split,
  onHistory,
  onRange,
  onMode,
  onSplit,
  onRefresh,
  titleBar = false,
}: {
  /** The head is the window's title bar (2026-10-29): it drags the window and ends with the window buttons; not
   * inside the viewer, whose own head is. */
  titleBar?: boolean;
  workspaceName: string;
  /** Whose window it is (R4-20). */
  session: string | null;
  /** A commit's window. */
  commit: string | null;
  shownCommit: GitCommitChanges | null;
  status: GitStatus | undefined;
  range: GitRange;
  mode: DiffMode;
  split: boolean;
  onHistory(): void;
  onRange(range: GitRange): void;
  onMode(mode: DiffMode): void;
  onSplit(split: boolean): void;
  onRefresh(): void;
}) {
  // 历史 … 刷新 always on one line: the window is not made narrower than they need (2026-10-23).
  const bar = useRef<HTMLElement>(null);
  useFitWidth(bar);
  return (
    <header className={titleBar ? "gr-head titlebar" : "gr-head"} ref={bar}>
      {titleBar && <TitleMark />}
      <span className="gr-title">{commit ? "提交" : "Git Review"}</span>
      <span className="gr-project">{workspaceName}</span>
      <SessionTag name={session} />
      {commit && (
        <span className="gr-commit" data-testid="review-commit" title={shownCommit ? `${shownCommit.commit.sha}\n${shownCommit.commit.author} <${shownCommit.commit.email}>` : commit}>
          <code>{short(shownCommit?.commit.sha ?? commit)}</code>
          {shownCommit && (
            <>
              <span className="gr-commit-subject">{shownCommit.commit.subject}</span>
              <span className="gr-dim">
                {shownCommit.commit.author} · {formatWhen(shownCommit.commit.date)}
                {shownCommit.commit.parents.length > 1 ? " · 合并提交，对比第一个父提交" : shownCommit.commit.parents.length === 0 ? " · 第一个提交" : ""}
              </span>
            </>
          )}
        </span>
      )}
      {status?.repo && (
        <span className="gr-branch" data-testid="review-branch" title={status.root}>
          {status.branch ?? `分离的 HEAD ${short(status.head)}`}
          {range === "branch" && (status.base ? ` · 对比 ${status.base}（基点 ${short(status.mergeBase)}）` : " · 没有找到默认分支，同工作区改动")}
        </span>
      )}
      <span className="spacer" />
      {(commit || status?.repo) && (
        <button type="button" className="btn-ghost small" onClick={onHistory} title="这个分支的提交（H）：搜索说明、hash 或作者，在新窗口查看" data-testid="review-history">
          历史
          <kbd className="gr-key">H</kbd>
        </button>
      )}
      {!commit && (
        <div className="gr-seg" role="group" aria-label="对比范围" title="Q：在这三种范围之间切换">
          {GIT_RANGES.map((r) => (
            <button key={r.id} type="button" aria-pressed={range === r.id} title={`${r.hint}（Q 切换）`} onClick={() => onRange(r.id)}>
              {r.label}
            </button>
          ))}
          <kbd className="gr-key gr-seg-key">Q</kbd>
        </div>
      )}
      <div className="gr-seg" role="group" aria-label="显示方式">
        {MODES.map((m) => (
          <button key={m.id} type="button" aria-pressed={mode === m.id} title={`${m.label}（${m.key}）`} onClick={() => onMode(m.id)}>
            {m.label}
            <kbd className="gr-key">{m.key}</kbd>
          </button>
        ))}
      </div>
      <div className="gr-seg" role="group" aria-label="版式" title="E：单栏和左右对照来回切换">
        {LAYOUTS.map((l) => (
          <button key={l.label} type="button" aria-pressed={split === l.split} title={`${l.hint}（E 切换）`} onClick={() => onSplit(l.split)}>
            {l.label}
          </button>
        ))}
        <kbd className="gr-key gr-seg-key">E</kbd>
      </div>
      {!commit && (
        <button
          type="button"
          className="btn-ghost small"
          onClick={onRefresh}
          title="重新读取改动（R）"
        >
          刷新
          <kbd className="gr-key">R</kbd>
        </button>
      )}
      <ThemeButton />
      {titleBar && <WindowControls pin />}
    </header>
  );
}

/** The file in front: its path and state, and where else to open it. */
export function FileHead({
  link,
  workspaceId,
  file,
  vscode,
  openLine,
  lineChosen,
  onOpen,
}: {
  link: HostLink;
  workspaceId: string;
  file: GitChangedFile;
  /** VS Code is on this machine. */
  vscode: boolean;
  /** The line VS Code and the viewer open at. */
  openLine: number;
  /** A line was moved to or clicked (the mark takes it). */
  lineChosen: boolean;
  onOpen(app: "vscode" | "explorer", line?: number): void;
}) {
  // 远程 Reviewer (2026-11-02): a remote task's file opens in the remote viewer (fetched from its computer).
  const remote = useRemoteReview();
  return (
    <div className="gr-file-head" data-testid="review-file-head">
      <span className="gr-path">{file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}</span>
      <span className="gr-dim">{file.untracked ? "未跟踪的新文件" : STATUS_NAME[file.status]}</span>
      <span className="spacer" />
      <span className="gr-dim">{countLabel(file)}</span>
      {/* The viewer first: the way to look at a file (2026-10-28). */}
      {file.status !== "deleted" && (
        <button
          type="button"
          className="btn-ghost small"
          title={`在查看器里看这个文件现在的样子（第 ${openLine} 行）`}
          onClick={() => openViewer(remote ? { path: remoteProjectPath(file.path), remote: remote.taskId, line: openLine } : { path: file.path, workspaceId, line: openLine })}
          data-testid="review-open-viewer"
        >
          查看文件
        </button>
      )}
      {vscode && (
        <button
          type="button"
          className="btn-ghost small"
          disabled={file.status === "deleted"}
          title={file.status === "deleted" ? "文件已删除" : `在 VS Code 里打开到第 ${openLine} 行`}
          onClick={() => onOpen("vscode", openLine)}
          data-testid="review-open-vscode"
        >
          VS Code 打开
        </button>
      )}
      {!remote && (
        <button
          type="button"
          className="btn-ghost small"
          disabled={file.status === "deleted"}
          title={file.status === "deleted" ? "文件已删除" : "在资源管理器里选中这个文件"}
          onClick={() => onOpen("explorer")}
          data-testid="review-reveal"
        >
          在资源管理器中显示
        </button>
      )}
      {!remote && file.status !== "deleted" && <MarkButton link={link} file={{ path: file.path, workspaceId }} line={lineChosen ? openLine : null} />}
    </div>
  );
}
