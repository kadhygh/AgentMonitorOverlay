import { useState } from "react";
import type { DeskSquads, SquadTopic, Topic } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { Modal } from "../lib/Modal.js";
import { showToast } from "../lib/toast.js";

// 加到专题 (R5-10, 2026-12-09; the user: 允许小队加到专题里): from the 小队's page head. One topic at most: its card goes
// onto that topic's canvas, and its 领队 and 队员 read the topic (its documents and canvas) without becoming its 主控.
// Taken out here or from the card's menu on the canvas.

export function SquadTopicButton({ link, squadId, name, topic, topics, onData }: { link: HostLink; squadId: string; name: string; topic: SquadTopic | undefined; topics: readonly Topic[]; onData(data: DeskSquads): void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const live = topics.filter((t) => !t.archivedAt);
  async function put(to: string | null) {
    setBusy(true);
    try {
      onData(await call(link, "PATCH /api/desk/squads/:id", { id: squadId }, { topic: to }));
      setOpen(false);
    } catch (err) {
      showToast({ text: err instanceof HostApiError ? err.message : String(err), error: true });
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button
        type="button"
        className={topic ? "btn-ghost small squad-topic is-in" : "btn-ghost small squad-topic"}
        onClick={() => setOpen(true)}
        title={topic ? `在专题「${topic.title}」里${topic.archived ? "（专题已归档）" : ""}：点一下换专题或移出` : "把小队加到一个专题里：卡片放上专题的画布，领队和队员能读这个专题"}
        data-testid="squad-topic"
      >
        {topic ? `专题「${topic.title}」${topic.archived ? "（已归档）" : ""}` : "加到专题…"}
      </button>
      {open && (
        <Modal className="squad-topic-modal" labelledBy="squad-topic-title" testId="squad-topic-dialog" busy={busy} onClose={() => setOpen(false)}>
          <span className="modal-title" id="squad-topic-title">
            小队「{name}」加到专题
          </span>
          <span className="settings-hint">一个小队只在一个专题里。小队卡片会放到专题画布上；领队和队员能读这个专题的文档和画布，但不是专题的主控。</span>
          {live.length === 0 ? (
            <span className="settings-hint">还没有专题：先在左栏建一个。</span>
          ) : (
            <ul className="squad-topic-list" aria-label="专题">
              {live.map((t) => (
                <li key={t.id}>
                  <button type="button" className="squad-topic-pick" aria-current={t.id === topic?.id} disabled={busy || t.id === topic?.id} onClick={() => void put(t.id)} data-testid="squad-topic-pick" data-topic={t.id}>
                    <span className="squad-topic-name">{t.title}</span>
                    {t.id === topic?.id && <span className="squad-topic-here">✓ 现在在这里</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="squad-topic-actions">
            {topic && (
              <button type="button" className="btn-ghost small soft-danger" disabled={busy} onClick={() => void put(null)} title="小队还在，只是不在这个专题里了：画布上的卡片拿掉" data-testid="squad-topic-leave">
                移出专题「{topic.title}」
              </button>
            )}
            <span className="spacer" />
            <button type="button" className="btn-ghost small" disabled={busy} onClick={() => setOpen(false)}>
              取消
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
