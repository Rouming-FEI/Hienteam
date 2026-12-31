import { useState } from "react";
import { NameInput } from "./NameInput";

export function ProjectName({
  name,
  onRename,
}: {
  name: string;
  onRename: (name: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  if (!editing) {
    return (
      <button className="bp-name" title="重命名项目" onClick={() => setEditing(true)}>
        {name}
      </button>
    );
  }
  return (
    <NameInput
      name={name}
      label="项目名称"
      className="bp-name-input"
      onDone={(renamed) => {
        setEditing(false);
        if (renamed) onRename(renamed);
      }}
    />
  );
}
