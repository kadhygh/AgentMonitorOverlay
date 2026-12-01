// One mark (任务标记, 2026-12-01; the list of a task's marks is lib/taskMarks.tsx). On its own, without what the task
// marks read (值守, 远程), so windows that only draw a 「远程」 — the viewer, view packs — do not load those.

/** One mark. Also for marks that are not a task's but should look like one (a session 值守 started: `id` "duty"). */
export function MarkTag({ id, label, detail, title, off, testId }: { id: string; label: string; detail?: string | undefined; title?: string | undefined; off?: boolean | undefined; testId?: string | undefined }) {
  return (
    <span className="amo-mark" data-mark={id} data-off={off ? "" : undefined} title={title} aria-label={detail ? `${label} ${detail}` : label} data-testid={testId ?? `mark-${id}`}>
      <span className="amo-mark-label">{label}</span>
      {detail && <span className="amo-mark-detail">{detail}</span>}
    </span>
  );
}
