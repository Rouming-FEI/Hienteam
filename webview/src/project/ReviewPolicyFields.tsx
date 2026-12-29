import type { ReviewPolicy } from "../../../shared/review";
import type { WorkerRole } from "../../../shared/teams";

export function ReviewPolicyFields({
  review,
  roles,
  changeReview,
  hint,
}: {
  review: ReviewPolicy;
  roles: WorkerRole[];
  changeReview: (patch: Partial<ReviewPolicy>) => void;
  hint: string;
}) {
  const missingReviewer = review.reviewer && !roles.some((r) => r.name.trim() === review.reviewer);
  return (
    <div className="team-review">
      <div>
        <label className="team-toggle">
          <input
            type="checkbox"
            checked={review.enabled}
            onChange={(e) => changeReview({ enabled: e.target.checked })}
          />
          提交后自动验收
        </label>
        <p>{hint}</p>
      </div>
      {review.enabled && (
        <>
          <label>
            AI 审查角色
            <select
              aria-label="AI 审查角色"
              value={review.reviewer}
              onChange={(e) => changeReview({ reviewer: e.target.value })}
            >
              <option value="">仅运行检查</option>
              {missingReviewer && (
                <option disabled value={review.reviewer}>
                  角色已删除
                </option>
              )}
              {roles.map((r, i) => (
                <option key={i} value={r.name.trim()}>
                  {r.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            自动返工上限
            <select
              aria-label="自动返工上限"
              value={review.maxReworks}
              onChange={(e) => changeReview({ maxReworks: Number(e.target.value) })}
            >
              {[0, 1, 2, 3].map((n) => (
                <option key={n} value={n}>
                  {n ? n + " 次" : "不自动返工"}
                </option>
              ))}
            </select>
          </label>
          <p className="team-flow">
            {review.reviewer ? "检查通过后由独立 Agent 审查。" : ""}
            {review.maxReworks ? "发现问题时将日志和修改意见退回原 Worker。" : ""}
          </p>
        </>
      )}
    </div>
  );
}
