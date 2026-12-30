export const topics = ["任务讨论", "方案评审", "接口约定", "技术规范", "测试补充"] as const;
export interface DiscussionPost {
  id: string;
  at: number;
  author: string;
  sessionId?: string;
  body: string;
}
export interface Discussion {
  id: string;
  objectiveId: string;
  taskId: string;
  title: string;
  topic: (typeof topics)[number];
  posts: DiscussionPost[];
  reviewing?: string;
  conclusion?: string;
  proposals?: string[];
}
