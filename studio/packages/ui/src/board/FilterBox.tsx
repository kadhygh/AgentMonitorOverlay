import { useEffect, useRef, useState } from "react";
import type { FilterChip, QuickFilter } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { showToast } from "../lib/toast.js";
import { addChip, chipLabel, hasChip, hasFilter, sameFilter, STATUS_MARKS, STATUS_WORDS, suggest, toggleChip, type FilterWorld, type Suggestion } from "../shell/filter.js";
import type { ListFilter } from "./listPrefs.js";

// 筛选框 and 快捷标签 (2026-12-01, plans/done/task-list.md): the list's one box (and the 归档助手's 再筛一下). Typing filters at
// once; a suggestion picked turns the word into a chip; 存为标签 keeps the filter under a name in the Host's settings.

type World = Pick<FilterWorld, "workspaces" | "topics" | "projectGroups">;

/** The words of the filter as one line (the default name of a tag). */
export function filterName(f: ListFilter, world: World): string {
  return [...f.chips.map((c) => chipLabel(c, world).replace(/^(不要 )?[^：]+：/, (_m, neg: string | undefined) => (neg ? "!" : ""))), f.text.trim()].filter(Boolean).join(" ").slice(0, 24);
}

const HELP: Array<[string, string]> = [
  ["热更 关卡", "空格分开的每个词都要找到：任务名、会话名、项目名、项目路径、项目分组、专题"],
  ["热更|关卡", "其中一个就行"],
  ["!日志", "不要含这个词的（全角 ！ 也行）"],
  ["G:\\PROJECT\\Block", "带 \\ 或 / 的词只按项目路径找"],
  ["p:block", "只在项目名、路径、分组里找（也可以写 项目:）"],
  ["t:热更  t:无", "只在专题名里找；t:无 是不属于专题的（也可以写 专题:）"],
  ["s:在跑|等你", "按状态：在跑、等你、停着、待办（也可以写 状态:）"],
];

