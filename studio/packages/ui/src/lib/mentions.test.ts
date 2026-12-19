import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { isCommitId, splitMentions } from "./mentions.js";
import { MarkdownFileLinks, renderInline } from "./markdown.js";

// R6-36: paths and commit ids written as plain text, found in one place for the conversation, 领队告诉你 and 小队动态.

const texts = (s: string) => splitMentions(s).map((p) => (typeof p === "string" ? p : `<${p.kind}:${p.text}>`));

describe("isCommitId", () => {
  it("takes a commit id only with a letter and a digit, 7–40 long", () => {
    expect(isCommitId("702671eb")).toBe(true);
    expect(isCommitId("a70fdf82c0ffee1234567890abcdef1234567890")).toBe(true);
    expect(isCommitId("deadbeef")).toBe(false);
    expect(isCommitId("20261209")).toBe(false);
    expect(isCommitId("abc123")).toBe(false);
    expect(isCommitId("ABC1234")).toBe(false);
  });
});

describe("splitMentions", () => {
  it("finds a commit, a file with its line, a drive path and a folder, the sentence's end left out", () => {
    expect(texts("合进 master 了：702671eb。")).toEqual(["合进 master 了：", "<commit:702671eb>", "。"]);
    expect(texts("改了 studio/packages/ui/src/squads/LeadWords.tsx:20 和 G:\\PROJECT\\x\\a.md.")).toEqual(["改了 ", "<path:studio/packages/ui/src/squads/LeadWords.tsx:20>", " 和 ", "<path:G:\\PROJECT\\x\\a.md>", "."]);
    expect(texts("截图在 G:/PROJECT/a/shot.png里")).toEqual(["截图在 ", "<path:G:/PROJECT/a/shot.png>", "里"]);
  });

  it("finds a folder written with its closing slash (R6-36)", () => {
    expect(texts("看 G:/PROJECT/amo-studio/out/n78-cmp-external/shots/ 里的图")).toEqual(["看 ", "<path:G:/PROJECT/amo-studio/out/n78-cmp-external/shots/>", " 里的图"]);
    expect(texts("在 G:\\PROJECT\\out\\，还有")).toEqual(["在 ", "<path:G:\\PROJECT\\out\\>", "，还有"]);
    expect(texts("见 studio/packages/ui/ 下")).toEqual(["见 ", "<path:studio/packages/ui/>", " 下"]);
    // One name and a slash is no folder (and/or, 12/): too likely to be prose.
    expect(texts("and/or 12/ src/")).toEqual(["and/or 12/ src/"]);
  });

  it("leaves what is no commit or path", () => {
    for (const t of ["R5-17 · 方案", "deadbeef 和 20261209", "12/9 做完，1/2.5 倍", "R5-abc1234 不是", "e2e/x 不是文件", "ftp://host/a/b.txt", "v1.2.3 和 1.5"]) {
      const kinds = splitMentions(t).filter((p) => typeof p !== "string");
      expect(kinds, t).toEqual([]);
    }
  });
});

describe("renderInline hands them to the page's file links", () => {
  const links = ({ kind, target, children, fallback }: { kind: "code" | "link"; target: string; children: ReactNode; fallback: ReactNode }) =>
    target.startsWith("G:") || target.startsWith("studio/") || /^[0-9a-f]{7,}$/.test(target) || kind === "link" ? createElement("a", { "data-kind": kind, "data-target": target }, children) : fallback;
  const html = (md: string, withLinks = true) => renderToStaticMarkup(createElement(MarkdownFileLinks.Provider, { value: withLinks ? links : null }, createElement("p", null, ...renderInline(md))));

  it("asks for inline code, a bare path, a folder, a commit and a bold one alike", () => {
    const out = html("`G:/PROJECT/x/shots/` 和 studio/a/b.ts:3 还有 702671eb 以及 **studio/c/d.md**");
    expect(out).toContain('data-target="G:/PROJECT/x/shots/"');
    expect(out).toContain('data-target="studio/a/b.ts:3"');
    expect(out).toContain('data-target="702671eb"');
    expect(out).toContain('data-target="studio/c/d.md"');
    expect(out).toContain("<strong>");
  });

  it("shows plain text where the page gives no links, and a missing one as written", () => {
    expect(html("看 studio/a/b.ts 和 702671eb", false)).toBe("<p>看 studio/a/b.ts 和 702671eb</p>");
    expect(html("其他 other/a/b.ts")).toBe("<p>其他 other/a/b.ts</p>");
  });

  it("leaves code blocks' words and web addresses alone", () => {
    expect(html("见 https://example.com/a/b.ts")).not.toContain("data-target");
  });
});
