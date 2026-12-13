import { describe, expect, it } from "vitest";
import { classesOf, masterLane, relatedSpecs, routePatterns, specUsesId, testIdsOf, toolNamesOf } from "./e2e-related.mjs";
import { relayMayRun, withRetries } from "./e2e-full.mjs";
import { LoadBook, parseSample } from "./e2e-load-reporter.mjs";
import { testsOf, totals, withLoad } from "./e2e-timings.mjs";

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
    const pick = (changed, wide) => relatedSpecs(changed, specs, { read, uiFiles, wide });
    const names = (changed, wide) => pick(changed, wide).specs.map((s) => s.path);
    expect(names(["packages/ui/src/board/TaskList.tsx"])).toEqual(["e2e/studio/task-list.spec.ts"]);
    expect(names(["packages/ui/src/shell/filter.ts"])).toEqual(["e2e/studio/task-list.spec.ts"]);
    expect(pick(["packages/ui/src/shell/filter.ts"]).broad).toEqual(["packages/ui/src/shell/filter.ts"]);
    expect(names(["packages/ui/src/board/list.css"])).toEqual(["e2e/studio/task-list.spec.ts"]);
    expect(names(["packages/host/src/features/titles/service.ts"])).toEqual(["e2e/studio/head.spec.ts"]);
    expect(names(["packages/notes/src/main.ts", "e2e/studio/other.spec.ts"])).toEqual(["e2e/studio/other.spec.ts"]);
    expect(names(["packages/notes/src/main.ts", "e2e/studio/other.spec.ts"], true)).toEqual(["e2e/notes/notes-app.spec.ts", "e2e/studio/other.spec.ts"]);
    expect(pick(["packages/notes/src/main.ts"])).toMatchObject({ specs: [], indirect: 1, unmatched: [] });
    expect(pick(["packages/ui/src/nothing/Gone.tsx"]).unmatched).toEqual(["packages/ui/src/nothing/Gone.tsx"]);
  });
});

// R5-16 step 4 (R6-4): a merge runs the direct specs only; --wide adds routes, tools and whole programs.
describe("e2e-related, narrow and wide", () => {
  const specs = [
    { path: "e2e/studio/titles-list.spec.ts", project: "studio", text: "" },
    { path: "e2e/studio/route.spec.ts", project: "studio", text: "api(`/api/titles/rename`)" },
    { path: "e2e/studio/tool.spec.ts", project: "studio", text: 'call("title_set")' },
    { path: "e2e/studio/page.spec.ts", project: "studio", text: 'getByTestId("title-box")' },
    { path: "e2e/studio/other.spec.ts", project: "studio", text: "" },
  ];
  const files = {
    "packages/host/src/features/titles/routes.ts": 'route("POST /api/titles/rename", f)',
    "packages/host/src/features/titles/mcp.ts": '{ name: "title_set" }',
    "packages/ui/src/task/Title.tsx": 'call(link, "POST /api/titles/rename");\n<input data-testid="title-box" />',
  };
  const read = (p) => files[p] ?? null;
  const uiFiles = ["packages/ui/src/task/Title.tsx"];
  const pick = (wide) => relatedSpecs(["packages/host/src/features/titles/service.ts"], specs, { read, uiFiles, wide });

  it("takes the specs named after a feature and using its pages' ids; routes and tools only with wide", () => {
    expect(pick(false).specs.map((s) => s.path)).toEqual(["e2e/studio/page.spec.ts", "e2e/studio/titles-list.spec.ts"]);
    expect(pick(false).indirect).toBe(2);
    expect(pick(true).specs.map((s) => s.path)).toEqual(["e2e/studio/page.spec.ts", "e2e/studio/route.spec.ts", "e2e/studio/titles-list.spec.ts", "e2e/studio/tool.spec.ts"]);
    expect(pick(true).indirect).toBe(0);
  });

  it("says what the lane last found on master, passing over runs that did not finish", () => {
    const line = (o) => ({ sha: "abcdef1234", startedAt: 0, failed: [], stopped: null, ...o });
    expect(masterLane([])).toBeNull();
    expect(masterLane([line({ stopped: "x" })])).toBeNull();
    expect(masterLane([line({})])).toMatch(/^master 的车道：abcdef12 过了（/);
    expect(masterLane([line({ failed: ["a.spec.ts:1 one"] }), line({ sha: "ffff", stopped: "构建失败" })])).toMatch(/abcdef12 挂了 1 条：a\.spec\.ts:1 one（/);
    expect(masterLane([line({ failed: ["a", "b", "c", "d"] })])).toContain("挂了 4 条：a；b；c 等");
    expect(masterLane([line({ failed: ["a"] }), line({ accepted: "不是这批的" })])).toContain("放行了：不是这批的");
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
    expect(totals(tests, (t) => t.file)).toEqual([{ key: "board.spec.ts", ms: 4500, cpuMs: 0, count: 2 }]);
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

  it("retries once unless --retries is given", () => {
    expect(withRetries([])).toEqual(["--retries=1"]);
    expect(withRetries(["--project=studio"])).toEqual(["--project=studio", "--retries=1"]);
    expect(withRetries(["--retries=0"])).toEqual(["--retries=0"]);
    expect(withRetries(["--retries", "2"])).toEqual(["--retries", "2"]);
  });
});

describe("e2e load", () => {
  it("gives each sample's growth to the test its worker runs, children and orphans included", () => {
    const book = new LoadBook();
    book.setWorker(0, 100);
    book.setWorker(1, 200);
    // pid:ppid:cpu(100 ns):ws(bytes). 1 is the runner; 100 and 200 its workers.
    const at = (busy, procs) => book.tick(parseSample(`${busy},${busy * 4}|${procs.join(";")};`));
    at(1e7, ["100:1:5000000:1048576", "200:1:0:1048576"]);
    book.begin(0, { file: "a.spec.ts", title: "a" });
    // An Electron under worker 0 starts, with a child; worker 1 runs no test.
    at(2e7, ["100:1:6000000:1048576", "300:100:20000000:104857600", "301:300:10000000:52428800", "200:1:10000000:1048576"]);
    // Electron's main ends first: its child still counts for worker 0.
    at(3e7, ["100:1:6000000:1048576", "301:300:30000000:10485760", "200:1:10000000:1048576"]);
    const a = book.end(0);
    // 0.1 s (worker) + 2 s + 1 s (new processes, all of it) + 2 s (the child's growth) = 5.1 s
    expect(a).toEqual({ file: "a.spec.ts", title: "a", cpuMs: 5100, peakMB: 151, machine: 25, samples: 2 });
    expect(book.outsideMs).toBe(1000);
    expect(book.end(0)).toBe(null);
  });

  it("puts the load of every attempt on the report's tests", () => {
    const tests = [{ project: "studio", file: "a.spec.ts", title: "a", ms: 4000 }, { project: "studio", file: "b.spec.ts", title: "b", ms: 1000 }];
    const load = { tests: [
      { project: "studio", file: "a.spec.ts", title: "a", ms: 1000, cpuMs: 1500, peakMB: 900, machine: 10 },
      { project: "studio", file: "a.spec.ts", title: "a", ms: 3000, cpuMs: 4500, peakMB: 700, machine: 30 },
    ] };
    const [a, b] = withLoad(tests, load);
    expect(a).toMatchObject({ cpuMs: 6000, cores: 1.5, peakMB: 900, machine: 20 });
    expect(b.cpuMs).toBeUndefined();
  });
});
