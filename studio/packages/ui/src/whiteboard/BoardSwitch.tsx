// The row above a session's conversation while 测试功能「白板」 is on: 对话 | 白板, and a dot on 白板 when its AI wrote
// something the person has not looked at. It was the 脉络的楼 switch too (对话 | 白板 | 脉络, plus the 「脉络会话」 tick) until
// 脉络 went on 2026-12-10 (R5-23); what is left of it is this.
export function BoardSwitch({ shown, dot, onChat, onBoard }: { shown: boolean; dot: boolean; onChat(): void; onBoard(): void }) {
  return (
    <div className="board-switch" data-testid="board-switch">
      <div className="board-seg" role="tablist">
        <button type="button" role="tab" aria-selected={!shown} onClick={onChat} data-testid="board-view-chat">
          对话
        </button>
        <button type="button" role="tab" aria-selected={shown} title={dot ? "白板：AI 写了你还没看过的内容" : "白板：AI 写的任务内容、计划、建议和定下来的事；你看和批注"} onClick={onBoard} data-testid="view-whiteboard">
          白板
          {dot && <i className="wb-dot" data-testid="wb-dot" />}
        </button>
      </div>
    </div>
  );
}
