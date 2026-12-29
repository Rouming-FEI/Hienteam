import { useState } from "react";
import type { FileRef } from "../../src/chat/fileRef";
import { EditorStage } from "../../src/workbench/EditorStage";
import {
  EXTERNAL_ROOT_ID,
  emptyEditorGroup,
  openTabInGroup,
  setTabModeInGroup,
  type CodeQuote,
} from "../../src/workbench/model";

function openFile(sourceWsId: string, { path, line, endLine }: FileRef) {
  return openTabInGroup(emptyEditorGroup(), {
    document: { rootId: EXTERNAL_ROOT_ID, sourceWsId, path, external: true },
    line,
    endLine,
  });
}

export function WorkspaceEditor({
  target,
  onAsk = () => {},
}: {
  target: FileRef;
  onAsk?: (quote: CodeQuote) => void;
}) {
  const [group, setGroup] = useState(() => openFile("w1", target));
  return (
    <EditorStage
      wsId="w1"
      tabs={group.tabs}
      activeTab={group.tabs[0]}
      roots={[]}
      rootsApiSupported={false}
      isPhone={false}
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
      onOpenRef={(wsId, ref) => setGroup(openFile(wsId, ref))}
      onOpenSourceFromDiff={() => {}}
      onRevealInExplorer={() => {}}
      onAsk={onAsk}
    />
  );
}
