import { useState } from "react";
import { demandPriorities, intakeLimits, type Demand } from "../../../shared/intake";
import { intakeTexts } from "./IntakeClient";
import "./Intake.css";

export function IntakeForm({
  text = "",
  priority = "normal",
  mode,
  submit,
  busy,
  onSave,
  onCancel,
}: {
  text?: string;
  priority?: Demand["priority"];
  mode: "add" | "edit" | "merge" | "split";
  submit: string;
  busy: boolean;
  onSave: (texts: string[], priority: Demand["priority"]) => Promise<boolean>;
  onCancel?: () => void;
}) {
  const [value, setValue] = useState(text);
  const [rank, setRank] = useState(priority);
  const [multiple, setMultiple] = useState(mode === "split");
  const texts = intakeTexts(value, multiple);
  const invalid =
    texts.length > intakeLimits.batch || texts.some((s) => s.length > intakeLimits.text);
  async function submitTexts() {
    if (await onSave(texts, rank)) setValue("");
  }
  return (
    <span className="intake-form">
      <textarea
        rows={mode === "add" ? 2 : 4}
        value={value}
        aria-label={mode === "add" ? "新需求" : "需求内容"}
        placeholder={multiple ? "每行一条需求，空行会忽略" : "记录待解决的问题和交付目标"}
        disabled={busy}
        onChange={(e) => setValue(e.target.value)}
      />
      <span className="intake-row">
        {mode !== "split" && (
          <label>
            优先级
            <select
              disabled={busy}
              value={rank}
              onChange={(e) => setRank(e.target.value as Demand["priority"])}
            >
              {Object.entries(demandPriorities).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        )}
        {mode === "add" && (
          <label>
            <input
              type="checkbox"
              checked={multiple}
              disabled={busy}
              onChange={(e) => setMultiple(e.target.checked)}
            />
            按行批量添加
          </label>
        )}
        {multiple && (
          <span>
            {texts.length} 条{mode === "split" && " · 每行一条，至少两条"}
          </span>
        )}
        {invalid && (
          <span role="alert">
            每次最多 {intakeLimits.batch} 条，每条最多 {intakeLimits.text} 字。
          </span>
        )}
        {onCancel && (
          <button type="button" className="work-link" disabled={busy} onClick={onCancel}>
            取消
          </button>
        )}
        <button
          type="button"
          className="home-button home-primary"
          disabled={busy || invalid || texts.length < (mode === "split" ? 2 : 1)}
          onClick={() => void submitTexts()}
        >
          {submit}
        </button>
      </span>
    </span>
  );
}
