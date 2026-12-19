import { createContext, Fragment, memo, useContext, useMemo, useState, type ComponentType, type ReactNode } from "react";
import { copyText } from "../host/client.js";
import { languageForFence } from "./highlight.js";
import { CodeTokens } from "./CodeTokens.js";
import { useWorkerHighlight } from "./useWorkerHighlight.js";
import { splitMentions } from "./mentions.js";

// Safe markdown for agent replies: fenced code, headings, nested lists, tables, quotes, paragraphs, and inline
// code / bold / italic / links. Everything is rendered as React text, never as HTML. Every block carries its
// [start, end) range in the source so annotations can anchor to it (stage 2).

export interface ListItem {
  text: string;
  children: ListNode | null;
  /** Indented paragraphs that came after its child list (shown below it). */
  after?: string[];
}
export interface ListNode {
  ordered: boolean;
  items: ListItem[];
  /** An ordered list's first number when it is not 1. */
  start?: number;
}

/** A list's lines: its items, and paragraphs indented under an item after a blank line. */
type ListLine = { indent: number; ordered: boolean; num: number; text: string; para?: true };

export type Block = { start: number; end: number } & (
  | { kind: "code"; lang: string; text: string }
  | { kind: "heading"; level: number; text: string }
  | { kind: "list"; list: ListNode }
  | { kind: "table"; header: string[]; rows: string[][] }
  | { kind: "quote"; text: string }
  | { kind: "paragraph"; text: string }
);

