import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useDialogKeys, useOverlayDismiss } from "../workspace/dialogs";

export function blocksShortcut(event: KeyboardEvent) {
  return (
    event.defaultPrevented ||
    event.isComposing ||
    (event.target instanceof Element &&
      !!event.target.closest(
        'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]',
      )) ||
    !!document.querySelector(
      '.dialog-overlay, [role="dialog"], [aria-modal="true"], .quick-open-overlay, .anchored-menu, .wb-context-menu, .status-popover, .wb-mobile-tabs-sheet',
    )
  );
}

export function Shortcuts({ mobile = false }: { mobile?: boolean }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (mobile) return;
    const show = (event: KeyboardEvent) => {
      if (
        event.key !== "?" ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        blocksShortcut(event)
      )
        return;
      event.preventDefault();
      setOpen(true);
    };
    window.addEventListener("keydown", show);
    return () => window.removeEventListener("keydown", show);
  }, [mobile]);
  return (
    <>
      <button
        type="button"
        className={mobile ? "wb-shortcut-mobile btn-ghost" : "titlebar-icon-btn"}
        aria-label="快捷键说明"
        aria-haspopup="dialog"
        title="快捷键说明 (?)"
        onClick={() => setOpen(true)}
      >
        ?
      </button>
      {open && createPortal(<ShortcutDialog onClose={() => setOpen(false)} />, document.body)}
    </>
  );
}

const shortcuts = [
  ["快速打开文件", "Ctrl/⌘ + P 或 K"],
  ["显示或隐藏侧栏", "Ctrl/⌘ + B"],
  ["关闭当前编辑器标签页", "Alt+W"],
  ["在文件树中移动", "↑ ↓"],
  ["折叠或展开文件夹", "← →"],
  ["快速打开：预览文件", "Enter"],
  ["快速打开：固定标签页", "Shift+Enter"],
  ["关闭快速打开或当前弹窗", "Esc"],
  ["查看快捷键", "?"],
];

function ShortcutDialog({ onClose }: { onClose: () => void }) {
  const close = useRef<HTMLButtonElement>(null);
  useDialogKeys(close, onClose);
  return (
    <div className="dialog-overlay wb-dialog" {...useOverlayDismiss(onClose)}>
      <div className="dialog" role="dialog" aria-label="快捷键说明" aria-modal="true">
        <div className="dialog-title">快捷键说明</div>
        {shortcuts.map(([label, keys]) => (
          <div className="wb-shortcut-row" key={label}>
            <span>{label}</span>
            <kbd>{keys}</kbd>
          </div>
        ))}
        <div className="dialog-actions">
          <button ref={close} type="button" className="btn-secondary" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
