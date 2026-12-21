import { Fragment, useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { absolutePath, type ProjectFile, type Session, type Task, type Workspace } from "@amo-studio/protocol";
import { call, type HostLink } from "../host/client.js";
import { mentionAt, withoutMention } from "../newtask/draft.js";
import { pinnedFirst, usePins } from "../lib/pins.js";
import { useFileMarks } from "../marks/useFileMarks.js";
import type { FileRefItem } from "./refs.js";
import { mayStartSubsessions, mentionGroups, mentionSpans, QUICK_COMMIT, subSessionName, subSessionSetups, withMentionRefs, type MentionGroup, type MentionOption, type MentionPick, type SubSessionSpec } from "./mentions.js";

/**
 * @ in a session's composer: tasks, sessions of the same project or topic, recently changed files (or, once something
 * is typed, the project's files that match), the project's marked files (S12-D), and "找文件…" for the selector. A task
 * or session keeps "@名字" in the text and the message says which one it is; a file becomes a reference chip, a marked
 * one carrying its range and note. Under「AMO 扩展功能」: 开子会话… (2026-10-26) asks for a model and effort and puts
 *「@子会话N」in the text, the message then saying how to start sub-sessions with AMO's session_start; 快速提交 (also
 * Ctrl+Shift+P) confirms whether to push too and puts「@快速提交」there, the message then saying how to commit, pull,
 * merge (and push). 提示词模板… (2026-10-31) opens the template window; the picked template's text goes where @ was typed
 * (plain text, nothing added to the message).
 *
 * 2026-10-29: projects too (in the composer once something is typed). The new-task page and the quick bar use the same
 * list with no session of their own (`current` null): each task lists its sessions under it, the files are the picked
 * project's (`workspaceId`), and the picks live in the draft (`picks`) so they survive leaving the page.
 */
export function useComposerMentions(input: {
  link: HostLink;
  text: string;
  setText(next: string): void;
  tasks: readonly Task[];
  sessions: readonly Session[];
  current: Session | null;
  /** A file was picked: its absolute path. */
  onFile(path: string): void;
  /** "找文件…": open the selector with what was typed after @. */
  onFind(query: string): void;
  /** A marked file was picked (a plain file reference without this). */
  onMark?(ref: FileRefItem): void;
  /** Projects to offer. */
  projects?: readonly Workspace[];
  /** Projects even for a bare "@" (the new-task page); otherwise only once something is typed. */
  projectsAlways?: boolean;
  /** Whose files and marks to offer, in place of the current session's project (null: none). */
  workspaceId?: string | null;
  /** Kept by the caller instead of here (the new-task draft). */
  picks?: { value: ReadonlyMap<string, MentionPick>; set(next: ReadonlyMap<string, MentionPick>): void };
  /** 提示词模板… (default: yes; not in a one-line field). */
  templates?: boolean;
  /**
   * 开子会话… with no session of its own (2026-11-05: the new-task page — the task's first session is a main session
   * that may start sub-sessions). A session's composer decides from `current`.
   */
  subsession?: boolean;
  /**
   * The session's place in a 小队 (R6-8, the user 12-14): a 领队's 开子会话… is 派队员… (the setup is a 队员's, for
   * desk_session_start); a 队员's message says how to get session_start when it has not got it.
   */
  squadRole?: "lead" | "member" | null;
}) {
  const { link, text, setText, tasks, sessions, current } = input;
  const [caret, setCaret] = useState<number | null>(null);
  const [highlight, setHighlight] = useState(0);
  const [ownPicked, setOwnPicked] = useState<ReadonlyMap<string, MentionPick>>(new Map());
  const picked = input.picks?.value ?? ownPicked;
  const setPicked = (next: (cur: ReadonlyMap<string, MentionPick>) => ReadonlyMap<string, MentionPick>) => (input.picks ? input.picks.set(next(input.picks.value)) : setOwnPicked(next));
  const [files, setFiles] = useState<{ workspaceId: string; root: string; files: ProjectFile[] } | null>(null);
  const pins = usePins(link);
  const mention = caret === null ? null : mentionAt(text, caret);
  const active = mention?.sign === "@" ? mention : null;
  const query = active?.query ?? null;
  const draftMode = input.workspaceId !== undefined;
  const workspaceId = draftMode ? (input.workspaceId ?? null) : (current?.workspaceId ?? null);
  // The project's marks, asked for once @ is first typed and kept current after that.
  const [wantMarks, setWantMarks] = useState(false);
  useEffect(() => {
    if (query !== null) setWantMarks(true);
  }, [query]);
  const { marks } = useFileMarks(link, workspaceId, wantMarks);
  // 开子会话…: where in the text its「@子会话N」goes once the dialog is confirmed.
  const [subAt, setSubAt] = useState<number | null>(null);
  // 快速提交: likewise for its「@快速提交」.
  const [commitAt, setCommitAt] = useState<number | null>(null);
  // 提示词模板…: likewise for the template's text.
  const [templateAt, setTemplateAt] = useState<number | null>(null);
  const subsession = current ? mayStartSubsessions(current) : !!input.subsession;
  const squadRole = current ? (input.squadRole ?? null) : null;
  const commit = !!current && !current.archivedAt;
  const template = input.templates !== false && !current?.archivedAt;

  // Files come from the Host: the recent ones for a bare "@", matches once something is typed (debounced).
  useEffect(() => {
    if (query === null || !workspaceId) return;
    let stale = false;
    const timer = setTimeout(
      () => {
        const request = query
          ? call(link, "GET /api/workspaces/:id/files", { id: workspaceId }, undefined, { q: query, limit: "5" })
          : call(link, "GET /api/workspaces/:id/files/recent", { id: workspaceId }, undefined, { limit: "5" });
        request.then((r) => !stale && setFiles({ workspaceId, root: r.root, files: r.files })).catch(() => !stale && setFiles(null));
      },
      query ? 150 : 0,
    );
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [query, workspaceId, link]);
  // Another project picked on the new-task page (or none): not the old one's files.
  const shownFiles = files && files.workspaceId === workspaceId ? files : null;

  const projects = input.projects;
  const projectsAlways = !!input.projectsAlways;
  const groups = useMemo<MentionGroup[]>(() => {
    if (query === null) return [];
    const pinnedTask = (t: Task) => (!!t.topicId && pins.has("topic", t.topicId)) || pins.has("project", t.workspaceId);
    return mentionGroups({
      query,
      tasks,
      pinnedTask,
      sessions,
      current,
      files: shownFiles?.files ?? [],
      marks: workspaceId ? (marks ?? []) : [],
      subsession,
      lead: squadRole === "lead",
      commit,
      template,
      ...(projects && (query || projectsAlways) ? { projects: pinnedFirst(projects, pins.project, (w) => w.id) } : {}),
      ...(draftMode ? { sessionsUnderTasks: true, find: !!workspaceId } : {}),
    });
  }, [query, tasks, pins, sessions, current, shownFiles, marks, workspaceId, subsession, squadRole, commit, template, projects, projectsAlways, draftMode]);
  const flat = groups.flatMap((g) => g.options);
  const hl = Math.min(highlight, Math.max(flat.length - 1, 0));

  const choose = (option: MentionOption) => {
    if (!active) return;
    setHighlight(0);
    if (option.kind === "file" || option.kind === "find" || option.kind === "mark" || option.kind === "subsession" || option.kind === "commit" || option.kind === "template") {
      setText(withoutMention(text, active));
      setCaret(null);
      if (option.kind === "subsession") setSubAt(active.start);
      else if (option.kind === "commit") setCommitAt(active.start);
      else if (option.kind === "template") setTemplateAt(active.start);
      else if (option.kind === "find") input.onFind(active.query);
      else if (option.kind === "mark") {
        const m = marks?.find((x) => x.id === option.id);
        if (m && input.onMark) input.onMark({ path: m.path, startLine: m.startLine, endLine: m.endLine, note: m.note });
        else if (m) input.onFile(m.path);
      } else if (shownFiles) input.onFile(absolutePath(shownFiles.root, option.id));
      return;
    }
    const inserted = `@${option.name} `;
    setText(text.slice(0, active.start) + inserted + text.slice(active.end));
    setCaret(active.start + inserted.length);
    const session = option.kind === "session" ? sessions.find((s) => s.id === option.id) : undefined;
    const project = option.kind === "project" ? projects?.find((w) => w.id === option.id) : undefined;
    const pick: MentionPick =
      option.kind === "task" ? { kind: "task", id: option.id } : project ? { kind: "project", id: project.id, path: project.path } : { kind: "session", id: option.id, taskId: session?.taskId ?? null };
    setPicked((cur) => new Map(cur).set(option.name, pick));
  };

  /** `name` put in the text at `at` (a space before it where needed); the caret after it. */
  const insertPick = (at: number, name: string, pick: MentionPick): number => {
    const before = text.slice(0, at);
    const inserted = `${before && !/\s$/.test(before) ? " " : ""}@${name} `;
    setText(before + inserted + text.slice(at));
    setPicked((cur) => new Map(cur).set(name, pick));
    return at + inserted.length;
  };

  return {
    open: flat.length > 0,
    /** 快速提交 is offered here (for Ctrl+Shift+P too). */
    canCommit: commit,
    /** 快速提交's dialog is up. */
    askingCommit: commitAt !== null,
    /** Ctrl+Shift+P: 快速提交's dialog, its「@快速提交」 to go at `at`. */
    askCommit(at: number) {
      if (commit) setCommitAt(at);
    },
    /** The dialog's answer (push too, or null when cancelled): the caret after the inserted name. */
    finishCommit(push: boolean | null): number | null {
      const at = Math.min(commitAt ?? text.length, text.length);
      setCommitAt(null);
      return push === null ? null : insertPick(at, QUICK_COMMIT, { kind: "commit", push });
    },
    /** 提示词模板…'s window is up. */
    askingTemplate: templateAt !== null,
    /** The window's answer: the template's text where @ was typed (on a new line after other text); the caret after it (null when cancelled). */
    finishTemplate(body: string | null): number | null {
      const at = Math.min(templateAt ?? text.length, text.length);
      setTemplateAt(null);
      if (body === null) return null;
      const before = text.slice(0, at);
      const after = text.slice(at);
      const inserted = `${before && !/\s$/.test(before) ? "\n" : ""}${body}${after && !/^\s/.test(after) ? "\n" : ""}`;
      setText(before + inserted + after);
      return at + inserted.length;
    },
    /** 开子会话…'s dialog is up. */
    askingSubsession: subAt !== null,
    /** A 领队's composer (R6-8): the dialog sets up a 队员 (派队员). */
    forMember: squadRole === "lead",
    /** The dialog's answer: 「@子会话·模型·强度」 where @ was typed; the caret after it (null when cancelled). */
    finishSubsession(spec: SubSessionSpec | null): number | null {
      const at = Math.min(subAt ?? text.length, text.length);
      setSubAt(null);
      if (!spec) return null;
      const set = squadRole === "lead" ? { ...spec, member: true } : spec;
      return insertPick(at, subSessionName(set, text, picked.keys()), { kind: "subsession", spec: set });
    },
    groups,
    /** The picked tasks' and sessions' names still in the text (coloured in the composer). */
    names: [...picked.keys()].filter((name) => text.includes(`@${name}`)),
    highlight: hl,
    choose,
    /** Keep the caret known (typing, clicking, arrow keys). */
    track: (el: HTMLTextAreaElement | HTMLInputElement) => setCaret(el.selectionStart),
    /** Handles the list's keys; true when the key was used. */
    onKeyDown(e: KeyboardEvent): boolean {
      if (!flat.length) return false;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setHighlight((h) => (Math.min(h, flat.length - 1) + (e.key === "ArrowDown" ? 1 : flat.length - 1)) % flat.length);
        return true;
      }
      if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
        e.preventDefault();
        choose(flat[hl]!);
        return true;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setCaret(null);
        return true;
      }
      return false;
    },
    /** The 子会话设定 the message names, sent to the Host with it (2026-11-05). Read before expand(). */
    setups: (message: string) => subSessionSetups(message, picked),
    /** The message as sent (see withMentionRefs). Forgets the picks. */
    expand(message: string): string {
      const out = withMentionRefs(message, picked, { squadMember: squadRole === "member" });
      setPicked(() => new Map());
      return out;
    },
  };
}

