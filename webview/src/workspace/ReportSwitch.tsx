import type { ProjectLink } from "../state/useServer";

// Whether a project session reports to the lead, as the user switches it.
// The lead itself has no switch.
export function ReportSwitch({
  link,
  onSet,
  className = "btn-ghost ws-report-btn",
}: {
  link?: ProjectLink;
  onSet: (reports: boolean) => void;
  className?: string;
}) {
  if (link?.role !== "worker") return null;
  const reports = !link.unreported;
  return (
    <button
      className={`${className} report-switch${reports ? " on" : ""}`}
      aria-pressed={reports}
      title={
        reports
          ? "向项目 Lead 汇报并接受任务。点击停止汇报，仍可查看看板和历史记录。"
          : "独立会话，不向 Lead 汇报，也不接收其任务。点击开启汇报。"
      }
      onClick={() => onSet(!reports)}
    >
      {reports ? "向 Lead 汇报" : "不汇报"}
    </button>
  );
}
