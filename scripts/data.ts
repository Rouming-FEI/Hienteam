import { copyData } from "./data-copy";

const [action, source, target] = process.argv.slice(2);
if (
  (action !== "backup" && action !== "restore") ||
  !source ||
  !target ||
  process.argv.length !== 5
) {
  throw new Error(
    "Usage: npm run backup -- <stopped-data-dir> <new-backup-dir> or npm run restore -- <backup-dir> <new-data-dir>",
  );
}
const count = await copyData(action, source, target);
console.log(
  `${action}: ${count} files verified. Configuration and project checkouts are separate.`,
);