const LIST_ITEM = /^(\s*)(?:([-*+])|(\d+)[.)])\s+(.*)$/;
// A code fence as CommonMark has it (R6-26, 2026-12-16: a reply's ````text … ```` came out as headings and lists): three
// or more backticks or tildes, closed by at least as many of the same — shorter ones inside are the code's own.
const FENCE = /^\s*(`{3,}|~{3,})\s*([\w+#.-]*)\s*$/;
const closesFence = (line: string, open: string) => new RegExp(`^\\s*${open[0]}{${open.length},}\\s*$`).test(line);
const TABLE_SEPARATOR = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

function splitRow(line: string): string[] {
  let body = line.trim();
  if (body.startsWith("|")) body = body.slice(1);
  if (body.endsWith("|")) body = body.slice(0, -1);
  return body.split("|").map((c) => c.trim());
}

/** Builds nested lists from indented item lines (2+ spaces of extra indent opens a child list). */
function newList(l: ListLine): ListNode {
  return { ordered: l.ordered, items: [], ...(l.ordered && l.num !== 1 ? { start: l.num } : {}) };
}

function buildList(lines: ListLine[]): ListNode {
  const root = newList(lines[0]!);
  const stack: Array<{ node: ListNode; indent: number }> = [{ node: root, indent: lines[0]!.indent }];
  for (const l of lines) {
    if (l.para) {
      // The item it is indented under: the deepest one whose own marker sits left of it.
      while (stack.length > 1 && l.indent <= stack.at(-1)!.indent) stack.pop();
      const owner = stack.at(-1)!.node.items.at(-1);
      if (!owner) continue;
      if (owner.children) (owner.after ??= []).push(l.text);
      else owner.text += `\n\n${l.text}`;
      continue;
    }
    while (stack.length > 1 && l.indent < stack.at(-1)!.indent) stack.pop();
    let top = stack.at(-1)!;
    if (l.indent >= top.indent + 2 && top.node.items.length) {
      const parent = top.node.items.at(-1)!;
      parent.children ??= newList(l);
      stack.push({ node: parent.children, indent: l.indent });
      top = stack.at(-1)!;
    }
    top.node.items.push({ text: l.text, children: null });
  }
  return root;
}

export function parseBlocks(source: string): Block[] {
  const src = source.replace(/\r\n/g, "\n");
  const lines = src.split("\n");
  const offsets: number[] = [];
  let pos = 0;
  for (const line of lines) {
    offsets.push(pos);
    pos += line.length + 1;
  }
  const lineEnd = (i: number) => Math.min(src.length, offsets[i]! + lines[i]!.length);

  const blocks: Block[] = [];
  let para: number[] = [];
  const flush = () => {
    if (!para.length) return;
    blocks.push({ kind: "paragraph", text: para.map((i) => lines[i]).join("\n"), start: offsets[para[0]!]!, end: lineEnd(para.at(-1)!) });
    para = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fence = FENCE.exec(line);
    if (fence) {
      flush();
      const first = i;
      const body: string[] = [];
      i++;
      while (i < lines.length && !closesFence(lines[i]!, fence[1]!)) body.push(lines[i++]!);
      const last = Math.min(i, lines.length - 1);
      blocks.push({ kind: "code", lang: fence[2] ?? "", text: body.join("\n"), start: offsets[first]!, end: lineEnd(last) });
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      blocks.push({ kind: "heading", level: heading[1]!.length, text: heading[2]!, start: offsets[i]!, end: lineEnd(i) });
      continue;
    }
    if (line.includes("|") && i + 1 < lines.length && TABLE_SEPARATOR.test(lines[i + 1]!) && lines[i + 1]!.includes("-")) {
      flush();
      const first = i;
      const header = splitRow(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i]!.includes("|") && lines[i]!.trim()) rows.push(splitRow(lines[i++]!));
      i--;
      blocks.push({ kind: "table", header, rows: rows.map((r) => header.map((_, c) => r[c] ?? "")), start: offsets[first]!, end: lineEnd(i) });
      continue;
    }
    if (LIST_ITEM.test(line)) {
      flush();
      const first = i;
      const items: ListLine[] = [];
      while (i < lines.length) {
        const m = LIST_ITEM.exec(lines[i]!);
        if (m) {
          items.push({ indent: m[1]!.length, ordered: !!m[3], num: m[3] ? Number(m[3]) : 0, text: m[4]! });
          i++;
        } else if (items.length && /^\s{2,}\S/.test(lines[i]!)) {
          // Lazy continuation line of the previous item (or paragraph).
          items.at(-1)!.text += `\n${lines[i]!.trim()}`;
          i++;
        } else if (!lines[i]!.trim()) {
          // Blank lines inside a list (2026-10-30: 「1.」 with a sub-list and an indented paragraph, then 「2.」, came out
          // as three lists each numbered from 1): the list goes on when the next line is an item of it (or deeper), or
          // a paragraph indented under an item; anything else ends it, the blank lines after it.
          let j = i;
          while (j < lines.length && !lines[j]!.trim()) j++;
          const next = j < lines.length ? lines[j]! : "";
          const n = LIST_ITEM.exec(next);
          if (n ? n[1]!.length > items[0]!.indent || !!n[3] === items[0]!.ordered : /^\s{2,}\S/.test(next) && !/^\s*(?:```|~~~)/.test(next)) {
            i = j;
            if (!n) items.push({ indent: /^\s*/.exec(next)![0].length, ordered: false, num: 0, text: lines[i++]!.trim(), para: true });
          } else break;
        } else break;
      }
      i--;
      while (i > first && !lines[i]!.trim()) i--;
      blocks.push({ kind: "list", list: buildList(items), start: offsets[first]!, end: lineEnd(i) });
      continue;
    }
    const quote = /^>\s?(.*)$/.exec(line);
    if (quote) {
      flush();
      const last = blocks.at(-1);
      if (last?.kind === "quote" && last.end === offsets[i]! - 1) {
        last.text += `\n${quote[1]}`;
        last.end = lineEnd(i);
      } else blocks.push({ kind: "quote", text: quote[1]!, start: offsets[i]!, end: lineEnd(i) });
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    para.push(i);
  }
  flush();
  return blocks;
}

const INLINE = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*\s][^*]*\*)|(!\[[^\]]*\]\([^)\s]+\))|(\[[^\]]+\]\([^)\s]+\))|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g;

/**
 * Where an image of the Markdown loads from (2026-10-29: the viewer gives one, for pictures beside the file — a remote
 * task's fetched from its computer); null shows it as a link. Without a provider (a conversation) `![a](b)` stays a link.
 */
