import { useCallback, useEffect, useState } from "react";
import { DESK_SERVICE_DIR, DESK_SERVICE_FILE, type DeskService, type DeskServiceLog } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { onHostEvent, onHostReconnect } from "../host/events.js";
import { Modal } from "../lib/Modal.js";

// 工作台服务 in AMO's own UI (R3-21 D, 2026-12-07, plans/done/desk-components.md; the user 12-05, D1: AMO 在工作台页头画): 「服务 2/3」
// beside 「小队」 and its panel — there even when page.html is broken — and the approval a page's amo.services.start asks for.
// Approving is only here: a page reaches it through no op of its bridge, and these dialogs are outside its frame.

const STATE: Record<DeskService["state"], string> = { running: "✓ 运行中", starting: "◐ 启动中", unhealthy: "! 没有响应", crashed: "! 挂了", blocked: "! 起不来", stopped: "○ 停着" };
const stateOf = (s: DeskService) => (waits(s) ? "! 等你批准" : STATE[s.state]);
/** Set to start by itself and not allowed yet. */
const waits = (s: DeskService) => s.state === "blocked" && !s.problem && !s.approved;
const bad = (s: DeskService) => s.state === "crashed" || s.state === "unhealthy" || s.state === "blocked";
const live = (s: DeskService) => s.state === "running" || s.state === "starting" || s.state === "unhealthy";
const words = (err: unknown) => (err instanceof HostApiError || err instanceof Error ? err.message : String(err));

function useServices(link: HostLink): DeskService[] {
  const [list, setList] = useState<DeskService[]>([]);
  const load = useCallback(() => {
    call(link, "GET /api/desk/services")
      .then(setList)
      .catch(() => setList([]));
  }, [link]);
  useEffect(load, [load]);
  useEffect(() => onHostReconnect(load), [load]);
  useEffect(() => onHostEvent((e) => void (e.type === "desk.services" && setList(e.services))), []);
  return list;
}

/** 「服务 2/3」 in the 工作台's head: how many run, and a mark when one crashed, cannot start or waits for the person. None: not there. */
export function ServicesButton({ link }: { link: HostLink }) {
  const list = useServices(link);
  const [open, setOpen] = useState(false);
  const wrong = list.filter(bad);
  if (!list.length && !open) return null;
  return (
    <>
      <button type="button" className="btn-ghost small desk-squads-btn" onClick={() => setOpen(true)} title="工作台的本机服务：在跑的 / 一共的" data-testid="desk-services-open">
        服务 {list.filter((s) => s.state === "running").length}/{list.length}
        {wrong.length > 0 && (
          <span className="desk-squads-bad" title={wrong.map((s) => `${s.title}：${stateOf(s).slice(2)}`).join("\n")} data-testid="desk-services-bad">
            !
          </span>
        )}
      </button>
      {open && <ServicesDialog link={link} list={list} onClose={() => setOpen(false)} />}
    </>
  );
}

function ServicesDialog({ link, list, onClose }: { link: HostLink; list: DeskService[]; onClose(): void }) {
  return (
    <Modal portal className="desk-services-modal" labelledBy="desk-services-title" testId="desk-services-dialog" onClose={onClose}>
      <span className="modal-title" id="desk-services-title">
        工作台服务
      </span>
      <span className="settings-hint">调度写的、给工作台页面用的本机小程序，在工作台的 {DESK_SERVICE_DIR}/ 里。关掉 Studio 窗口它们照跑，完全退出时一起停。每个服务第一次启动要你允许，之后改了命令不再问。</span>
      {list.length === 0 ? (
        <span className="desk-squads-none">现在没有服务。</span>
      ) : (
        <ul className="desk-squads-list">
          {list.map((s) => (
            <ServiceRow key={s.name} link={link} s={s} />
          ))}
        </ul>
      )}
      <div className="settings-row end">
        <button type="button" className="btn-ghost small" onClick={onClose}>
          关闭
        </button>
      </div>
    </Modal>
  );
}

function ServiceRow({ link, s }: { link: HostLink; s: DeskService }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [log, setLog] = useState(false);
  const run = (work: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    work()
      .catch((err) => setError(words(err)))
      .finally(() => setBusy(false));
  };
  const at = { name: s.name };
  // What the state already says is not said twice.
  const says = s.problem ?? (waits(s) ? null : s.error);
  return (
    <li className="desk-squad" data-testid="desk-service" data-service={s.name} data-state={s.state}>
      <div className="desk-squad-head">
        <span className="desk-squad-name">{s.title}</span>
        <code className="desk-squad-template">
          {s.name}
          {s.port ? ` · 端口 ${s.port}` : ""}
        </code>
        <span className="spacer" />
        <span className="desk-service-state" data-tone={bad(s) ? "bad" : s.state === "running" ? "ok" : undefined} data-testid="desk-service-state">
          {stateOf(s)}
        </span>
      </div>
      {s.brief && <span className="desk-service-brief">{s.brief}</span>}
      <ServiceFacts s={s} />
      {!s.approved && !s.problem && <span className="settings-hint">还没允许过：允许后它会在这台电脑上跑上面这条命令。</span>}
      {(error || says) && (
        <span className="form-error" role="alert" data-testid="desk-service-error">
          {error || says}
        </span>
      )}
      <div className="desk-service-acts">
        {live(s) ? (
          <>
            <button type="button" className="btn-ghost small" disabled={busy} onClick={() => run(() => call(link, "POST /api/desk/services/:name/stop", at))} data-testid="desk-service-stop">
              停止
            </button>
            <button type="button" className="btn-ghost small" disabled={busy || !!s.problem} onClick={() => run(() => call(link, "POST /api/desk/services/:name/restart", at))} data-testid="desk-service-restart">
              重启
            </button>
          </>
        ) : s.approved ? (
          <button type="button" className="btn-ghost small" disabled={busy || !!s.problem} onClick={() => run(() => call(link, "POST /api/desk/services/:name/start", at))} data-testid="desk-service-start">
            启动
          </button>
        ) : (
          <button type="button" className="btn-primary small" disabled={busy || !!s.problem} onClick={() => run(() => allowAndStart(link, s.name))} data-testid="desk-service-allow">
            允许并启动
          </button>
        )}
        <button type="button" className="btn-ghost small" aria-expanded={log} onClick={() => setLog(!log)} data-testid="desk-service-log-open">
          {log ? "收起日志" : "看日志"}
        </button>
        <span className="spacer" />
        <label className="desk-squad-grant" title="Studio 的后台启动时跟着启动。改的是它的 service.json">
          <input type="checkbox" checked={s.autostart} disabled={busy || !!s.problem} onChange={(e) => run(() => setAutostart(link, s.name, e.target.checked))} data-testid="desk-service-autostart" />
          自动启动
        </label>
      </div>
      {log && <ServiceLog link={link} name={s.name} />}
    </li>
  );
}

