import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ProsePathContext } from "../chat/markdown";
import type { FileRef } from "../chat/fileRef";
import { decodeMediaPath } from "../media/mediaUrl";
import { HTML_VIEWPORT_LABELS, type HtmlPreviewMode } from "../media/htmlPreviewPolicy";
import type { HtmlPreviewMeta } from "../media/HtmlPreview";
import type { DocumentHeading } from "../documents/DocumentOutline";
import { FileReader } from "../documents/FileReader";
import {
  classifyDocument,
  type HtmlViewportPreset,
  type ReaderContext,
  type ReaderMode,
  type ReaderTarget,
} from "../documents/documentTypes";
import { type FileView } from "../panels/CodeView";
import { FileIcon } from "../panels/FileIcon";
import { Icon } from "../panels/Icon";
import { inVSCode } from "../vscode";

// The project's notes on the board page: their folders as a tree on the
// left, a file in full on the right. Paths are as the board writes them:
// notes/... in the project's notes, other relative ones in its repository,
// absolute ones as they are; the server reads nothing outside those two.

// A file the board shows, with a line to bring into view, and why it is
// shown here rather than in VS Code.
export interface BoardFile extends FileRef {
  fragment?: string;
  notice?: string;
}

// Opens a file of the project in the user's VS Code. When it could not, why,
// unless the file itself is the reason (a folder, missing, outside the
// project): the board's view of it says that.
export async function openInEditor(project: string, file: FileRef): Promise<string | null> {
  try {
    const res = await fetch("api/open", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ project, path: file.path, line: file.line }),
    });
    if (res.ok) return null;
    if (res.status < 500) return "";
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    return body.error || res.statusText || `HTTP ${res.status}`;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

function fileUrl(project: string, path: string, raw = false): string {
  return `api/file${raw ? "/raw" : ""}?project=${encodeURIComponent(project)}&path=${encodeURIComponent(path)}`;
}

// Whether the server would read a path the board names: not one climbing
// out of the repository, nor an absolute one outside it (its notes are
// named notes/...).
export function reachable(path: string, root: string): boolean {
  if (path.startsWith("~")) return false;
  if (path.startsWith("/")) return path === root || path.startsWith(`${root}/`);
  let depth = 0;
  for (const seg of path.split("/")) {
    if (seg === "..") depth--;
    else if (seg !== "." && seg !== "") depth++;
    if (depth < 0) return false;
  }
  return true;
}

// A reference made from inside `from`: ./ and ../ against its folder, the
// rest as the board reads any path.
export function refFrom(from: string, ref: string): string {
  if (!/^\.\.?\//.test(ref)) return ref;
  const parts = from.split("/").slice(0, -1);
  for (const seg of ref.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg !== "." && seg !== "") parts.push(seg);
  }
  const joined = parts.join("/");
  return from.startsWith("/") && !joined.startsWith("/") ? `/${joined}` : joined;
}

type Listing =
  { entries: Array<{ name: string; dir: boolean }> } | { error: string; missing: boolean } | null;

// A failure says why, and for a path that is not there what it may have
// meant.
type Failure = { error: string; candidates?: string[] };

function useJson<T>(url: string | null, revision = 0): { value: T } | Failure | null {
  const [state, setState] = useState<{
    url: string;
    revision: number;
    result: { value: T } | Failure;
  }>();
  useEffect(() => {
    if (!url) return;
    let cancelled = false;
    fetch(url)
      .then(async (res) => {
        const body = (await res.json()) as T & Partial<Failure>;
        if (!cancelled) {
          setState({
            url,
            revision,
            result: res.ok
              ? { value: body }
              : { error: body.error ?? res.statusText, candidates: body.candidates },
          });
        }
      })
      .catch((e: unknown) => {
        if (!cancelled)
          setState({
            url,
            revision,
            result: { error: e instanceof Error ? e.message : String(e) },
          });
      });
    return () => {
      cancelled = true;
    };
  }, [url, revision]);
  return url && state?.url === url ? state.result : null;
}

