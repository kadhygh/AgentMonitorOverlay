import { DESK_SNAPSHOT_DIR, type DeskData } from "@amo-studio/protocol";

// A 工作台 page's amo.data (R3-21 B, 2026-12-07, plans/done/desk-components.md): what _amo/ holds, handed to the page with its
// document so its first frame can draw it, then the files that changed. One of these per frame (DeskFrame.tsx); the
// 工作台 page's frame stays once opened, so it is read whole only once.

const same = (a: unknown, b: unknown) => {
  const bare = (v: unknown) => JSON.stringify(v && typeof v === "object" ? { ...v, generatedAt: undefined } : v);
  return bare(a) === bare(b);
};

/** The files of _amo/ named in a desk.changed (its reports/ are not in the data). */
export function dataFiles(paths: readonly string[]): string[] {
  const dir = `${DESK_SNAPSHOT_DIR}/`;
  return paths.filter((p) => p.startsWith(dir) && !p.includes("/", dir.length)).map((p) => p.slice(dir.length));
}

export class DeskPageData {
  /** As it is now; {} until read. A file that changes is another value, so what a document was given can be compared. */
  current: DeskData = {};
  private queue: Promise<void> = Promise.resolve();

  /** `read`: those files, or all. `changed`: the ones that say something else now (generatedAt aside), already in `current`. */
  constructor(
    private read: (files: string[] | null) => Promise<DeskData>,
    private changed: (files: DeskData) => void,
  ) {}

  /**
   * Reads them again, one read after another (an older answer never over a newer one). Never rejects: a Host that does
   * not answer leaves what there was, and the page shows all the same.
   */
  refresh(files: string[] | null): Promise<void> {
    this.queue = this.queue.then(async () => {
      if (files && !files.length) return;
      try {
        const got = await this.read(files);
        const next = Object.fromEntries(Object.entries(got).filter(([name, value]) => !same(this.current[name], value)));
        if (!Object.keys(next).length) return;
        this.current = { ...this.current, ...next };
        this.changed(next);
      } catch (err) {
        console.error("工作台: _amo/ not read for amo.data", err);
      }
    });
    return this.queue;
  }

  /** What changed since a document was given `then`. */
  since(then: DeskData): DeskData {
    return Object.fromEntries(Object.entries(this.current).filter(([name, value]) => then[name] !== value));
  }
}