/** What it runs and where: in the panel always, and in the approval. */
function ServiceFacts({ s }: { s: DeskService }) {
  return (
    <dl className="desk-service-facts">
      <dt>命令</dt>
      <dd>
        <code data-testid="desk-service-command">{s.command || "（没写）"}</code>
      </dd>
      <dt>目录</dt>
      <dd>
        <code>{s.cwd}</code>
      </dd>
    </dl>
  );
}

/** Its last lines, read again every 2 s while open. */
function ServiceLog({ link, name }: { link: HostLink; name: string }) {
  const [log, setLog] = useState<DeskServiceLog | null>(null);
  useEffect(() => {
    let on = true;
    const load = () =>
      call(link, "GET /api/desk/services/:name/log", { name }, undefined, { tail: "200" })
        .then((l) => on && setLog(l))
        .catch(() => undefined);
    void load();
    const timer = setInterval(load, 2000);
    return () => {
      on = false;
      clearInterval(timer);
    };
  }, [link, name]);
  if (!log) return <span className="settings-hint">正在读取…</span>;
  return (
    <div className="desk-service-log">
      {/* column-reverse keeps it at the newest line. */}
      <div className="desk-service-lines" tabIndex={0} aria-label="最近的日志" data-testid="desk-service-log">
        <pre>{log.lines.join("\n") || "还没有日志。"}</pre>
      </div>
      <code className="desk-folder" title={log.path}>
        {log.path}
      </code>
    </div>
  );
}

async function setAutostart(link: HostLink, name: string, on: boolean): Promise<void> {
  const path = `${DESK_SERVICE_DIR}/${name}/${DESK_SERVICE_FILE}`;
  const { text } = await call(link, "GET /api/desk/file", {}, undefined, { path });
  const def = JSON.parse((text ?? "").replace(/^\uFEFF/, "")) as Record<string, unknown>;
  await call(link, "PUT /api/desk/file", {}, { path, text: `${JSON.stringify({ ...def, autostart: on }, null, 2)}\n` });
}

/** The person's 「允许并启动」. */
async function allowAndStart(link: HostLink, name: string): Promise<DeskService> {
  await call(link, "POST /api/desk/services/:name/approve", { name });
  return call(link, "POST /api/desk/services/:name/start", { name });
}

/**
 * amo.services.start from a page: a service not allowed yet has the person asked (`ask`), in AMO's dialog over the page.
 * `ask` answers whether they allowed it.
 */
export async function startForPage(link: HostLink, name: string, ask: (s: DeskService) => Promise<boolean>): Promise<DeskService> {
  const s = (await call(link, "GET /api/desk/services")).find((x) => x.name === name);
  if (!s || s.approved || s.problem) return call(link, "POST /api/desk/services/:name/start", { name });
  if (!(await ask(s))) throw new Error(`你没有允许启动「${s.title}」`);
  return allowAndStart(link, name);
}

/** 「允许并启动」 takes a press only after a moment: a page can bring this up under a click or key meant for the page. */
const ALLOW_AFTER_MS = 600;

export function ServiceApproval({ s, onAnswer }: { s: DeskService; onAnswer(ok: boolean): void }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setReady(true), ALLOW_AFTER_MS);
    return () => clearTimeout(t);
  }, []);
  return (
    <Modal portal role="alertdialog" className="desk-service-approval" labelledBy="desk-service-approval-title" testId="desk-service-approval" closeOnBackdrop={false} onClose={() => onAnswer(false)}>
      <span className="modal-title" id="desk-service-approval-title">
        启动服务「{s.title}」？
      </span>
      <span className="settings-hint">工作台的页面要启动它。它会在这台电脑上跑下面这条命令；这个服务只问这一次，之后改了命令也不再问。</span>
      {s.brief && <span className="desk-service-brief">{s.brief}</span>}
      <dl className="desk-service-facts">
        <dt>名字</dt>
        <dd>
          <code>{s.name}</code>
        </dd>
        <dt>端口</dt>
        <dd>{s.port ?? "没有"}</dd>
      </dl>
      <ServiceFacts s={s} />
      <div className="settings-row end">
        <button type="button" className="btn-ghost small" onClick={() => onAnswer(false)} data-testid="desk-service-approval-no">
          不允许
        </button>
        <button type="button" className="btn-primary small" disabled={!ready} onClick={() => onAnswer(true)} data-testid="desk-service-approval-yes">
          允许并启动
        </button>
      </div>
    </Modal>
  );
}
