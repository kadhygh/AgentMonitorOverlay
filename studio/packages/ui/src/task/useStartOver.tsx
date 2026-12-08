import { useState, type ReactNode } from "react";
import { HostApiError } from "../host/client.js";
import { ConfirmDialog } from "../lib/ConfirmDialog.js";

/**
 * Sends `send({})`; when the model would remember nothing of the conversation (`memory_gone`, R4-16, 2026-12-08: Claude
 * Code deletes records not touched for 30 days), asks the person first. null: they cancelled, nothing was sent.
 * `asking`: the question is up, however long they take.
 */
export type OrStartOver = <T>(send: (over: { startOver?: true }) => Promise<T>, asking?: () => void) => Promise<T | null>;

export function useStartOver(): { orStartOver: OrStartOver; dialog: ReactNode } {
  const [ask, setAsk] = useState<{ why: string; answer(ok: boolean): void } | null>(null);
  const orStartOver: OrStartOver = async (send, asking) => {
    try {
      return await send({});
    } catch (err) {
      if (!(err instanceof HostApiError) || err.code !== "memory_gone") throw err;
      asking?.();
      const why = err.message.split("\n")[0]!;
      const ok = await new Promise<boolean>((answer) => setAsk({ why, answer }));
      setAsk(null);
      return ok ? send({ startOver: true }) : null;
    }
  };
  const dialog = ask && (
    <ConfirmDialog title="模型不记得这个会话了" action="从头开始，发送" onCancel={() => ask.answer(false)} onConfirm={() => ask.answer(true)} testId="start-over-confirm">
      <ul className="confirm-risks">
        <li>{ask.why}</li>
        <li>上面的对话在 Studio 里都还在。现在发送，模型只看得到这条消息，需要的前文请写进去。</li>
      </ul>
    </ConfirmDialog>
  );
  return { orStartOver, dialog };
}
