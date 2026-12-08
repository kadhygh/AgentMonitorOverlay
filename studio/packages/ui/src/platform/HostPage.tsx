import { useEffect, useState } from "react";
import { formatBytes } from "../lib/bytes.js";
import { call, openTool, type HostActionResult, type LogPackFile, type PlatformView, type StudioHostView } from "./bridge.js";

// 后台 (R4-12, 2026-12-08): how Studio's Host stands and what can be done about it, and 打包日志. A page of its own like
// 更新记录, opened from the Studio card's 「⋯」, from the card's line when the Host does not answer, and from the login page:
// Studio may not open at all, and the server may be away. Asked again every 3 s while it is open.

const time = (ms: number) => {
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
};
const UNKNOWN = "不知道";

/** The Host's state in a few words; the Studio card's line uses it too. */
export function hostText(h: StudioHostView): string {
  switch (h.kind) {
    case "no-dir":
      return "○ 看不到：还没设 Studio 数据目录";
    case "none":
      return "○ 后台没在运行";
    case "starting":
      return `◐ 后台正在启动${h.step ? `：${h.step}` : ""}`;
    case "ok":
      return "✓ 后台正常";
    case "waiting":
      return "◐ 后台这会儿没有回应，可能在忙，再等等看";
    case "silent":
      return `! 后台没有反应${h.silentSince ? `（从 ${time(h.silentSince)} 起）` : ""}`;
    case "foreign":
      return `○ 后台没在运行：它留下的进程号 ${h.pid} 现在是别的程序${h.name ? `（${h.name}）` : ""}`;
    case "unsure":
      return `! 后台没有回应，核对不了进程 ${h.pid}${h.name ? `（${h.name}）` : ""}是不是它`;
  }
}

/** Something is wrong that the person can look into: the card shows it. */
export const hostTrouble = (h: StudioHostView) => h.kind === "silent" || h.kind === "unsure" || (h.kind === "starting" && h.canEnd);

