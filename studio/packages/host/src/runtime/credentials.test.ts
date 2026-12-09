import { describe, expect, it } from "vitest";
import { CREDENTIAL_MAX_BYTES, CredentialError, StaticCredentialReader, WindowsCredentialReader, tooLongForCredential, writeFailed } from "./credentials.js";

describe("credentials", () => {
  it("keeps test secrets in memory", () => {
    const store = new StaticCredentialReader({});
    store.write("x", "  secret \n");
    expect(store.read("x")).toBe("secret");
    store.remove("x");
    expect(store.read("x")).toBeNull();
  });

  // R5-11 (2026-12-09): the Credential Manager takes at most 2560 bytes; longer was refused with the whole PowerShell
  // command line for an answer.
  it("says, before saving, that a secret is too long and how long it is, in bytes", () => {
    expect(tooLongForCredential("x".repeat(CREDENTIAL_MAX_BYTES))).toBeNull();
    expect(tooLongForCredential(` ${"x".repeat(CREDENTIAL_MAX_BYTES)}\n`)).toBeNull();
    expect(tooLongForCredential("x".repeat(CREDENTIAL_MAX_BYTES + 1), "令牌")).toBe("令牌太长了，存不进 Windows 凭据管理器：一条最多 2560 字节，你粘进来的有 2561 字节。常见原因是粘进了整段配置或多行，这里只要令牌本身。");
    // 900 Chinese characters are 2700 bytes.
    expect(tooLongForCredential("中".repeat(900))).toContain("你粘进来的有 2700 字节");
    const store = new StaticCredentialReader({});
    expect(() => store.write("x", "x".repeat(3000))).toThrow(CredentialError);
    expect(store.read("x")).toBeNull();
  });

  it("turns PowerShell's failure into a sentence, its own words kept as the detail and never the secret", () => {
    const secret = "sk-secret-value-123";
    const failed = (stderr: string) => writeFailed(Object.assign(new Error(`Command failed: powershell -NoLogo -NoProfile -NonInteractive -Command -\n${stderr}`), { stderr }), secret);
    // What a friend got on the test channel: a code, no guess at its cause; PowerShell's words in the detail only.
    const friend = failed('使用"2"个参数调用"Write"时发生异常:"CredWrite failed: 8"\r\n');
    expect(friend).toMatchObject({ kind: "refused", message: "Windows 凭据管理器没存进去（错误码 8）。可以再试一次；还不行，把「详情」里的原文发给我们。", detail: '使用"2"个参数调用"Write"时发生异常:"CredWrite failed: 8"' });
    expect(friend.message).not.toContain("powershell");
    expect(failed("使用“2”个参数调用“Write”时发生异常:“CredWrite failed: 1783”").message).toContain("错误码 1783");
    const policy = failed(`Cannot add type. Definition of new types is not supported in this language mode. ${secret}`);
    expect(policy.kind).toBe("failed");
    expect(policy.message).toContain("PowerShell 出错");
    expect(policy.detail).not.toContain(secret);
    expect(policy.detail).toContain("（Key 已隐去）");
  });

  // Uses its own entry (AmoStudioTest/...), never AgentMonitorOverlay/model-provider/*.
  it.runIf(process.platform === "win32")("saves, reads back and removes an entry in the Credential Manager", () => {
    const id = `probe-${process.pid}`;
    const writer = new WindowsCredentialReader("AmoStudioTest/");
    try {
      writer.write(id, "sk-test 中文 \"quoted\" $(not-run)\n");
      // A fresh reader has no cache: this really reads the entry back.
      expect(new WindowsCredentialReader("AmoStudioTest/").read(id)).toBe('sk-test 中文 "quoted" $(not-run)');
    } finally {
      writer.remove(id);
    }
    expect(new WindowsCredentialReader("AmoStudioTest/").read(id)).toBeNull();
    // Removing what is not there is fine.
    writer.remove(id);
  }, 60_000);

  // The limit as this Windows has it: 2560 bytes go in (and come back whole); one more is stopped before PowerShell.
  it.runIf(process.platform === "win32")("saves a secret of the most bytes an entry holds; refuses one more in words", () => {
    const id = `probe-max-${process.pid}`;
    const writer = new WindowsCredentialReader("AmoStudioTest/");
    const most = "k".repeat(CREDENTIAL_MAX_BYTES - 3) + "中";
    try {
      writer.write(id, most);
      expect(new WindowsCredentialReader("AmoStudioTest/").read(id)).toBe(most);
      let err: unknown;
      try {
        writer.write(id, `${most}k`);
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(CredentialError);
      expect((err as CredentialError).message).toContain(`你粘进来的有 ${CREDENTIAL_MAX_BYTES + 1} 字节`);
      expect(new WindowsCredentialReader("AmoStudioTest/").read(id)).toBe(most);
    } finally {
      writer.remove(id);
    }
  }, 60_000);

  // R5-13: what the store holds, not the cache: a plain copy is dropped only once this gives back what went in.
  it.runIf(process.platform === "win32")("reads back what the Credential Manager holds, past the cache", () => {
    const id = `probe-stored-${process.pid}`;
    const writer = new WindowsCredentialReader("AmoStudioTest/");
    try {
      writer.write(id, '{"env":{"KEY":"sk-中文"}}');
      new WindowsCredentialReader("AmoStudioTest/").remove(id);
      // The writer still remembers it; the store no longer has it.
      expect(writer.read(id)).toBe('{"env":{"KEY":"sk-中文"}}');
      expect(writer.readStored(id)).toBeNull();
      writer.write(id, "again");
      expect(writer.readStored(id)).toBe("again");
    } finally {
      writer.remove(id);
    }
  }, 60_000);

  it.runIf(process.platform === "win32")("preloads every entry at once; afterwards a missing one is null without PowerShell", async () => {
    const id = `probe-pre-${process.pid}`;
    const writer = new WindowsCredentialReader("AmoStudioTest/");
    try {
      writer.write(id, "sk-pre 中文\n");
      const reader = new WindowsCredentialReader("AmoStudioTest/");
      await reader.preload();
      const started = Date.now();
      expect(reader.read(id)).toBe("sk-pre 中文");
      expect(reader.read(`missing-${process.pid}`)).toBeNull();
      expect(Date.now() - started).toBeLessThan(100);
    } finally {
      writer.remove(id);
    }
  }, 60_000);
});
