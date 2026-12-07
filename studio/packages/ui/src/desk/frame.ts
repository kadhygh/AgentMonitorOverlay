// 工作台的页面 (2026-12-02, plans/desk.md): page.html is the 工作台主控's own, so it runs in a sandboxed frame (scripts
// only, an origin of its own) and can reach nothing of Studio but `window.amo`, which asks the workbench by messages.
// The user (12-01): 本机地址可以访问 — so its policy lets it talk to 127.0.0.1 / localhost and loads nothing from anywhere
// else. The theme comes in as the CSS variables a 白板 page gets (whiteboard/frame.ts, the low-level piece they share).

const LOCAL = "http://127.0.0.1:* http://localhost:*";
const CSP = [
  "default-src 'none'",
  `script-src 'unsafe-inline' ${LOCAL}`,
  `style-src 'unsafe-inline' ${LOCAL}`,
  `img-src data: blob: ${LOCAL}`,
  `font-src data: ${LOCAL}`,
  `media-src data: blob: ${LOCAL}`,
  `connect-src ${LOCAL} ws://127.0.0.1:* ws://localhost:*`,
  `frame-src ${LOCAL}`,
].join("; ");

/** What the frame says to the workbench. */
export type DeskFrameMessage = { type: "desk.call"; id: number; op: { op: string; [k: string]: unknown } } | { type: "desk.error"; message: string };

/**
 * Runs inside the frame, before the page's own scripts (text, so plain syntax and nothing from outside). `window.amo`:
 * read / write / list / say / open answer promises; on("files" | "amo" | "window", fn) hears the workbench's desk.event.
 * amo.window (工作台窗口, R3-6 2026-12-03, plans/done/desk-windows.md): open / close / focus / update / list / self, asked of
 * the shell by the workbench (desk/windows/shell.ts); "window" events say a window opened, closed or changed. send(id,
 * data) gives JSON to another window ("page" = the 工作台 page), heard there as on("message") with { from, data } (batch 3).
 * on("visible", shown) (R3-21 A): the 工作台 page went behind another page of Studio (false: it goes on running, and may stop
 * what costs something) or is in front again. amo.data (R3-21 B): what _amo/ holds, by file name, there from the first
 * script on; on("data", changed) says the files that changed, already in amo.data. amo.services (R3-21 D): list / start /
 * stop the 工作台服务 the Host runs; on("services", list) when one changed.
 */
const BRIDGE = `(function (DATA) {
  var seq = 0, waits = {}, subs = { files: [], amo: [], window: [], message: [], visible: [], data: [], services: [] };
  function done() {}
  function wid(id) { return id === undefined || id === null ? null : String(id); }
  function ask(op) {
    return new Promise(function (ok, no) {
      var id = ++seq;
      waits[id] = { ok: ok, no: no };
      parent.postMessage({ type: "desk.call", id: id, op: op }, "*");
    });
  }
  window.amo = {
    data: DATA,
    read: function (p) { return ask({ op: "read", path: String(p) }).then(function (r) { return r.text; }); },
    write: function (p, t) { return ask({ op: "write", path: String(p), text: String(t) }).then(function () {}); },
    list: function (d) { return ask({ op: "list", dir: d ? String(d) : "" }); },
    say: function (t) { return ask({ op: "say", text: String(t) }).then(function () {}); },
    open: function (t, s) { return ask({ op: "open", taskId: String(t), sessionId: s ? String(s) : null }).then(function () {}); },
    window: {
      open: function (o) { return ask({ op: "win.open", spec: o }); },
      close: function (id) { return ask({ op: "win.close", id: wid(id) }).then(done); },
      focus: function (id) { return ask({ op: "win.focus", id: wid(id) }).then(done); },
      update: function (id, p) { if (id && typeof id === "object") { p = id; id = null; } return ask({ op: "win.update", id: wid(id), patch: p || {} }).then(done); },
      list: function () { return ask({ op: "win.list" }); },
      self: function () { return ask({ op: "win.self" }); },
      send: function (id, data) { return ask({ op: "win.send", id: wid(id), data: data }).then(done); }
    },
    services: {
      list: function () { return ask({ op: "svc.list" }); },
      start: function (n) { return ask({ op: "svc.start", name: String(n) }); },
      stop: function (n) { return ask({ op: "svc.stop", name: String(n) }); }
    },
    on: function (name, fn) { (subs[name] = subs[name] || []).push(fn); }
  };
  addEventListener("message", function (e) {
    if (e.source !== parent || !e.data) return;
    var m = e.data;
    if (m.type === "desk.result" && waits[m.id]) {
      var w = waits[m.id];
      delete waits[m.id];
      if (m.ok) w.ok(m.value); else w.no(new Error(m.error));
    } else if (m.type === "desk.event") {
      if (m.event === "data") for (var f in m.data) window.amo.data[f] = m.data[f];
      var list = subs[m.event] || [];
      var arg = m.event === "files" || m.event === "amo" ? m.paths || [] : m.data;
      for (var i = 0; i < list.length; i++) { try { list[i](arg); } catch (err) { console.error(err); } }
    } else if (m.type === "desk.theme") {
      for (var k in m.vars) document.documentElement.style.setProperty(k, m.vars[k]);
    }
  });
  // A link goes nowhere outside this computer: the frame would only show a page it may not load.
  document.addEventListener("click", function (e) {
    var a = e.target && e.target.closest ? e.target.closest("a[href]") : null;
    if (!a) return;
    var href = a.getAttribute("href") || "";
    if (href.charAt(0) === "#" || /^https?:\\/\\/(127\\.0\\.0\\.1|localhost)(:|\\/|$)/.test(href)) return;
    e.preventDefault();
  }, true);
  addEventListener("error", function (e) { parent.postMessage({ type: "desk.error", message: String(e.message || "页面里的脚本出错了") }, "*"); });
})`;

/** page.html as the frame shows it: Studio's policy, theme and bridge (with `data`, its amo.data) first in its head. */
export function deskFrameDoc(html: string, theme: Record<string, string>, data: Record<string, unknown> = {}): string {
  // A title with </script> in it stays text.
  const json = JSON.stringify(data).replace(/</g, "\\u003c");
  const vars = Object.entries(theme)
    .map(([k, v]) => `${k}: ${v};`)
    .join(" ");
  const head = `<meta http-equiv="Content-Security-Policy" content="${CSP}"><style>:root { ${vars} } html { background: var(--bg); color: var(--text); }</style><script>${BRIDGE}(${json});</script>`;
  const atHead = /<head(\s[^>]*)?>/i.exec(html);
  if (atHead) return html.slice(0, atHead.index + atHead[0].length) + head + html.slice(atHead.index + atHead[0].length);
  const atHtml = /<html(\s[^>]*)?>/i.exec(html);
  if (atHtml) return html.slice(0, atHtml.index + atHtml[0].length) + `<head>${head}</head>` + html.slice(atHtml.index + atHtml[0].length);
  return `<!doctype html><html><head><meta charset="utf-8">${head}</head><body>${html}</body></html>`;
}

/** The page's events, from a desk.changed of the Host: its files (not _amo/), and AMO when _amo/ was rewritten. */
export function deskEvents(paths: readonly string[]): { page: boolean; files: string[]; amo: boolean } {
  return {
    page: paths.includes("page.html"),
    files: paths.filter((p) => !p.startsWith("_amo/")),
    amo: paths.some((p) => p.startsWith("_amo/")),
  };
}
