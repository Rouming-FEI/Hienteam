import type { FileRootDescriptor } from "./model";

export function RootPicker({
  label,
  roots,
  selected,
  onSelect,
}: {
  label: string;
  roots: FileRootDescriptor[];
  selected: FileRootDescriptor | null;
  onSelect: (root: FileRootDescriptor) => void;
}) {
  if (roots.length < 2) return null;
  return (
    <select
      className="fp-roots"
      aria-label={label}
      value={selected?.path ?? ""}
      onChange={(event) => {
        const root = roots.find((r) => r.path === event.target.value);
        if (root) onSelect(root);
      }}
    >
      {!selected && <option value="">Elsewhere</option>}
      {roots.map((root) => (
        <option key={root.id} value={root.path}>
          {root.label}
        </option>
      ))}
    </select>
  );
}