// The notes' folders, each listed when it is first opened; the archive
// starts closed, the rest open.
function NotesTree({
  project,
  selected,
  onSelect,
}: {
  project: string;
  selected: string | null;
  onSelect: (path: string) => void;
}) {
  const [listings, setListings] = useState<Map<string, Listing>>(new Map());
  const [open, setOpen] = useState<Set<string>>(new Set(["notes"]));

  const requests = useRef(new Map<string, symbol>());
  useEffect(() => {
    const active = requests.current;
    return () => active.clear();
  }, [project]);
  const load = useCallback(
    (dir: string) => {
      const token = Symbol();
      requests.current.set(dir, token);
      setListings((m) => (m.has(dir) ? m : new Map(m).set(dir, null)));
      fetch(fileUrl(project, dir))
        .then(async (res) => {
          const body = (await res.json()) as FileView & { error?: string };
          if (requests.current.get(dir) !== token) return;
          const listing: Listing =
            res.ok && body.kind === "dir"
              ? { entries: body.entries }
              : { error: body.error ?? "这不是文件夹", missing: res.status === 404 };
          setListings((m) => new Map(m).set(dir, listing));
          // A folder's subfolders open with it, the archive aside.
          if (dir === "notes" && "entries" in listing) {
            const subs = listing.entries.filter((e) => e.dir && e.name !== "_archive");
            setOpen((o) => new Set([...o, ...subs.map((e) => `notes/${e.name}`)]));
          }
        })
        .catch((e: unknown) => {
          if (requests.current.get(dir) !== token) return;
          setListings((m) =>
            new Map(m).set(dir, {
              error: e instanceof Error ? e.message : String(e),
              missing: false,
            }),
          );
        });
    },
    [project],
  );

  // The folders that hold the selected note open too.
  useEffect(() => {
    if (!selected?.startsWith("notes/")) return;
    const parts = selected.split("/").slice(0, -1);
    const dirs = parts.map((_, i) => parts.slice(0, i + 1).join("/"));
    setOpen((o) => (dirs.every((d) => o.has(d)) ? o : new Set([...o, ...dirs])));
  }, [selected]);

  useEffect(() => {
    for (const dir of open) if (!listings.has(dir)) load(dir);
  }, [open, listings, load]);

  const toggle = (dir: string) =>
    setOpen((o) => {
      const next = new Set(o);
      if (next.has(dir)) next.delete(dir);
      else next.add(dir);
      return next;
    });

  const branch = (dir: string, depth: number): ReactNode => {
    const listing = listings.get(dir);
    if (!listing) return depth === 0 ? <div className="bn-note">加载中…</div> : null;
    if ("error" in listing) {
      return (
        <div className="bn-note">
          {depth === 0 && listing.missing ? "暂无笔记。" : listing.error}
        </div>
      );
    }
    if (depth === 0 && listing.entries.length === 0) {
      return <div className="bn-note">暂无笔记。</div>;
    }
    return listing.entries.map((e) => {
      const path = `${dir}/${e.name}`;
      const expanded = open.has(path);
      return (
        <div key={path} role="none">
          <button
            role="treeitem"
            aria-expanded={e.dir ? expanded : undefined}
            aria-selected={!e.dir && path === selected}
            className={`bn-item${e.dir ? " is-dir" : ""}${path === selected ? " selected" : ""}`}
            style={{ paddingLeft: 8 + depth * 14 }}
            title={path}
            onClick={() => (e.dir ? toggle(path) : onSelect(path))}
          >
            {e.dir ? (
              <span className={`bn-caret${expanded ? " open" : ""}`} aria-hidden="true">
                ›
              </span>
            ) : (
              <span className="bn-caret" aria-hidden="true" />
            )}
            <FileIcon name={e.name} dir={e.dir} />
            <span className="bn-name">{e.name}</span>
          </button>
          {e.dir && expanded && branch(path, depth + 1)}
        </div>
      );
    });
  };

  return (
    <div className="bn-tree" role="tree" aria-label="笔记">
      {branch("notes", 0)}
    </div>
  );
}

