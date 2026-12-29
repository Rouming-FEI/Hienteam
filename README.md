# Hienteam

A self-hosted panel for running a team of coding agents. Each project has a
long-lived **lead** you plan the work with; when you decide on something, the
lead starts **workers** in the repository or a git worktree, and every one of
them is a conversation you can open and join — from a browser, or from a phone
where the panel installs as a home-screen app.

It drives the agent CLIs you already have: **Claude** through
`@anthropic-ai/claude-agent-sdk` and **Codex** through `codex app-server`,
and **Cursor**'s agents (Composer, Gemini, Grok, ...) through `@cursor/sdk`,
whose agent loop runs inside the server against Cursor's hosted models.
There is no model of its own here; this is the orchestration and the UI around
them.

## How the team works

- **Projects and leads** — a project is a repository with a lead session. You
  talk the work over with the lead; it starts worker sessions with a
  complete, self-contained task through the panel's own MCP tools, in the
  repository or a registered worktree. Execution plans can create a separate
  branch and worktree for each code task.
- **Autonomous workers** — a worker decides what it can itself and asks you,
  in its own session, what is yours to decide. When the task is done it
  reports to the lead with `finish_task`. Workers use `report_progress` only
  for news that changes the lead's plans. The lead does not relay, chase or poll.
- **Isolated workers** — for one self-contained task the lead can start a
  worker that sees its own task and nothing else of the project: only
  `report_progress`, `finish_task` and `current_task`, no board, notes,
  issues, history or other sessions. Tagged "isolated" in the sidebar.
- **An objectives board** — objectives with tasks, decisions and dependencies,
  kept current by the workers as they go and read by the lead to talk things
  over with you. A list by area and a dependency graph; each objective is a
  TOML file under `.agent-team/projects/`, editable by hand, with the
  project's notes beside it.
- **A shared, searchable history** — every message, thinking block, tool call
  (input, output and how long it ran) and subagent run of every session is
  stored in `history.db`. Leads and workers search it like grep
  (`search_history`, `read_entry`, `read_session`) and query it with
  read-only SQL (`query_history`): counts, grouping, one tool's calls across
  sessions.
- **Across projects** — leads message each other's projects
  (`list_projects`, `message_project`).
- **Surviving restarts and limits** — a turn a server restart cut off is
  carried on by the panel itself; a turn stopped by the five-hour limit is
  retried after the window resets; a weekly limit on the default account
  fails over to another configured account.
- Leads and workers write to you in Simplified Chinese (code, identifiers
  and commits stay English); the instruction is in
  `service/src/project/tools.ts`.

## The panel

- **Project home (项目概览)** — the web app opens on the last active project.
  Each active plan shows progress, assignments, dependencies and the next
  step. Expand its tasks, pause or resume dispatch, or use 查看详情 to open
  the filtered task board. Independent objectives keep their stage filter.
  Select a task to inspect it or open a team session. Direct links using
  `?ws=<id>` still open the conversation.
