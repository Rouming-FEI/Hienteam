import { useEffect, useRef, useState, type ComponentType } from "react";
import { FileReader } from "../documents/FileReader";
import type { ReaderTarget } from "../documents/documentTypes";
import type { DocumentHeading } from "../documents/DocumentOutline";
import { parentDirOf, resolveRelativePath } from "../documents/documentLinks";
import { decodeMediaPath } from "../media/mediaUrl";
import { formatSize, utf8Length } from "../format";
import { languageFor, type FileView } from "../panels/CodeView";
import { FileIcon } from "../panels/FileIcon";
import { DiffView, type ChangedFile, type FileDiff } from "../panels/ChangesView";
import type { PickedLines } from "../panels/selection";
import { resolveBranchDiffMeta } from "./branchDiffCache";
import { fileError } from "./fileError";
import {
  EXTERNAL_ROOT_ID,
  type CodeQuote,
  type DocumentViewerProps,
  type EditorTab,
  type FileRootDescriptor,
} from "./model";

export type { DocumentViewerProps };

export interface DocumentViewerOverrides {
  markdown?: ComponentType<DocumentViewerProps>;
  html?: ComponentType<DocumentViewerProps>;
}

type FileLoad =
  { loading: true } | { error: string; path?: string; view?: FileView } | { view: FileView };
type DiffLoad = { loading: true } | { error: string } | { diff: FileDiff };

function resolveLink(view: FileView, p: string) {
  const resolvedPath = view.path;
  const noteRefPath = view.kind === "text" ? view.ref : undefined;
  const dir = parentDirOf(resolvedPath);
  if (!noteRefPath) return resolveRelativePath(dir, p);
  const notes = resolvedPath.slice(0, resolvedPath.length - noteRefPath.length + "notes".length);
  if (/^notes(\/|$)/.test(p)) return notes + p.slice("notes".length);
  return /^\.\.?\//.test(p) ? resolveRelativePath(dir, p) : p;
}

function resolveMedia(view: FileView, wsId: string, src: string): string | null {
  const clean = decodeMediaPath(src);
  if (!clean) return null;
  if (clean.startsWith("uploads/") || clean.startsWith("/uploads/")) {
    return clean.replace(/^\/+/, "");
  }
  const resolved = resolveLink(view, clean);
  return `api/file/raw?ws=${encodeURIComponent(wsId)}&path=${encodeURIComponent(resolved)}`;
}

function DirectoryView({
  view,
  open,
}: {
  view: Extract<FileView, { kind: "dir" }>;
  open: (target: ReaderTarget) => void;
}) {
  return (
    <div className="dir-view">
      {view.entries.map((entry) => (
        <button
          type="button"
          key={entry.name}
          className={`dir-entry${entry.dir ? " is-dir" : ""}`}
          onClick={() => open({ path: `${view.path.replace(/\/+$/, "")}/${entry.name}` })}
        >
          <FileIcon name={entry.name} dir={entry.dir} />
          <span className="dir-entry-name">
            {entry.name}
            {entry.dir && <span className="dir-slash">/</span>}
          </span>
          {!entry.dir && <span className="dir-entry-size">{formatSize(entry.size)}</span>}
        </button>
      ))}
      {view.entries.length === 0 && <div className="file-note">空文件夹</div>}
      {view.truncated && <div className="file-note">仅列出部分条目。</div>}
    </div>
  );
}

export interface DocumentHostProps {
  wsId: string;
  tab: EditorTab;
  roots: FileRootDescriptor[];
  rootsApiSupported: boolean;
  diffRefreshSeq?: number;
  viewers?: DocumentViewerOverrides;
  onModeChange: (mode: EditorTab["mode"]) => void;
  onOpenRef: (sourceWsId: string, ref: ReaderTarget) => void;
  fragment?: string;
  initialScrollTop?: number;
  onScrollChange?: (top: number) => void;
  outlineOpen?: boolean;
  onCloseOutline?: () => void;
  onHeadingsChange?: (headings: readonly DocumentHeading[]) => void;
  revision?: number;
  onLoadEnd?: (revision: number) => void;
  onFolderChange?: (isFolder: boolean) => void;
  onOpenLineFromDiff: (line: number) => void;
  onAsk: (quote: CodeQuote) => void;
  onResolvedPath?: (absPath: string) => void;
  onResolvedBranchBase?: (base: string | null, file?: ChangedFile | null) => void;
}

