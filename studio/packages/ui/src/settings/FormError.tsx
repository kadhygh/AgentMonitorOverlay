import { HostApiError } from "../host/client.js";

// A failure said in one Chinese sentence, the raw words (PowerShell's, R5-11 2026-12-09: a friend got the whole command
// line thrown at them when 「添加」 a channel failed) folded under 详情, for sending to whoever looks into it.

export interface FormErr {
  text: string;
  detail?: string;
}

export const formErr = (err: unknown): FormErr =>
  err instanceof HostApiError ? { text: err.message, ...(err.detail ? { detail: err.detail } : {}) } : { text: err instanceof Error ? err.message : String(err) };

export function FormError({ error, testId }: { error: FormErr; testId?: string }) {
  return (
    <span className="form-error" role="alert" data-testid={testId}>
      {error.text}
      {error.detail && (
        <details className="form-error-detail">
          <summary>详情</summary>
          <pre>{error.detail}</pre>
        </details>
      )}
    </span>
  );
}