- **Project activity (项目动态)** — read the [work summary](#project-activity)
  and open the tasks behind plan changes, reports, checks and deliveries.
- **Task board (任务看板)** — search and filter individual tasks across
  active and completed objectives. Add a task to an objective and dispatch it
  to an idle Worker. Pausing a task stops its turn and keeps the workspace.
  Resume on the same Worker or send the task description to another one.
  Local edits stay in the original checkout. Open 去验收 to inspect the
  submitted report and decide whether to accept the work.
- **Execution plan (执行计划)** — describe a requirement and choose 生成计划
  to request a draft from the project Lead. 手动拆解 works without a model
  request. Edit the proposed tasks, roles and prerequisites. The preview
  groups independent tasks by execution order. Drafts stay in the current
  browser tab across reloads. 开始执行 saves the plan to the project's
  board. By default only the first ready task starts. Assign the rest
  manually or enable 自动调度. Reopen a plan from 已启动的计划 to change
  its dispatch mode or [manage the remaining work](#change-a-running-plan).
- **Team settings (团队配置)** — start with a Web, UE or refactoring team.
  Configure each role's model, effort, instructions and Hienteam tools.
  Tool scope applies to the project panel only. 保存为模板 makes a copy
  available to other projects on the same server. 应用到项目 sets the
  project concurrency limit and the roles for new plans. Each plan keeps
  its starting role definitions. Unmatched names use the default model
  and collaboration tools.
- **Automatic dispatch (自动调度)** — independent tasks run up to a shared
  limit of 1–4 across automatic plans. The dispatcher reuses idle Workers
  with matching profiles for shared tasks. Independent code steps start in
  their own worktrees. Existing start spacing still applies. Downstream tasks
  wait for every prerequisite to be delivered. By default, failures hold the
  affected task for manual recovery. Other branches can proceed. 暂停调度 stops new dispatches across the
  project and leaves assigned work running. Use 继续调度 to resume.
- **[Agent coordination](#agent-coordination) (Agent 自主协调)** — Workers can
  consult other roles, retry interrupted tasks and hand off an assignment
  with its progress, advice and checkout intact.
- **Agent status (Agent 状态)** — see each agent's runtime state, activity and
  model alongside the session's assignments. Expand 工作详情 for objective
  progress and the checkout's local changes. Only opening the conversation
  marks its messages as read.
- **Inbox** — the project overview shows pending items for that project.
  Open 待办中心 from the navigation or a session's sidebar to see
  workers waiting for a reply, open decisions and tasks in review across
  projects. Select a worker to join its conversation, or a decision or task
  to inspect the objective on its board. Opening an item keeps it pending
  until the session or board changes.
- **Workspaces** — a folder plus the agents working in it, project or not.
  Each agent keeps a separate session, so two agents in the same repo do not
  share context.
- **A transcript that shows the work**, not just the answer: thinking blocks,
  tool calls with their run times, subagent and background-task cards, and a
  per-message row with effort level and context usage. Long histories page
  in lazily.
- **Side panels**, floating or pinned beside the chat:
  - _Agents_ — from a lead, every session of the project in a two-line card
    to unfold; from any other session, that session alone: its agents'
    models and context, background tasks and wake-ups, and the buttons to
    stop them.
  - _Files_ — the workspace's tree and its uncommitted changes as diffs; a
    file a reply names opens here.
  - _Objectives_ — the project's board.
- **Run state per agent** — idle, working, waiting on background work, or
  sleeping until a scheduled wake-up. The context figure is the size of the
  turn's last request against the model's window (Cursor reports none), not
  a running total. A message to a working Codex agent goes into its running
  turn.
- **Slash commands** handled by the panel itself, on top of whatever the
  Claude CLI offers: `/effort <level>`, `/fast [on|off]` (Claude fast mode /
  Codex priority tier / a Cursor model's `fast` parameter), `/goal <objective>` (Codex goals: the agent keeps
  working toward it across turns; `/goal clear` ends it), `/context`,
  `/usage`. The CLI's own command list is remembered across restarts.
- **Scheduled wake-ups** — an agent can put itself to sleep and come back
  later; the banner says what it is waiting for and when it returns.
- **Git awareness** — branch, dirty count and open PRs per folder.
- **Search** across every workspace's messages from the sidebar.
- **Mobile-first UI** — installable PWA, safe-area aware, composer pinned above
  the keyboard. Coming back from the background re-syncs the open transcript
  and replaces a socket the phone silently dropped, so a turn that finished
  while the screen was off shows as finished. One bundled font (Sarasa Mono
  SC) for Latin and Chinese, so both line up the same on every device.
- **Housekeeping** — workspaces idle past `archive_after_days` are archived:
  history leaves memory (still on disk) and idle CLI processes shut down.
  Sending a message restores them.

## Requirements

- Node.js 26+ (the history is stored with `node:sqlite`)
- [`claude`](https://docs.claude.com/en/docs/claude-code/overview) on `PATH`, if
  you use Claude
- A [Codex](https://developers.openai.com/codex/cli) login, if you use Codex
  (`npx codex login` in the repository runs the bundled CLI)
- For Cursor models, a Cursor API key (`[cursor]` below); the SDK is an npm
  dependency, nothing to install on `PATH`

Codex runs as the binary of the `@openai/codex` version pinned in
`service/package.json`, not a `codex` on your `PATH`: bump it there when new
model ids are rejected.

[pixi](https://pixi.sh) is used for the Node toolchain but is optional; plain
`npm` works too.

## Getting started

```bash
git clone https://github.com/16bit-ykiko/agent-team.git
cd agent-team
npm install

cp config.example.toml config.toml
$EDITOR config.toml          # see "Configuration" below

npm run build                # service, then publish the UI
node dist/server.js          # http://localhost:9800
```

With pixi, `pixi run serve` builds and starts in one step.

### Development

```bash
npm run dev:ui               # loopback Vite with HMR
npm run build:ui             # publish to this checkout's dist/webview
npm run preview:ui           # publish this checkout as a preview
npm run preview:ui -- ../feature  # publish a registered worktree with its own dependencies
npm run check                # tsc (strict) + ESLint + prettier, zero tolerance
npm test                     # service + webview (vitest)
npm run fmt                  # prettier
```

After the first backend upgrade, the running server picks up UI publications
without restarting. The sidebar's **UI Previews** picker switches between
production and published Git worktrees on the same port. Publish only trusted
code. Previews share the production origin, authentication and live workspace
data. A preview lives under `/preview/<id>/` and keeps its own releases in
`dist/webview-preview`. Forward WebSocket upgrades throughout the application
prefix, including `/ws` and nested preview sockets. Without authentication,
preview access is limited to direct loopback connections.

Vite listens on `http://127.0.0.1:5173` and proxies login, API requests,
uploads and the application socket to `127.0.0.1:${AGENT_TEAM_PORT:-9800}`.
Use the same hostname for login and development. For remote work, forward
the port over SSH. Use `?mock` or `?replay` for local fixtures.

### Local demo with a real server

With Node 26+, Git and the dependencies installed, run this from the checkout
in PowerShell or a Unix shell.

```bash
npm run dev:demo
```

Open the printed `http://127.0.0.1:<port>` URL in two tabs. In 待办中心 open
**mobile panels** and send **提交审查**. The simulated worker calls the panel's
normal `finish_task` handler. Its reply item becomes a review item on both
clients. The two open decisions stay put. Open **调整文件工具栏按钮和目录行高**
and expand **代码变更**. Run **Git 空白检查**, then accept or return the task.
After a return, send **提交审查** in the same worker session to try another
round. Demo mode ignores service presets and makes no model requests. Checks
chosen in the workbench run real scripts in the temporary checkout.
Its dependencies are not installed automatically.

To try planning, enter “增加登录功能，支持邮箱登录、记住密码和退出登录” in
执行计划. The offline demo uses a local template to simulate the Lead's
proposal. Enable 自动调度 and start the plan. Open the first Worker's
session and send 提交审查. On the board, pause dispatch, accept the work
and resume dispatch to see the independent steps start.

To try an automatic review, enable 提交后自动验收 in 团队配置, select the
code reviewer, allow at least one rework and choose 应用到项目. Send 模拟返工
in a Worker session with a running task. Watch the board while the independent
demo reviewer requests changes. After the Worker receives its feedback,
send 提交审查 to see the successful review and the earlier feedback together.
Demo reviews use simulated model replies and the actual Git whitespace check.

To try coordination, enable **Agent 自主协调** and **允许自动改派** in
团队配置. Choose a concurrency limit of at least two and apply the settings.
Start an automatic plan with a free slot. Send 模拟协助 in the architect's
session, then 模拟交接 after the answer arrives. Expand **协调记录** in
**Agent 状态** to compare the two sessions and check the handoff.

Type `r` and Enter in the terminal to restart on the same port with the same
history and board. Type `q` and Enter to stop and remove this run's temporary
directory. A fresh launch starts over. A forced termination can leave the
printed directory on disk.

Each run builds the UI into a fresh temporary directory and seeds a local
clone of the committed checkout with four worktrees and no remote. The
server uses a separate profile, a system-assigned loopback port and simulated
sessions. Browser integration, model and quota requests, PR lookups, uploads,
configuration reloads and access to other workspace folders are disabled.
This mode is for local testing. It does not sandbox arbitrary code.

The older `npm run demo` command only seeds a directory. Running the normal
server on that data enables the usual integrations and can start real agents.

```bash
npm run demo -- .agent-team/dev
cp config.example.toml .agent-team/dev/config.toml
AGENT_TEAM_HOST=127.0.0.1 AGENT_TEAM_PORT=9801 AGENT_TEAM_BASE_DIR=$PWD/.agent-team/dev node dist/server.js
```

CI (`.github/workflows/ci.yml`) runs `check`, `test` and `build` on every push
and pull request. Agent-facing project rules live in `.claude/CLAUDE.md`, with
task-specific playbooks under `.claude/skills/` (deploy, capture-sdk,
stream-debug, add-model, review).

Every backend's event mapping is tested against recorded real interactions
(`service/tests/snap/{claude,codex,cursor}/`): each fixture is a script (`<name>.ts`,
which also states what it verifies), the recording it produced
(`<name>.jsonl`) and the transcript the replay pins (`<name>.snap.md`).
`npm run capture -- <backend> <name>` records a fixture with your own login;
`npm run summarize -- <file.jsonl>` prints one line per frame. When a CLI
changes shape, re-record rather than guess.

## Configuration

Everything lives in `config.toml` (gitignored — `config.example.toml` is the
template). Replace the example password and signing secret before starting.
For direct local use you can omit the entire `[auth]` section.

```toml
[auth]                       # required for LAN and reverse-proxy deployments
username = "agent"
password = "..."             # compared in plain text; use a long random one
session_secret = "..."       # openssl rand -hex 32
max_age_days = 30

[codex]
sandbox = "workspace-write"  # read-only | workspace-write | danger-full-access

[workspace]
archive_after_days = 14      # 0 disables archiving

[hosts.local]
label = "Local"
type = "local"

[accounts.work]              # extra Claude accounts, picked per agent
oauth_token = "sk-ant-oat01-..."   # from `claude setup-token`

[providers.deepseek]         # any Anthropic-compatible endpoint
api_key = "..."
base_url = "https://api.deepseek.com/anthropic"

[projects]                   # what new leads (and workers started without a model) run on
model = "cursor/gemini-4-argon"   # any model in the picker; Opus 5.5 when unset
effort = "high"

[cursor]                     # the cursor/ models
api_key = "..."              # a Cursor user or service account key, billed to its plan

[browser]                    # optional: live Chrome via bundled chrome-devtools CLI (see docs/browser-control.md)
# socket = "~/.cache/agent-team/cdp.sock"   # remote Linux <- SSH -R <- macOS (browser-bridge.mjs)
```

A provider name must be a prefix of the model ids routed to it, so
`[providers.deepseek]` serves `deepseek-v4-pro`.

### Access and upgrades

- **Local.** The default bind changed from all interfaces to `127.0.0.1`.
  Without login, only direct loopback requests with a local Host are accepted.
  An explicit `::1` bind is also supported.
- **LAN.** Before upgrading, set `AGENT_TEAM_HOST` to the intended interface
  and configure `[auth]` with a private password and an independent random
  secret. Non-loopback startup requires login. Known sample credentials
  are rejected even on loopback. Use TLS for remote access.
- **Reverse proxy.** Keep the loopback bind when the proxy is local, enable
  `[auth]`, terminate TLS, preserve the external Host, and forward WebSocket
  upgrades under the same prefix. Set forwarding headers at the proxy.
  A proxy that strips all forwarding headers and rewrites Host to localhost
  can look like a direct local connection.
- **Sessions.** Sign in again after upgrading. Enabling login or changing
  credentials, signing secret or lifetime revokes active sessions on reload.
  Invalid edits leave the previous configuration in effect. Disabling login
  or changing the Codex sandbox requires a restart. Such edits reject the
  entire reload, so apply credential changes separately. Restart for bind
  address and port changes too.

### Codex execution

The service applies `[codex].sandbox` to new and restored Codex sessions.
Each turn requests the same policy, including retries and model changes.
A mismatched thread policy stops the task. Escalation requests are denied.

- `workspace-write` requests writes within the session directory with no
  extra writable roots, temporary directory exceptions or command network
  access. Project board updates and worker reports are available. A lead
  can launch Codex workers in the same directory only.
- `read-only` requests no command writes or network access and limits panel
  calls to inspection. Workers cannot submit reports in this mode.
- `danger-full-access` explicitly allows unrestricted commands and the full
  panel toolset for the session role. Use only in a trusted environment.

On Windows, [configure the Codex sandbox](https://developers.openai.com/codex/windows/)
for the service account before using workspace writes. An unconfigured
installation may report read-only. The service does not elevate automatically.
Operating-system enforcement depends on the installed sandbox. These settings
do not restrict file reads to the workspace, control third-party MCP services,
or sandbox the server, browser, Claude, Cursor or agy. Limit access to trusted
users and keep sensitive files outside the service account's reach.

### Project activity

Open **项目概览 → 工作摘要** or **项目动态**. Select **离开期间**, **今天**,
**本周** or **全部动态**. The timeline filter only affects the event list.
Choose **复制日报** or **复制周报** to copy a Markdown handoff for the selected
period. Days start at local midnight and weeks start on Monday.

- The browser remembers the last loaded event for each project when you leave
  the overview and activity views or hide the page. On return, **离开期间**
  ends at the latest event at that point. New events arriving while you read
  appear under **今天** and **全部动态**. First visits have no prior checkpoint.
- A Worker submission, a failed check and a return for changes are separate
  events. Acceptance that still requires a merge counts as **待合并**. The
  delivery count increases on completion or successful integration. Current
  blockers and next steps always reflect the live board, even on a weekly report.
- The server retains the latest 1,200 events per project in `timeline.json`,
  beginning with changes made after the feature was installed. Event text is
  limited to 360 characters per field. The summary uses recorded events and
  current tasks locally, without a model call. Older activity is not inferred
  from file modification times. Earlier versions ignore the separate file.

### Project decisions

Open a **待决策** item to answer that specific question at the top of the
objective. The quick choices fill in an editable answer. **确认决策** saves it
on the board and notifies the lead and workers with ongoing tasks on that
objective. The panel reports missed notifications. Closing a question
without confirming leaves it open.

An active objective completes when at least one task is done, every other
task is done or dropped, and all decisions have outcomes. A completed
objective stays on the board under **已完成** and releases its dependents.
Adding work or a new question reopens it. Only plans with automatic
dispatch enabled start eligible dependents automatically.

### Change a running plan

Choose a plan in **执行计划 → 已启动的计划** to see its board.

- **暂停计划** suspends new assignments and automatic returns for this plan.
  Current Workers can keep reporting and the developer can still review and
  merge. **恢复计划** restores the previous dispatch mode. Project-wide
  suspension and the project concurrency limit still apply.
- **管理计划** lets you revise the requirement, add or remove unstarted steps,
  change their roles, set prerequisites and move them in the dispatch queue.
  Prerequisites take precedence over queue position. A task added to a plan
  objective with **新建任务** becomes a new step after that objective, with
  the same role. Plans support up to 16 steps.
- **重新规划** sends the revised requirement, failure context and current
  step list to the Lead using the plan's original roles. Held steps can be
  replaced after a failure. Drafts and pending replies survive tab changes
  in this browser session. Suggestions start after retained work. Inspect
  their dependencies and roles, or undo the suggestion. **预览调整** shows
  edits before **确认保存**. If the plan changed on another client or a
  Worker started in the meantime, reload the latest plan. Pause first to
  keep the dispatcher from picking up tasks while you edit.
- **可能受影响的交付** lists completed prerequisites of changed steps. A
  changed requirement also flags other completed steps for human review.
  Matching terms added to or removed from the requirement appear first.
  **追加复查** adds a follow-up and makes unfinished consumers wait for it.
  Existing submissions, branches and completed work retain their identity.
  If a paused checkout lacks a new prerequisite commit, sync its branch
  with the target before resuming. Hienteam leaves local edits intact.
- **取消计划** asks for confirmation, cancels pending work and stops further
  dispatch. Cancellation is final. Running work can finish and tasks in
  review can still be accepted and merged. Branches are retained. Resolve
  dependencies from other plans before cancelling unfinished prerequisites.

### Task branches and delivery

New plans use the shared project directory by default. Enable **独立工作树**
in **执行计划** for one plan or **默认使用独立工作树** in **团队配置** for
future plans. Existing plans keep their settings. Mark a step **直接交付**
for an answer or design discussion that requires no repository edits.

1. Start on the intended local Git branch. Each code task starts at the
   current commit on the plan's target branch in a sibling directory under
   `.hienteam-worktrees/`, on its own `hienteam/*` branch. Local edits,
   ignored files and installed dependencies are not copied. In manual
   mode use **启动独立工作树** for subsequent code tasks or **启动直接交付**
   to assign a report in the project directory.
2. The Worker is instructed to commit its changes before submitting. Check
   the task diff and test results. Return incomplete work with **退回修改**.
   An independent code task requires a clean branch and a new commit even
   for manual acceptance. **验收通过** records the revision as **待合并**.
3. Use **预览合并** and **确认合并到本地** on the task or in **Git 协作**.
   A conflict or changed source needs attention before delivery. Return to
   the Worker for corrections and review any new revision. Only a successful
   local merge completes the code task. Once all prerequisites are complete,
   automatic dispatch starts eligible steps within the concurrency limit.
4. After merging, open **项目协作 → Git 协作** and choose **回收工作树**.
   This archives idle attached Workers and removes the worktree, keeping
   the branch and saved review. Local files, including ignored files, block
   removal. Review them first.

### Project collaboration

Open **项目协作** in the selected project. Refresh the view after changes in
other sessions. The offline demo includes two worktrees editing `NOTES.md`.

- **共享记忆** collects architecture, design, API, preference, troubleshooting
  and decision notes. Pin important entries to put them first. Manual notes
  are editable. Objective context, resolved decisions and project Markdown
  notes are read from their sources. New lead and reporting Worker sessions
  receive up to 3,200 characters of manual notes and decisions. Use
  `read_project_memory` to search current entries and list teammates. The
  note index includes the first 6,000 characters of top-level `.md` files
  up to 128 KiB. Isolated and personal sessions keep their existing tools.
- **Git 协作** lists registered worktrees, assigned Workers, tasks, shared
  paths and local changes. Compare two live or accepted patches side by
  side. Each snapshot covers the entire checkout. Use **发送请求** or the
  Worker tool `request_collaboration` to coordinate with another reporting
  Worker without transferring task ownership. Choose an idle Worker and answer pending
  questions in the inbox before sending a coordination request.
- **预览合并** checks an accepted commit against the project checkout with
  `git merge-tree --write-tree`. Resolve any conflicts in the source branch.
  The source must be a separate worktree, clean at acceptance and still on
  the accepted revision. Both worktrees must be clean at merge time. After
  **确认合并到本地**, the service checks the preview again and merges the
  approved commit locally, allowing fast-forward or a merge commit. Configure
  Git author identity for merge commits. No push or branch cleanup runs.
- **效率统计** groups accepted tasks by Agent or model and filters by role.
  Execution time accumulates while a task is doing, including time between
  service restarts. Pauses and review time are excluded. A single submission
  without rework counts as a first pass. Both automatic and manual returns
  count as rework. The final assignee receives completion credit. Each
  contributor retains their own execution time across reassignments.
  Historical tasks without recorded acceptance stay out
  of the averages. Project input and output sum current session counters,
  including archived sessions. Cache reads and writes are separate.
  Deleted sessions and earlier counters lost to resets cannot be recovered.

Back up `memory.json`, `activity.json` and `accepted-*.json` under
`.agent-team/projects/<project-id>/` in the service data directory with
the board. Older builds ignore these files. Changes made while running
an older build lack activity history.

### Agent coordination

In **团队配置**, turn on **Agent 自主协调** and apply the settings to the
project. It is off by default. The policy applies to active automatic plans.
Pausing the project or plan suspends further automatic recovery.

- Workers can use `request_role_help` to ask another role for advice.
  A temporary session occupies a free project slot for up to three minutes.
  The original Worker keeps the task. If a running Worker stops reporting
  progress, the Lead receives one reminder per quiet period (default 30 minutes).
- Set **失败重试上限** to 0–3 (default 1). Failed starts back off in 30-second
  increments. Execution errors and interrupted assignments can resume in
  the same session. Stopped turns and pending user decisions stay with you.
- With **允许自动改派**, exhausted retries or `request_handoff` can transfer
  the task once to a fresh Worker of the same role. The new Worker uses the
  existing checkout and receives the handoff summary. Pick **备用模型** to
  switch on a quota pause, or leave it empty to wait for the original model.
  If the replacement fails, the task needs manual attention.
- After a restart, the service checks unfinished assignments and marks
  interrupted consultations as failed. Inspect **Agent 状态 → 协调与恢复** or
  the task board for the latest advice, retry count and session links.
  Task acceptance, merging and dependency requirements still apply.

### Project checks and acceptance

Open **测试验收** in the project workbench. Pick a script from the
root `package.json` or the built-in Node test runner. **添加检查** lets
you name it, set a timeout of 1–1800 seconds and choose **自动执行**.
Use **保存配置**, then **试跑** to check the command in the project root.
You can stop the run and inspect its exit code and output. A trial never
counts as evidence for a task. Actual reviews run in the Worker checkout,
which needs the same scripts and their dependencies. Package scripts use
`node --run <name>` and skip npm's pre/post hooks. Git whitespace and
server presets remain required. A project check with **自动执行** off
can be skipped, but a failed run still needs attention.

- **手动模式** is the default. You decide each task even when tests,
  independent review and rework run automatically.
- **监督模式** accepts eligible tasks automatically. High-priority
  objectives and tasks selected in **指定关键任务** require your decision.
- **自主模式** accepts eligible intermediate steps. Open the last
  submission to review the original requirement and prior deliveries,
  then choose **验收整体需求**. Standalone and explicitly marked tasks
  still need your decision.

The last two modes enable **提交后自动验收**. Switching it off in
either settings view restores manual acceptance. A submission must
pass the required checks and any configured AI review. Missing or
incomplete criteria, reported issues and open decisions keep the task
in human review. Independent code tasks still require a confirmed local
merge before downstream work begins.

### Task review

Open a **待审查** item from the project or inbox. The panel shows the
worker's report, the worktree changes, and the latest result per check.
With more than one available check, **运行全部** runs them in sequence.
Failures remain visible when a different check passes. Rerunning one
check replaces only its own result. Normal acceptance requires all
required checks to pass on the current checkout. **退回修改** requires feedback and
sends it to the original reporting worker, moving the task back to doing.
**验收通过** requires confirmation. Missing, failing, cancelled, interrupted
and stale checks require explicit manual acceptance. No merge or push occurs.

**Automatic checks and independent review** are shared between 测试验收
and 团队配置. Enable them for future submissions or use 启动自动验收
on an existing review. The service runs required checks sequentially, queuing submissions that share a checkout. With an
AI role selected, a separate session receives the task, Worker report,
check summaries and worktree diff after checks pass. 仅运行检查 skips AI.
The review session uses the role's model, effort and instructions, and
is archived when it finishes. The project mode determines who accepts the task.

自动返工上限 allows 0–3 automatic returns per task. Failed checks or a
reviewer's change request send the relevant log or findings to the
original Worker for another submission. Project dispatch pauses and
capacity limits also apply to automatic rework. The task board shows
progress while the inbox surfaces items needing a person. Use 接管验收 to
stop automation for that submission. Changed code, an invalid verdict,
a service interruption or exhausted retries leave the task for manual
review. Open the review panel to read feedback history or rerun automation.

Workers can still call `finish_task` with just a summary for a single
assignment. Use `objective_id` when working on several objectives and
`task_id` to select one of several ongoing tasks in the same objective.
Only use `all_tasks = true` for a report covering every ongoing task
assigned to the worker in the selected objective.

For a structured handoff, include a `delivery` object in `finish_task`.

```json
{
  "summary": "The filter now retains the active selection.",
  "delivery": {
    "criteria": [{ "text": "Selection survives a reload", "passed": true }],
    "issues": [],
    "url": "http://localhost:5173/search",
    "before": "screenshots/before.png",
    "after": "screenshots/after.png"
  }
}
```

List known issues and unfinished work in `issues`. Links and screenshots
are optional. Use HTTP(S) links or checkout-relative PNG, JPEG or WebP
images up to 2 MiB each. The service snapshots local images when the
Worker reports. Linked images and previews require the original server
to remain available. Open **交付预览** on a completed task in **任务看板**
to see the accepted report, attachments, check logs and AI summary.
Earlier tasks without a saved report have no preview.

The built-in check runs `git diff --check` on tracked changes. It checks
whitespace. To offer another executable for a trusted
repository, add a preset to the service's private `config.toml` and restart.

```toml
[[review.checks]]
name = "Unit tests"
root = "/absolute/path/to/main/checkout"
command = ["node", "--test", "tests/unit.test.mjs"]
timeout_seconds = 120
```

Each name must be unique. Use `node` for the server's Node executable or
specify an absolute executable path. The timeout is 1–1800 seconds.
The browser selects an ID. The service resolves the worker directory and
checks its Git worktree registration against the configured project root.
The service launches checks under its own account with a reduced environment.
Package scripts may invoke a shell.
They **can execute code from the checkout**, outside the Codex sandbox.
Give presets only to trusted projects, keep service configuration outside
worker-writable directories, and avoid putting secrets in command arguments
or output. Output is capped and common credential patterns are masked.

Independent tasks compare against the commit used to create the worktree.
New assignments in the main checkout record HEAD at dispatch, so the diff
includes commits made during the task. Shared directories can include other
authors' edits and commits. Older assignments without a baseline use HEAD.
Other linked worktrees compare against the merge base with the project HEAD.
The fingerprint covers the checkout, revision, branch, staged changes,
unstaged content and non-ignored untracked files. Generated files ignored
by Git are outside this check. Large or unsupported trees require manual
review. Checks run only on request. Refresh, rerun, or reopen the task
after edits. The service verifies the fingerprint again on submission.

Review records and active task IDs live under `.agent-team/reviews/` in
the service data directory. The objective TOML and existing WebSocket
frames are unchanged. Back up this directory alongside the board for
recovery. Older versions ignore review records. Do not downgrade with
pending reviews because older leads can close them. A restart leaves an
unfinished check interrupted and never relaunches it.

### Environment

| Variable                       | Default     | Meaning                                 |
| ------------------------------ | ----------- | --------------------------------------- |
| `AGENT_TEAM_PORT`              | `9800`      | HTTP + WebSocket port                   |
| `AGENT_TEAM_HOST`              | `127.0.0.1` | Address the server listens on           |
| `AGENT_TEAM_BASE_DIR`          | cwd         | Where `.agent-team/` is stored          |
| `AGENT_TEAM_WEB_DIR`           | bundled     | Where the built UI is served from       |
| `AGENT_TEAM_DEBUG`             | unset       | `1` logs raw CLI payloads               |
| `AGENT_TEAM_CLAUDE_EXECUTABLE` | the SDK's   | The `claude` binary Claude sessions run |

State (workspaces, `history.db` and its search index, projects and their
boards, debug snapshots) lives under `.agent-team/` in the base directory.

## Available models

The model list is maintained by hand in
[`service/src/config/presets.ts`](service/src/config/presets.ts) — ids, labels, backend,
which reasoning-effort levels each one accepts, the default effort, for
Codex the context window and fast service tier, and for Cursor the model
parameters effort and fast mode are sent as. Adding a model means adding
an entry there **and** making sure the CLI on your `PATH` is new enough to
know the id.

A `[1m]` suffix selects the large context window: for Claude it is part of
the model id the CLI accepts; for Codex (`gpt-6-astra[1m]`, `gpt-5.6-*[1m]`)
the id is stripped and the 872K window is set through `model_context_window`.
The numbers come from `~/.codex/models_cache.json`.

Cursor models are `cursor/` + the id in Cursor's catalog
(`Cursor.models.list()`, which also lists each model's parameters and
default variant); the prefix keeps them apart from the Claude and GPT ids
that catalog shares.

Agent identities (name, avatar, colour) are presets in the same file.

## Running it as a service

`scripts/start-server.sh` builds a `PATH` that works under systemd. A user unit
is enough:

```ini
[Service]
ExecStart=%h/workspace/agent-team/scripts/start-server.sh
Restart=always
```

For LAN or proxy deployments, follow [Access and upgrades](#access-and-upgrades).

To redeploy from inside a session — an agent working on this repo cannot
restart the server mid-turn without killing itself —
`scripts/deploy-deferred.sh [seconds]` builds and restarts after a delay,
detached from the caller; it logs to `~/.cache/agent-team-deploy.log`.

## Layout

```
service/src/     Node server
  server/        HTTP + WebSocket, auth, uploads, quota
  session/       one adapter per backend (claude.ts, codex.ts, cursor.ts)
  workspace/     message list, event aggregation, persistence, search
  project/       project leads, worker sessions, objectives, the panel's MCP tools
  config/        config.toml, agent + model lists (presets.ts, hand-maintained)
  browser/       bundled chrome-devtools CLI setup, skill sync, Unix-socket CDP proxy
  repo/          git status, PR lookups, directory completion
webview/src/     React UI (Vite)
  state/         WebSocket client and client-side aggregation
  chat/          transcript rendering, markdown, input helpers
  panels/        the side panels: agents, files, background work
  project/       the objectives board and dependency graph
  sidebar/ workspace/ viewport/ dev/ fonts/
scripts/         start script, deferred deploy, Mac->Linux browser bridge, SDK capture +
                 smoke tests, demo seed, font and file-icon import
skills/          skills bundled for agent sessions (browser-control)
.claude/         CLAUDE.md + skills: the rules and playbooks agents load when working here
```

## License

[Apache-2.0](LICENSE)
