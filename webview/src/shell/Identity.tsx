import { Icon } from "../panels/Icon";
import { sessionState } from "../panels/scope";
import type { Workspace } from "../state/useServer";

export function BrandMark() {
  return (
    <svg className="brand-mark" aria-hidden="true" viewBox="0 0 32 32" fill="currentColor">
      <path d="M2 6a4.5 4.5 0 0 1 9 0v7l10-2V7q0-2 2-3l5-3q2-1 2 1v24a4.5 4.5 0 0 1-9 0v-7l-10 2v4q0 2-2 3l-5 3q-2 1-2-1Z" />
    </svg>
  );
}

export function SessionAvatar({ workspace }: { workspace: Workspace }) {
  const role = workspace.projectLink?.role;
  return (
    <span
      className="session-avatar"
      data-role={role}
      data-state={sessionState(workspace)}
      aria-hidden="true"
    >
      {role === "lead" ? "L" : role === "worker" ? "W" : <Icon name="sessions" />}
    </span>
  );
}
