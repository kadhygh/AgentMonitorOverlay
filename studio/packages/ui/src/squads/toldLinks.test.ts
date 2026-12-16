import { describe, expect, it } from "vitest";
import { isCommitId, linkTold } from "./toldLinks.js";

describe("领队告诉你 links (R5-20)", () => {
  it("takes a commit id only with a letter and a digit, 7–40 long", () => {
    expect(isCommitId("702671eb")).toBe(true);
    expect(isCommitId("a70fdf82c0ffee1234567890abcdef1234567890")).toBe(true);
    expect(isCommitId("deadbeef")).toBe(false);
    expect(isCommitId("20261209")).toBe(false);
    expect(isCommitId("abc123")).toBe(false);
    expect(isCommitId("ABC1234")).toBe(false);
  });

  it("puts bare commits and paths in backticks, the sentence's end left out", () => {
    expect(linkTold("合进 master 了：702671eb。")).toBe("合进 master 了：`702671eb`。");
    expect(linkTold("改了 studio/packages/ui/src/squads/LeadWords.tsx:20 和 G:\\PROJECT\\x\\a.md.")).toBe("改了 `studio/packages/ui/src/squads/LeadWords.tsx:20` 和 `G:\\PROJECT\\x\\a.md`.");
    expect(linkTold("截图在 G:/PROJECT/a/shot.png里")).toBe("截图在 `G:/PROJECT/a/shot.png`里");
  });

  it("leaves what is no commit or path, and code, bold, links and web addresses, as written", () => {
    const same = ["R5-17 · 方案", "deadbeef 和 20261209", "12/9 做完，1/2.5 倍", "`702671eb` 已经是代码", "**看 a/b.ts**", "[提交](https://x.y/702671eb)", "见 https://example.com/a/b.ts", "```\nstudio/a.ts 702671eb\n```", "R5-abc1234 不是", "e2e/x 不是文件"];
    for (const t of same) expect(linkTold(t)).toBe(t);
  });

  it("a fence of four backticks or of tildes is code to its own end (R6-26)", () => {
    for (const t of ["````text\n```\nstudio/a.ts 702671eb\n```\nstudio/b.ts\n````", "~~~\nstudio/a.ts 702671eb\n~~~", "````\n```\nstudio/a.ts"]) expect(linkTold(t)).toBe(t);
    expect(linkTold("````\n```\nx\n````\n在 702671eb")).toBe("````\n```\nx\n````\n在 `702671eb`");
    expect(linkTold("好~~~ 合了 702671eb")).toBe("好~~~ 合了 `702671eb`");
  });
});