export const MarkdownImages = createContext<((src: string) => string | null) | null>(null);

function InlineImage({ alt, src }: { alt: string; src: string }) {
  const resolve = useContext(MarkdownImages);
  const url = resolve?.(src) ?? null;
  const [broken, setBroken] = useState(false);
  if (!url || broken)
    return (
      <>
        {"!"}
        <ExternalLink href={src}>{alt || src}</ExternalLink>
      </>
    );
  // data-src: the address as written, for the viewer's 看大图 (2026-11-06) to know which file it is.
  return <img className="md-img" src={url} alt={alt} title={alt || src} onError={() => setBroken(true)} data-src={src} data-testid="md-image" />;
}

/**
 * Turns inline code and links to local paths into file links where the page provides one (the conversation, stage
 * 12): `target` is the code or the link's destination, `fallback` what shows when it names no file.
 */
export const MarkdownFileLinks = createContext<ComponentType<{ kind: "code" | "link"; target: string; children: ReactNode; fallback: ReactNode; /** Plain text, not code or a link of the Markdown (R6-36). */ bare?: boolean }> | null>(null);

function InlineCode({ text }: { text: string }) {
  const FileLink = useContext(MarkdownFileLinks);
  const code = <code className="md-code">{text}</code>;
  return FileLink ? (
    <FileLink kind="code" target={text} fallback={code}>
      {code}
    </FileLink>
  ) : (
    code
  );
}

/** A path or commit id written as plain text (R6-36): a link where the page provides them and it names something there; else the text. */
function Mention({ text }: { text: string }) {
  const FileLink = useContext(MarkdownFileLinks);
  return FileLink ? (
    <FileLink kind="code" target={text} fallback={text} bare>
      <code className="md-code">{text}</code>
    </FileLink>
  ) : (
    <>{text}</>
  );
}

/** Plain text with what may be a path or a commit in it handed to the page's file links (mentions.ts). */
function plainText(text: string, key: () => number): ReactNode[] {
  return splitMentions(text).map((part) => (typeof part === "string" ? part : <Mention key={key()} text={part.text} />));
}

function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  const safe = /^https?:\/\//i.test(href);
  const FileLink = useContext(MarkdownFileLinks);
  const link = (
    <a
      href={safe ? href : undefined}
      className="md-link"
      title={href}
      onClick={(e) => {
        e.preventDefault();
        if (safe) void window.amo?.openExternal?.(href);
      }}
    >
      {children}
    </a>
  );
  return FileLink && !safe ? (
    <FileLink kind="link" target={href} fallback={link}>
      {children}
    </FileLink>
  ) : (
    link
  );
}

export function renderInline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let key = 0;
  const next = () => key++;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) out.push(...plainText(text.slice(last, m.index), next));
    const token = m[0];
    if (m[1]) out.push(<InlineCode key={key++} text={token.slice(1, -1)} />);
    else if (m[2]) out.push(<strong key={key++}>{plainText(token.slice(2, -2), next)}</strong>);
    else if (m[3]) out.push(<em key={key++}>{plainText(token.slice(1, -1), next)}</em>);
    else if (m[4]) {
      const image = /^!\[([^\]]*)\]\(([^)]+)\)$/.exec(token)!;
      out.push(<InlineImage key={key++} alt={image[1]!} src={image[2]!} />);
    } else if (m[5]) {
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token)!;
      out.push(
        <ExternalLink key={key++} href={link[2]!}>
          {link[1]}
        </ExternalLink>,
      );
    } else {
      out.push(
        <ExternalLink key={key++} href={token}>
          {token}
        </ExternalLink>,
      );
    }
    last = m.index + token.length;
  }
  if (last < text.length) out.push(...plainText(text.slice(last), next));
  return out;
}

function ListView({ list }: { list: ListNode }) {
  const Tag = list.ordered ? "ol" : "ul";
  return (
    <Tag className="md-list" {...(list.start !== undefined ? { start: list.start } : {})}>
      {list.items.map((it, j) => (
        <li key={j}>
          <span className="md-li-text">{renderInline(it.text)}</span>
          {it.children && <ListView list={it.children} />}
          {it.after?.map((p, k) => (
            <span key={k} className="md-li-text md-li-after">
              {renderInline(p)}
            </span>
          ))}
        </li>
      ))}
    </Tag>
  );
}