export function HostPage({ view, backLabel, onBack, onNeedStudioDir }: { view: PlatformView; backLabel: string; onBack: () => void; onNeedStudioDir: ((message: string) => void) | null }) {
  const h = view.host;
  const studio = view.tools.find((t) => t.id === "studio");
  const installed = studio?.installed ?? null;
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<HostActionResult | null>(null);
  /** 重启 or 选择文件夹 was clicked here: how it ended is the card's result. */
  const [restarted, setRestarted] = useState(false);
  /** 强制结束 asked for this process; another one by then, and it is asked again. */
  const [sure, setSure] = useState<number | null>(null);

  useEffect(() => {
    const ask = () => void call("refreshStudio").catch(() => undefined);
    ask();
    const timer = setInterval(ask, 3000);
    return () => clearInterval(timer);
  }, []);

  const run = (what: string, action: () => Promise<HostActionResult | null>) => {
    setSure(null);
    setResult(null);
    setRestarted(false);
    setBusy(what);
    void action()
      .catch((err: unknown) => ({ ok: false, message: err instanceof Error ? err.message : String(err) }))
      .then((r) => {
        setBusy(null);
        setResult(r);
      });
  };
  const open = () =>
    run("正在打开 Studio…", async () => {
      const r = await openTool("studio");
      if (r.ok) return { ok: true, message: "正在打开 Studio。" };
      if (r.reason === "need-studio-dir" && onNeedStudioDir) onNeedStudioDir(r.message);
      return { ok: false, message: r.message };
    });

  const there = h.kind !== "none" && h.kind !== "no-dir" && h.kind !== "foreign";
  const restarting = studio?.studio?.restarting === true;
  const off = busy !== null || restarting;
  const { sessions } = h;
  // Never with sessions at work, and not for what the installed Studio cannot take the place of (as the card's 重启 Studio).
  const noRestart = !installed ? "Studio 不是从平台装的" : h.version === null ? "这个后台是更早的 Studio 启动的，不能从这里重启" : h.version === "dev" ? "后台是开发版，从它自己那里重启" : sessions ? `${sessions} 个会话进行中，停下后再重启` : null;

  return (
    <div className="pf-page" data-testid="pf-host">
      <div>
        <button type="button" className="pf-link pf-back" onClick={onBack} data-testid="pf-host-back">
          ← 返回{backLabel}
        </button>
      </div>
      <div>
        <h1 className="pf-h1">Studio 后台</h1>
        <p className="pf-hint">Studio 的会话都在后台里跑。Studio 打不开、卡住时，在这里看后台怎么样了。</p>
      </div>

      <dl className="pf-facts pf-log-facts" data-testid="pf-host-facts">
        <dt>状态</dt>
        <dd data-testid="pf-host-state" className={hostTrouble(h) ? "pf-warn-text" : undefined}>
          {hostText(h)}
        </dd>
        {there && (
          <>
            <dt>版本</dt>
            <dd>{h.version === "dev" ? "开发版" : (h.version ?? UNKNOWN)}</dd>
            <dt>进程号</dt>
            <dd>{h.pid ?? UNKNOWN}</dd>
            <dt>从几点开着</dt>
            <dd>{h.since ? time(h.since) : UNKNOWN}</dd>
            <dt>进行中的会话</dt>
            <dd data-testid="pf-host-sessions">{sessions ?? UNKNOWN}</dd>
          </>
        )}
        <dt>数据目录</dt>
        <dd>
          {h.dataDir ?? "还没设"}
          {!h.dataDir && (
            <button type="button" className="pf-link" disabled={off} onClick={() => run("正在选…", async () => (await call("pickStudioDataDir"), setRestarted(true), null))}>
              选择文件夹…
            </button>
          )}
        </dd>
      </dl>

      <div className="pf-host-acts">
        {!there && installed && (
          <button type="button" className="btn-primary" disabled={off} onClick={open}>
            打开 Studio
          </button>
        )}
        {h.kind === "ok" && (
          <>
            <button type="button" className="btn-ghost" disabled={off} title="完全退出 Studio（连后台一起）；有会话在跑时会先问你，或者不停" onClick={() => run("正在停止…", () => call("stopStudioHost"))}>
              停止
            </button>
            <button type="button" className="btn-ghost" disabled={off || !!noRestart} title={noRestart ?? "关掉正在运行的 Studio 和它的后台，再用已装的版本打开"} onClick={() => run("正在重启…", async () => (await call("restartStudio"), setRestarted(true), null))}>
              重启
            </button>
          </>
        )}
        {there && h.kind !== "ok" && (
          <button type="button" className="btn-ghost" disabled={off || !h.canEnd} title={h.whyNotEnd ?? undefined} onClick={() => (setResult(null), setSure(h.pid))}>
            强制结束…
          </button>
        )}
        {h.staleLock && (
          <button type="button" className="btn-ghost" disabled={off || !h.canClear} title={h.canClear ? "删掉数据目录里的 host.lock" : "有程序正开着 Studio 的数据库，不能确定没有后台在用"} onClick={() => run("正在清…", () => call("clearStudioLock"))}>
            清掉失效的锁
          </button>
        )}
        <button type="button" className="btn-ghost" disabled={off || !h.dataDir} title="在资源管理器里选中 host.log" onClick={() => run("正在打开…", () => call("showStudioLog"))}>
          打开日志
        </button>
      </div>
      {there && h.kind !== "ok" && h.whyNotEnd && <p className="pf-hint">{h.whyNotEnd}</p>}
      {h.staleLock && <p className="pf-hint">上一个后台没有正常退出，留下了 host.lock。打开 Studio 时它会自己清掉，打不开时再点「清掉失效的锁」。</p>}

      {sure !== null && sure === h.pid && h.canEnd && (
        <div className="pf-confirm" role="group" aria-label="强制结束后台">
          <span>
            强制结束后台（进程 {h.pid}）？会打断正在跑的会话：{sessions === null ? "现在问不到它，有几个在跑不知道" : `${sessions} 个`}。已经存下的对话不受影响。
          </span>
          <button type="button" className="pf-danger" disabled={off} onClick={() => run("正在结束后台…", () => call("endStudioHost", sure))}>
            确定结束
          </button>
          <button type="button" className="btn-ghost pf-small" onClick={() => setSure(null)}>
            取消
          </button>
        </div>
      )}
      {(busy || restarting) && (
        <div className="pf-result busy" role="status">
          <span>◐ {busy ?? "正在重启 Studio…"}</span>
        </div>
      )}
      {!busy && result && (
        <div className={`pf-result ${result.ok ? "ok" : "error"}`} role={result.ok ? "status" : "alert"} data-testid="pf-host-result">
          <span>
            {result.ok ? "✓ " : "! "}
            {result.message}
          </span>
        </div>
      )}
      {restarted && !busy && !restarting && studio?.result && studio.result.tone !== "busy" && (
        <div className={`pf-result ${studio.result.tone}`} role="status">
          <span>
            {studio.result.tone === "ok" ? "✓ " : "! "}
            {studio.result.text}
          </span>
        </div>
      )}

      <LogPack />
    </div>
  );
}

