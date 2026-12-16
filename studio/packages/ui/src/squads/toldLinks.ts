// 领队告诉你 that opens what it names (R5-20, 2026-12-09; the user: 两种都做): a commit id opens Reviewer on it, a file path
// the viewer. The 领队 writes them bare more often than as `code`: those are put in backticks here, so the card's
// Markdown hands them to its links (LeadWords.tsx ToldLink) as it does code a model wrote.

/** 7–40 hex digits with a letter and a digit among them: a word like 「deadbeef」 or a number is not taken for one. */
export const isCommitId = (s: string): boolean => /^[0-9a-f]{7,40}$/.test(s) && /[a-f]/.test(s) && /\d/.test(s);

// Left as written: code (fenced or not), bold and italics (the Markdown draws their text plain, a backtick in it would
// show), pictures, links and web addresses.
// A fence ends at as many backticks or tildes as it began with (R6-26); tildes only from a line's start, 「好~~~」 is prose.
const KEEP = /(?<ticks>`{3,})[\s\S]*?(?:\k<ticks>|$)|(?<=^|\n)[ \t]*(?<tildes>~{3,})[\s\S]*?(?:\n[ \t]*\k<tildes>|$)|`[^`\n]*`|\*\*[^*]+\*\*|\*[^*\s][^*]*\*|!?\[[^\]]*\]\([^)]*\)|https?:\/\/[^\s<>()]+/g;

// A path from a drive (up to a space, a quote or Chinese text), one from the project's root with a file's ending (and
// maybe :line or :line-line), or a commit id; none inside a longer word or path.
const BARE = /[A-Za-z]:[\\/][^\s`"'<>|*?　-〿一-鿿＀-￯]+|(?<![\w./\\-])(?:[\w.-]+[\\/])+[\w-][\w.-]*\.[A-Za-z][A-Za-z0-9]*(?::\d+(?:-\d+)?)?(?![\w/\\])|(?<![\w./\\-])[0-9a-f]{7,40}(?![\w/\\-])/g;

function linkBare(text: string): string {
  return text.replace(BARE, (hit) => {
    if (/^[0-9a-f]+$/.test(hit)) return isCommitId(hit) ? `\`${hit}\`` : hit;
    // The end of the sentence is not the path's.
    const path = hit.replace(/[.,;:!?)\]]+$/, "");
    return `\`${path}\`${hit.slice(path.length)}`;
  });
}

/** The card's text with its bare commit ids and file paths in backticks. */
export function linkTold(text: string): string {
  let out = "";
  let last = 0;
  for (const m of text.matchAll(KEEP)) {
    out += linkBare(text.slice(last, m.index)) + m[0];
    last = m.index + m[0].length;
  }
  return out + linkBare(text.slice(last));
}
