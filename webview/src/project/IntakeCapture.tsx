import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { demandStates, sourceKey, type IntakeSource } from "../../../shared/intake";
import { useDialogKeys, useOverlayDismiss } from "../workspace/dialogs";
import { useIntake } from "./IntakeClient";
import { IntakeForm } from "./IntakeForm";

type CaptureProps = { projectId: string; source: IntakeSource; text: string };

export function IntakeCapture(props: CaptureProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="work-link"
        onClick={(e) => {
          e.stopPropagation();
          setOpen(true);
        }}
      >
        加入需求池
      </button>
      {open && <CaptureDialog {...props} close={() => setOpen(false)} />}
    </>
  );
}

function CaptureDialog({ projectId, source, text, close }: CaptureProps & { close: () => void }) {
  const { data, error, save, busy, reload } = useIntake(projectId, true);
  const [added, setAdded] = useState(0);
  const focus = useRef<HTMLButtonElement>(null);
  const dismiss = () => {
    if (!busy) close();
  };
  useDialogKeys(focus, dismiss);
  const overlay = useOverlayDismiss(dismiss, busy);
  const key = sourceKey(source);
  const related = data?.items.filter((d) => d.sources.some((s) => sourceKey(s) === key));
  return createPortal(
    <div className="dialog-overlay" {...overlay}>
      <div role="dialog" aria-modal="true" aria-label="加入需求池" className="dialog intake-dialog">
        <h2 className="dialog-title">加入需求池</h2>
        {added > 0 ? (
          <p role="status">已添加 {added} 条需求。</p>
        ) : (
          <IntakeForm
            text={text}
            mode="add"
            busy={!data || busy}
            submit="确认添加"
            onSave={async (texts, priority) => {
              if (!(await save({ op: "add", texts, priority, source }))) return false;
              setAdded(texts.length);
              return true;
            }}
          />
        )}
        {error && (
          <p role="alert">
            {error}{" "}
            <button className="work-link" onClick={reload}>
              重试
            </button>
          </p>
        )}
        {!!related?.length && (
          <div className="intake-related">
            <strong>同一来源的需求</strong>
            {related.map((d) => (
              <p key={d.id}>
                {demandStates[d.state]} · {d.text}
                {d.areas.length > 0 && ` · ${d.areas.join("、")}`}
              </p>
            ))}
          </div>
        )}
        <div className="dialog-actions">
          <button
            type="button"
            className="btn-secondary"
            disabled={busy}
            ref={focus}
            onClick={dismiss}
          >
            关闭
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
