import { useEffect, useState, useSyncExternalStore } from "react";
import { ActionMenu } from "../lib/ActionMenu.js";
import { showToast } from "../lib/toast.js";
import { dropOffer, offered, watchOffer } from "./offer.js";
import { closeOtherViewers, pinViewer, viewerState } from "./open.js";

// What the viewer, the 查看包 and the Git Review windows have in common in their heads (R4-20, 2026-12-08).

/** Whose window it is. */
export function SessionTag({ name }: { name: string | null }) {
  return name ? (
    <span className="win-session" title={`会话「${name}」的窗口：它再打开文件或改动，还用这个窗口`} data-testid="window-session">
      {name}
    </span>
  ) : null;
}

/** 锁定, and beside it a small menu with 关掉其他查看器. `what`: what opens in a new window once this one is kept. */
export function PinButtons({ what }: { what: string }) {
  const [pinned, setPinned] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number; others: number } | null>(null);
  const fail = (err: unknown) => showToast({ text: String(err), error: true });
  useEffect(() => {
    void viewerState()
      .then((s) => setPinned(s.pinned))
      .catch(() => undefined);
  }, []);
  const closeOthers = () =>
    void closeOtherViewers()
      .then((r) => showToast({ text: `关掉了 ${r.closed} 个查看器${r.kept ? `；另外 ${r.kept} 个里有没保存或没复制的批注，没关` : ""}` }))
      .catch(fail);
  return (
    <span className="vw-pins">
      <button
        type="button"
        className="btn-ghost small vw-pin"
        aria-pressed={pinned}
        disabled={pinned}
        title={pinned ? `已锁定：这个窗口会保留，之后${what}在新窗口里` : `锁定这个窗口：之后${what}在新窗口里，这个窗口保留`}
        onClick={() => void pinViewer().then(setPinned).catch(fail)}
        data-testid="viewer-pin"
      >
        {pinned ? "已锁定" : "锁定"}
      </button>
      {!!window.amo?.closeOtherViewers && (
        <button
          type="button"
          className="btn-ghost small vw-more"
          aria-label="关掉其他查看器…"
          aria-haspopup="menu"
          title="关掉其他查看器…"
          onClick={(e) => {
            const at = e.currentTarget.getBoundingClientRect();
            void viewerState()
              .then((s) => setMenu({ x: at.left, y: at.bottom + 4, others: s.others }))
              .catch(fail);
          }}
          data-testid="viewer-more"
        >
          ▾
        </button>
      )}
      {menu && (
        <ActionMenu
          label="窗口"
          at={menu}
          testId="viewer-more-menu"
          onClose={() => setMenu(null)}
          groups={[[{ label: menu.others ? `关掉其他查看器（${menu.others} 个）` : "没有其他可以关的查看器", disabled: !menu.others, title: "锁定的查看器和 Git Review 窗口不关", run: closeOthers }]]}
        />
      )}
    </span>
  );
}

/** What an AI opened while a comment was being written here: shown when the person says so. */
export function OfferBar() {
  const offer = useSyncExternalStore(watchOffer, offered);
  if (!offer) return null;
  return (
    <div className="vw-offer" role="status" data-testid="viewer-offer">
      <span className="vw-offer-text" title={offer.text}>
        {offer.text}
      </span>
      <button
        type="button"
        className="btn-primary small"
        title="没写完的批注会留着，回到那个文件还在"
        onClick={() => {
          dropOffer();
          offer.open();
        }}
        data-testid="viewer-offer-open"
      >
        打开
      </button>
      <button type="button" className="btn-ghost small" aria-label="先不看" title="先不看" onClick={dropOffer}>
        ×
      </button>
    </div>
  );
}
