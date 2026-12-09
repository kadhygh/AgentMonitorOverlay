import type { PermissionShell } from "@amo-studio/protocol";

// 审批规则 (R5-3, 2026-12-09, plans/permissions.md): a command line cut into the commands it runs, each into words. Only
// plain writing is read; anything a shell would work out while running (variables, subcommands, script blocks, files
// written by a redirection) makes the whole line unclear, and an unclear line is asked about as before. Not a shell
// parser: what it does not know it refuses, so a mistake here costs a question, not a command let through.

/** One command of a line. `words`: quotes taken off; `raw`: as written. */
export interface Segment {
  words: string[];
  raw: string;
  /** It reads another command's output: the whole pipeline up to and with it, as written. */
  piped?: string;
}

export type Split = { ok: true; segments: Segment[] } | { ok: false; why: string };

/** Longer than any command a person could check on a card. */
const MAX_COMMAND = 8000;

/** Redirections that write no file: errors joined to the output, or output thrown away. */
const HARMLESS_REDIRECT: Record<PermissionShell, RegExp> = {
  bash: /^(?:[12]?>&[12]|[12]?>{1,2} ?\/dev\/null|&> ?\/dev\/null)(?=[\s;|&]|$)/,
  powershell: /^(?:[2-6*]>&1|[1-6*]?>{1,2} ?\$null)(?=[\s;|]|$)/i,
};

/** Outside quotes these mean the shell works something out: the line is unclear. */
const UNCLEAR: Record<PermissionShell, RegExp> = {
  // A backslash too: it joins or escapes, and how many of them arrive depends on who hands the line to bash. Wildcards:
  // bash puts the folder's file names in their place, and a file named `--pre=python` becomes an option (the review of
  // 2026-12-09: `rg TODO *`).
  bash: /[$`(){}<>\\*?[]/,
  // PowerShell also takes typographic quotes and dashes for plain ones.
  powershell: /[$`(){}<>\u2018-\u201e\u2013-\u2015]/,
};

class Unclear extends Error {}

export function splitCommand(text: string, shell: PermissionShell): Split {
  try {
    return { ok: true, segments: split(text.replace(/\r\n/g, "\n").trim(), shell) };
  } catch (err) {
    if (err instanceof Unclear) return { ok: false, why: err.message };
    throw err;
  }
}

