// The 启动窗口's page (start-window.ts), on its own so it can be looked at without Electron (R3-11). It gets the state
// through window.amo.start.onState and answers with window.amo.start.act.
// A failed start (R3-25, 2026-12-07): a long reason pushed 重试 out of the window (start-window.ts caps its height at 560),
// so the steps not reached are left out and the reason scrolls, the buttons staying; and it is drawn once, not every
// 200 ms, which put the scroll and what was selected back to the start.

export const START_PAGE = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>AMO Studio 正在启动</title>
<style>
:root{--bg:#111316;--bg-header:#15181b;--panel:#181b1f;--raised:#1f2328;--chip:#1d2125;--border:#2b3036;--border-strong:#3a414a;--text:#e6e8eb;--dim:#a0a8b2;--faint:#7c8590;--primary:#7fb2ff;--on-primary:#0b1626;--ok:#8fddb0;--attention:#f2b544;--attention-bg:#2a2416;--error:#e5484d;--error-text:#ff8a8a;color-scheme:dark}
@media (prefers-color-scheme: light){:root{--bg:#efede8;--bg-header:#f8f7f3;--panel:#fbfaf7;--raised:#f4f2ed;--chip:#e7e3db;--border:#d9d3c7;--border-strong:#2a2723;--text:#22201c;--dim:#5d5850;--faint:#8a847a;--primary:#23436f;--on-primary:#fbfaf7;--ok:#3b7a4f;--attention:#93570a;--attention-bg:#f6ecd9;--error:#a3302b;--error-text:#a3302b;color-scheme:light}}
html,body{margin:0;background:var(--bg);color:var(--text);font:13px/1.6 "Noto Sans SC","Microsoft YaHei UI","Segoe UI",sans-serif;overflow:hidden;user-select:none}
.tb{height:34px;display:flex;align-items:center;gap:8px;padding-left:12px;border-bottom:1px solid var(--border);background:var(--bg-header);-webkit-app-region:drag;font:600 13px "Noto Serif SC","Songti SC","SimSun",serif}
.tb svg.mark{width:18px;height:18px;flex:none}.tb .sp{flex:1}
.wc{align-self:stretch;display:flex;border-left:1px solid var(--border)}
.wc button{-webkit-app-region:no-drag;width:40px;height:100%;display:grid;place-items:center;padding:0;border:none;border-radius:0;background:transparent;color:var(--dim);cursor:pointer}
.wc button:hover{background:var(--chip);color:var(--text)}.wc button.close:hover{background:var(--error);color:#fff}
.wc svg{fill:none;stroke:currentColor;stroke-width:1;shape-rendering:crispEdges}
body{display:flex;flex-direction:column;max-height:560px}.tb{flex:none;box-sizing:border-box}
main{padding:14px 18px 16px;display:flex;flex-direction:column;min-height:0}#body,#foot{display:contents}#body>*,#foot>*{flex:none}#body>.toggle{align-self:flex-start}
.head{font:600 15px "Noto Serif SC","Songti SC","SimSun",serif;margin-bottom:6px}
.now{display:flex;justify-content:space-between;gap:12px}
.t{font-variant-numeric:tabular-nums;color:var(--dim);white-space:nowrap}
.bar{height:3px;background:var(--chip);border-radius:2px;margin:10px 0 6px;overflow:hidden;position:relative}
.bar i{position:absolute;inset:0 auto 0 0;background:var(--primary);border-radius:2px;transition:width .3s}
.small{font-size:12px;color:var(--faint)}
ul{list-style:none;margin:8px 0 0;padding:0}
li{display:flex;gap:8px;padding:1px 0}
li .m{width:16px;text-align:center;flex:none}li .n{flex:1}li .d{color:var(--faint);font-variant-numeric:tabular-nums}
li.done .m{color:var(--ok)}li.cur{font-weight:600}li.cur .m{color:var(--primary)}li.todo{color:var(--faint)}
li.stuck .m,li.stuck .d{color:var(--attention)}li.bad .m,li.bad .d{color:var(--error-text)}
.slow{margin-top:10px;padding:8px 10px;border-radius:3px;background:var(--attention-bg);color:var(--attention);font-size:12.5px}
.fail{margin-top:10px;padding:8px 10px;border-radius:3px;border:1px solid var(--error);color:var(--error-text);font-size:12.5px;user-select:text;word-break:break-all;white-space:pre-wrap;overflow:auto}#body>.fail{flex:0 1 auto;min-height:60px}
.btns{display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end;margin-top:12px}
.host{margin-top:8px;font-size:12.5px;color:var(--dim);user-select:text;word-break:break-word}
.sure{margin-top:10px;padding:8px 10px;border-radius:3px;background:var(--attention-bg);color:var(--attention);font-size:12.5px}
button.b{height:30px;padding:0 14px;border-radius:3px;border:1px solid var(--border-strong);background:var(--panel);color:var(--text);cursor:pointer;font:inherit;font-size:13px}
button.b:hover{background:var(--raised)}button.b.primary{background:var(--primary);color:var(--on-primary);border-color:var(--primary);font-weight:600}
button.b.danger{border-color:var(--error);color:var(--error-text)}
button.toggle{background:none;border:none;color:var(--primary);padding:0;margin-top:6px;cursor:pointer;font:inherit;font-size:12px}
</style></head><body>
<header class="tb"><svg class="mark" viewBox="24 24 464 464" aria-hidden="true"><rect x="140" y="140" width="232" height="232" rx="62" fill="#2f5a92"/><g transform="translate(256 256) scale(0.78)"><circle cx="-52" cy="-22" r="32.3" fill="#fbfaf7"/><circle cx="52" cy="-22" r="32.3" fill="#fbfaf7"/><path d="M-62 46 Q0 92 62 46" fill="none" stroke="#fbfaf7" stroke-width="34" stroke-linecap="round"/></g></svg>
<span>AMO Studio</span><span class="sp"></span>
<div class="wc" role="group" aria-label="窗口"><button id="wmin" aria-label="最小化" title="最小化"><svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M0.5 5.5 H9.5"/></svg></button><button id="wclose" class="close" aria-label="退出" title="退出（不再启动 Studio）"><svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M0.5 0.5 L9.5 9.5 M9.5 0.5 L0.5 9.5"/></svg></button></div>
</header><main id="main" aria-live="polite"><div id="body"></div><div id="foot"></div></main><script>
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const sec = (ms) => { const s = Math.max(0, ms) / 1000; return s < 10 ? s.toFixed(1) + " 秒" : Math.round(s) + " 秒"; };
let st = null, expanded = false, waitFrom = 0, lastH = 0, asked = 0, sure = false;
// Written only when it changes: a button replaced between press and release takes no click, and a selection would go.
const put = (id, html) => { const el = $(id); if (el.dataset.was === html) return false; el.dataset.was = html; el.innerHTML = html; return true; };
$("wmin").onclick = () => window.amo.start.act("minimize");
$("wclose").onclick = () => window.amo.start.act("quit");
$("main").onclick = (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  if (b.id === "tg") expanded = !expanded;
  else if (b.id === "end") sure = true;
  else if (b.id === "no") sure = false;
  else if (b.id === "yes") { sure = false; window.amo.start.act("end"); }
  else if (b.id === "wait" && st.phase === "waiting") { waitFrom = Date.now(); window.amo.start.act("wait"); }
  else window.amo.start.act(b.id === "wait" ? "quit" : b.id);
  render();
};
window.amo.start.onState((s) => { if (st && s.since !== st.since) waitFrom = 0; if (st && (s.phase !== st.phase || s.current !== st.current)) { sure = false; asked = 0; } st = s; if (!st.host || !st.host.canEnd) sure = false; render(); });
function render() {
  if (!st) return;
  const now = Date.now(), el = now - st.since, i = st.steps.findIndex((s) => s.key === st.current);
  const waiting = st.phase === "waiting", failed = st.phase === "failed", ready = st.phase === "ready", silent = st.phase === "silent", ending = st.phase === "ending";
  const gave = waiting && now - Math.max(st.since, waitFrom) >= st.stallMs;
  const slow = waiting && !gave && el >= st.slowMs;
  const auto = slow || gave || failed;
  // How the Host stands, while the wait is long or after a failure.
  if ((auto || silent) && now - asked >= 10000) { asked = now; window.amo.start.act("look"); }
  const host = (auto || silent) && st.host ? '<div class="host" id="host">' + esc(st.host.text) + '</div>' : "";
  const canEnd = (gave || silent) && st.host && st.host.canEnd;
  if (!canEnd) sure = false;
  const buttons = (last) => '<div class="btns"><button class="b" id="log">打开记录</button>' + (canEnd ? '<button class="b danger" id="end">结束后台并重新启动</button>' : "") + last + '</div>';
  const open = (expanded || auto) && st.steps.length > 1;
  const label = st.steps[i] ? st.steps[i].label : "";
  const head = silent ? "AMO Studio 的后台没有反应" : ending ? "正在结束后台" : ready ? "AMO Studio 已就绪" : failed ? "AMO Studio 没能启动" : gave ? "AMO Studio 启动卡住了" : "AMO Studio 正在启动";
  let h = '<div class="head">' + head + '</div>';
  if (silent || ending) {
    h += '<div class="now"><span>' + (silent ? "! 已经没有反应" : "◐ 结束后会重新启动") + '</span><span class="t">' + (silent && now - st.since >= 60000 ? Math.floor((now - st.since) / 60000) + " 分钟" : sec(now - st.since)) + '</span></div>';
  } else if (open) {
    h += '<div class="small">已等 ' + sec(now - st.startedAt) + '</div><ul>' + st.steps.map((s, k) => {
      const took = st.took[s.key];
      if (k < i || (ready && k === i)) return '<li class="done"><span class="m">✓</span><span class="n">' + esc(s.label) + '</span><span class="d">' + (took !== undefined ? sec(took) : "") + '</span></li>';
      if (k === i) return '<li class="cur' + (failed ? " bad" : slow || gave ? " stuck" : "") + '"><span class="m">' + (failed ? "!" : "◐") + '</span><span class="n">' + esc(s.label) + '</span><span class="d">' + (failed ? "出错" : sec(el)) + '</span></li>';
      if (failed) return "";
      return '<li class="todo"><span class="m">○</span><span class="n">' + esc(s.label) + '</span><span class="d"></span></li>';
    }).join("") + '</ul>';
  } else {
    h += ready
      ? '<div class="now"><span>✓ 后台已就绪，正在打开工作台</span><span class="t">共 ' + sec(now - st.startedAt) + '</span></div>'
      : '<div class="now"><span>' + (failed ? "! " : "◐ ") + esc(label) + '</span><span class="t">' + (failed ? "" : "这一步 " + sec(el)) + '</span></div>';
    const w = ready ? 100 : Math.round((Math.max(0, i) / st.steps.length) * 100);
    h += '<div class="bar"><i style="width:' + w + '%"></i></div>';
    if (!ready) h += '<div class="small">' + (st.steps.length > 1 ? "第 " + Math.min(i + 1, st.steps.length) + " 步，共 " + st.steps.length + " 步 · " : "") + "已等 " + sec(now - st.startedAt) + '</div>';
  }
  let f = "";
  if (!auto && st.steps.length > 1 && waiting) h += '<button class="toggle" id="tg">' + (expanded ? "收起" : "看全部步骤") + '</button>';
  if (failed) {
    h += '<div class="fail" role="alert">! ' + esc(st.error) + '\\n记录在 ' + esc(st.logFile) + '</div>' + host;
    f = '<div class="btns"><button class="b" id="log">打开记录</button><button class="b" id="quit">退出</button><button class="b primary" id="retry">重试</button></div>';
  } else if (sure) {
    h += host;
    f = '<div class="sure" role="alert">结束后台会打断正在跑的会话，没发完的回复可能丢。Codex 的会话会接回来。确定要结束吗？</div><div class="btns"><button class="b" id="no">先不结束</button><button class="b danger" id="yes">结束并重新启动</button></div>';
  } else if (gave) {
    h += '<div class="fail" role="alert">! 「' + esc(label) + '」已经 ' + Math.round(st.stallMs / 1000) + ' 秒没有进展。可以再等等，也可以看看记录。\\n记录在 ' + esc(st.logFile) + '</div>' + host;
    f = buttons('<button class="b" id="quit">退出</button><button class="b primary" id="wait">继续等</button>');
  } else if (silent) {
    h += (st.error ? '<div class="fail" role="alert">! ' + esc(st.error) + '</div>' : '<div class="slow">它可能只是忙，会自己恢复；这时窗口里的操作都不会有反应。一直不恢复，再结束它。</div>' + host);
    f = buttons('<button class="b primary" id="wait">继续等</button>');
  } else if (slow) h += '<div class="slow">◐ ' + (st.current === "connect" ? "后台开着，但还没有回应，可能正忙。再等等。" : "这一步比平时慢（升级后第一次启动、杀毒软件在扫新文件时常见）。后台还在运行，不用关。") + '</div>' + host;
  if (silent) { $("wclose").title = "关掉这个窗口，继续等"; $("wclose").setAttribute("aria-label", "继续等"); }
  put("body", h);
  put("foot", f);
  const hgt = document.body.scrollHeight;
  if (hgt !== lastH) { lastH = hgt; window.amo.start.act("size", hgt); }
}
setInterval(render, 200);
</script></body></html>`;