export function FilterBox({
  world,
  filter,
  onChange,
  counts,
  saved,
  onSave,
  testId = "task-filter",
  placeholder = "筛选：项目、专题、路径、任务名…（空格 = 并且，| = 或，! = 不要）",
}: {
  world: World;
  filter: ListFilter;
  onChange(next: Partial<ListFilter>): void;
  /** 「! 等你 N」「● 在跑 N」 beside the box (the list; not the 归档助手). */
  counts?: { waiting: number; running: number };
  /** The quick tags, for 「已存为标签」. */
  saved?: readonly QuickFilter[];
  /** 存为标签 (the list only). */
  onSave?(name: string): Promise<void>;
  testId?: string;
  placeholder?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [help, setHelp] = useState(false);
  const [naming, setNaming] = useState<string | null>(null);
  const word = filter.text.endsWith(" ") ? "" : (filter.text.split(/\s+/).at(-1) ?? "");
  const hints: Suggestion[] = open ? suggest(word, world, filter.chips) : [];
  const any = hasFilter(filter.chips, filter.text);
  const savedAs = saved?.find((q) => sameFilter(q, filter));

  useEffect(() => setActive(0), [word]);
  useEffect(() => {
    if (!open && !help && naming === null) return;
    const onDown = (e: MouseEvent) => {
      if (box.current?.contains(e.target as Node)) return;
      setOpen(false);
      setHelp(false);
      setNaming(null);
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [open, help, naming]);

  const pick = (s: Suggestion | undefined) => {
    if (!s) return;
    const words = filter.text.split(/\s+/);
    words.pop();
    onChange({ chips: addChip(filter.chips, s.chip), text: words.length ? `${words.join(" ")} ` : "" });
    setOpen(false);
    input.current?.focus();
  };
  const clear = () => {
    onChange({ chips: [], text: "" });
    setOpen(false);
  };
  const status = (value: "waiting" | "running") => onChange({ chips: toggleChip(filter.chips, { kind: "status", value }) });
  const save = (name: string) => {
    const n = name.trim();
    if (!n || !onSave) return;
    void onSave(n)
      .then(() => setNaming(null))
      .catch((err) => showToast({ text: err instanceof HostApiError ? err.message : String(err), error: true }));
  };

  return (
    <div className="fbox-row" ref={box}>
      <div className={any ? "fbox has" : "fbox"} onMouseDown={(e) => e.target === e.currentTarget && (e.preventDefault(), input.current?.focus())} data-testid={testId}>
        <svg className="fbox-icon" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M2.5 3.5h11l-4.2 5v4l-2.6 1.2V8.5z" />
        </svg>
        {filter.chips.map((c) => (
          <span key={`${c.neg ? "!" : ""}${c.kind}:${c.value}`} className={c.neg ? "fchip neg" : `fchip k-${c.kind}`} data-testid="filter-chip">
            <button
              type="button"
              className="fchip-label"
              title={c.neg ? "点一下改成「只要这些」" : "点一下改成「不要这些」"}
              onClick={() => onChange({ chips: addChip(filter.chips, { ...c, neg: !c.neg }) })}
            >
              {chipLabel(c, world)}
            </button>
            <button type="button" className="fchip-x" aria-label={`去掉「${chipLabel(c, world)}」`} onClick={() => onChange({ chips: filter.chips.filter((x) => x !== c) })}>
              ×
            </button>
          </span>
        ))}
        <input
          ref={input}
          className="fbox-input"
          value={filter.text}
          placeholder={filter.chips.length ? "" : placeholder}
          aria-label="筛选任务"
          role="combobox"
          aria-expanded={hints.length > 0}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            onChange({ text: e.target.value });
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "ArrowDown" && hints.length) {
              e.preventDefault();
              setActive((i) => Math.min(i + 1, hints.length - 1));
            } else if (e.key === "ArrowUp" && hints.length) {
              e.preventDefault();
              setActive((i) => Math.max(i - 1, 0));
            } else if (e.key === "Enter" && hints.length) {
              e.preventDefault();
              pick(hints[active]);
            } else if (e.key === "Backspace" && !filter.text && filter.chips.length && e.currentTarget.selectionStart === 0) {
              e.preventDefault();
              onChange({ chips: filter.chips.slice(0, -1) });
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              if (hints.length) setOpen(false);
              else clear();
            }
          }}
          data-testid={`${testId}-input`}
        />
        {any && (
          <button type="button" className="fbox-clear" onClick={clear} title="清空打的字和所有标签（Esc）" data-testid={`${testId}-clear`}>
            × 清除
          </button>
        )}
        <button type="button" className="fbox-help-btn" aria-expanded={help} onClick={() => setHelp((v) => !v)} data-testid={`${testId}-help`}>
          写法 ?
        </button>
        {hints.length > 0 && (
          <div className="fbox-pop" role="listbox" aria-label="筛选提示" data-testid={`${testId}-hints`}>
            {hints.map((s, i) => (
              <button
                key={`${s.chip.kind}:${s.chip.value}`}
                type="button"
                role="option"
                aria-selected={i === active}
                className="fbox-hint"
                onMouseEnter={() => setActive(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(s)}
                data-testid="filter-hint"
              >
                <span className="fbox-hint-kind">{s.chip.neg ? "不要" : ""}{s.chip.kind === "workspace" ? "项目" : s.chip.kind === "group" ? "分组" : s.chip.kind === "topic" ? "专题" : "状态"}</span>
                <span className="fbox-hint-label">{s.label}</span>
                <span className="fbox-hint-detail">{s.detail}</span>
              </button>
            ))}
            <span className="fbox-pop-foot">↓ ↑ 选择，Enter 变成标签；不选也能直接筛</span>
          </div>
        )}
        {help && (
          <div className="fbox-pop fbox-help" role="dialog" aria-label="筛选的写法" data-testid={`${testId}-help-pop`}>
            {HELP.map(([code, text]) => (
              <div key={code} className="fbox-help-row">
                <code>{code}</code>
                <span>{text}</span>
              </div>
            ))}
            <div className="fbox-help-row">
              <span />
              <span>打字时下面会列出对得上的项目、分组、专题、状态，选一个变成标签（按这一项精确匹配）。Backspace 删最后一个标签，Esc 全部清空。左栏点项目或专题等于换成那一个标签。</span>
            </div>
          </div>
        )}
      </div>
      {counts && (
        <>
          <button type="button" className="fstat waiting" aria-pressed={hasChip(filter.chips, { kind: "status", value: "waiting" })} onClick={() => status("waiting")} title="只看等你处理的（审批、提问、决定、留言）" data-testid="filter-waiting">
            {STATUS_MARKS.waiting} {STATUS_WORDS.waiting} {counts.waiting}
          </button>
          <button type="button" className="fstat running" aria-pressed={hasChip(filter.chips, { kind: "status", value: "running" })} onClick={() => status("running")} title="只看正在跑的" data-testid="filter-running">
            {STATUS_MARKS.running} {STATUS_WORDS.running} {counts.running}
          </button>
        </>
      )}
      {onSave && any && (
        <span className="fsave-wrap">
          {savedAs ? (
            <span className="fsave done" data-testid="filter-saved">已存为标签「{savedAs.name}」</span>
          ) : (
            <button type="button" className="fsave" onClick={() => setNaming(filterName(filter, world))} data-testid="filter-save">
              存为标签
            </button>
          )}
          {naming !== null && (
            <form
              className="fbox-pop fsave-pop"
              onSubmit={(e) => {
                e.preventDefault();
                save(naming);
              }}
            >
              <label className="fsave-label">
                标签名
                <input className="field" autoFocus value={naming} maxLength={24} onChange={(e) => setNaming(e.target.value)} onKeyDown={(e) => e.key === "Escape" && (e.preventDefault(), e.stopPropagation(), setNaming(null))} data-testid="filter-save-name" />
              </label>
              <span className="fsave-note">名字和已有的标签重了会覆盖它。</span>
              <span className="fsave-actions">
                <button type="button" className="btn-ghost small" onClick={() => setNaming(null)}>
                  取消
                </button>
                <button type="submit" className="btn-primary small" disabled={!naming.trim()} data-testid="filter-save-ok">
                  保存
                </button>
              </span>
            </form>
          )}
        </span>
      )}
    </div>
  );
}

/** Saves the tags in this order (the Host keeps them with the settings). */
export async function saveQuickFilters(link: HostLink, list: readonly QuickFilter[]): Promise<void> {
  await call(link, "PUT /api/settings", {}, { quickFilters: list.map((q) => ({ id: q.id, name: q.name, chips: q.chips, text: q.text })) });
}

/**
 * 快捷标签: a row under the box. A click applies one (again: takes it off); the one equal to the filter is lit. × deletes
 * it (撤销 brings it back), drag to reorder, right-click to rename. `compact`: the 归档助手's (apply only).
 */
export function QuickTags({ link, tags, filter, onApply, compact = false }: { link: HostLink; tags: readonly QuickFilter[]; filter: ListFilter; onApply(next: ListFilter): void; compact?: boolean }) {
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [undo, setUndo] = useState<{ tag: QuickFilter; at: number; list: QuickFilter[] } | null>(null);
  useEffect(() => {
    if (!undo) return;
    const t = setTimeout(() => setUndo(null), 8000);
    return () => clearTimeout(t);
  }, [undo]);
  const save = (list: QuickFilter[]) => void saveQuickFilters(link, list).catch((err) => showToast({ text: err instanceof HostApiError ? err.message : String(err), error: true }));
  if (!tags.length && !undo) return null;
  const empty: ListFilter = { chips: [] as FilterChip[], text: "" };

  return (
    <div className={compact ? "qtags compact" : "qtags"} role="group" aria-label="快捷标签" data-testid="quick-tags">
      <span className="qtags-label">快捷标签</span>
      {tags.map((q) => {
        const lit = sameFilter(q, filter);
        if (renaming?.id === q.id) {
          return (
            <input
              key={q.id}
              className="qtag-rename field"
              autoFocus
              value={renaming.name}
              maxLength={24}
              aria-label={`给「${q.name}」改名`}
              onChange={(e) => setRenaming({ id: q.id, name: e.target.value })}
              onBlur={() => setRenaming(null)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  setRenaming(null);
                } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  const name = renaming.name.trim();
                  if (name && name !== q.name) save(tags.map((t) => (t.id === q.id ? { ...t, name } : t)));
                  setRenaming(null);
                }
              }}
              data-testid="quick-tag-rename"
            />
          );
        }
        return (
          <span
            key={q.id}
            className={["qtag", lit ? "lit" : "", over === q.id && dragging && dragging !== q.id ? "drop" : ""].filter(Boolean).join(" ")}
            draggable={!compact}
            onDragStart={(e) => {
              e.dataTransfer.effectAllowed = "move";
              e.dataTransfer.setData("application/x-amo-qtag", q.id);
              setDragging(q.id);
            }}
            onDragOver={(e) => {
              if (!dragging) return;
              e.preventDefault();
              setOver(q.id);
            }}
            onDragLeave={() => setOver((o) => (o === q.id ? null : o))}
            onDrop={(e) => {
              e.preventDefault();
              if (dragging && dragging !== q.id) {
                const moved = tags.find((t) => t.id === dragging)!;
                const rest = tags.filter((t) => t.id !== dragging);
                const at = rest.findIndex((t) => t.id === q.id);
                const from = tags.findIndex((t) => t.id === dragging);
                const to = tags.findIndex((t) => t.id === q.id);
                rest.splice(from < to ? at + 1 : at, 0, moved);
                save(rest);
              }
              setDragging(null);
              setOver(null);
            }}
            onDragEnd={() => {
              setDragging(null);
              setOver(null);
            }}
            data-testid="quick-tag"
          >
            <button
              type="button"
              className="qtag-name"
              aria-pressed={lit}
              title={`${lit ? "再点一下取消" : "按这个标签筛选"}：${[...q.chips.map((c) => `[${c.kind}]`), q.text].join(" ").trim()}${compact ? "" : "。右键改名，拖动排序"}`}
              onClick={() => onApply(lit ? empty : { chips: q.chips, text: q.text })}
              onContextMenu={(e) => {
                if (compact) return;
                e.preventDefault();
                setRenaming({ id: q.id, name: q.name });
              }}
            >
              {q.name}
            </button>
            {!compact && (
              <button
                type="button"
                className="qtag-x"
                aria-label={`删除快捷标签「${q.name}」`}
                onClick={() => {
                  setUndo({ tag: q, at: tags.indexOf(q), list: [...tags] });
                  save(tags.filter((t) => t.id !== q.id));
                }}
                data-testid="quick-tag-delete"
              >
                ×
              </button>
            )}
          </span>
        );
      })}
      {undo && (
        <span className="qtags-undo" data-testid="quick-tag-undo-bar">
          已删除「{undo.tag.name}」
          <button
            type="button"
            className="link-btn"
            onClick={() => {
              const list = tags.filter((t) => t.id !== undo.tag.id);
              list.splice(Math.min(undo.at, list.length), 0, undo.tag);
              save(list);
              setUndo(null);
            }}
            data-testid="quick-tag-undo"
          >
            撤销
          </button>
        </span>
      )}
    </div>
  );
}