function split(text: string, shell: PermissionShell): Segment[] {
  if (!text) throw new Unclear("命令是空的");
  if (text.length > MAX_COMMAND) throw new Unclear("命令太长");
  // Control and invisible characters: what is shown would not be what runs.
  if (/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/.test(text)) throw new Unclear("里面有看不见的字符");
  const ps = shell === "powershell";
  const segments: Segment[] = [];
  let words: string[] = [];
  let word: string | null = null;
  let start = 0;
  let i = 0;
  /** A | && || was read and its right side has not come yet. */
  let owed = false;
  /** Where the pipeline being read began, and whether what is being read is fed by a pipe. */
  let pipeline = 0;
  let fed = false;
  const endWord = () => {
    if (word !== null) words.push(word);
    word = null;
  };
  const endSegment = (by: "line" | "semicolon" | "join" | "end", at: number) => {
    endWord();
    if (words.length) {
      const raw = text.slice(start, at).trim();
      checkFirst(words[0]!, raw, shell);
      segments.push({ words, raw, ...(fed ? { piped: text.slice(pipeline, at).trim() } : {}) });
      owed = by === "join";
    } else if (text.slice(start, at).trim()) throw new Unclear("只有重定向，没有命令");
    else if (by === "join" || by === "semicolon" || (by === "end" && owed)) throw new Unclear("连接符旁边少了命令");
    words = [];
  };
  while (i < text.length) {
    const c = text[i]!;
    if (c === "\n") {
      endSegment("line", i);
      start = ++i;
      if (!owed) [pipeline, fed] = [i, false];
      continue;
    }
    if (c === ";") {
      endSegment("semicolon", i);
      start = ++i;
      [pipeline, fed] = [i, false];
      continue;
    }
    const redirect = word === null ? HARMLESS_REDIRECT[shell].exec(text.slice(i, i + 20)) : null;
    if (redirect) {
      i += redirect[0].length;
      continue;
    }
    if (c === "|" || c === "&") {
      const two = text[i + 1] === c;
      if (c === "&" && !two) throw new Unclear(ps ? "有 &（调用运算符或后台运行）" : "有 &（后台运行）");
      if (c === "|" && text[i + 1] === "&") throw new Unclear("有 |&");
      endSegment("join", i);
      i += two ? 2 : 1;
      start = i;
      if (two) [pipeline, fed] = [i, false];
      else fed = true;
      continue;
    }
    if (c === " " || c === "\t") {
      endWord();
      i++;
      continue;
    }
    if (/\s/.test(c)) throw new Unclear("里面有特殊的空白字符");
    if (c === "#" && word === null) throw new Unclear("有注释");
    if (c === "'" || c === '"') {
      const [value, next] = quoted(text, i, shell);
      word = (word ?? "") + value;
      i = next;
      // PowerShell ends the argument at a closing quote when the word began with it: 'a'b is two words, a'b' is one.
      if (ps && text[i] !== undefined && !/[\s;|,]/.test(text[i]!)) throw new Unclear("引号后面紧跟着别的字");
      continue;
    }
    if (UNCLEAR[shell].test(c)) throw new Unclear(c === "$" ? "有变量或子命令" : c === ">" || c === "<" ? "有重定向" : c === "\\" ? "引号外面有反斜杠" : /[*?[]/.test(c) ? "有通配符" : `有 ${c}`);
    if (ps && c === "@" && word === null) throw new Unclear("有 @（数组、参数表或多行文字）");
    if (ps && c === ",") {
      // a,b goes to a program as two arguments, so it is read as two words here: an option cannot hide behind a comma.
      if (!words.length) throw new Unclear("命令开头有逗号");
      endWord();
      i++;
      continue;
    }
    word = (word ?? "") + c;
    i++;
  }
  endSegment("end", text.length);
  if (!segments.length) throw new Unclear("命令是空的");
  if (ps && segments.some((s) => s.words.includes("--%"))) throw new Unclear("有 --%");
  return segments;
}

/** The text between the quotes at `i`, and where it goes on after them. */
function quoted(text: string, i: number, shell: PermissionShell): [string, number] {
  const q = text[i]!;
  let value = "";
  for (let j = i + 1; j < text.length; j++) {
    const c = text[j]!;
    if (c === q) {
      // PowerShell: a doubled quote is the quote itself.
      if (shell === "powershell" && text[j + 1] === q) {
        value += q;
        j++;
        continue;
      }
      return [value, j + 1];
    }
    if (q === '"' && (c === "$" || c === "`")) throw new Unclear(c === "$" ? "双引号里有变量或子命令" : "双引号里有反引号");
    if (q === '"' && shell === "bash" && c === "\\" && /[$`"\\\n]/.test(text[j + 1] ?? "")) throw new Unclear("双引号里有转义");
    // PowerShell closes a string at a typographic quote of the same kind.
    if (shell === "powershell" && (q === '"' ? /[\u201c-\u201e]/ : /[\u2018-\u201b]/).test(c)) throw new Unclear("引号里有弯引号");
    value += c;
  }
  throw new Unclear("引号没有配对");
}

/** The first word has to be a program's name as it stands. */
function checkFirst(first: string, raw: string, shell: PermissionShell): void {
  if (/^[A-Za-z_]\w*\+?=/.test(first)) throw new Unclear("前面带着环境变量");
  // In PowerShell a quoted first word is a piece of text, not a command.
  if (shell === "powershell" && /^['"]/.test(raw)) throw new Unclear("命令名带引号");
  if (!/^[\w./\\:][\w./\\:+ -]*$/.test(first)) throw new Unclear("命令名看不清");
}
