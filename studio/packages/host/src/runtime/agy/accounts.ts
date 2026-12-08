import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import type { AgyAccount, AgySignInState, Id, Timestamp } from "@amo-studio/protocol";
import type { Store } from "../../store/store.js";
import { linkAccountDir, removeAccountTree } from "../account-dirs.js";
import type { SignInEntry } from "../account-rows.js";

// Gemini 多账号 (2026-12-01, the user: 多账号，整个流程都要有; 方案 plans/agy.md「多账号」). agy keeps its Google sign-in in
// the Windows Credential Manager (`gemini:antigravity`), one per Windows user whatever USERPROFILE says (tried 12-01:
// a fresh home still signed in "via keyring"). Its own switch AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 keeps the sign-in in a
// file instead, and `agy acp --gemini-dir <dir>` moves all of agy's data there; together an added account is a dir of its
// own (the user 12-01: 照这个做). The default account is agy's own (~/.gemini and the Credential Manager), the one the
// person's terminal `agy` uses too: signing it out signs the terminal out as well.
//
// As Claude's (runtime/claude/accounts.ts): an added account's dir links to the default one's conversations and settings,
// so a session goes on under whichever account is current; only the person switches, not while a Gemini session is at
// work, and never by itself when a quota runs out.

export const AGY_DEFAULT_ACCOUNT = "default";
const KEY = "settings:agy-accounts";

/** agy's environment switch for a sign-in kept in a file (found in agy 1.5.20, tried 12-01). */
export const AGY_FILE_TOKENS = "AGY_CLI_FORCE_FILE_TOKEN_STORAGE";

/**
 * What an added account shares with the default one, under its `.gemini`: the MCP settings and skills, and agy's
 * conversation records (each a SQLite file under conversations/, the agent's notes under brain/) so a session resumes on
 * any account. Not verified with two real accounts yet (plans/agy.md「待真登录验证」).
 */
const SHARED = {
  always: ["antigravity-cli/conversations", "antigravity-cli/brain"],
  dirs: ["config", "skills", "antigravity-cli/implicit", "antigravity-cli/annotations", "antigravity-cli/skills"],
  files: ["antigravity-cli/settings.json"],
};

interface SavedAccount {
  id: Id;
  /** The person's name; "" = the email (or a stand-in). */
  label: string;
  /** The added account's own home (its `.gemini` is inside); the default account has none. */
  dir: string | null;
  email?: string | null;
}

interface Saved {
  current: Id;
  accounts: SavedAccount[];
}

/** What Studio last learnt of an account's sign-in (kv agy:sign-in[@id]). */
export interface SignInRecord {
  state: Exclude<AgySignInState, "unknown">;
  at: Timestamp;
  /** agy's own words, when it said something (a session's error, /usage's). */
  said?: string | null;
  verifyUrl?: string | null;
}

/** Where an account's agy runs: its `.gemini` (`--gemini-dir`, null = agy's own) and what its processes add to the environment. */
export interface AgyHome {
  id: Id;
  geminiDir: string | null;
  /** For `agy acp` (with `--gemini-dir`). */
  env: Record<string, string>;
  /** For `agy -p` (print mode has no `--gemini-dir`: its home moves instead; nothing of the agent's runs there). */
  printEnv: Record<string, string>;
}

/** The key of an account's own copy of a kv entry: the default account keeps the one from before multi-account. */
export function accountKey(base: string, id: Id): string {
  return id === AGY_DEFAULT_ACCOUNT ? base : `${base}@${id}`;
}

export const AGY_SIGN_IN_KEY = "agy:sign-in";

export interface AgyAccountsOptions {
  /** Where added accounts' dirs go (default ~/.gemini-accounts; tests: their own folder). */
  root?: string;
  /** agy's own `.gemini` (default ~/.gemini), for linking and for the default account's email. */
  defaultGeminiDir?: string;
}

export class AgyAccounts {
  private readonly listeners = new Set<() => void>();
  /** A sign-in or sign-out going on (or the last one that failed), per account. */
  private readonly busy = new Map<Id, { state: "running" | "failed"; at: Timestamp; message: string }>();

  /**
   * Who agy said each account is signed in as since the Host started (a 「检查」 that just ran). The saved email is the last
   * one known: the terminal may have signed in to another account since, so it alone makes no two accounts one (R4-9).
   */
  private readonly confirmed = new Map<Id, string>();

  constructor(
    private readonly store: Store,
    private readonly options: AgyAccountsOptions = {},
  ) {}

  get root(): string {
    return this.options.root ?? join(homedir(), ".gemini-accounts");
  }

