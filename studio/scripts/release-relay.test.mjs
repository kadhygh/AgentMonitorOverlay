import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { auto, closeRelease, dir, git, head, openRelease, put, setup } from "./release-fixture.mjs";

// release.mjs relay-service runs the 中转's e2e before it deploys (R6-6). The e2e, the build and the deploy are made up:
// each writes down that it ran (release-fixture.mjs's repository; nothing of this machine's, nothing sent anywhere).
beforeEach(openRelease);
afterEach(closeRelease);

const trace = () => join(dir, "relay-steps.txt");
const steps = () => (existsSync(trace()) ? readFileSync(trace(), "utf8").trim().split("\n") : []);

/** A 中转 service 0.1.0 is out, one change waits; its e2e ends with `e2e`. */
function setupRelay(e2e = 0) {
  setup();
  const step = (name, code = 0) => `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(trace())}, "${name}\\n");
process.exit(${code});
`;
  put("studio/scripts/relay-e2e.mjs", step("e2e", e2e));
  put("studio/scripts/relay-release.mjs", step("build"));
  put("studio/scripts/relay-mac.mjs", step("deploy"));
  put("studio/packages/relay/src/protocol.ts", 'export const RELAY_VERSION = "0.1.0";\n');
  put("studio/packages/relay/CHANGELOG.md", "# x\n\n## 下一版\n\n## 0.1.0（2026-12-01）\n\n- 一\n");
  git("add", "studio/scripts", "studio/packages/relay");
  git("commit", "-q", "-m", "relay");
  git("tag", "relay-service-v0.1.0");
  put("studio/packages/relay/changes/x.md", "- 中转改了一处\n");
  git("add", "studio/packages/relay");
  git("commit", "-q", "-m", "fix: relay");
  rmSync(trace(), { force: true });
}

const deploy = (...args) => auto({ cmd: ["relay-service"], args });

describe("release.mjs relay-service", () => {
  it("does not deploy, commit or tag when the e2e fails", async () => {
    setupRelay(1);
    const tip = head();
    const r = await deploy();
    expect(r.code).toBe(1);
    expect(r.out).toContain("发布停下了：中转的 e2e 没过（见上面），没有部署");
    expect(steps()).toEqual(["e2e"]);
    expect(head()).toBe(tip);
    expect(git("tag", "--list", "relay-service-v*")).toBe("relay-service-v0.1.0");
  }, 60_000);

  it("deploys after the e2e passed", async () => {
    setupRelay();
    const r = await deploy();
    expect(r.code).toBe(0);
    expect(steps()).toEqual(["e2e", "build", "deploy"]);
    expect(git("log", "-1", "--format=%s")).toBe("chore(release): 中转服务 0.1.1（没跑测试）");
  }, 60_000);

  it("--skip-e2e deploys without it and says so, on screen and in the commit", async () => {
    setupRelay(1);
    const r = await deploy("--skip-e2e");
    expect(r.code).toBe(0);
    expect(r.out).toContain("跳过了中转的 e2e（--skip-e2e）");
    expect(steps()).toEqual(["build", "deploy"]);
    expect(git("log", "-1", "--format=%s")).toBe("chore(release): 中转服务 0.1.1（没跑测试）（没跑 e2e）");
  }, 60_000);

  it("--dry-run runs neither", async () => {
    setupRelay();
    const r = await deploy("--dry-run");
    expect(r.code).toBe(0);
    expect(steps()).toEqual([]);
  }, 60_000);
});
