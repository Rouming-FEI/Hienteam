import { useState } from "react";
import type { FileRef } from "../../src/chat/fileRef";
import { EditorStage } from "../../src/workbench/EditorStage";
import { FilesPane } from "../../src/workbench/FilesPane";
import {
  EXTERNAL_ROOT_ID,
  emptyEditorGroup,
  closeTabInGroup,
  openTabInGroup,
  setTabModeInGroup,
  type CodeQuote,
  type FileRootDescriptor,
  type FilesFilter,
  type DocumentViewMode,
} from "../../src/workbench/model";

function openFile(sourceWsId: string, { path, line, endLine }: FileRef, mode?: DocumentViewMode) {
  return openTabInGroup(emptyEditorGroup(), {
    document: { rootId: EXTERNAL_ROOT_ID, sourceWsId, path, external: true },
    mode,
    line,
    endLine,
  });
}

export function WorkspaceEditor({
  target,
  onAsk = () => {},
  roots = [],
  onMobileBack,
}: {
  target: FileRef;
  onAsk?: (quote: CodeQuote) => void;
  roots?: Pick<FileRootDescriptor, "label" | "path">[];
  onMobileBack?: () => void;
}) {
  const [group, setGroup] = useState(() => openFile("w1", target));
  return (
    <EditorStage
      wsId="w1"
      tabs={group.tabs}
      activeTab={group.tabs[0]}
      roots={roots.map((root) => ({
        ...root,
        id: root.path,
        branch: null,
        isGit: true,
        workspaceIds: ["w1"],
      }))}
      rootsApiSupported={false}
      isPhone={!!onMobileBack}
      onMobileBack={onMobileBack}
      canSplit
      effectiveMode="split"
      chatUnread={0}
      activeSessionName="w1"
      onActivateTab={() => {}}
      onPinTab={() => {}}
      onCloseTab={() => {}}
      onCloseOtherTabs={() => {}}
      onSetTabMode={(id, mode) => setGroup((g) => setTabModeInGroup(g, id, mode))}
      onSetLayoutMode={() => {}}
      onOpenRef={(wsId, ref, opts) => setGroup(openFile(wsId, ref, opts?.mode))}
      onOpenSourceFromDiff={() => {}}
      onRevealInExplorer={() => {}}
      onAsk={onAsk}
    />
  );
}

const root = {
  id: "r",
  path: "/w",
  label: "w",
  branch: "feature",
  isGit: true,
  workspaceIds: ["w1"],
};

export function WorkspaceExplorer({ onAsk = () => {} }: { onAsk?: (quote: CodeQuote) => void }) {
  const [group, setGroup] = useState(emptyEditorGroup);
  const [filter, setFilter] = useState<FilesFilter>("all");
  const active = group.tabs.find((t) => t.id === group.activeTabId);
  return (
    <>
      <FilesPane
        wsId="w1"
        wsName="w"
        dirtyHint={0}
        branchHint="feature"
        expanded
        filter={filter}
        changesScope="branch"
        activeRoot={root}
        roots={[root]}
        onSelectRoot={() => {}}
        rootsApiSupported={false}
        activeTab={active ?? null}
        expandedDirectories={group.expandedDirectories}
        revealRequest={null}
        onToggleExpanded={() => {}}
        onToggleFilter={() => setFilter((prev) => (prev === "all" ? "changes" : "all"))}
        onChangeScope={() => {}}
        onExpandedChange={(dirs) => setGroup((g) => ({ ...g, expandedDirectories: dirs }))}
        onOpenFile={({ relPath }) => setGroup(openFile("w1", { path: relPath }))}
        onOpenDiff={({ file, comparison, against, branchBase, pin }) =>
          setGroup((g) =>
            openTabInGroup(g, {
              document: {
                rootId: root.id,
                path: file.path,
                sourceWsId: "w1",
                rootLabel: root.label,
              },
              kind: "diff",
              comparison,
              against,
              branchBase,
              pin,
              status: file.status,
              added: file.added,
              removed: file.removed,
              oldPath: file.oldPath,
            }),
          )
        }
        onOpenQuickOpen={() => {}}
        refreshTick={0}
        onRefreshChanges={() => {}}
        rememberKnownFiles={() => {}}
      />
      {active && (
        <EditorStage
          wsId="w1"
          tabs={group.tabs}
          activeTab={active}
          roots={[root]}
          rootsApiSupported={false}
          isPhone={false}
          canSplit
          effectiveMode="split"
          chatUnread={0}
          activeSessionName="w1"
          onActivateTab={() => {}}
          onPinTab={() => {}}
          onCloseTab={(id) => setGroup((g) => closeTabInGroup(g, id))}
          onCloseOtherTabs={() => {}}
          onSetTabMode={(id, mode) => setGroup((g) => setTabModeInGroup(g, id, mode))}
          onSetLayoutMode={() => {}}
          onOpenRef={(wsId, ref, opts) => setGroup(openFile(wsId, ref, opts?.mode))}
          onOpenSourceFromDiff={(tab, line) =>
            setGroup(openFile("w1", { path: tab.document.path, line }))
          }
          onRevealInExplorer={() => {}}
          onAsk={onAsk}
        />
      )}
    </>
  );
}
