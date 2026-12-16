import { describe, expect, it } from "vitest";
import { parse } from "./Markdown.js";

describe("code fences (R6-26)", () => {
  it("four backticks hold three-backtick fences, headings and lists", () => {
    expect(parse("````text\n# a\n- b\n```ts\nx\n```\n````\n尾")).toEqual([
      { kind: "code", lang: "text", text: "# a\n- b\n```ts\nx\n```" },
      { kind: "para", text: "尾" },
    ]);
  });

  it("closed by the same character, at least as long; not closed: code to the end", () => {
    expect(parse("~~~\n```\nx\n```\n~~~")).toEqual([{ kind: "code", lang: "", text: "```\nx\n```" }]);
    expect(parse("~~~~\n~~~\n~~~~")).toEqual([{ kind: "code", lang: "", text: "~~~" }]);
    expect(parse("```\na\n`````")).toEqual([{ kind: "code", lang: "", text: "a" }]);
    expect(parse("````\na\n```")).toEqual([{ kind: "code", lang: "", text: "a\n```" }]);
  });
});
