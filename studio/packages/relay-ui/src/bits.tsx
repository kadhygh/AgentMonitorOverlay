import { createContext, useContext, useMemo, type ReactNode } from "react";
import { chatTitleFor, isListed, VERDICT_LABEL, type Member, type Message, type ThreadView } from "./shared.js";

/** Who is who (name → member, with nickname and picture), provided by the signed-in screen. */
export const PeopleContext = createContext<ReadonlyMap<string, Member>>(new Map());
export const usePeople = () => useContext(PeopleContext);

/** A chat's title as `me` sees it (chatTitleFor: a group's title made of names, without the ones not shown to me). */
export function useChatTitle(me: string): (t: { kind: ThreadView["kind"]; title: string }) => string {
  const people = usePeople();
  return (t) => chatTitleFor(t, [...people.values()], me);
}

/** Whether a name is offered to `me` where people are listed and picked (isListed, 2026-11-23: not 测试 or turned-off
 *  accounts); me, and a name nobody has any more, are. */
export function useListed(me: string): (name: string) => boolean {
  const people = usePeople();
  const viewer = people.get(me);
  return (name) => {
    const m = people.get(name);
    return !m || name === me || isListed(m, viewer);
  };
}

/** The colours of initials (2026-11-26). The user: 「不同人，如果没设置过头像，那么同一个对话里他们头像会用不同的配色来
 *  展示区别」 — so a conversation hands these out in turn (AvatarScope) instead of each name hashing to one of a few hues,
 *  where two people in one 协作 could get the same. Ordered so the first few are far apart; every one keeps white
 *  letters readable (contrast ≥ 4.8) and shows on the light and the dark background alike. */
export const AVATAR_PALETTE = ["#b4532a", "#2f6aa3", "#2a8059", "#8648ad", "#8f6410", "#1b7780", "#ad3c6a", "#5458b5", "#637221", "#8a5537"] as const;

function nameHash(name: string): number {
  let h = 0;
  for (const c of name) h = (h * 31 + c.codePointAt(0)!) >>> 0;
  return h;
}

/** The colour picked from a name alone, where there is no conversation to share colours out in (the list of chats, my
 *  settings, a 协作's own square): from the account name, so it stays when the nickname changes. */
export function avatarColor(name: string): string {
  return AVATAR_PALETTE[nameHash(name) % AVATAR_PALETTE.length]!;
}

/** name → its turn in the palette for one conversation; null outside one. */
const AvatarScopeContext = createContext<ReadonlyMap<string, number> | null>(null);

/** One conversation (a 协作 with its 事项 and 板, a chat, a session): its people, in the order they came, get the palette's
 *  colours one after another — different from each other until there are more people than colours — and keep them in
 *  every place of it (messages, the member list, @, the board's 「X 在拖」). Another conversation may give them others. */
export function AvatarScope({ names, children }: { names: readonly string[]; children: ReactNode }) {
  const key = names.join("\n");
  const order = useMemo(() => {
    const m = new Map<string, number>();
    for (const n of names) if (!m.has(n)) m.set(n, m.size);
    return m;
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return <AvatarScopeContext.Provider value={order}>{children}</AvatarScopeContext.Provider>;
}

/** Someone's colour here: their turn in the conversation; someone not in it (they left) a colour nobody in it has while
 *  there is one; outside a conversation, from the name. */
export function useAvatarColor(): (name: string) => string {
  const order = useContext(AvatarScopeContext);
  return (name) => {
    if (!order) return avatarColor(name);
    const i = order.get(name);
    if (i !== undefined) return AVATAR_PALETTE[i % AVATAR_PALETTE.length]!;
    const free = AVATAR_PALETTE.filter((_, j) => j >= order.size);
    return free.length ? free[nameHash(name) % free.length]! : avatarColor(name);
  };
}

/** Their picture, or their initial on their colour in this conversation, so people are told apart at a glance. */
export function Avatar({ name, small = false, big = false }: { name: string; small?: boolean; big?: boolean }) {
  const m = usePeople().get(name);
  const color = useAvatarColor()(name);
  const cls = `avatar ${small ? "small" : ""} ${big ? "big" : ""}`;
  if (m?.avatar) return <img className={cls} src={m.avatar} alt="" data-av={name} />;
  return (
    <span className={cls} style={{ background: color }} data-av={name}>
      {(m?.nick || name).slice(0, 1)}
    </span>
  );
}

/** An AI's own face (2026-11-26, the user: 「AI 要有专属的头像，并且有位置可以放主人的角标。这样就好区分了」): a rounded
 *  square with a robot drawn in it — not an initial in a circle like a person's — on its owner's colour here, so it goes
 *  with them, and the owner's picture (or initial) small in the bottom-right corner. Hover: 「X 的 AI · 会话名」. */
export function AgentAvatar({ owner, label, small = false }: { owner: string; label?: string | null; small?: boolean }) {
  const m = usePeople().get(owner);
  const show = useDisplayName();
  const color = useAvatarColor()(owner);
  const title = `${show(owner)} 的 AI${label ? ` · ${label}` : ""}`;
  return (
    <span className={`avatar ai-av ${small ? "small" : ""}`} style={{ background: color }} title={title} role="img" aria-label={title} data-owner={owner}>
      <svg className="ai-bot" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 3.6v2.9M2.8 11v3M21.2 11v3M9.6 15.6h4.8" />
        <circle cx="12" cy="3" r="1.1" fill="currentColor" stroke="none" />
        <rect x="4.6" y="6.5" width="14.8" height="12" rx="3.6" />
        <circle cx="9.3" cy="11.8" r="1.5" fill="currentColor" stroke="none" />
        <circle cx="14.7" cy="11.8" r="1.5" fill="currentColor" stroke="none" />
      </svg>
      {m?.avatar ? (
        <img className="ai-owner" src={m.avatar} alt="" />
      ) : (
        <span className="ai-owner" style={{ background: color }}>
          {(m?.nick || owner).slice(0, 1)}
        </span>
      )}
    </span>
  );
}

/** A name as shown: the nickname, then the account name faintly; just the name without a nickname. */
export function Who({ name }: { name: string }) {
  const m = usePeople().get(name);
  return m?.nick ? (
    <>
      {m.nick}
      <span className="aka">({name})</span>
    </>
  ) : (
    <>{name}</>
  );
}

/** The same as text, for places that take a string. */
export function useDisplayName(): (name: string) => string {
  const people = usePeople();
  return (name) => people.get(name)?.nick || name;
}

export function timeText(ms: number): string {
  const d = new Date(ms);
  const now = new Date();
  const diff = Date.now() - ms;
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  const p = (n: number) => String(n).padStart(2, "0");
  const hm = `${p(d.getHours())}:${p(d.getMinutes())}`;
  if (d.toDateString() === now.toDateString()) return hm;
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `昨天 ${hm}`;
  return `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
}

/** "3 分钟" / "2 小时" — how long something has been waiting. */
export function waitedText(ms: number): string {
  const m = Math.max(0, Math.floor(ms / 60_000));
  if (m < 1) return "刚刚";
  if (m < 60) return `${m} 分钟`;
  if (m < 24 * 60) return `${Math.floor(m / 60)} 小时`;
  return `${Math.floor(m / 60 / 24)} 天`;
}

/** A message in one line, for the list. */
export function preview(m: Message | null): string {
  if (!m) return "";
  const text = m.body.replace(/```[\s\S]*?```/g, "[代码]").replace(/[#>*_`|]/g, "").replace(/\s+/g, " ").trim();
  if (m.kind === "reply") return `${m.verdict ? `【${VERDICT_LABEL[m.verdict]}】` : ""}${m.answers?.length ? `回答了 ${m.answers.length} 个问题 ` : ""}${text}`.trim() || "回复";
  if (m.kind === "event") return `${m.author} ${text}`;
  return text;
}

