// The one place that finds paths and commit ids written as plain text (R6-36, 2026-12-19; the user: 会话里的路径之类的点不了).
// Inline code and Markdown links are the Markdown's own tokens (markdown.tsx renderInline); what a person or a model
// writes without backticks goes through here, wherever the Markdown is drawn — the conversation, 领队告诉你, 小队动态,
// the 领队's recap. Only a guess: the Host says what exists (files/exists.ts) before anything becomes a link, so what
// does not stays as written.

/** 7–40 hex digits with a letter and a digit among them: a word like 「deadbeef」 or a number is not taken for one. */
export const isCommitId = (s: string): boolean => /^[0-9a-f]{7,40}$/.test(s) && /[a-f]/.test(s) && /\d/.test(s);

// A path from a drive (up to a space, a quote or Chinese text; a folder may end with its slash), one from the project's
// root with a file's ending (and maybe :line or :line-line), a folder of two or more names ending with a slash, or a
// commit id; none inside a longer word or path.
const BARE = /(?<![A-Za-z0-9])[A-Za-z]:[\\/][^\s`"'<>|*?　-〿一-鿿＀-￯]+|(?<![\w./\\-])(?:[\w.-]+[\\/])+[\w-][\w.-]*\.[A-Za-z][A-Za-z0-9]*(?::\d+(?:-\d+)?)?(?![\w/\\])|(?<![\w./\\-])(?:[\w.-]+[\\/]){2,}(?![\w.-])|(?<![\w./\\-])[0-9a-f]{7,40}(?![\w/\\-])/g;

/** A path or a commit id found in text. */
export interface Mention {
  kind: "path" | "commit";
  text: string;
}

/** `text` cut into what stays as written and what may be a path or a commit (the end of a sentence is not the path's). */
export function splitMentions(text: string): Array<string | Mention> {
  const out: Array<string | Mention> = [];
  let last = 0;
  const plain = (to: number) => {
    if (to > last) out.push(text.slice(last, to));
  };
  for (const m of text.matchAll(BARE)) {
    const hit = m[0];
    const at = m.index;
    if (/^[0-9a-f]+$/.test(hit)) {
      if (!isCommitId(hit)) continue;
      plain(at);
      out.push({ kind: "commit", text: hit });
      last = at + hit.length;
      continue;
    }
    const path = hit.replace(/[.,;:!?)\]]+$/, "");
    if (!path) continue;
    plain(at);
    out.push({ kind: "path", text: path });
    last = at + path.length;
  }
  plain(text.length);
  return out;
}
