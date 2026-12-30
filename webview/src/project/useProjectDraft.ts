import { useState } from "react";

// Each project has its own keyed Workbench. Never share unfinished edits between tabs.
export function useProjectDraft<T>(pid: string, section: string) {
  const key = "work-draft:1:" + JSON.stringify([pid, section]);
  const [draft, change] = useState<T | undefined>(() => {
    try {
      const raw = sessionStorage.getItem(key);
      return raw ? (JSON.parse(raw) as T) : undefined;
    } catch {
      return undefined;
    }
  });
  function update(value: T | undefined) {
    change(value);
    try {
      if (value === undefined) {
        // A request can finish after a new instance has saved another draft.
        if (sessionStorage.getItem(key) === JSON.stringify(draft)) sessionStorage.removeItem(key);
      } else sessionStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* Keep edits in memory on browsers with unavailable storage. */
    }
  }
  return [draft, update] as const;
}
