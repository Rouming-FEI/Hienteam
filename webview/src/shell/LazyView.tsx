import { Component, Suspense, useLayoutEffect, useRef, type ReactNode } from "react";
import { Icon } from "../panels/Icon";

interface Props {
  name: string;
  children: ReactNode;
  closeBoard?: () => void;
}

function BoardFallback({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  const close = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const opener = document.activeElement;
    close.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing && !e.defaultPrevented) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, [onClose]);
  return (
    <div className="board-overlay" onClick={onClose}>
      <div
        className="board-page"
        role="dialog"
        aria-modal="true"
        aria-label="目标看板"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="bp-head">
          {children}
          <button
            ref={close}
            className="side-panel-btn bp-close"
            aria-label="关闭"
            onClick={onClose}
          >
            <Icon name="close" />
          </button>
        </header>
      </div>
    </div>
  );
}

export class LazyView extends Component<Props, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    const { children, name, closeBoard } = this.props;
    const status = this.state.failed ? (
      <div className="file-note" role="alert">
        无法加载{name}。
        <button onClick={() => window.dispatchEvent(new Event("ui:reload"))}>重新加载页面</button>
      </div>
    ) : (
      <div className="file-note" role="status">
        正在加载{name}…
      </div>
    );
    const fallback = closeBoard ? (
      <BoardFallback onClose={closeBoard}>{status}</BoardFallback>
    ) : (
      status
    );
    return this.state.failed ? fallback : <Suspense fallback={fallback}>{children}</Suspense>;
  }
}
