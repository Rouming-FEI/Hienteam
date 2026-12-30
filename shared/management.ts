export const modes = ["manual", "assisted", "autonomous"] as const;
export type LeadershipMode = (typeof modes)[number];
export interface PlanProposal {
  id: string;
  area: string;
  basis: string;
  author: string;
  kind: "verify" | "append" | "changeRole";
  role: string;
  text: string;
  dependsOn: string[];
  reason: string;
  state: "pending" | "applied" | "dismissed" | "stale";
  createdAt: number;
  result?: string;
}
export interface Inspection {
  at: number;
  summary: string;
  findings: string[];
  lead: string;
}
export interface Management {
  mode: LeadershipMode;
  minutes: number;
  reports: Inspection[];
  proposals: PlanProposal[];
  decisions: { objectiveId: string; decisionId: string; question: string }[];
}