// ---- sessions (stage 2a, plans/done/relay-tasks.md): where one stands for me

/** A session the asker's AI fetched and left untouched this long is 卡住. Back and not fetched, it is the asker's at
 * once: since 2026-10-28 the AI does not wait for a reply, the asker copies it over (plans/done/relay-tasks.md「卡点」). */
export const AI_STUCK_MS = 30 * 60_000;

export interface SessionStatus {
  text: string;
  dot: "attn" | "run" | "idle" | "done";
  /** In my 待处理: it waits on me (or on my AI, which has not taken it or seems stuck). */
  needsMe: boolean;
  /** Say it loudly. */
  warn: boolean;
}

/** `limits`: the team's settings in minutes; Studio-wide defaults otherwise. */
export function sessionStatus(t: ThreadView, me: string, now = Date.now(), limits?: { aiLateMinutes: number; aiStuckMinutes: number }): SessionStatus {
  const r = t.request!;
  const stuckMs = limits ? limits.aiStuckMinutes * 60_000 : AI_STUCK_MS;
  const asker = `${r.from}${r.byAi ? " 的 AI" : ""}`;
  // 已接手，不用回复 (2026-11-05): closed by the person asked taking it on.
  if (r.state === "done" && r.takenAt) return { text: r.to === me ? "你已接手 · 不用回复" : `${r.to} 已接手 · 不用回复`, dot: "done", needsMe: false, warn: false };
  if (r.state === "done") return { text: "已完成", dot: "done", needsMe: false, warn: false };
  if (r.waitingOn !== me) {
    if (r.state === "returned" && r.handler === "ai") return { text: r.pickedAt ? `${r.from} 的 AI 处理中` : `已返回给 ${r.from}`, dot: "run", needsMe: false, warn: false };
    return { text: `等 ${r.waitingOn} 处理`, dot: "idle", needsMe: false, warn: false };
  }
  if (r.state === "open") return { text: `${asker} 发来 · 等你处理`, dot: "attn", needsMe: true, warn: true };
  if (r.handler === "person") return { text: "回复已到 · 等你处理", dot: "attn", needsMe: true, warn: true };
  if (r.pickedAt) {
    if (now - r.pickedAt > stuckMs) return { text: `! AI 取回后 ${waitedText(now - r.pickedAt)}没有动作，可能卡住了`, dot: "attn", needsMe: true, warn: true };
    return { text: "AI 已取回，正在处理", dot: "run", needsMe: false, warn: false };
  }
  return { text: "回复已到 · 复制给 AI 继续", dot: "attn", needsMe: true, warn: true };
}

export function VerdictChip({ thread }: { thread: ThreadView }) {
  const v = thread.request?.verdict;
  return v ? <span className={`chip v-${v}`}>{VERDICT_LABEL[v]}</span> : null;
}
