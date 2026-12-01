import { describe, expect, it } from "vitest";
import { classesOf, relatedSpecs, routePatterns, specUsesId, testIdsOf, toolNamesOf } from "./e2e-related.mjs";
import { relayMayRun } from "./e2e-full.mjs";
import { testsOf, totals } from "./e2e-timings.mjs";

// 平时只跑相关的 e2e (2026-12-01): which specs a change touches, and where a run's time goes.

describe("e2e-related", () => {
  it("reads the test ids a component gives, whole or by their fixed start", () => {
    const src = [
      '<div data-testid="task-list">',
      "<button data-testid={`column-${col}`} />",
      '<span data-testid={open ? "fold-open" : "fold-shut"} />',
      "<input data-testid={`${testId}-input`} />",
      "<i data-testid={`a-${x}`} />",
      'export function FilterBox({ testId = "task-filter" }) {}',
      '<Modal testId="archive-helper">',
    ].join("\n");
    expect(testIdsOf(src).sort()).toEqual(["archive-helper", "column-*", "fold-open", "fold-shut", "task-filter", "task-list"]);
  });

  it("finds a spec using an id, exactly or by its start", () => {
    const spec = 'page.getByTestId("task-list"); page.getByTestId(`column-${c}`); getByTestId(`tier-${k}`)';
    expect(specUsesId(spec, "task-list")).toBe(true);
    expect(specUsesId(spec, "task")).toBe(false);
    expect(specUsesId(spec, "column-*")).toBe(true);
    expect(specUsesId(spec, "tier")).toBe(false);
    expect(specUsesId(spec, "tier-*")).toBe(true);
  });

  it("reads a feature's routes, tools and a style sheet's classes", () => {
    const [r] = routePatterns('route("POST /api/sessions/:id/auto-title", () => x)');
    expect(r.key).toBe("POST /api/sessions/:id/auto-title");
    expect(r.re.test("api('POST', `/api/sessions/${id}/auto-title`)")).toBe(true);
    expect(r.re.test("/api/sessions/s1/auto-title-x")).toBe(false);
    expect(toolNamesOf('{ name: "board_list", x }, { name: "plain" }')).toEqual(["board_list"]);
    expect(classesOf("/* .no */ .tl-row:hover .tl-act, .on { }")).toEqual(["tl-row", "tl-act", "on"]);
  });

  it("picks specs by ids, by imports, by a sheet's own classes, by routes and by program; names the broad and the unknown", () => {
    const files = {
      "packages/ui/src/board/TaskList.tsx": 'import { f } from "../shell/filter.js";\n<section className="tl-body" data-testid="task-list" />',
      "packages/ui/src/shell/filter.ts": "export const f = 1;",
      "packages/ui/src/board/list.css": ".tl-body { } .shared-x { }",
      "packages/ui/src/board/board.css": ".shared-x { }",
      "packages/ui/src/task/Head.tsx": 'call(link, "POST /api/sessions/:id/auto-title");\n<button data-testid="session-auto-title" />',
      "packages/host/src/features/titles/routes.ts": 'route("POST /api/sessions/:id/auto-title", f)',
    };
    const read = (p) => files[p] ?? null;
    const uiFiles = Object.keys(files).filter((p) => p.startsWith("packages/ui/"));
    const specs = [
      { path: "e2e/studio/task-list.spec.ts", project: "studio", text: 'getByTestId("task-list")' },
      { path: "e2e/studio/head.spec.ts", project: "studio", text: 'getByTestId("session-auto-title")' },
      { path: "e2e/studio/other.spec.ts", project: "studio", text: 'getByTestId("x")' },
      { path: "e2e/notes/notes-app.spec.ts", project: "notes", text: "" },
    ];
    const pick = (changed) => relatedSpecs(changed, specs, { read, uiFiles });
    const names = (changed) => pick(changed).specs.map((s) => s.path);
    expect(names(["packages/ui/src/board/TaskList.tsx"])).toEqual(["e2e/studio/task-list.spec.ts"]);
    expect(names(["packages/ui/src/shell/filter.ts"])).toEqual(["e2e/studio/task-list.spec.ts"]);
    expect(pick(["packages/ui/src/shell/filter.ts"]).broad).toEqual(["packages/ui/src/shell/filter.ts"]);
    expect(names(["packages/ui/src/board/list.css"])).toEqual(["e2e/studio/task-list.spec.ts"]);
    expect(names(["packages/host/src/features/titles/service.ts"])).toEqual(["e2e/studio/head.spec.ts"]);
    expect(names(["packages/notes/src/main.ts", "e2e/studio/other.spec.ts"])).toEqual(["e2e/notes/notes-app.spec.ts", "e2e/studio/other.spec.ts"]);
    expect(pick(["packages/ui/src/nothing/Gone.tsx"]).unmatched).toEqual(["packages/ui/src/nothing/Gone.tsx"]);
  });
});

describe("e2e-timings", () => {
  it("reads every test of a report with all its attempts, and sums by file", () => {
    const report = {
      suites: [
        {
          title: "board.spec.ts",
          file: "board.spec.ts",
          specs: [{ title: "a", file: "board.spec.ts", tests: [{ projectName: "studio", status: "flaky", results: [{ duration: 1000 }, { duration: 3000 }] }] }],
          suites: [{ title: "group", specs: [{ title: "b", file: "board.spec.ts", tests: [{ projectName: "studio", status: "expected", results: [{ duration: 500 }] }] }] }],
        },
      ],
    };
    const tests = testsOf(report);
    expect(tests).toEqual([
      { file: "board.spec.ts", title: "a", project: "studio", ms: 4000, attempts: 2, status: "flaky" },
      { file: "board.spec.ts", title: "group › b", project: "studio", ms: 500, attempts: 1, status: "expected" },
    ]);
    expect(totals(tests, (t) => t.file)).toEqual([{ key: "board.spec.ts", ms: 4500, count: 2 }]);
  });
});

describe("e2e-full", () => {
  it("builds the relay client only when a relay spec can run", () => {
    expect(relayMayRun([])).toBe(true);
    expect(relayMayRun(["--grep", "协作"])).toBe(true);
    expect(relayMayRun(["--project=studio"])).toBe(false);
    expect(relayMayRun(["--project", "studio", "--project", "relay"])).toBe(true);
    expect(relayMayRun(["e2e/studio/nav-history.spec.ts", "--workers=2"])).toBe(false);
    expect(relayMayRun(["e2e/relay/cowork.spec.ts"])).toBe(true);
    expect(relayMayRun(["e2e\\relay\\refs.spec.ts:81"])).toBe(true);
  });
});
