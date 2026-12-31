import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useDialogKeys, useOverlayDismiss } from "../workspace/dialogs";
import { request } from "./usePlanDraft";

interface Prompt {
  id: string;
  version: string;
  title: string;
  body: string;
}
interface Props {
  projectId: string;
  target: string;
  append: (value: string) => void;
  ready: boolean;
}
export function ProjectPrompts(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <div className="project-prompts">
      <button type="button" disabled={!props.ready} onClick={() => setOpen(true)}>
        常用指令
      </button>
      {open && <Library {...props} close={() => setOpen(false)} />}
    </div>
  );
}
function Library({ projectId, target, append, close, ready }: Props & { close: () => void }) {
  const [items, setItems] = useState<Prompt[]>();
  const [editing, setEditing] = useState<Prompt>();
  const [error, fail] = useState("");
  const [pending, lock] = useState(false);
  const [revision, reload] = useState(0);
  const focus = useRef<HTMLButtonElement>(null);
  const dismiss = () => {
    if (!pending) close();
  };
  useDialogKeys(focus, dismiss);
  const overlay = useOverlayDismiss(dismiss, pending);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    request<{ prompts: Prompt[] }>("operator", { projectId, request: { op: "read" } }, signal)
      .then(({ prompts }) => {
        if (!signal.aborted) {
          setItems(prompts);
          fail("");
        }
      })
      .catch(() => {
        if (!signal.aborted) fail("无法加载常用指令。");
      });
    return () => controller.abort();
  }, [projectId, revision]);
  async function change(op: "save" | "delete") {
    if (!editing || pending || !ready) return;
    lock(true);
    try {
      const { id, version, title, body } = editing;
      const { prompts } = await request<{ prompts: Prompt[] }>("operator", {
        projectId,
        request: { op, ...(id && { id, version }), ...(op === "save" && { title, body }) },
      });
      setItems(prompts);
      setEditing(undefined);
      fail("");
    } catch (e) {
      fail(e instanceof Error ? e.message : "未能保存指令。");
    } finally {
      lock(false);
    }
  }
  return createPortal(
    <div className="dialog-overlay" {...overlay}>
      <div
        className="dialog operator-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="项目常用指令"
      >
        <h2 className="dialog-title">项目常用指令</h2>
        <p>仅追加到「{target}」的草稿，不会发送。请勿在项目指令中保存密钥。</p>
        {error && (
          <p role="alert">
            {error}{" "}
            <button
              className="btn-secondary"
              disabled={pending}
              onClick={() => {
                setEditing(undefined);
                reload((n) => n + 1);
              }}
            >
              重新加载
            </button>
          </p>
        )}
        {editing ? (
          <>
            <input
              disabled={pending}
              aria-label="指令名称"
              maxLength={60}
              value={editing.title}
              placeholder="指令名称"
              onChange={(e) => setEditing({ ...editing, title: e.target.value })}
            />
            <textarea
              disabled={pending}
              aria-label="指令内容"
              maxLength={8000}
              rows={6}
              value={editing.body}
              placeholder="指令内容"
              onChange={(e) => setEditing({ ...editing, body: e.target.value })}
            />
            <div className="dialog-actions">
              <button
                className="btn-secondary"
                disabled={pending}
                onClick={() => setEditing(undefined)}
              >
                取消编辑
              </button>
              {editing.id && (
                <button
                  className="btn-secondary"
                  disabled={pending || !ready}
                  onClick={() => {
                    if (window.confirm("删除这条项目指令？")) void change("delete");
                  }}
                >
                  删除指令
                </button>
              )}
              <button
                className="btn-primary"
                disabled={pending || !ready || !editing.body.trim() || !editing.title.trim()}
                onClick={() => void change("save")}
              >
                保存指令
              </button>
            </div>
          </>
        ) : (
          <>
            {items?.map((item) => (
              <div key={item.id} className="prompt-row">
                <button
                  className="btn-secondary"
                  disabled={!ready}
                  onClick={() => {
                    append(item.body);
                    close();
                  }}
                >
                  {item.title}
                </button>
                <button className="btn-secondary" onClick={() => setEditing(item)}>
                  编辑
                </button>
                <small>{item.body}</small>
              </div>
            ))}
            <button
              className="btn-secondary"
              disabled={!items || !ready}
              onClick={() => setEditing({ id: "", version: "", title: "", body: "" })}
            >
              新建指令
            </button>
          </>
        )}
        <button className="btn-secondary" ref={focus} onClick={dismiss} disabled={pending}>
          关闭
        </button>
      </div>
    </div>,
    document.body,
  );
}