const CodeBlock = memo(function CodeBlock({ lang, text }: { lang: string; text: string }) {
  const [copied, setCopied] = useState(false);
  // Syntax colours (stage 12), from the highlight worker once the text rests (2026-10-20: on the window's thread, and
  // again on every streamed token); plain until then, or when too long.
  const lines = useWorkerHighlight(text, languageForFence(lang));
  return (
    <div className="md-codeblock">
      <div className="md-code-head">
        <span>{lang || "代码"}</span>
        <button
          type="button"
          className="md-copy"
          onClick={() => {
            void copyText(text).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1200);
            });
          }}
        >
          {copied ? "已复制" : "复制"}
        </button>
      </div>
      <pre className="md-pre" data-lang={lines ? (languageForFence(lang) ?? undefined) : undefined}>
        {lines
          ? text.replace(/\r\n?/g, "\n").split("\n").map((line, i, all) => (
              <Fragment key={i}>
                <CodeTokens tokens={lines[i]} text={line} />
                {i < all.length - 1 ? "\n" : null}
              </Fragment>
            ))
          : text}
      </pre>
    </div>
  );
});

/** Ranges in the source to mark as annotated (blocks overlapping any of them get `md-annotated`). */
export type Highlight = { start: number; end: number };

const NO_HIGHLIGHTS: readonly Highlight[] = [];
const sameHighlights = (a: readonly Highlight[], b: readonly Highlight[]) => a.length === b.length && a.every((h, i) => h.start === b[i]!.start && h.end === b[i]!.end);

/**
 * A reply as Markdown. Drawn again only when its source or its marked ranges change, and parsed once a source
 * (2026-10-20: every reply was parsed again on every key typed in the composer and every streamed token).
 */
export const Markdown = memo(
  function Markdown({ source, highlights = NO_HIGHLIGHTS }: { source: string; highlights?: readonly Highlight[] }) {
    const blocks = useMemo(() => parseBlocks(source), [source]);
    return <MarkdownBlocks blocks={blocks} highlights={highlights} />;
  },
  (a, b) => a.source === b.source && sameHighlights(a.highlights ?? NO_HIGHLIGHTS, b.highlights ?? NO_HIGHLIGHTS),
);

function MarkdownBlocks({ blocks, highlights }: { blocks: readonly Block[]; highlights: readonly Highlight[] }) {
  return (
    <div className="md">
      {blocks.map((b) => {
        const marked = highlights.some((h) => h.start < b.end && h.end > b.start);
        const range = { "data-src-start": b.start, "data-src-end": b.end, ...(marked ? { "data-annotated": "" } : {}) };
        const key = `${b.start}-${b.kind}`;
        switch (b.kind) {
          case "code":
            return (
              <div key={key} {...range} className="md-block">
                <CodeBlock lang={b.lang} text={b.text} />
              </div>
            );
          case "heading":
            return (
              <div key={key} {...range} className={`md-block md-h md-h${Math.min(b.level, 3)}`}>
                {renderInline(b.text)}
              </div>
            );
          case "list":
            return (
              <div key={key} {...range} className="md-block">
                <ListView list={b.list} />
              </div>
            );
          case "table":
            return (
              <div key={key} {...range} className="md-block md-table-wrap">
                <table className="md-table">
                  <thead>
                    <tr>
                      {b.header.map((h, c) => (
                        <th key={c}>{renderInline(h)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {b.rows.map((row, r) => (
                      <tr key={r}>
                        {row.map((cell, c) => (
                          <td key={c}>{renderInline(cell)}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case "quote":
            return (
              <blockquote key={key} {...range} className="md-block md-quote">
                {renderInline(b.text)}
              </blockquote>
            );
          default:
            return (
              <p key={key} {...range} className="md-block md-p">
                {renderInline(b.text)}
              </p>
            );
        }
      })}
    </div>
  );
}
