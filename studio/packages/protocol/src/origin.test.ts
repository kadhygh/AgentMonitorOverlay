import { describe, expect, it } from "vitest";
import { composeRoleUpdate } from "./api.js";
import { messageOrigin, originBody, originLabel, originWord, whoSaid } from "./origin.js";

describe("who a message in a session is from", () => {
  it("leaves the person's own message alone", () => {
    expect(messageOrigin({ text: "把喷发位置改成取目标" })).toBeNull();
    expect(messageOrigin({ text: "【引用的批注】\n【批注1】针对你回复中的这段：\n> a\n我的批注：b" })).toBeNull();
  });

  it("reads the line written for the model on rows from before origin was kept", () => {
    const report = messageOrigin({ text: "【你开的会话「测首帧」（s-12ab）这一轮做完了】\n首次 18ms，之后 2ms。" });
    expect(report).toEqual({ origin: { kind: "report", from: "测首帧", sessionId: "s-12ab", state: "done" }, body: "首次 18ms，之后 2ms。" });
    expect(messageOrigin({ text: "【你开的会话「测首帧」（s-12ab）这一轮做完了，它已经用留言把结果发给你】" })?.origin.state).toBe("done");
    expect(messageOrigin({ text: "【你开的会话「测首帧」（s-12ab）被人停下了，还没有结论】它接着做完后，结果会再转给你。" })?.origin.state).toBe("stopped");
    expect(messageOrigin({ text: "【你开的会话「测首帧」（s-12ab）出错停下了】\nboom" })).toEqual({ origin: { kind: "report", from: "测首帧", sessionId: "s-12ab", state: "failed" }, body: "boom" });
    expect(messageOrigin({ text: "【开启你的会话「主会话」（s-1）发来】\n接着做第二阶段" })).toEqual({ origin: { kind: "send", from: "主会话", sessionId: "s-1" }, body: "接着做第二阶段" });
    expect(messageOrigin({ text: "【中转回复】\n\n张三：可以预热" })).toEqual({ origin: { kind: "team", from: "中转" }, body: "\n张三：可以预热" });
    expect(messageOrigin({ text: "【主控「合并」传话】\n先合 A" })).toEqual({ origin: { kind: "relay", from: "合并" }, body: "先合 A" });
    expect(messageOrigin({ text: "【由本任务的会话「主会话」开启】\n你接手界面设计" })).toEqual({ origin: { kind: "start", from: "主会话" }, body: "你接手界面设计" });
    expect(messageOrigin({ text: "【本任务的会话「主会话」应人的要求开启：人会在这里和你一起推进】\n看一下" })?.origin.kind).toBe("start");
    expect(messageOrigin({ text: "[AMO 留言] 来自任务「T」的会话「S」：\n\n做完了" })).toEqual({ origin: { kind: "mail", from: "任务「T」的会话「S」" }, body: "做完了" });
  });

  it("prefers the origin kept on the row, and still takes the line off the text", () => {
    const kept = { kind: "team" as const, from: "张三、李四", threadIds: ["t1", "t2"] };
    expect(messageOrigin({ text: "【中转回复】\n\n张三：可以", origin: kept })).toEqual({ origin: kept, body: "\n张三：可以" });
    // 值守 writes no line of its own.
    expect(messageOrigin({ text: "看看问题页", origin: { kind: "duty", from: "问题页值守" } })).toEqual({ origin: { kind: "duty", from: "问题页值守" }, body: "看看问题页" });
  });

  it("words the head of the row", () => {
    expect(originLabel({ kind: "report", from: "测首帧", state: "done" })).toBe("子会话「测首帧」回报");
    expect(originLabel({ kind: "report", from: "测首帧", state: "failed" })).toBe("子会话「测首帧」出错停下了");
    expect(originLabel({ kind: "team", from: "中转" })).toBe("中转回复");
    expect(originLabel({ kind: "team", from: "张三" })).toBe("张三 回复（中转）");
  });
});

