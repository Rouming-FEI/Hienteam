import { useEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "./Icon";

const PANEL_MIN_WIDTH = 300;
// The chat beside (or under) a panel keeps at least this much.
const MIN_CHAT_WIDTH = 360;
const RAIL_WIDTH = 44;

function useViewportWidth(): number {
  const [width, setWidth] = useState(window.innerWidth);
  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return width;
}

export function autoPanelWidth(kind: "list" | "wide", viewport: number): number {
  const [share, min, max] = kind === "wide" ? [0.42, 560, 1100] : [0.24, 380, 560];
  return Math.round(Math.min(max, Math.max(min, viewport * share)));
}

export function SidePanel({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const self = useRef<HTMLElement>(null);
  const viewport = useViewportWidth();
  const maxWidth = Math.max(
    PANEL_MIN_WIDTH,
    Math.min(viewport * 0.7, viewport - RAIL_WIDTH - MIN_CHAT_WIDTH),
  );
  const shown = Math.round(Math.min(autoPanelWidth("wide", viewport), maxWidth));
  // Focus moves in, so Escape closes the panel just opened.
  useEffect(() => self.current?.focus({ preventScroll: true }), []);
  return (
    <aside
      ref={self}
      tabIndex={-1}
      className="side-panel floating"
      style={{ width: shown }}
      aria-label={title}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.defaultPrevented && !e.nativeEvent.isComposing) onClose();
      }}
    >
      <header className="side-panel-head">
        <span className="side-panel-title">{title}</span>
        <button
          className="side-panel-btn side-panel-close"
          aria-label={`Close ${title}`}
          onClick={onClose}
        >
          <Icon name="close" />
        </button>
      </header>
      <div className="side-panel-body">{children}</div>
    </aside>
  );
}
