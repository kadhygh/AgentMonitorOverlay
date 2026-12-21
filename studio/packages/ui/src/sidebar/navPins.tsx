import { useEffect, useRef, useState, type ReactNode } from "react";
import type { NavPin, NavPinChange } from "@amo-studio/protocol";
import { call, type HostLink } from "../host/client.js";
import { showToast } from "../lib/toast.js";
import { useSettings } from "../settings/useSettings.js";

const change = (link: HostLink, navPinChange: NavPinChange) => call(link, "PUT /api/settings", {}, { navPinChange });
const fail = (err: unknown) => showToast({ text: err instanceof Error ? err.message : String(err), error: true });
export const pinKey = (p: NavPin) => `${p.kind}:${p.id}`;

export function useNavPins(link: HostLink, oldProjects?: readonly string[]) {
  const settings = useSettings(link);
  const pins = settings?.navPins ?? [];
  // Only the main window has the installation's old project ordering. The Host also guards this against a reload.
  const migrate = settings?.navProjectsMigrated === false && !!oldProjects?.length;
  useEffect(() => {
    if (migrate) void change(link, { action: "migrate", projects: [...oldProjects!] }).catch(fail);
  }, [link, migrate]); // eslint-disable-line react-hooks/exhaustive-deps
  const has = (pin: NavPin) => pins.some((p) => p.kind === pin.kind && p.id === pin.id);
  const toggle = (pin: NavPin, attentionId = pin.id) => {
    const remove = has(pin);
    void change(link, { action: remove ? "remove" : "add", pin }).then((result) => {
      if (remove && result.attention?.[attentionId] === "track") showToast("已从置顶移走，仍在追踪（Focus 照旧置顶）");
    }).catch(fail);
  };
  const move = (pin: NavPin, target: NavPin, after: boolean) => void change(link, { action: "move", pin, target, after }).catch(fail);
  return { pins, has, toggle, move };
}

export type NavPins = ReturnType<typeof useNavPins>;

export function PinItem({ nav, pin, close, attentionId, testId = "nav-pin-item" }: { nav: NavPins; pin: NavPin; close(): void; attentionId?: string; testId?: string }) {
  return <button type="button" role="menuitem" data-testid={testId} onClick={() => { close(); nav.toggle(pin, attentionId); }}>{nav.has(pin) ? "取消置顶" : "置顶"}</button>;
}

/** Drag only a pin's own row, never a task under a pinned project or the lead under a pinned squad. */
export function NavPinned({ nav, render }: { nav: NavPins; render(pin: NavPin): ReactNode }) {
  const [drag, setDrag] = useState<NavPin | null>(null);
  const [over, setOver] = useState<{ key: string; after: boolean } | null>(null);
  const nested = useRef(false);
  const end = () => { setDrag(null); setOver(null); };
  const afterRow = (e: React.DragEvent<HTMLDivElement>) => {
    const row = e.currentTarget.querySelector(".nav-row") ?? e.currentTarget;
    const rect = row.getBoundingClientRect();
    return e.clientY > rect.top + rect.height / 2;
  };
  const entries = nav.pins.flatMap((pin) => {
    const row = render(pin);
    return row ? [{ pin, row }] : [];
  });
  if (!entries.length) return null;
  return (
    <section className="nav-section-box" aria-label="置顶" data-testid="nav-pinned">
      <div className="sb-label">置顶</div>
      {entries.map(({ pin, row }, i) => {
        const key = pinKey(pin);
        const canDrop = drag && pinKey(drag) !== key;
        return (
          <div key={key} className="sb-pin-entry" data-pin={key} draggable
            data-dragging={drag && pinKey(drag) === key || undefined}
            data-drop={over?.key === key ? over.after ? "after" : "before" : undefined}
            onMouseDownCapture={(e) => { nested.current = !!(e.target as Element).closest(".sb-under, .sb-acts, input, .ctx-menu"); }}
            onDragStart={(e) => {
              if (nested.current) return e.preventDefault();
              e.dataTransfer.effectAllowed = "move";
              e.dataTransfer.setData("application/x-amo-pin", key);
              setDrag(pin);
            }}
            onDragEnd={end}
            onDragOver={(e) => {
              if (!canDrop) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = "move";
              setOver({ key, after: afterRow(e) });
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver((cur) => cur?.key === key ? null : cur);
            }}
            onDrop={(e) => {
              if (!canDrop || !drag) return;
              e.preventDefault();
              nav.move(drag, pin, afterRow(e));
              end();
            }}
            onKeyDown={(e) => {
              if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown") || (e.target as Element).closest(".sb-under")) return;
              e.preventDefault();
              const after = e.key === "ArrowDown";
              const target = entries[i + (after ? 1 : -1)];
              if (target) nav.move(pin, target.pin, after);
            }}
          >{row}</div>
        );
      })}
    </section>
  );
}
