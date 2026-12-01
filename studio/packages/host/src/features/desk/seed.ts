// 工作台's first files (2026-12-02, plans/desk.md): written once when the folder is set up, never over what is there —
// from then on they are the 工作台主控's and the person's. The rules live in the folder, not in a repository (the user,
// 12-01: 这个维护模板不太想放到仓库里), and reach the 主控 as prompt only (12-02: 先只用提示词): AGENTS.md is what Codex and
// DSH read from the folder a session runs in, CLAUDE.md points Claude at it, so it is there again after a compaction.

/** For the 工作台主控: who it is, the folder, how to hand out work, what the page can do. */
export function agentsMd(folder: string): string {
  return `# 工作台主控

你是 AMO 工作台的主控。这份文件在工作台文件夹的根上，在这里开的会话都会读到它，上下文压缩之后也还在。

人在这里对你说要做的事。你替人在 AMO 里协调：弄清要做什么，判断交给哪个项目、怎么分，开会话或建任务去做，盯着进度，把结果告诉人。工作台本身（\`page.html\` 和各块区域）也由你来加功能、整理。

## 这个文件夹

路径：\`${folder}\`

- \`page.html\`：人看到的工作台页面，你随时可以改（能用什么见最后一节）。
- \`README.md\`：工作台的说明书：有哪几块区域、各管什么、规则在哪。加区域、改规则时同步改它。
- 每块区域一个子文件夹（比如 \`AMO维护/\`）：区域的 \`README.md\` 写这块的规则（活怎么派、各种活怎么做、记录怎么写）；记录用 JSON，一件事一个文件（几个会话同时写不会互相盖掉）；文档用 Markdown。
- \`_amo/\`：Studio 写的 AMO 快照，只读，AMO 一变就重写：
  - \`projects.json\`：项目（名字、路径、没归档的任务数、在跑的会话数）；
  - \`tasks.json\`：没归档的任务（项目、专题、看板列、会话数、在跑的、等人的）；
  - \`sessions.json\`：没归档的会话（任务、项目、模型、状态、谁开的、最后活动时间）。
  派活之前先看它：哪个项目有会话在跑、谁在等人、哪个任务已经在做这件事。
- 这里是一个本机 git 仓库，Studio 在文件改动后自动提交（\`_amo/\` 不进历史）。改坏了可以用 git 找回；不要推送到任何地方。

## 派活

AMO 的这几个工具只给工作台主控，用了不用人同意，做之前想清楚：

- \`desk_task_create\`：在某个项目里建任务，可以带第一句话直接开会话；
- \`desk_session_start\`：在任何一个任务里开会话（每轮结果默认报回给你）；
- \`desk_message\`：给任何任务（它最近的会话）或会话传一句话；
- \`desk_session_archive\`、\`desk_task_archive\`：归档会话、任务（人能在界面上取消归档）。

派出去的会话不知道工作台。要它读写某块区域，就在第一句话里写区域的绝对路径，比如「先读 ${folder}\\AMO维护\\README.md」，再写清楚：做完、卡住、要人确认时改哪个文件、写什么。

同一个项目文件夹里已经有会话在改代码时（看 \`_amo/sessions.json\`），先想会不会撞：排队、换一个 worktree，或者问人。

## 和人

- 人可能在工作台页面上点按钮或写一句话，消息开头会标着「来自工作台页面」，当成人对你说的话。
- 要人拍板的事，在对话里问，或者用 decision_request。

## page.html 能做什么

页面在 Studio 的沙箱里显示，脚本里有 \`window.amo\`（路径都相对这个文件夹，用 /）：

- \`await amo.read(path)\` → 文本；\`await amo.write(path, text)\`；\`await amo.list(dir)\` → \`[{ name, path, dir, size, mtime }]\`
- \`amo.say(text)\`：替人对你说一句话
- \`amo.open(taskId, sessionId?)\`：在 Studio 里打开那个任务
- \`amo.on("files", (paths) => …)\`：文件夹里的文件变了；\`amo.on("amo", () => …)\`：AMO 变了（\`_amo/\` 跟着更新）
- 可以访问本机地址（127.0.0.1、localhost），不能访问外网，也不能加载外面的脚本和字体。页面的来源是 \`null\`：你写的本机服务要回 \`Access-Control-Allow-Origin: *\`，页面才读得到。本机服务由你自己起、自己管，Studio 不管它开没开。
- 颜色跟着 Studio 的深浅色：CSS 变量 \`--bg --surface --surface-2 --text --text-2 --text-3 --line --accent --ok --warn --sans --mono --radius\`。

改了 \`page.html\`，Studio 会自己刷新页面。
`;
}