function LogPack() {
  const [files, setFiles] = useState<LogPackFile[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<HostActionResult | null>(null);
  const failed = (err: unknown) => setResult({ ok: false, message: err instanceof Error ? err.message : String(err) });
  const prepare = () => {
    setResult(null);
    setBusy(true);
    void call("prepareLogPack").then(setFiles, failed).finally(() => setBusy(false));
  };
  const save = () => {
    setResult(null);
    setBusy(true);
    void call("saveLogPack")
      .then((r) => {
        if (!r) return;
        setResult(r);
        if (r.ok) setFiles(null);
      }, failed)
      .finally(() => setBusy(false));
  };
  return (
    <section className="pf-host-pack" aria-label="打包日志" data-testid="pf-logpack">
      <h2 className="pf-h2">打包日志</h2>
      <p className="pf-hint">把查问题要看的日志放进一个 zip，存在这台电脑上，不会自动发给谁。Studio 打不开时也能用。</p>
      {files && (
        <>
          <ul className="pf-pack-list" data-testid="pf-logpack-files">
            {files.map((f) => (
              <li key={f.name}>
                <span className="pf-pack-name">{f.name}</span>
                <span>
                  {f.what}
                  {f.note ? `（${f.note}）` : ""}
                </span>
                <span className="pf-pack-size">{formatBytes(f.size)}</span>
              </li>
            ))}
          </ul>
          <p className="pf-hint">不放：数据库、口令、登录凭据、附件、对话、崩溃转储（只列名字）。邮箱、Windows 用户名、平台账号名和像口令的长串都遮掉了。</p>
          <p className="pf-hint">会留着：项目文件夹的路径。出错记录里可能带着一小段出错时的内容，介意的话发之前打开看一眼。</p>
        </>
      )}
      <div className="pf-host-acts">
        {files ? (
          <>
            <button type="button" className="btn-primary" disabled={busy} onClick={save}>
              选位置并保存…
            </button>
            <button type="button" className="btn-ghost" disabled={busy} onClick={() => setFiles(null)}>
              取消
            </button>
          </>
        ) : (
          <button type="button" className="btn-ghost" disabled={busy} onClick={prepare}>
            {busy ? "正在整理…" : "打包日志…"}
          </button>
        )}
      </div>
      {result && (
        <div className={`pf-result ${result.ok ? "ok" : "error"}`} role={result.ok ? "status" : "alert"} data-testid="pf-logpack-result">
          <span>
            {result.ok ? "✓ " : "! "}
            {result.message}
          </span>
        </div>
      )}
    </section>
  );
}