  get defaultGeminiDir(): string {
    return this.options.defaultGeminiDir ?? join(process.env.USERPROFILE ?? homedir(), ".gemini");
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  changed(): void {
    for (const fn of this.listeners) {
      try {
        fn();
      } catch {
        // a listener's failure is its own
      }
    }
  }

  private read(): Saved {
    let saved: Partial<Saved> = {};
    try {
      saved = JSON.parse(this.store.getKv(KEY)?.value ?? "{}") as Partial<Saved>;
    } catch {
      saved = {};
    }
    const list = Array.isArray(saved.accounts) ? saved.accounts : [];
    const own = list.find((a) => a?.id === AGY_DEFAULT_ACCOUNT);
    const added = list.filter((a): a is SavedAccount => !!a && typeof a.id === "string" && a.id !== AGY_DEFAULT_ACCOUNT && typeof a.dir === "string");
    const accounts: SavedAccount[] = [{ id: AGY_DEFAULT_ACCOUNT, label: own?.label ?? "", dir: null, email: own?.email ?? null }, ...added];
    const current = typeof saved.current === "string" && accounts.some((a) => a.id === saved.current) ? saved.current : AGY_DEFAULT_ACCOUNT;
    return { current, accounts };
  }

  private write(saved: Saved): void {
    this.store.setKv(KEY, JSON.stringify(saved));
  }

  currentId(): Id {
    return this.read().current;
  }

  ids(): Id[] {
    return this.read().accounts.map((a) => a.id);
  }

  count(): number {
    return this.read().accounts.length;
  }

  has(id: Id): boolean {
    return this.read().accounts.some((a) => a.id === id);
  }

  labelOf(id: Id): string {
    const a = this.read().accounts.find((x) => x.id === id);
    return a ? labelOf(a) : id;
  }

  /** The account's home; an added one's shared parts brought up to date first (`link`). */
  home(id: Id, link = true): AgyHome {
    const a = this.require(this.read(), id);
    if (!a.dir) return { id, geminiDir: null, env: {}, printEnv: {} };
    const geminiDir = join(a.dir, ".gemini");
    if (link) {
      try {
        linkAccountDir(this.defaultGeminiDir, geminiDir, SHARED);
      } catch {
        // A dir that cannot be linked still signs in; its records are then its own.
      }
    }
    return { id, geminiDir, env: { [AGY_FILE_TOKENS]: "1" }, printEnv: { [AGY_FILE_TOKENS]: "1", USERPROFILE: a.dir, HOME: a.dir } };
  }

  currentHome(): AgyHome {
    return this.home(this.currentId());
  }

  /** The `.gemini` agy uses for the account (agy's own for the default one). */
  geminiDirOf(id: Id): string {
    return this.home(id, false).geminiDir ?? this.defaultGeminiDir;
  }

  signIn(id: Id): SignInRecord | null {
    try {
      const v = JSON.parse(this.store.getKv(accountKey(AGY_SIGN_IN_KEY, id))?.value ?? "null") as SignInRecord | null;
      return v && typeof v.state === "string" && typeof v.at === "string" ? v : null;
    } catch {
      return null;
    }
  }

  /** Keeps what Studio learnt of the sign-in; a change is told to the listeners. */
  setSignIn(id: Id, record: SignInRecord): void {
    if (!this.has(id)) return;
    const was = this.signIn(id);
    this.store.setKv(accountKey(AGY_SIGN_IN_KEY, id), JSON.stringify(record));
    if (!was || was.state !== record.state || was.said !== record.said || was.verifyUrl !== record.verifyUrl) this.changed();
  }

  /** agy just said who the account is signed in as. */
  confirmEmail(id: Id, email: string): void {
    const was = this.confirmed.get(id);
    this.confirmed.set(id, email.toLowerCase());
    const saved = this.read().accounts.find((a) => a.id === id)?.email ?? null;
    if (saved !== email) this.setEmail(id, email);
    else if (was !== email.toLowerCase()) this.changed();
  }

  /** Signed-in accounts with the same saved email that agy has not named since the Host started: to 「检查」 before they make one row. */
  unconfirmedTwins(): Id[] {
    const list = this.read().accounts.filter((a) => a.email && this.signIn(a.id)?.state === "signed-in");
    return list.filter((a) => !this.confirmed.has(a.id) && list.some((b) => b.id !== a.id && b.email!.toLowerCase() === a.email!.toLowerCase())).map((a) => a.id);
  }

  /** Another sign-in of the same Google account, as far as Studio knows (the saved emails). */
  hasTwin(id: Id): boolean {
    const list = this.read().accounts;
    const email = list.find((a) => a.id === id)?.email?.toLowerCase();
    return !!email && list.some((a) => a.id !== id && a.email?.toLowerCase() === email && this.signIn(a.id)?.state !== "signed-out");
  }

  /** Every sign-in, for the rows windows show (runtime/account-rows.ts). */
  signIns(tier: (id: Id) => string | null): SignInEntry[] {
    return this.read().accounts.map((a) => {
      const state = this.signIn(a.id)?.state ?? "unknown";
      return {
        id: a.id,
        label: labelOf(a),
        named: !!a.label,
        withTerminal: a.id === AGY_DEFAULT_ACCOUNT,
        signIn: state === "signed-in" ? "ok" : state,
        email: a.email ?? null,
        plan: tier(a.id),
        key: state === "signed-in" ? (this.confirmed.get(a.id) ?? null) : null,
      };
    });
  }

  setEmail(id: Id, email: string | null): void {
    if (email === null) this.confirmed.delete(id);
    const saved = this.read();
    const a = saved.accounts.find((x) => x.id === id);
    if (!a || (a.email ?? null) === email) return;
    a.email = email;
    this.write(saved);
    this.changed();
  }

  setBusy(id: Id, state: { state: "running" | "failed"; at: Timestamp; message: string } | null): void {
    if (state) this.busy.set(id, state);
    else this.busy.delete(id);
    this.changed();
  }

  busyOf(id: Id): { state: "running" | "failed"; at: Timestamp; message: string } | null {
    return this.busy.get(id) ?? null;
  }

  list(extra: (id: Id) => { tier: string | null }): AgyAccount[] {
    const saved = this.read();
    return saved.accounts.map((a) => {
      const s = this.signIn(a.id);
      return {
        id: a.id,
        label: labelOf(a),
        isDefault: a.id === AGY_DEFAULT_ACCOUNT,
        dir: a.dir ? join(a.dir, ".gemini") : this.defaultGeminiDir,
        email: a.email ?? null,
        signIn: { state: s?.state ?? "unknown", at: s?.at ?? null, said: s?.said ?? null, verifyUrl: s?.verifyUrl ?? null },
        tier: extra(a.id).tier,
        login: this.busy.get(a.id) ?? null,
      };
    });
  }

  /** 添加账号: a new dir linked to the default one (signed out until 「登录」). */
  add(label = ""): Id {
    const saved = this.read();
    const id = `ga-${randomBytes(4).toString("hex")}`;
    const dir = join(this.root, id);
    mkdirSync(dir, { recursive: true });
    saved.accounts.push({ id, label: label.trim().slice(0, 60), dir, email: null });
    this.write(saved);
    this.home(id);
    this.store.setKv(accountKey(AGY_SIGN_IN_KEY, id), JSON.stringify({ state: "signed-out", at: new Date().toISOString() } satisfies SignInRecord));
    this.changed();
    return id;
  }

  rename(id: Id, label: string): void {
    const saved = this.read();
    this.require(saved, id).label = label.trim().slice(0, 60);
    this.write(saved);
    this.changed();
  }

  setCurrent(id: Id): void {
    const saved = this.read();
    this.require(saved, id);
    if (saved.current === id) return;
    saved.current = id;
    this.write(saved);
    this.changed();
  }

  /** Removes an added account (not the default, not the current one) and its dir; its kv entries go with it. */
  remove(id: Id, keys: readonly string[]): void {
    const saved = this.read();
    const a = this.require(saved, id);
    if (!a.dir) throw Object.assign(new Error("和终端共用的账号不能删除"), { code: "bad_request" });
    if (saved.current === id) throw Object.assign(new Error("正在使用的账号不能删除：先切换到别的账号"), { code: "conflict" });
    removeAccountTree(this.root, a.dir);
    saved.accounts = saved.accounts.filter((x) => x.id !== id);
    this.write(saved);
    for (const k of [AGY_SIGN_IN_KEY, ...keys]) this.store.deleteKv(accountKey(k, id));
    this.busy.delete(id);
    this.confirmed.delete(id);
    this.changed();
  }

  private require(saved: Saved, id: Id): SavedAccount {
    const a = saved.accounts.find((x) => x.id === id);
    if (!a) throw Object.assign(new Error(`没有这个 Gemini 账号：${id}`), { code: "not_found" });
    return a;
  }
}

function labelOf(a: SavedAccount): string {
  return a.label || a.email || (a.id === AGY_DEFAULT_ACCOUNT ? "本机账号" : "新账号");
}
