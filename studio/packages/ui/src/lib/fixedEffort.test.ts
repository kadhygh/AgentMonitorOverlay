import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ProfileChoices } from "@amo-studio/protocol";
import { EffortBars } from "../chat/pickers.js";
import { OptionsPicker } from "../chat/OptionsPicker.js";
import { FIXED_EFFORT_LABEL, fixedEffort, modelEffortLabel, optionsSummary } from "./choices.js";

// R5-26: GPT-Dxx-Fast's catalog (Sub2API) lists only "none" for gpt-6.3-astra while the channel thinks at its own fixed
// level; a model with one listed effort reads 「渠道固定」, not 「不思考」.

const choices: ProfileChoices = {
  profileId: "ch-x",
  source: "cli",
  permissions: [{ id: "ask", label: "逐条询问", description: "" }],
  defaultPermission: "ask",
  models: [
    { id: "gpt-6.3-astra", label: "gpt-6.3-astra", efforts: ["none"], defaultEffort: "none", isDefault: true },
    { id: "gpt-6.2-astra", label: "GPT-6.2-Astra", efforts: ["low", "medium", "high"], defaultEffort: "high" },
    { id: "plain", label: "Plain", efforts: [] },
  ],
};

describe("a model with a single listed effort (渠道固定)", () => {
  it("is fixed only when exactly one effort is listed", () => {
    expect(fixedEffort(choices.models[0])).toBe("none");
    expect(fixedEffort(choices.models[1])).toBeNull();
    expect(fixedEffort(choices.models[2])).toBeNull();
    expect(fixedEffort(undefined)).toBeNull();
    expect(modelEffortLabel(choices.models[0], "none")).toBe(FIXED_EFFORT_LABEL);
    expect(modelEffortLabel(choices.models[1], "none")).toBe("不思考");
  });

  it("summarises the session as 渠道固定, other models as before", () => {
    expect(optionsSummary(choices, { model: "gpt-6.3-astra" })).toBe("gpt-6.3-astra · 渠道固定 · 逐条询问");
    expect(optionsSummary(choices, { model: "gpt-6.2-astra" })).toBe("GPT-6.2-Astra · 高 · 逐条询问");
  });

  it("shows a label with the listed value in the tooltip instead of bars", () => {
    const html = renderToStaticMarkup(createElement(EffortBars, { efforts: ["none"], value: null, fallback: "none", onChange: () => {} }));
    expect(html).toContain(FIXED_EFFORT_LABEL);
    expect(html).not.toContain("不思考");
    expect(html).not.toContain("<button");
    expect(html).toContain("型号目录只给了这一档（none）");
    const bars = renderToStaticMarkup(createElement(EffortBars, { efforts: ["low", "high"], value: null, fallback: "high", onChange: () => {} }));
    expect(bars).toContain("<button");
    expect(bars).toContain("高");
  });

  it("offers no effort to pick in the presets' picker", () => {
    const html = renderToStaticMarkup(createElement(OptionsPicker, { choices, value: { model: "gpt-6.3-astra" }, onChange: () => {} }));
    expect(html).toContain(FIXED_EFFORT_LABEL);
    expect(html).not.toContain("不思考");
  });
});
