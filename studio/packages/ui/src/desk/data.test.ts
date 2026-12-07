import { describe, expect, it } from "vitest";
import type { DeskData } from "@amo-studio/protocol";
import { dataFiles, DeskPageData } from "./data.js";

describe("a 工作台 page's amo.data (R3-21 B)", () => {
  it("names the files of _amo/ that changed, not the reports nor the folder's own", () => {
    expect(dataFiles(["_amo/tasks.json", "AMO维护/items/a.json", "_amo/reports/sq-1/2026-12-07.jsonl", "_amo/squads.json"])).toEqual(["tasks.json", "squads.json"]);
  });

  it("says only what changed, in order, and what a document given earlier lacks", async () => {
    const host: DeskData = { "tasks.json": { generatedAt: "1", tasks: [1] }, "squads.json": { generatedAt: "1", squads: [] } };
    const reads: Array<string[] | null> = [];
    const said: DeskData[] = [];
    let slow = 20;
    const data = new DeskPageData(
      async (files) => {
        reads.push(files);
        const now = JSON.parse(JSON.stringify(host)) as DeskData;
        await new Promise((r) => setTimeout(r, slow));
        return files ? Object.fromEntries(files.map((f) => [f, now[f]])) : now;
      },
      (files) => said.push(files),
    );
    const first = data.refresh(null);
    // Changed while the first read is out: read after it.
    await new Promise((r) => setTimeout(r, 5));
    slow = 0;
    host["tasks.json"] = { generatedAt: "2", tasks: [1, 2] };
    await first;
    const given = data.current;
    await data.refresh(["tasks.json"]);
    expect(reads).toEqual([null, ["tasks.json"]]);
    expect(said.at(-1)).toEqual({ "tasks.json": { generatedAt: "2", tasks: [1, 2] } });
    expect(data.since(given)).toEqual({ "tasks.json": { generatedAt: "2", tasks: [1, 2] } });
    // Read again whole (a reconnect), only another generatedAt: nothing to say.
    const before = said.length;
    host["squads.json"] = { generatedAt: "3", squads: [] };
    await data.refresh(null);
    await data.refresh([]);
    expect(said).toHaveLength(before);
    expect(reads).toHaveLength(3);
  });

  it("a Host that does not answer leaves what there was", async () => {
    let fail = false;
    const data = new DeskPageData(
      async () => {
        if (fail) throw new Error("gone");
        return { "tasks.json": 1 };
      },
      () => undefined,
    );
    await data.refresh(null);
    fail = true;
    await data.refresh(null);
    expect(data.current).toEqual({ "tasks.json": 1 });
  });
});