export type ComposerMentions = ReturnType<typeof useComposerMentions>;

/**
 * Behind the composer's textarea (10-22): the same text, laid out the same way, with the picked「@名字」coloured. The
 * textarea's own text turns transparent while there is one (its caret and selection stay), so only this layer shows.
 */
export function MentionBackdrop({ text, names, scrollTop }: { text: string; names: readonly string[]; scrollTop: number }) {
  if (!names.length) return null;
  return (
    <div className="mention-backdrop" aria-hidden="true" data-testid="mention-backdrop">
      <div style={{ transform: `translateY(${-scrollTop}px)` }}>
        {mentionSpans(text, names).map((part, i) => (part.mention ? <span key={i} className="mention-token">{part.text}</span> : <Fragment key={i}>{part.text}</Fragment>))}
        {/* A trailing newline needs a character after it to take its line. */}
        {text.endsWith("\n") ? " " : null}
      </div>
    </div>
  );
}

/** The grouped list above the composer; `inline`: in the flow (the quick bar). */
export function MentionList({ mentions, inline = false }: { mentions: ComposerMentions; inline?: boolean }) {
  if (!mentions.open) return null;
  let index = 0;
  return (
    <div className={inline ? "suggest inline mention-list" : "suggest mention-list"} role="listbox" aria-label="提及" data-testid="suggest">
      {mentions.groups.map((g) => (
        <Fragment key={g.kind}>
          {g.heading && <div className="suggest-h">{g.heading}</div>}
          {g.options.map((o) => {
            const i = index++;
            return (
              <button
                key={`${o.kind}-${o.id}`}
                type="button"
                role="option"
                data-kind={o.kind}
                aria-selected={i === mentions.highlight}
                className={[i === mentions.highlight ? "hl" : "", o.sub ? "sub" : ""].filter(Boolean).join(" ") || undefined}
                // mousedown keeps the focus (and caret) in the text field.
                onMouseDown={(e) => {
                  e.preventDefault();
                  mentions.choose(o);
                }}
              >
                <span className="suggest-name">{o.sub ? `└ 会话「${o.name}」` : o.name}</span>
                <span className="suggest-hint">{o.hint}</span>
              </button>
            );
          })}
        </Fragment>
      ))}
    </div>
  );
}
