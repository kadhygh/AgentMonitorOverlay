import { isClaudeAliasList, type RemoteChoices } from "@amo-studio/protocol";
import { HostError } from "../../core/shared.js";

// R6-41 (2026-12-22, the user: 被控机已经有新模型更新了，但是控制机依然没有新模型): what A last answered of its channels' models,
// for every picker on B. A picker gets what is kept at once and A is asked behind it, so nobody waits; when A says
// something else, `changed` tells the windows, which ask here again.

/** A list asked this recently is not asked again: a picker opening asks from several places. */
const FRESH_MS = 10_000;
/**
 * When A is asked, from the picker's opening: at once, then twice more. A itself answers what it knew (an old one of
 * more than ten minutes ago) and asks its CLI behind that, seconds; an older Studio on A never says when that is done.
 */
const ASK_AT_MS = [0, 5_000, 20_000];

export class ModelLists {
  private readonly kept = new Map<string, { at: number; list: RemoteChoices }>();
  /** The first ask of a list, shared by everyone who waits for it. */
  private readonly first = new Map<string, Promise<RemoteChoices>>();
  /** The rounds of asking under way; one taken out of here (clear) says no more. */
  private readonly rounds = new Map<string, object>();
  /** Each list's last real models, kept over clear(): Claude Code's aliases do not replace them. */
  private readonly real = new Map<string, RemoteChoices["models"]>();

  constructor(
    private readonly changed: () => void,
    /** Shorter in tests. */
    readonly timing = { freshMs: FRESH_MS, askAtMs: ASK_AT_MS },
  ) {}

  async get(key: string, ask: () => Promise<RemoteChoices>): Promise<RemoteChoices> {
    const kept = this.kept.get(key);
    if (kept) {
      if (Date.now() - kept.at >= this.timing.freshMs) this.round(key, ask, 0);
      return kept.list;
    }
    let first = this.first.get(key);
    if (!first) {
      first = ask()
        .then((list) => {
          // Cleared meanwhile: this answer may be from before what cleared it.
          if (this.first.get(key) !== first) return list;
          this.put(key, list);
          this.round(key, ask, 1);
          return this.kept.get(key)!.list;
        })
        .finally(() => {
          if (this.first.get(key) === first) this.first.delete(key);
        });
      this.first.set(key, first);
    }
    return first;
  }

  /** What A lets this computer pick changed: every list is asked before it is shown again. */
  clear(): void {
    this.kept.clear();
    this.first.clear();
    this.rounds.clear();
  }

  /** Whether the list says something else than the kept one. */
  private put(key: string, answer: RemoteChoices): boolean {
    const real = this.real.get(key);
    const list: RemoteChoices = real && isClaudeAliasList(answer) ? { ...answer, models: real, source: "cli" } : answer;
    if (list.source === "cli" && Array.isArray(list.models) && list.models.length) this.real.set(key, list.models);
    const before = this.kept.get(key);
    this.kept.set(key, { at: Date.now(), list });
    return !!before && JSON.stringify(before.list) !== JSON.stringify(list);
  }

  private round(key: string, ask: () => Promise<RemoteChoices>, from: number): void {
    if (this.rounds.has(key)) return;
    const mine = {};
    this.rounds.set(key, mine);
    const on = () => this.rounds.get(key) === mine;
    void (async () => {
      let last = this.timing.askAtMs[from - 1] ?? 0;
      for (const at of this.timing.askAtMs.slice(from)) {
        if (at > last) await new Promise<void>((r) => void setTimeout(r, at - last).unref?.());
        last = at;
        if (!on()) return;
        try {
          const list = await ask();
          if (on() && this.put(key, list)) this.changed();
        } catch (err) {
          // Offline: what is kept stays. Refused (taken back, no longer allowed): the next picker hears it from A.
          if (on() && err instanceof HostError && err.code !== "runtime_error") {
            this.kept.delete(key);
            this.changed();
          }
          return;
        }
      }
    })().finally(() => {
      if (on()) this.rounds.delete(key);
    });
  }
}
