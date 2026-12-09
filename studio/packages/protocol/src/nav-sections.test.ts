import { describe, expect, it } from "vitest";
import { navSectionOrder } from "./api.js";

describe("左栏的顺序 (R5-10)", () => {
  it("makes any saved list whole: known blocks once, the missing where the default has them", () => {
    expect(navSectionOrder(null)).toEqual(["topic", "squad", "project"]);
    expect(navSectionOrder(["project", "squad", "topic"])).toEqual(["project", "squad", "topic"]);
    expect(navSectionOrder(["project", "topic"])).toEqual(["project", "squad", "topic"]);
    expect(navSectionOrder(["squad"])).toEqual(["topic", "squad", "project"]);
    expect(navSectionOrder(["x", "project", "project", 3])).toEqual(["topic", "squad", "project"]);
  });
});
