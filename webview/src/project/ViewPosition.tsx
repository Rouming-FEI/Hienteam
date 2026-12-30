import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

function read<T>(key: string, fallback: T): T {
  try {
    const raw = sessionStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
function save(key: string, value: unknown) {
  try {
    if (value === undefined) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* Storage may be disabled. */
  }
}

// ProjectWork is keyed by project, and filtered boards by execution area.
export function useProjectValue<T>(pid: string, section: string, initial: T, restore = true) {
  const key = "work-ui:1:" + JSON.stringify([pid, section]);
  const [value, set] = useState<T>(() => (restore ? read(key, initial) : initial));
  useEffect(() => save(key, value), [key, value]);
  return [value, set] as const;
}

const sections =
  ".task-stack,.task-lanes,.task-board,.work-team,.project-history,.home-columns,.home-overview,.home-pending,.ops,.co-scroll,.team-settings,.execution-planner";
export function ViewPosition({ scope, children }: { scope: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = ref.current!;
    const key = "work-position:" + scope;
    const offsets = read<Record<string, [number, number]>>(key, {});
    function targets() {
      return Array.from(root.querySelectorAll<HTMLElement>(sections));
    }
    const id = (node: HTMLElement, index: number) => node.classList[0] + index;
    function capture(e: Event) {
      const node = e.target;
      if (!(node instanceof HTMLElement) || !node.matches(sections)) return;
      const index = targets().indexOf(node);
      if (index < 0) return;
      offsets[id(node, index)] = [node.scrollLeft, node.scrollTop];
      save(key, offsets);
    }
    function restore() {
      targets().forEach((node, index) => {
        const position = offsets[id(node, index)];
        if (position) [node.scrollLeft, node.scrollTop] = position;
      });
    }
    restore();
    const observer = new MutationObserver(restore);
    if (Object.keys(offsets).length) observer.observe(root, { childList: true, subtree: true });
    const stop = window.setTimeout(() => observer.disconnect(), 2000);
    root.addEventListener("scroll", capture, true);
    return () => {
      observer.disconnect();
      window.clearTimeout(stop);
      root.removeEventListener("scroll", capture, true);
    };
  }, [scope]);
  return (
    <div style={{ display: "contents" }} ref={ref}>
      {children}
    </div>
  );
}
