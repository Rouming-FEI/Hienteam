import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FileRef } from "../chat/fileRef";
import { decodeMediaPath } from "../media/mediaUrl";
import { formatSize } from "../format";
import type { DocumentHeading } from "../documents/DocumentOutline";
import { FileReader } from "../documents/FileReader";
import { parentDirOf, resolveRelativePath } from "../documents/documentLinks";
import {
  classifyDocument,
  type ReaderContext,
  type ReaderTarget,
} from "../documents/documentTypes";
import { useDocumentNavigation } from "../documents/useDocumentNavigation";
import type { CodeQuote, FileRootDescriptor } from "../workbench/model";
import type { FileView } from "./CodeView";
import { FileIcon } from "./FileIcon";
import { FilesChangesPane } from "./FilesChangesPane";
import { Icon } from "./Icon";

type Load =
  | { loading: true; view?: FileView }
  | { error: string; path?: string; view?: FileView }
  | { view: FileView };

function parentOf(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  if (!trimmed.startsWith("/")) return trimmed === "." ? ".." : `${trimmed}/..`;
  return parentDirOf(trimmed);
}

// Within a root, the path from it: after the root picker, or after the
// root's own name when there is no picker.
function shownPath(path: string, root: FileRoot | undefined, picker: boolean): string {
  if (!root) return path;
  const rest = path.slice(root.path.length).replace(/^\//, "");
  if (picker) return rest || "/";
  const name = root.path.split("/").filter(Boolean).pop() ?? root.path;
  return rest ? `${name}/${rest}` : name;
}

function DirView({
  view,
  open,
}: {
  view: Extract<FileView, { kind: "dir" }>;
  open: (p: string) => void;
}) {
  return (
    <div className="dir-view">
      {view.entries.map((e) => (
        <button
          key={e.name}
          className={`dir-entry${e.dir ? " is-dir" : ""}`}
          onClick={() => open(`${view.path}/${e.name}`)}
        >
          <FileIcon name={e.name} dir={e.dir} />
          <span className="dir-entry-name">
            {e.name}
            {e.dir && <span className="dir-slash">/</span>}
          </span>
          {!e.dir && <span className="dir-entry-size">{formatSize(e.size)}</span>}
        </button>
      ))}
      {view.entries.length === 0 && <div className="file-note">Empty folder</div>}
      {view.truncated && <div className="file-note">Only the first entries are listed.</div>}
    </div>
  );
}

export type FileRoot = Pick<FileRootDescriptor, "label" | "path">;

export function FilesPanel({
  wsId,
  target,
  roots,
  onAsk,
}: {
  wsId: string;
  target: FileRef;
  roots: FileRoot[];
  onAsk?: (quote: CodeQuote) => void;
}) {
  const nav = useDocumentNavigation(target);
  const ref = nav.current.target;
  const mode = nav.current.mode;

  const [load, setLoad] = useState<Load>({ loading: true });
  const [headings, setHeadings] = useState<readonly DocumentHeading[]>([]);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const lastFetchedPath = useRef<string | null>(null);

  const [changesOn, setChangesOn] = useState(false);
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set());
  const fold = (folder: string) =>
    setFolded((c) => {
      const next = new Set(c);
      if (!next.delete(folder)) next.add(folder);
      return next;
    });

  useEffect(() => {
    let cancelled = false;
    const isRefresh = lastFetchedPath.current === ref.path;
    lastFetchedPath.current = ref.path;
    setLoad((prev) =>
      isRefresh && "view" in prev && prev.view
        ? { loading: true, view: prev.view }
        : { loading: true },
    );
    const query = `ws=${encodeURIComponent(wsId)}&path=${encodeURIComponent(ref.path)}`;
    fetch(`api/file?${query}`)
      .then(async (res) => {
        const body = (await res.json()) as FileView & { error?: string };
        if (cancelled) return;
        setLoad((prev) =>
          res.ok
            ? { view: body }
            : {
                error: body.error ?? res.statusText,
                path: body.path,
                ...(isRefresh && prev.view && { view: prev.view }),
              },
        );
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setLoad((prev) => ({
            error: e instanceof Error ? e.message : String(e),
            ...(isRefresh && prev.view && { view: prev.view }),
          }));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [wsId, ref.path, nav.revision]);

  const view = load.view ?? null;
  const path = view?.path ?? ("path" in load && load.path ? load.path : ref.path);

  useEffect(() => {
    setOutlineOpen(false);
    setHeadings([]);
  }, [ref.path]);

  const raw = `api/file/raw?ws=${encodeURIComponent(wsId)}&path=${encodeURIComponent(path)}`;
  const docKind = view?.kind === "text" ? classifyDocument(path) : "source";
  const isRefreshing = "loading" in load && Boolean(load.view);

  const { navigate } = nav;
  const open = (next: string) => navigate({ path: next });
  const openTarget = useCallback(
    (next: ReaderTarget) =>
      navigate({ ...next, path: resolveRelativePath(parentOf(path), next.path) }),
    [navigate, path],
  );

  const openLine = useCallback(
    (line: number, endLine?: number) => {
      navigate({ path, line, ...(endLine && { endLine }) }, "source");
    },
    [navigate, path],
  );

  const resolveMedia = useCallback(
    (src: string): string | null => {
      const decoded = decodeMediaPath(src);
      if (!decoded) return null;
      if (decoded.startsWith("uploads/") || decoded.startsWith("/uploads/")) {
        return decoded.replace(/^\/+/, "");
      }
      const resolved = resolveRelativePath(parentOf(path), decoded);
      return `api/file/raw?ws=${encodeURIComponent(wsId)}&path=${encodeURIComponent(resolved)}`;
    },
    [path, wsId],
  );

  const readerContext = useMemo<ReaderContext>(() => ({ kind: "workspace", wsId }), [wsId]);

  const root = roots
    .filter((r) => path === r.path || path.startsWith(r.path.endsWith("/") ? r.path : `${r.path}/`))
    .reduce<FileRoot | undefined>(
      (a, r) => (a && a.path.length >= r.path.length ? a : r),
      undefined,
    );

  if (changesOn) {
    return (
      <FilesChangesPane
        wsId={wsId}
        dir={root?.path ?? "."}
        folded={folded}
        onToggleFold={fold}
        onExitChanges={() => setChangesOn(false)}
        onOpenChangedFile={(filePath) => {
          setChangesOn(false);
          open(filePath);
        }}
        onAsk={onAsk}
      />
    );
  }

  return (
    <div className="files-panel">
      <div className="fp-bar">
        {(nav.canBack || nav.canForward) && (
          <>
            <button
              className="fp-btn fp-icon-btn"
              title="Back"
              aria-label="Back"
              disabled={!nav.canBack}
              onClick={nav.back}
            >
              <Icon name="chevronLeft" />
            </button>
            <button
              className="fp-btn fp-icon-btn"
              title="Forward"
              aria-label="Forward"
              disabled={!nav.canForward}
              onClick={nav.forward}
            >
              <Icon name="chevron" />
            </button>
          </>
        )}
        <button className="fp-btn fp-up" title="Parent folder" onClick={() => open(parentOf(path))}>
          <Icon name="up" />
        </button>
        {roots.length > 1 && (
          <select
            className="fp-roots"
            aria-label="Folder"
            value={root?.path ?? ""}
            onChange={(e) => open(e.target.value)}
          >
            {!root && <option value="">Elsewhere</option>}
            {roots.map((r) => (
              <option key={r.path} value={r.path}>
                {r.label}
              </option>
            ))}
          </select>
        )}
        <span className="fp-path" title={path}>
          <bdi>{shownPath(path, root, roots.length > 1)}</bdi>
        </span>
        {docKind === "markdown" && mode === "preview" && headings.length > 0 && (
          <button
            className={`fp-btn fp-icon-btn${outlineOpen ? " is-active" : ""}`}
            title="Outline"
            aria-label="Outline"
            aria-pressed={outlineOpen}
            onClick={() => setOutlineOpen((v) => !v)}
          >
            <Icon name="outline" />
          </button>
        )}
        {docKind !== "source" && (
          <button
            className="fp-btn"
            onClick={() => nav.setMode(mode === "source" ? "preview" : "source")}
          >
            {mode === "source" ? "Preview" : "Source"}
          </button>
        )}
        {view && view.kind !== "dir" && (
          <button
            className={`fp-btn fp-icon-btn${isRefreshing ? " is-spinning" : ""}`}
            title="Refresh"
            aria-label="Refresh"
            onClick={nav.refresh}
          >
            <Icon name="reload" />
          </button>
        )}
        {view && view.kind !== "dir" && (
          <a className="fp-btn" href={raw} target="_blank" rel="noopener noreferrer">
            Raw
          </a>
        )}
        <button
          className="fp-btn fp-toggle"
          title="Changes against the base branch"
          aria-pressed="false"
          onClick={() => setChangesOn(true)}
        >
          <Icon name="changes" />
        </button>
      </div>
      {"error" in load && view && <div className="bn-notice">{load.error}</div>}
      <div className="fp-body">
        {"loading" in load && !view && <div className="file-note">Loading…</div>}
        {"error" in load && !view && <div className="file-note file-error">{load.error}</div>}
        {view?.kind === "dir" && <DirView view={view} open={open} />}
        {view && view.kind !== "dir" && (
          <FileReader
            context={readerContext}
            view={view}
            target={ref}
            mode={mode}
            revision={nav.revision}
            initialScrollTop={nav.current.scrollTop}
            outlineOpen={outlineOpen}
            onCloseOutline={() => setOutlineOpen(false)}
            onHeadingsChange={setHeadings}
            onNavigate={openTarget}
            onOpenLine={openLine}
            onScrollChange={nav.saveScroll}
            resolveMedia={resolveMedia}
            rawUrl={raw}
          />
        )}
      </div>
    </div>
  );
}
