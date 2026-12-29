import { useCallback, useRef, useState } from "react";
import { normalizePosixPath, type EditorTab } from "../workbench/model";
import type { WorkbenchController } from "../workbench/useWorkbench";
import type { ReaderTarget } from "./documentTypes";

interface Entry {
  sourceWsId: string;
  target: ReaderTarget;
  mode?: EditorTab["mode"];
  scrollTop?: number;
}

const MAX_HISTORY = 50;

export function useDocumentNavigation(
  tab: EditorTab,
  rootPath: string | undefined,
  open: WorkbenchController["openFileRef"],
) {
  const [history, setHistory] = useState<{ entries: Entry[]; index: number }>({
    entries: [],
    index: 0,
  });
  const { document: doc } = tab;
  const current = history.entries[history.index];
  const matches =
    current &&
    current.sourceWsId === doc.sourceWsId &&
    tab.kind !== "diff" &&
    (current.target.path === doc.path || current.target.path === doc.absPath);
  const scroll = useRef<{ id: string; top: number } | null>(null);
  const saveScroll = useCallback(
    (top: number) => {
      scroll.current = { id: tab.id, top };
    },
    [tab.id],
  );
  if (current && !matches) setHistory({ entries: [], index: 0 });

  const go = (step: -1 | 1, next?: Entry) => {
    const { index } = history;
    const entries = history.entries.slice(0, next ? index + 1 : undefined);
    const scrollTop = scroll.current?.id === tab.id ? scroll.current.top : current?.scrollTop;
    entries[index] = {
      sourceWsId: doc.sourceWsId,
      target: {
        path: doc.absPath ?? (rootPath ? normalizePosixPath(rootPath, doc.path) : doc.path),
        line: tab.line,
        endLine: tab.endLine,
        fragment: scrollTop === undefined ? current?.target.fragment : undefined,
      },
      mode: tab.mode,
      scrollTop,
    };
    if (next) entries.push(next);
    const entry = entries[index + step];
    if (!entry) return;
    scroll.current = null;
    if (entries.length > MAX_HISTORY) entries.shift();
    setHistory({ entries, index: Math.min(MAX_HISTORY - 1, index + step) });
    open(entry.sourceWsId, entry.target, { mode: entry.mode });
  };

  return {
    fragment: matches ? current.target.fragment : undefined,
    initialScrollTop: matches ? current.scrollTop : undefined,
    saveScroll,
    navigate: (sourceWsId: string, target: ReaderTarget) => go(1, { sourceWsId, target }),
    back: history.index > 0 ? () => go(-1) : undefined,
    forward: history.index + 1 < history.entries.length ? () => go(1) : undefined,
  };
}