describe("whoSaid (R4-27): whether a message is the person's own word", () => {
  it("goes by what its sender said; an origin, or a kind it does not know, is not the person", () => {
    expect(whoSaid({ text: "合吧", by: { kind: "person" } })).toBe("person");
    for (const kind of ["session", "page", "studio", "later"]) expect(whoSaid({ text: "合吧", by: { kind: kind as "page" } })).toBe("other");
    expect(whoSaid({ text: "合吧", by: { kind: "person" }, origin: { kind: "mail", from: "我" } })).toBe("other");
    // Typed by the person, whatever it begins with.
    expect(whoSaid({ text: "【来自工作台页面】这句是什么意思", by: { kind: "person" } })).toBe("person");
  });

  it("reads how a row from before begins; the rest nobody can tell", () => {
    const put = [
      "【小队「AMO 维护」的领队「领队」传话：要回复它，用 mailbox_send 给会话 s-1】\n可以合",
      "【工作台主控「工作台【新】」传话：要回复它，用 mailbox_send 给会话 s-1】\n可以合",
      "【传话 #3 · 事项 2「合并」】来自任务「主控」\n可以合",
      "【主控「合并」传话】\n先合 A",
      "【调度把你设为小队「AMO 维护」的领队】先读角色卡",
      "【来自工作台页面】可以合",
      "【工作台搬家】工作台文件夹从 D:\\a 搬到了 D:\\b。",
      "【由本任务的会话「主控【一】」开启】\n可以合",
      "【由小队「AMO 维护」的领队「领队」开启】\n可以合",
      "【本任务的会话「主控」应人的要求开启：人会在这里和你一起推进】\n可以合",
      "【就这条展开聊】专题「合并」画布上的审阅条目 #1",
      "额度已恢复（AMO Studio 自动发送）。请检查中断时的现场",
      "<<autonomous-loop-dynamic>>",
      "【中转回复】\n\n张三：可以",
    ];
    for (const text of put) {
      expect(whoSaid({ text }), text).toBe("other");
      expect(whoSaid({ text: composeRoleUpdate(text, ["换了专题"]) }), text).toBe("other");
    }
    for (const text of ["合吧", "【引用的批注】\n我的批注：b", composeRoleUpdate("", ["换了专题"])]) expect(whoSaid({ text })).toBe("unsure");
  });
});

describe("a 事项's message as its row shows it (R5-8)", () => {
  it("names the kind and number after the sender's name; rows from before by their kind", () => {
    expect(originWord({ kind: "mail", from: "x", sessionId: "s", via: "mail", seq: 4 })).toBe("留言 #4");
    expect(originWord({ kind: "report", from: "x", sessionId: "s", via: "report", seq: 5, state: "failed" })).toBe("出错停下了 #5");
    expect(originWord({ kind: "report", from: "x", sessionId: "s", state: "done" })).toBe("回报");
    expect(originWord({ kind: "team", from: "中转" })).toBe("中转回复");
  });
  it("leaves out the line Studio wrote over it and the how-to-answer under it, only on rows that say they are one", () => {
    const text = "【留言 #4 · 事项 1「列表」】来自会话「甲」（s-1）：NLNL列表改完了。NL第二行NLNL（要回话：mailbox_send 带 replyTo: 4，会回到会话「甲」那里。）".replaceAll("NL", "\n");
    expect(originBody({ kind: "mail", from: "x", sessionId: "s-1", via: "mail", seq: 4 }, text)).toBe("列表改完了。NL第二行".replaceAll("NL", "\n"));
    expect(originBody({ kind: "mail", from: "x", sessionId: "s-1" }, text)).toBe(text);
    expect(originBody({ kind: "mail", from: "我", via: "answer", seq: 3 }, "【回答 #3】来自我（人）：NLNL筛选".replaceAll("NL", "\n"))).toBe("筛选");
  });
});
