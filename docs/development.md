# 开发与验证

[返回使用说明](../README.md) · [配置示例](../config.example.toml)

## 选择运行方式

在独立的 Git 检出目录使用 Node.js 26，在根目录执行 `npm ci`。如果开发机是 Windows，需要验证 Unix socket、文件权限或软链接行为时，在 WSL 的 Linux 文件系统中另行安装依赖。不要从 Windows 复制 `node_modules`。

| 目的               | 命令                               | 数据与副作用                                                                                                      |
| ------------------ | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| 体验完整界面       | `npm run dev:demo`                 | 临时目录、随机回环端口、模拟会话，与已有实例分离                                                                  |
| 只调页面           | `npm run dev:ui`                   | Vite 默认在 `127.0.0.1:5173`，代理到真实服务；发送消息可能产生费用                                                |
| 初始化可保留的样例 | `npm run demo -- ../hienteam-data` | 写入新目录，不启动服务。另行放置 `config.toml` 并设定 `AGENT_TEAM_BASE_DIR`。普通服务加载这些数据后会调用真实后端 |
| 验证构建产物       | `npm run build`                    | 生成 `dist/server.js`、`dist/history-worker.js` 和 `dist/webview/`；仍需运行时依赖                                |

隔离真实服务时，单独设置 `AGENT_TEAM_BASE_DIR` 和 `AGENT_TEAM_PORT`，并让 Vite 进程使用相同端口变量。不要让多个服务写同一个数据目录。独立数据目录并不隔离用户目录中的 CLI 登录、技能和浏览器配置。

`npm run build:ui` 会发布当前检出的页面，已运行的实例也能读取更新。`npm run preview:ui -- ../feature` 用于发布可信工作树的前端预览，不隔离后端。二者都不是只读检查。

## 定位代码

- **启动与请求**：[服务入口](../service/src/index.ts) 解析环境变量。[Server](../service/src/server/server.ts) 管理连接、工作区和项目的生命周期，向 [HTTP 路由](../service/src/server/http.ts) 传入目录和查询函数。文件列表以 `ws`、`root` 选择授权检出目录；看板路径使用项目根目录和笔记目录。不要把普通会话的任意路径预览复用为受限文件接口。
- **消息链路**：`service/src/session/` 的各后端适配器产生事件，[Workspace](../service/src/workspace/workspace.ts) 维护消息、排队和任务状态。客户端从 [useServer](../webview/src/state/useServer.ts) 接收批次，在 [stream](../webview/src/state/stream.ts) 合并，再由 [消息视图](../webview/src/chat/messages.tsx) 展示。相同录制输入在服务端和客户端应得到一致的消息。
- **投递与保存**：[共享协议](../shared/protocol/) 区分客户端命令和服务事件；[路由](../service/src/server/socket-router.ts) 校验命令，[投递](../service/src/server/input-delivery.ts) 按工作区和客户端消息 ID 合并请求。收到确认前客户端只查询，已写入的消息可在重启后核对。旧服务未声明回执能力时仍沿用旧发送语义。[保存调度](../service/src/server/persistence.ts) 单独报告写入失败，不把消息接收等同于写盘。
- **项目协作**：[ProjectManager](../service/src/project/manager.ts) 负责项目、派发和会话衔接。目标和任务从项目存储读取；`shared/` 放前后端共用的计划、进度、协作和验收规则。排查错派时同时核对目标 ID、任务 ID、Worker 会话和当前 worktree，不能只匹配任务短名。
- **页面状态**：[App](../webview/src/App.tsx) 连接项目首页、会话、输入区和工作台。`webview/src/workbench/` 管理文件树、标签和差异比较；`webview/src/documents/` 管理文档分类、链接和阅读。检查刷新问题时区分页面本地状态和服务器返回的工作树内容。

## 运行检查

从仓库根目录运行。透传给 Vitest 的文件路径相对各自工作区，不要再加 `service/` 或 `webview/` 前缀。

```sh
npm test -- --service tests/unit/state.test.ts
npm test -- --webview tests/workbench-integration.test.tsx
npm test -- --service tests/snap/snap.test.ts
npm test -- --webview tests/stream.test.ts
```

修改事件处理时同时跑回放和前端聚合测试。回放读取仓库中的录制数据，不启动真实模型。遇到差异先核对每个事件与显示结果，不能直接刷新快照。新录制和模型冒烟会使用真实账号，不属于离线检查。

在独立检出目录交付前依次运行：

```sh
npm run check
npm test
npm run build
```

`check` 包含根目录和两个工作区的类型检查、ESLint 与 Prettier。浏览器验收使用 Playwright 的 Chromium；首次运行前安装浏览器及系统依赖。

```sh
npx playwright install --only-shell chromium
npm run test:e2e
npm run bench:runtime
```

`test:e2e` 独立构建演示页面，在临时 Git 仓库中验证消息回执与重连、文件差异、项目决策、派发返工和验收。规划场景从需求池创建单项任务，核对返回和刷新后草稿与验收标准是否保留；移动场景检查待办入口、退出未提交的决策、文件抽屉和输入区。设置 `HIENTEAM_E2E_OUTPUT` 可保存截图。触摸和缩小视口模拟不能替代真机输入法验证。

`bench:runtime` 使用临时数据测量长历史翻页、日志追加与多工作树扫描。比较同一机器、同一文件系统的多次结果；耗时不是上线阈值。两个命令均不调用付费模型。

## 故障排查

- **配置没有生效**：确认服务进程的工作目录和 `AGENT_TEAM_BASE_DIR`。缺文件无法启动；热加载校验失败时保留整份旧配置。
- **页面打开但无法连接**：检查是否登录、代理是否转发 WebSocket 和正确的 Host，以及开发页与后端的端口是否对应。不要通过关闭来源检查绕过错误。
- **重启后某会话缺历史**：先保留 `.agent-team/cache/index.json`、`workspaces/`、`history.db` 及其 SQLite 辅助文件。区分归档未加载、读取失败和真正的空会话。不要用空消息覆盖未成功读取的历史。
- **项目看板不符**：检查 `.agent-team/projects/<id>/` 的 `project.json`、`objectives/`、`issues/` 和 `notes/`。先备份再修复；不要在服务运行时同时手改存储文件。