export function DocumentHost({
  wsId,
  tab,
  roots,
  rootsApiSupported,
  diffRefreshSeq = 0,
  viewers,
  onModeChange,
  onOpenRef,
  fragment,
  initialScrollTop,
  onScrollChange,
  outlineOpen = false,
  onCloseOutline,
  onHeadingsChange,
  revision = 0,
  onLoadEnd,
  onFolderChange,
  onOpenLineFromDiff,
  onAsk,
  onResolvedPath,
  onResolvedBranchBase,
}: DocumentHostProps) {
  const [fileEntry, setFileEntry] = useState<{ key: string; state: FileLoad }>({
    key: "",
    state: { loading: true },
  });
  const [diffEntry, setDiffEntry] = useState<{ key: string; state: DiffLoad }>({
    key: "",
    state: { loading: true },
  });
  const [picked, setPicked] = useState<PickedLines | null>(null);
  const onResolvedPathRef = useRef(onResolvedPath);
  onResolvedPathRef.current = onResolvedPath;
  const onResolvedBranchBaseRef = useRef(onResolvedBranchBase);
  onResolvedBranchBaseRef.current = onResolvedBranchBase;
  const lastRefresh = useRef(diffRefreshSeq);

  const tabRoot = roots.find((r) => r.id === tab.document.rootId);
  const tabRootId = tabRoot?.id ?? null;
  const tabRootPath = tabRoot?.path ?? null;
  const isScoped =
    !tab.document.external && tab.document.rootId !== EXTERNAL_ROOT_ID && !!tabRootId;

  const fileKey =
    tab.kind === "diff"
      ? ""
      : `${wsId}:${tab.document.sourceWsId}:${tab.document.rootId}:${tab.document.path}:${tab.document.absPath ?? ""}:${tabRootPath ?? ""}`;
  const comparison = tab.comparison ?? "branch";
  const diffKey =
    tab.kind !== "diff"
      ? ""
      : `${wsId}:${tab.document.sourceWsId}:${tab.document.rootId}:${tab.document.path}:${comparison}:${tab.oldPath ?? ""}:${tab.against ?? ""}:${tabRootPath ?? ""}`;

  // Clear picked lines whenever active tab or view mode switches.
  useEffect(() => {
    setPicked(null);
  }, [tab.id, tab.mode]);

  // Load regular file / markdown / html / media document.
  useEffect(() => {
    if (tab.kind === "diff") return;
    let cancelled = false;
    setFileEntry((prev) =>
      prev.key === fileKey ? prev : { key: fileKey, state: { loading: true } },
    );

    const unscopedPath =
      isScoped && tabRootPath
        ? resolveRelativePath(tabRootPath, tab.document.path)
        : (tab.document.absPath ?? tab.document.path);
    const fetchUnscoped = () =>
      fetch(
        `api/file?ws=${encodeURIComponent(tab.document.sourceWsId)}&path=${encodeURIComponent(unscopedPath)}`,
      );
    const fail = (error: string, path?: string) => {
      setFileEntry((prev) => ({
        key: fileKey,
        state: {
          error,
          path,
          view: prev.key === fileKey && "view" in prev.state ? prev.state.view : undefined,
        },
      }));
    };

    const run = async () => {
      try {
        let res: Response;
        if (isScoped && rootsApiSupported) {
          res = await fetch(
            `api/file?ws=${encodeURIComponent(wsId)}&root=${encodeURIComponent(tab.document.rootId)}&path=${encodeURIComponent(tab.document.path)}`,
          );
          if (res.status === 404) res = await fetchUnscoped();
        } else {
          res = await fetchUnscoped();
        }
        const body = (await res.json()) as FileView & { error?: string };
        if (cancelled) return;
        if (res.ok) {
          setFileEntry({ key: fileKey, state: { view: body } });
          onResolvedPathRef.current?.(body.path);
          onFolderChange?.(body.kind === "dir");
        } else {
          fail(body.error ?? res.statusText, body.path);
        }
      } catch (e: unknown) {
        if (!cancelled) {
          fail(e instanceof Error ? e.message : String(e));
        }
      } finally {
        if (!cancelled) onLoadEnd?.(revision);
      }
    };
    void run();

    return () => {
      cancelled = true;
    };
  }, [
    wsId,
    fileKey,
    tab.kind,
    tab.document.rootId,
    tab.document.path,
    tab.document.absPath,
    tab.document.sourceWsId,
    tab.document.external,
    isScoped,
    tabRootPath,
    rootsApiSupported,
    revision,
    onLoadEnd,
    onFolderChange,
  ]);

  // Load diff document. Keep previously rendered diff mounted during background
  // refreshes of the same diff target to prevent flickering, and resolve real
  // branch merge-base metadata instead of silently falling back to HEAD.
  useEffect(() => {
    const refresh = lastRefresh.current !== diffRefreshSeq;
    lastRefresh.current = diffRefreshSeq;
    if (tab.kind !== "diff") return;
    const controller = new AbortController();
    setDiffEntry((prev) =>
      prev.key === diffKey ? prev : { key: diffKey, state: { loading: true } },
    );

    const run = async () => {
      try {
        let effectiveAgainst = tab.against;
        let effectiveOldPath = tab.oldPath;
        if (comparison === "branch") {
          const meta = await resolveBranchDiffMeta({
            wsId: rootsApiSupported && tabRootId ? wsId : tab.document.sourceWsId || wsId,
            rootId: tabRootId,
            rootPath: tabRootPath,
            rootsApiSupported,
            signal: controller.signal,
            refresh,
            against: tab.against,
          });
          if (controller.signal.aborted) return;
          const file = meta?.files.find((f) => f.path === tab.document.path);
          if (meta) {
            effectiveAgainst = meta.against;
            effectiveOldPath = file?.oldPath;
          }
          onResolvedBranchBaseRef.current?.(
            meta ? meta.base : (tab.branchBase ?? null),
            meta ? (file ?? null) : undefined,
          );
        }

        const q = new URLSearchParams({ path: tab.document.path });
        if (effectiveOldPath) q.set("old", effectiveOldPath);

        const fetchLegacy = () => {
          const lq = new URLSearchParams({
            ws: tab.document.sourceWsId || wsId,
            dir: tabRootPath ?? ".",
            path: tab.document.path,
            against: effectiveAgainst || "HEAD",
          });
          if (effectiveOldPath) lq.set("old", effectiveOldPath);
          if (comparison === "untracked") lq.set("untracked", "1");
          return fetch(`api/diff/file?${lq}`, { signal: controller.signal });
        };

        let res: Response;
        if (rootsApiSupported && tabRootId) {
          q.set("ws", wsId);
          q.set("root", tabRootId);
          q.set("scope", comparison);
          if (comparison === "branch" && effectiveAgainst) q.set("against", effectiveAgainst);
          res = await fetch(`api/diff/file?${q}`, { signal: controller.signal });
        } else {
          res = await fetchLegacy();
        }

        const body = (await res.json()) as FileDiff & { error?: string };
        if (controller.signal.aborted) return;
        setDiffEntry({
          key: diffKey,
          state: res.ok ? { diff: body } : { error: body.error ?? res.statusText },
        });
      } catch (e: unknown) {
        if (!controller.signal.aborted) {
          setDiffEntry({
            key: diffKey,
            state: { error: e instanceof Error ? e.message : String(e) },
          });
        }
      }
    };
    void run();

    return () => controller.abort();
  }, [
    wsId,
    diffKey,
    tab.kind,
    comparison,
    tab.document.path,
    tab.document.sourceWsId,
    tab.oldPath,
    tab.against,
    tab.branchBase,
    tab.jumpSeq,
    diffRefreshSeq,
    tabRootId,
    tabRootPath,
    rootsApiSupported,
  ]);

  const fileLoad: FileLoad = fileEntry.key === fileKey ? fileEntry.state : { loading: true };
  const diffLoad: DiffLoad = diffEntry.key === diffKey ? diffEntry.state : { loading: true };

  const askButton = (filePath: string, lang: string | null) =>
    picked && (
      <button
        type="button"
        className="fp-btn fp-ask"
        title="将选中行引用到聊天"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          onAsk({
            ...picked,
            path: filePath,
            lang,
            rootLabel: tab.document.rootLabel,
            crossWorktree: tab.document.crossWorktree,
            sourceRoot: tab.document.crossWorktree ? tabRoot : undefined,
          });
          document.getSelection()?.removeAllRanges();
        }}
      >
        引用 · L{picked.from}
        {picked.to > picked.from && `–${picked.to}`}
      </button>
    );

  if (tab.kind === "diff") {
    const absPath =
      tab.document.absPath ??
      (tabRoot ? `${tabRoot.path}/${tab.document.path}` : tab.document.path);
    return (
      <div className="wb-doc-host">
        <div className="wb-doc-body">
          {"loading" in diffLoad && <div className="file-note">正在加载…</div>}
          {"error" in diffLoad && (
            <div className="file-note file-error">{fileError(diffLoad.error)}</div>
          )}
          {"diff" in diffLoad && (
            <DiffView
              diff={diffLoad.diff}
              lang={languageFor(tab.document.path)}
              onPick={setPicked}
              onOpenLine={tab.status === "deleted" ? undefined : onOpenLineFromDiff}
            />
          )}
        </div>
        {askButton(absPath, "diff")}
      </div>
    );
  }

  const view = "view" in fileLoad ? (fileLoad.view ?? null) : null;
  const resolvedPath =
    view?.path ??
    ("path" in fileLoad ? fileLoad.path : undefined) ??
    tab.document.absPath ??
    (tabRoot ? `${tabRoot.path}/${tab.document.path}` : tab.document.path);
  const rawUrl = `api/file/raw?ws=${encodeURIComponent(tab.document.sourceWsId)}&path=${encodeURIComponent(resolvedPath)}`;
  const lang = languageFor(resolvedPath);
  const isMarkdown = view?.kind === "text" && (tab.kind === "markdown" || lang === "markdown");
  const isHtml = view?.kind === "text" && tab.kind === "html";
  const Override = isMarkdown ? viewers?.markdown : isHtml ? viewers?.html : undefined;
  const open = (target: ReaderTarget) => onOpenRef(tab.document.sourceWsId, target);

  const viewerProps: DocumentViewerProps = {
    document: tab.document,
    content: view?.kind === "text" ? view.content : undefined,
    mode: tab.mode,
    readOnly: true,
    onModeChange,
    onOpen: open,
    onAsk,
  };

  return (
    <div className="wb-doc-host">
      <div className="wb-doc-body">
        {"loading" in fileLoad && <div className="file-note">正在加载…</div>}
        {"error" in fileLoad && (
          <div className="file-note file-error">{fileError(fileLoad.error)}</div>
        )}
        {view?.kind === "dir" ? (
          <DirectoryView view={view} open={open} />
        ) : view && Override ? (
          <>
            <Override {...viewerProps} />
            {view.kind === "text" && view.truncated && (
              <div className="file-note">
                仅显示前 {formatSize(utf8Length(view.content))}，共 {formatSize(view.size)}。
              </div>
            )}
          </>
        ) : view ? (
          <FileReader
            context={{ kind: "workspace", wsId: tab.document.sourceWsId }}
            view={view}
            mode={tab.mode === "preview" ? "preview" : "source"}
            target={{ path: resolvedPath, line: tab.line, endLine: tab.endLine, fragment }}
            revision={revision}
            jumpSeq={tab.jumpSeq}
            initialScrollTop={initialScrollTop}
            onScrollChange={onScrollChange}
            outlineOpen={outlineOpen}
            onCloseOutline={() => onCloseOutline?.()}
            onHeadingsChange={onHeadingsChange}
            onNavigate={(target) => open({ ...target, path: resolveLink(view, target.path) })}
            onOpenLine={(line, endLine) => open({ path: resolvedPath, line, endLine })}
            resolveMedia={(src) => resolveMedia(view, tab.document.sourceWsId, src)}
            rawUrl={rawUrl}
            onPick={setPicked}
          />
        ) : null}
      </div>
      {view?.kind === "text" && askButton(resolvedPath, lang)}
    </div>
  );
}