// One file (or folder) of the project in full: markdown rendered, sandboxed
// HTML preview, other text as code with its line marked, a folder's entries, media.
export function FilePreview({
  project,
  file,
  onRef,
  onNavigateInternal,
  onResolve,
  onClose,
  editor,
}: {
  project: string;
  file: BoardFile;
  onResolve: (path: string) => void;
  onRef: (ref: string) => void;
  onNavigateInternal?: (target: ReaderTarget) => void;
  onClose: () => void;
  editor: boolean;
}) {
  const [revision, setRevision] = useState(0);
  const [mode, setMode] = useState<ReaderMode>(() => (file.line ? "source" : "preview"));
  const [viewport, setViewport] = useState<HtmlViewportPreset>("responsive");
  const [headings, setHeadings] = useState<readonly DocumentHeading[]>([]);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [htmlPreviewUrl, setHtmlPreviewUrl] = useState<string | null>(null);
  const [htmlMode, setHtmlMode] = useState<HtmlPreviewMode>("static");
  const [htmlMeta, setHtmlMeta] = useState<HtmlPreviewMeta>({
    hasScripts: false,
    hasExternalRefs: false,
    truncated: false,
  });
  const [lineTarget, setLineTarget] = useState<{ line?: number; endLine?: number }>({
    line: file.line,
    endLine: file.endLine,
  });

  const result = useJson<FileView & { ref?: string }>(fileUrl(project, file.path), revision);
  const view = result && "value" in result ? result.value : null;
  const found = view?.ref;
  useEffect(() => {
    const bare = (p: string) => p.replace(/\/+$/, "");
    if (found && bare(found) !== bare(file.path)) onResolve(found);
  }, [found, file.path, onResolve]);

  const docKind = view?.kind === "text" ? classifyDocument(file.path) : "source";
  const isMarkdown = docKind === "markdown";
  const isHtml = docKind === "html";
  const isPreviewable = isMarkdown || isHtml;

  const openTarget = useCallback(
    (target: ReaderTarget) => {
      const resolvedPath = refFrom(file.path, target.path);
      if (onNavigateInternal) {
        onNavigateInternal({ ...target, path: resolvedPath });
        return;
      }
      onRef(
        `${resolvedPath}${target.line ? `:${target.line}${target.endLine ? `-${target.endLine}` : ""}` : ""}`,
      );
    },
    [file.path, onNavigateInternal, onRef],
  );

  const openLine = useCallback((line: number, endLine?: number) => {
    setLineTarget({ line, endLine });
    setMode("source");
  }, []);

  const [failed, setFailed] = useState<string | null>(null);
  const accept = useContext(ProsePathContext);
  const acceptHere = useCallback(
    (ref: string) => accept?.(refFrom(file.path, ref)) ?? true,
    [accept, file.path],
  );
  const resolveMedia = useCallback(
    (src: string): string | null => {
      const decoded = decodeMediaPath(src);
      if (!decoded) return null;
      if (decoded.startsWith("uploads/") || decoded.startsWith("/uploads/")) {
        return decoded.replace(/^\/+/, "");
      }
      return fileUrl(project, refFrom(file.path, decoded), true);
    },
    [project, file.path],
  );
  const readerContext = useMemo<ReaderContext>(
    () => ({ kind: "project", projectId: project }),
    [project],
  );
  const readerTarget = useMemo<ReaderTarget>(
    () => ({
      path: file.path,
      line: lineTarget.line,
      endLine: lineTarget.endLine,
      fragment: file.fragment,
    }),
    [file.path, file.fragment, lineTarget.line, lineTarget.endLine],
  );
  const name = file.path.split("/").filter(Boolean).pop() ?? file.path;
  const notice = failed ?? file.notice;
  return (
    <section className="bn-preview" aria-label={name}>
      <div className="bn-bar">
        <button className="bp-back bn-back" aria-label="返回" onClick={onClose}>
          ‹
        </button>
        <span className="bn-path" title={view?.path ?? file.path}>
          <bdi>{file.path}</bdi>
        </span>
        {isMarkdown && mode === "preview" && headings.length > 0 && (
          <button
            className={`fp-btn fp-icon-btn${outlineOpen ? " is-active" : ""}`}
            title="大纲"
            aria-label="大纲"
            aria-pressed={outlineOpen}
            onClick={() => setOutlineOpen((v) => !v)}
          >
            <Icon name="outline" />
          </button>
        )}
        {isHtml && mode === "preview" && htmlMeta.hasScripts && (
          <button
            className={`fp-btn fp-js-btn${htmlMode === "interactive" ? " is-on" : ""}`}
            aria-pressed={htmlMode === "interactive"}
            title={
              htmlMode === "interactive"
                ? "沙盒中已启用 JavaScript，点击停用"
                : "在沙盒中运行 JavaScript"
            }
            onClick={() => setHtmlMode((m) => (m === "interactive" ? "static" : "interactive"))}
          >
            {htmlMode === "interactive" ? "JS 已启用" : "运行 JS"}
          </button>
        )}
        {isHtml && mode === "preview" && (
          <select
            className="fp-viewport"
            aria-label="视口宽度"
            value={viewport}
            onChange={(e) => setViewport(e.target.value as HtmlViewportPreset)}
          >
            {(Object.keys(HTML_VIEWPORT_LABELS) as HtmlViewportPreset[]).map((preset) => (
              <option key={preset} value={preset}>
                {HTML_VIEWPORT_LABELS[preset]}
              </option>
            ))}
          </select>
        )}
        {isHtml && mode === "preview" && htmlPreviewUrl && (
          <a
            className="fp-btn fp-icon-btn"
            href={htmlPreviewUrl}
            target="_blank"
            rel="noopener noreferrer"
            title="在新标签页中打开沙盒预览"
            aria-label="在新标签页中打开预览"
          >
            <Icon name="external" />
          </a>
        )}
        {isPreviewable && (
          <button
            className="fp-btn"
            onClick={() => setMode((m) => (m === "source" ? "preview" : "source"))}
          >
            {mode === "source" ? "预览" : "源码"}
          </button>
        )}
        {view && view.kind !== "dir" && (
          <button
            className="fp-btn fp-icon-btn"
            title="刷新"
            aria-label="刷新"
            onClick={() => setRevision((r) => r + 1)}
          >
            <Icon name="reload" />
          </button>
        )}
        {editor && view && view.kind !== "dir" && (
          <button
            className="fp-btn"
            onClick={() =>
              void openInEditor(project, file).then((why) =>
                setFailed(why === null ? null : `VS Code 无法打开文件：${why || "所选项不是文件"}`),
              )
            }
            title="在 VS Code 中打开"
          >
            VS Code
          </button>
        )}
        <button className="side-panel-btn bn-close" aria-label="关闭文件" onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      {notice && <div className="bn-notice">{notice}</div>}
      <div className="bn-body">
        {!result ? (
          <div className="file-note">加载中…</div>
        ) : "error" in result ? (
          <>
            <div className="file-note file-error">{result.error}</div>
            {result.candidates && (
              <div className="dir-view" aria-label="你要找的是不是以下文件？">
                <div className="file-note">你要找的是不是以下文件？</div>
                {result.candidates.map((c) => (
                  <button key={c} className="dir-entry" onClick={() => onRef(c)}>
                    <FileIcon name={c.split("/").pop() ?? c} dir={false} />
                    <span className="dir-entry-name">{c}</span>
                  </button>
                ))}
              </div>
            )}
          </>
        ) : view?.kind === "dir" ? (
          <div className="dir-view">
            {view.entries.map((e) => (
              <button
                key={e.name}
                className={`dir-entry${e.dir ? " is-dir" : ""}`}
                onClick={() => onRef(`${file.path.replace(/\/$/, "")}/${e.name}`)}
              >
                <FileIcon name={e.name} dir={e.dir} />
                <span className="dir-entry-name">{e.name}</span>
              </button>
            ))}
          </div>
        ) : view ? (
          <ProsePathContext.Provider value={acceptHere}>
            <FileReader
              context={readerContext}
              view={view}
              target={readerTarget}
              mode={mode}
              htmlMode={htmlMode}
              onHtmlModeChange={setHtmlMode}
              onHtmlMetaChange={setHtmlMeta}
              viewport={viewport}
              revision={revision}
              outlineOpen={outlineOpen}
              onCloseOutline={() => setOutlineOpen(false)}
              onHeadingsChange={setHeadings}
              onPreviewUrl={setHtmlPreviewUrl}
              onNavigate={openTarget}
              onOpenLine={openLine}
              resolveMedia={resolveMedia}
              rawUrl={fileUrl(project, file.path, true)}
            />
          </ProsePathContext.Provider>
        ) : null}
        {view?.kind === "dir" && view.truncated && (
          <div className="file-note">仅显示部分条目。</div>
        )}
      </div>
    </section>
  );
}

export function NotesView({
  project,
  file,
  onOpen,
  onRef,
  onNavigateInternal,
  onResolve,
  onClose,
}: {
  project: string;
  file: BoardFile | null;
  onOpen: (path: string) => void;
  onRef: (ref: string) => void;
  onNavigateInternal?: (target: ReaderTarget) => void;
  onResolve: (path: string) => void;
  onClose: () => void;
}) {
  const editor = useMemo(() => inVSCode(), []);
  return (
    <div className={`bp-body bn-page${file ? " has-file" : ""}`}>
      <nav className="bp-nav bn-nav" aria-label="笔记">
        <NotesTree project={project} selected={file?.path ?? null} onSelect={onOpen} />
      </nav>
      <main className="bp-main bn-main">
        {file ? (
          <FilePreview
            key={`${file.path}:${file.line ?? ""}:${file.fragment ?? ""}`}
            project={project}
            file={file}
            onRef={onRef}
            onNavigateInternal={onNavigateInternal}
            onResolve={onResolve}
            onClose={onClose}
            editor={editor}
          />
        ) : (
          <div className="bp-empty">
            负责人在这里记录项目规则、想法和各项目标的研究结果。选择一篇笔记即可阅读。
          </div>
        )}
      </main>
    </div>
  );
}