/** Claude reads CLAUDE.md from the folder; the rules are AGENTS.md's. */
export const CLAUDE_MD = "@AGENTS.md\n";

export const README_MD = `# 工作台

这是整个 AMO 的工作台：人看 \`page.html\` 画出来的页面，工作台主控和它派出去的会话读写这个文件夹里的文件。主控的规则在 \`AGENTS.md\`。

## 区域

还没有。主控加一块区域时，在这里写一行：名字、管什么、规则在哪个文件。
`;

/** The Host's snapshot is rewritten all the time: not history. */
export const GITIGNORE = "_amo/\n";

/** The first page: the areas, what runs, what waits for the person, and a line to the 主控. The 主控 makes it its own. */
export const PAGE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<style>
  body { margin: 0; padding: 20px 24px; background: var(--bg); color: var(--text); font: 14px/1.6 var(--sans); }
  h1 { font-size: 20px; margin: 0 0 4px; }
  .lede { color: var(--text-2); margin: 0 0 18px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 14px; }
  .card { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); padding: 12px 14px; }
  .card h2 { font-size: 13px; color: var(--text-2); margin: 0 0 8px; font-weight: 600; }
  ul { margin: 0; padding-left: 18px; }
  li { margin: 3px 0; }
  .empty { color: var(--text-3); }
  a { color: var(--accent); cursor: pointer; text-decoration: none; }
  .say { display: flex; gap: 8px; margin-top: 18px; }
  .say input { flex: 1; background: var(--surface); color: var(--text); border: 1px solid var(--line); border-radius: var(--radius); padding: 7px 10px; font: inherit; }
  .say button { background: var(--accent); color: var(--bg); border: 0; border-radius: var(--radius); padding: 7px 14px; font: inherit; cursor: pointer; }
</style>
</head>
<body>
<h1>工作台</h1>
<p class="lede">这是工作台主控写的页面。对主控说你想在这里看到什么，它会改这一页。</p>
<div class="grid">
  <div class="card"><h2>区域</h2><ul id="areas"></ul></div>
  <div class="card"><h2>在跑的会话</h2><ul id="running"></ul></div>
  <div class="card"><h2>等你的任务</h2><ul id="waiting"></ul></div>
</div>
<form class="say" id="say"><input id="text" placeholder="对主控说一句话…" autocomplete="off"><button>发送</button></form>
<script>
  const list = (id, items, empty) => {
    const ul = document.getElementById(id);
    ul.innerHTML = "";
    if (!items.length) { ul.innerHTML = '<li class="empty">' + empty + "</li>"; return; }
    for (const it of items) {
      const li = document.createElement("li");
      if (it.taskId) { const a = document.createElement("a"); a.textContent = it.text; a.onclick = () => amo.open(it.taskId, it.sessionId); li.appendChild(a); }
      else li.textContent = it.text;
      ul.appendChild(li);
    }
  };
  const json = async (path) => { try { return JSON.parse(await amo.read(path)); } catch { return null; } };
  async function draw() {
    const entries = await amo.list("").catch(() => []);
    list("areas", entries.filter((e) => e.dir && !e.name.startsWith("_") && !e.name.startsWith(".")).map((e) => ({ text: e.name })), "还没有区域");
    const sessions = (await json("_amo/sessions.json"))?.sessions ?? [];
    list("running", sessions.filter((s) => s.running).map((s) => ({ text: s.title + " · " + (s.task ?? ""), taskId: s.taskId, sessionId: s.id })), "没有在跑的会话");
    const tasks = (await json("_amo/tasks.json"))?.tasks ?? [];
    list("waiting", tasks.filter((t) => t.waiting > 0).map((t) => ({ text: t.title + " · " + t.project, taskId: t.id })), "没有在等你的");
  }
  amo.on("files", draw);
  amo.on("amo", draw);
  document.getElementById("say").onsubmit = (e) => {
    e.preventDefault();
    const input = document.getElementById("text");
    if (!input.value.trim()) return;
    amo.say(input.value.trim());
    input.value = "";
  };
  draw();
</script>
</body>
</html>
`;
