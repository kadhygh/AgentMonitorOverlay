import { useState } from "react";

/**
 * A name edited in place: shown as text, a click turns it into a field; Enter or leaving the field saves, Escape
 * cancels. Used for a task's title, a session's title and a 小队's name.
 */
export function EditableName({
  value,
  placeholder,
  label,
  disabled = false,
  className = "task-title-btn",
  maxLength,
  onSave,
}: {
  value: string;
  placeholder: string;
  /** What is being named, e.g. "任务名". */
  label: string;
  disabled?: boolean;
  className?: string;
  maxLength?: number;
  onSave(next: string): void;
}) {
  const [editing, setEditing] = useState(false);
  if (editing) {
    return <NameField value={value} label={label} maxLength={maxLength} onSave={onSave} onClose={() => setEditing(false)} />;
  }
  return (
    <button type="button" className={className} disabled={disabled} title={disabled ? undefined : `点击修改${label}`} onClick={() => setEditing(true)}>
      {value || placeholder}
    </button>
  );
}

/** The field itself, for a name whose text is elsewhere (a row of the left column, 改名… in its menu). An empty name is not saved. */
export function NameField({ value, label, className = "", maxLength = 100, onSave, onClose }: { value: string; label: string; className?: string; maxLength?: number; onSave(next: string): void; onClose(): void }) {
  return (
    <input
      className={`rename-input${className ? ` ${className}` : ""}`}
      aria-label={label}
      defaultValue={value}
      autoFocus
      maxLength={maxLength}
      onFocus={(e) => e.currentTarget.select()}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          e.currentTarget.value = value;
          onClose();
        }
      }}
      onBlur={(e) => {
        onClose();
        const next = e.target.value.trim();
        if (next && next !== value) onSave(next);
      }}
    />
  );
}
