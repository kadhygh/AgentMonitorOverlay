import { useEffect, useState, type DragEvent } from "react";
import { NAV_SECTION_LABEL, navSectionOrder, type NavSection } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";

// 左栏的顺序 (R5-10, 2026-12-09; the user: 专题在最上，然后是小队，再后面才是项目，设置里可以加一个手动拖顺序): the three
// blocks of the left column, dragged into order here or moved with ↑ ↓; kept by the Host. Dragging a head in the left
// column changes the same setting.

const NOTE: Record<NavSection, string> = { topic: "", squad: "测试功能「工作台」开着时才有", project: "" };

export function NavSectionsSetting({ link, saved, onError }: { link: HostLink; saved: readonly NavSection[] | undefined; onError(text: string | null): void }) {
  const savedKey = navSectionOrder(saved).join();
  const [order, setOrder] = useState<NavSection[]>(() => navSectionOrder(saved));
  const [dragging, setDragging] = useState<NavSection | null>(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- follows the saved order by content
  useEffect(() => setOrder(navSectionOrder(saved)), [savedKey]);
  const put = (next: NavSection[]) => {
    setOrder(next);
    onError(null);
    call(link, "PUT /api/settings", {}, { navSections: next }).catch((err: unknown) => {
      onError(err instanceof HostApiError ? err.message : String(err));
      setOrder(navSectionOrder(saved));
    });
  };
  /** `kind` to index `to` of the list without it. */
  const move = (kind: NavSection, to: number) => {
    const rest = order.filter((k) => k !== kind);
    const next = [...rest.slice(0, to), kind, ...rest.slice(to)];
    if (next.join() !== order.join()) put(next);
  };
  const dropOn = (e: DragEvent<HTMLLIElement>, kind: NavSection) => {
    if (!dragging || dragging === kind) return;
    e.preventDefault();
    const box = e.currentTarget.getBoundingClientRect();
    const rest = order.filter((k) => k !== dragging);
    move(dragging, rest.indexOf(kind) + Number(e.clientY > box.top + box.height / 2));
    setDragging(null);
  };
  return (
    <section className="settings-section" aria-label="左栏" data-testid="nav-sections-settings">
      <span className="settings-heading">左栏</span>
      <span className="settings-hint">专题、小队、项目三块在左栏里从上到下的顺序。拖动排序，或者用 ↑ ↓；在左栏里拖每块的标题也行。</span>
      <ol className="nav-sections-list">
        {order.map((kind, i) => (
          <li
            key={kind}
            className="nav-sections-row"
            draggable
            data-dragging={dragging === kind || undefined}
            onDragStart={(e) => {
              e.dataTransfer.effectAllowed = "move";
              e.dataTransfer.setData("text/plain", kind);
              setDragging(kind);
            }}
            onDragEnd={() => setDragging(null)}
            onDragOver={(e) => {
              if (dragging && dragging !== kind) e.preventDefault();
            }}
            onDrop={(e) => dropOn(e, kind)}
            data-testid="nav-sections-row"
            data-kind={kind}
          >
            <span className="nav-sections-grip" aria-hidden="true">
              ⋮⋮
            </span>
            <span className="settings-label">{NAV_SECTION_LABEL[kind]}</span>
            {NOTE[kind] && <span className="settings-hint">{NOTE[kind]}</span>}
            <span className="spacer" />
            <button type="button" className="btn-ghost small" disabled={i === 0} onClick={() => move(kind, i - 1)} aria-label={`${NAV_SECTION_LABEL[kind]}上移`} title="上移" data-testid="nav-sections-up">
              ↑
            </button>
            <button type="button" className="btn-ghost small" disabled={i === order.length - 1} onClick={() => move(kind, i + 1)} aria-label={`${NAV_SECTION_LABEL[kind]}下移`} title="下移" data-testid="nav-sections-down">
              ↓
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}
