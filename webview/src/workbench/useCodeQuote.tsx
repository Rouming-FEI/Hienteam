import { useRef, useState } from "react";
import type { Workspace } from "../state/useServer";
import { useDialogKeys, useOverlayDismiss } from "../workspace/dialogs";
import type { CodeQuote } from "./model";

function location(q: CodeQuote, path: string) {
  return `${path}:${q.to > q.from ? `${q.from}-${q.to}` : q.from}`;
}

function normalized(path: string) {
  return path.replaceAll("\\", "/").replace(/\/+$/, "");
}

function formatQuote(q: CodeQuote, target: Workspace, absolute: boolean) {
  const prefix = `${normalized(target.cwd)}/`;
  const path = normalized(q.path);
  const relative = !absolute && path.startsWith(prefix) ? path.slice(prefix.length) : q.path;
  let size = 3;
  for (const match of q.text.matchAll(/`{3,}/g)) size = Math.max(size, match[0].length + 1);
  const fence = "`".repeat(size);
  return `\`${location(q, relative)}\`\n${fence}${q.lang ?? ""}\n${q.text}\n${fence}\n`;
}

export function useCodeQuote({
  activeWs,
  workspaces,
  getText,
  insertText,
  enterSession,
  revealComposer,
}: {
  activeWs?: Workspace;
  workspaces: Workspace[];
  getText: (id: string) => string;
  insertText: (id: string, text: string) => void;
  enterSession: (id: string) => void;
  revealComposer: () => void;
}) {
  const [pending, setPending] = useState<{ id: string; quote: CodeQuote } | null>(null);
  if (pending && pending.id !== activeWs?.id) setPending(null);

  function append(q: CodeQuote, target: Workspace) {
    const draft = getText(target.id);
    const stay = target.id === activeWs?.id;
    const quote = formatQuote(q, target, stay && !!q.crossWorktree);
    insertText(target.id, draft ? `${draft}\n\n${quote}` : quote);
    setPending(null);
    if (stay) revealComposer();
    else enterSession(target.id);
  }

  function askAbout(quote: CodeQuote) {
    if (!activeWs) return;
    if (quote.crossWorktree) setPending({ id: activeWs.id, quote });
    else append(quote, activeWs);
  }

  const quoteDialog = pending && activeWs && (
    <QuoteDialog
      current={activeWs}
      quote={pending.quote}
      workspaces={workspaces}
      onClose={() => setPending(null)}
      onChoose={(target) => append(pending.quote, target)}
    />
  );
  return { askAbout, quoteDialog };
}

function QuoteDialog({
  current,
  quote,
  workspaces,
  onClose,
  onChoose,
}: {
  current: Workspace;
  quote: CodeQuote;
  workspaces: Workspace[];
  onClose: () => void;
  onChoose: (target: Workspace) => void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  useDialogKeys(cancel, onClose);
  const root = quote.sourceRoot;
  const matches = root
    ? workspaces.filter(
        (ws) =>
          ws.id !== current.id &&
          ws.hostId === current.hostId &&
          root.workspaceIds.includes(ws.id) &&
          normalized(ws.cwd) === normalized(root.path),
      )
    : [];
  const available = matches.filter((ws) => ws.archivedAt == null);
  const owner = available.length === 1 ? available[0] : null;
  const source = owner
    ? owner.name
    : available.length > 1
      ? `多个会话共用此工作树：${available.map((ws) => ws.name).join("、")}`
      : matches.length
        ? "来源会话已归档"
        : "找不到来源会话";
  return (
    <div className="dialog-overlay wb-dialog" {...useOverlayDismiss(onClose)}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label="选择引用会话">
        <div className="dialog-title">选择引用会话</div>
        <code>{location(quote, quote.path)}</code>
        <p className="dialog-body">
          来源：{source} · {quote.rootLabel ?? root?.path}
        </p>
        <p className="dialog-body">
          当前：{current.name} · {current.cwd}
        </p>
        <p className="dialog-body">仅将选段追加到所选会话的草稿，不会发送。</p>
        <div className="dialog-actions">
          <button ref={cancel} className="btn-secondary" onClick={onClose}>
            取消
          </button>
          <button className="btn-secondary" onClick={() => onChoose(current)}>
            留在当前会话
          </button>
          {owner && (
            <button className="btn-primary" onClick={() => onChoose(owner)}>
              切换到来源会话
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
