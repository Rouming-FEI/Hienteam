import { useState } from "react";
import {
  intakeRef,
  sourceKey,
  type Demand,
  type IntakeOp,
  type IntakeSource,
  type IntakeSnapshot,
} from "../../../shared/intake";
import { formatRelative } from "../format";
import { IntakeForm } from "./IntakeForm";
import { lanes, type WorkProps } from "./work";

export function IntakeDetail({
  demand,
  data,
  busy,
  project,
  onBoard,
  onSource,
  onChange,
  reveal,
}: Pick<WorkProps, "project" | "onBoard"> & {
  demand: Demand;
  data: IntakeSnapshot;
  busy: boolean;
  onSource?: (source: IntakeSource) => void;
  onChange: (op: IntakeOp) => Promise<boolean>;
  reveal: (id: string) => void;
}) {
  const [mode, setMode] = useState<"edit" | "split">();
  const [area, setArea] = useState("");
  const runs = project.team?.runs ?? {};
  const item = intakeRef(demand);
  const active = demand.state === "open" || demand.state === "planned";
  const others = data.items.filter(
    (d) => demand.parents.includes(d.id) || d.parents.includes(demand.id),
  );
  const available = Object.keys(runs).filter(
    (key) => !demand.areas.includes(key) && runs[key].state !== "cancelled",
  );
  return (
    <div className="intake-detail">
      <p>{demand.text}</p>
      <div className="intake-row">
        <span>{formatRelative(demand.updatedAt)}</span>
        {demand.sources.map((s) => (
          <button
            key={sourceKey(s)}
            type="button"
            className="work-link"
            disabled={!onSource}
            onClick={() => onSource?.(s)}
          >
            {s.kind === "message" ? `原消息 ${s.messageId}` : `问题 ${s.moduleId} / ${s.issueId}`}
          </button>
        ))}
        {others.map((d) => (
          <button key={d.id} className="work-link" onClick={() => reveal(d.id)}>
            {demand.parents.includes(d.id) ? "来自" : "拆分或合并为"}：{d.text.slice(0, 35)}
          </button>
        ))}
      </div>
      {demand.areas.map((key) => (
        <div key={key} className="intake-evidence">
          <strong>{runs[key]?.title ?? key}</strong>
          {project.objectives.map((o) =>
            "error" in o || o.area !== key
              ? null
              : o.tasks.map((t) => {
                  const id = `${o.id}/${t.id}`;
                  const receipt = data.accepted.find((a) => a.key === id && a.title === t.text);
                  return (
                    <div className="intake-row" key={id}>
                      <button className="work-link" onClick={() => onBoard(project.id, o.id, t.id)}>
                        {t.state === "dropped" ? "已放弃" : lanes[t.state]} · {t.text}
                      </button>
                      {receipt && t.state === "done" && (
                        <code title={receipt.head}>
                          验收版本 {receipt.head.slice(0, 12)}
                          {receipt.dirty > 0 && "（含未提交更改）"}
                        </code>
                      )}
                    </div>
                  );
                }),
          )}
        </div>
      ))}
      {mode ? (
        <IntakeForm
          mode={mode}
          busy={busy}
          text={demand.text}
          priority={demand.priority}
          onCancel={() => setMode(undefined)}
          onSave={(texts, priority) =>
            mode === "edit"
              ? onChange({ op: "edit", item, text: texts[0], priority })
              : onChange({ op: "split", item, texts })
          }
          submit={mode === "edit" ? "保存修改" : "确认拆分并关闭原需求"}
        />
      ) : (
        <fieldset className="intake-row" disabled={busy}>
          {active && (
            <>
              <button className="home-button" onClick={() => setMode("edit")}>
                编辑
              </button>
              <button className="home-button" onClick={() => setMode("split")}>
                拆分
              </button>
              <button
                className="home-button"
                onClick={() => void onChange({ op: "state", item, state: "parked" })}
              >
                搁置
              </button>
              <button
                className="home-button"
                onClick={() => void onChange({ op: "state", item, state: "accepted" })}
              >
                验收需求
              </button>
            </>
          )}
          {(active || demand.state === "accepted") && (
            <button
              className="home-button"
              onClick={() => void onChange({ op: "state", item, state: "closed" })}
            >
              关闭需求
            </button>
          )}
          {!active && (
            <button
              className="home-button"
              onClick={() => void onChange({ op: "state", item, state: "open" })}
            >
              重新打开
            </button>
          )}
          {active && !!available.length && (
            <>
              <select
                aria-label="关联执行计划"
                value={area}
                onChange={(e) => setArea(e.target.value)}
              >
                <option value="">选择已有计划</option>
                {available.map((key) => (
                  <option key={key} value={key}>
                    {runs[key].title ?? key}
                  </option>
                ))}
              </select>
              <button
                className="work-link"
                disabled={!available.includes(area)}
                onClick={() => void onChange({ op: "link", item, area })}
              >
                关联计划
              </button>
            </>
          )}
        </fieldset>
      )}
    </div>
  );
}
