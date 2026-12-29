# Hienteam development plan

**Draft for the fork at `70b32e5`.** The first user is one developer managing several projects from a
Windows workstation. Keep the existing web and mobile clients. Use Codex for the first live trial and
keep the other adapters working. Revisit these choices after the trial.

The first release should answer three questions from one place. Which worker needs me? Which decision
is open? What work is ready to inspect? The next release should show what was actually checked before
the developer accepts a change.

## 1. First milestone — project home and a cross-project inbox

Open [project home](../webview/src/project/ProjectHome.tsx) on the last selected live project.
Show active objectives with their task progress, team sessions with agent status and pending
items scoped to the current project. On phones, show the team first. Keep cross-project items
in the global inbox. Use the board's dependency and progress rules, excluding dropped tasks
and showing a dash for objectives without tasks. The overview initially shows six objectives
and three team sessions, with controls to expand each list.

Use `?project=<id>` to link to a project and preserve `?ws=<id>` for direct session links.
Opening the overview leaves unread counts and drafts intact. Independent sessions and archived
conversations remain accessible through the session directory.

Build this entirely in the webview. The [server](../service/src/server/server.ts) already sends
workspaces and projects on connection. The [workspace reducer](../webview/src/state/workspaceReducer.ts)
and [project reducer](../webview/src/state/projectReducer.ts) keep them current. Derive the inbox from
these snapshots, including after reconnect. No new API, database, transcript scan or polling.

### First three changes, in order

1. **Derive the list.** Write failing tests for a pure selector, then implement it beside the
   [board helpers](../webview/src/project/board.ts). Return three groups in the following order.
   - **Reply** — one row per active worker workspace with `awaitsUser === true`. Show the project
     and session name. The [scheduler](../service/src/project/worker-scheduler.ts) infers this from a
     quiet worker that ended a turn without successfully finishing its task. A flag can be a false
     positive. Avoid inventing a question or inferring one from unread counts or background activity.
   - **Decide** — one row per objective decision without an outcome. Show the actual question.
   - **Review** — one row per task in `review`. Show the task text and its worker when available.
     [Worker reports](../service/src/project/worker-reports.ts) select one task or an explicit
     batch in one objective. Count each review even if another task is still in progress.
2. **Make each row actionable.** Add one count and entry in the [sidebar](../webview/src/sidebar/Sidebar.tsx),
   available in its phone drawer too. Keep the existing session rows clean. Reply opens the original
   [workspace](../webview/src/shell/useWorkspaceNavigation.ts). Decide and Review open the right
   [board](../webview/src/project/BoardPage.tsx) with the objective selected. Pass an explicit target
   through [AppOverlays](../webview/src/shell/AppOverlays.tsx) ahead of the current session's default.
   Clear it on close and handle a second target in the same project. A decision opens its own
   question and editable answer. Only confirmation records the outcome and notifies participants.
3. **Exercise real state changes.** Test new snapshots, repeated updates, deletion, archive, reconnect
   and two clients. Keep the last list visibly stale while disconnected. Distinguish initial loading,
   an empty inbox and unreadable objectives. Recheck the target on click. If it vanished, refresh
   the list and keep the current conversation open.

Only include unarchived projects and workspaces. For board rows include readable, unarchived
`active` objectives, even when a dependency blocks work. Exclude deferred objectives and the separate
issue tracker for this release. Key replies by workspace ID and board rows by kind, project, objective
and item ID. Sort newest activity first within a group, with a stable key to break ties.

### Acceptance walkthrough

- [x] Establish the Windows baseline on Node 26 with `npm ci`. On `70b32e5`, the build, type checks,
      ESLint and 775 webview tests passed. Prettier flagged 433 files in the CRLF checkout.
      The service suite had 121 failing tests, 734 passing and 45 skipped.
- [ ] Record the same baseline on Ubuntu using the [CI workflow](../.github/workflows/ci.yml).
- [x] Run `npm run dev:ui` and open `/?mock` on the printed local URL. The original
      [fixture](../webview/src/dev/mockData.ts) yields **0 replies, 5 decisions and 1 review**.
      The same decision ID occurs in several objectives. All five questions must remain distinct.
- [x] Add a second project with a waiting worker in a test fixture. The count goes from 6 to 7.
      Opening the worker leaves 7. A replacement `workspace_updated` without the flag restores 6.
      Replaying the same update or reconnecting preserves 6. Resolving one decision brings it to 5.
- [x] On desktop and at 390 px wide, reach any target from the open sidebar in two selections.
      Verify keyboard navigation, Escape and focus return, preserved drafts, and a review whose worker
      has disappeared. No background history loads or model calls are needed to assemble the list.

## 2. Before the first live trial — local start and execution permissions

These checks can proceed independently of the inbox. Keep the trial on a disposable repository until
both the service and the agent have been tested. A separate data directory alone still allows
[browser setup](../service/src/browser/setup.ts) and [quota checks](../service/src/server/quota.ts)
against the user's profile.

1. **Isolate development.** [Run the local demo](../README.md#local-demo-with-a-real-server)
   with `npm run dev:demo`. It uses a fresh base directory, a disposable profile and an ephemeral
   port on `127.0.0.1`. Simulated sessions exercise the actual server, worker reports and history.
   On Windows, the two-client reply-to-review walkthrough passed with four worktrees under a
   path containing spaces, brackets and Chinese characters. Restart restored the report and
   review on the same port. Normal exit removed the temporary data. Keep real CLI cancellation,
   Linux socket behavior and the live Codex trial separate from this check.
2. **Protect remote access.** [Access and upgrades](../README.md#access-and-upgrades) describes
   the new loopback default, explicit LAN binding and proxy configuration. HTTP and WebSocket tests
   cover anonymous local access, missing or sample credentials, bad reloads, expiry and rotation.
   An isolated Edge walkthrough verified sign-in and recovery after a password change. External
   TLS termination and a real remote client still need a deployment check.
3. **Constrain agent execution.** [Codex execution](../README.md#codex-execution) defaults to
   workspace writes. The service checks the returned sandbox on start and resume, denies escalation
   and limits panel actions. Tests include model changes, retries and legacy session state.
   In a disposable profile with a local model stub, Codex 0.177.3 accepted the restricted turn
   and returned the requested sandbox on start and resume. On Windows, a separate unelevated CLI
   sandbox wrote within the temporary workspace and returned `EPERM` outside it. With no Windows
   sandbox configured, Codex reported read-only. Verify the target deployment and network boundaries
   before a live trial. Claude, Cursor and agy require separate checks.

**Trial exit.** One lead and two workers handle a small task with a question and a code change.
Confirm the inbox follows a reply and a report across a reconnect. Verify an out-of-scope write is
denied in restricted mode. Record intervention count, elapsed time, missing or false inbox rows and
reported usage. Keep acceptance and merging manual.

## 3. Task review

[Task review](../README.md#task-review) is available in the objective detail panel and the inbox.
An isolated Edge walkthrough with a desktop and a mobile client covered a failing whitespace
check, an edit without a commit, an expired result, a passing rerun, return to the original worker,
resubmission and explicit acceptance. The demo uses simulated agents. A workspace with a real
model account and an external CI system remains outside that walkthrough.

Acceptance criteria

1. **Run a check on demand.** Let the developer select a trusted check for a particular task and
   worktree. Show the revision, working-tree fingerprint including uncommitted files, command,
   exit status, duration and redacted output. Handle cancellation, timeout and missing tools.
   Invalidate the result when the checkout changes, including during a run.
2. **Keep the report independent.** Preserve `finish_task` and the existing `review` state. A report
   can also mean work was called off. A missing, stale or failed check must remain visible. Give
   the developer a way to send findings to the original worker for a fresh attempt. Only the
   developer accepts the result. No automatic merge, push or deployment.
3. **Validate recovery.** Try a failing test, repair, rerun, then edit the same file without changing
   HEAD. The previous pass must become stale. A duplicate report or restart must never start a
   second check. Handle removed objectives and reused worktrees without attaching old results to
   new work. The [objective service](../service/src/project/objective-service.ts) now keeps
   completed objectives and their dependency links. Active objectives with all tasks finished
   wait for outstanding decisions before releasing downstream work.

## 4. Expand automation only after measuring the trial

- **Usage and limits.** Reconcile per-session counters against recorded turns. Separate token usage,
  context occupancy and account quotas. Show unknown costs explicitly. Test retries, account changes
  and reconnects for double counting before adding budgets or model routing.
- **Scheduling and Git.** Plans can opt into dependency-based dispatch with a project-wide
  concurrency limit, existing start spacing and per-project acceptance settings. Team templates configure the
  Worker profiles for new plans. Shared checkouts record the starting commit at dispatch.
  For independent plans, run two code tasks in separate worktrees and accept both. Verify that
  merging one leaves the dependent blocked, merging both releases it with both commits, and a
  direct report needs no merge. Restart with a pending merge, return a changed revision for
  review, and verify that reclaiming an idle checkout preserves its branch and accepted patch.
- **[Agent coordination](../README.md#agent-coordination).** Enable recovery for a project and
  request a peer opinion with and without a spare slot. Restart during a consultation, then
  check that the slot is released. Test failure before dispatch, an interrupted execution,
  a quota pause and a voluntary handoff. Verify the same checkout, progress and latest advice
  reach a single replacement. A repeated idle notification must never start a second Worker.
  Confirm manual stops remain stopped and one stalled interval prompts the Lead only once.
- **Project activity.** Follow [the timeline](../README.md#project-activity)
  while a second client starts a plan and returns a failed check for rework.
  Leave the overview, complete an assignment, and return. Compare the catch-up
  view with today's deliveries. Review the weekly Markdown handoff, reload and
  confirm that a pending merge only counts after integration. A failed dispatch
  should leave the previous review intact and add no execution event.
- **Plan changes.** Pause just one of two automatic plans. Reorder its queue, replace a role
  and add a prerequisite from the board. Check that a second client cannot apply an older
  draft. Replan after a failed dispatch and inspect the proposed edits before applying them.
  Review an already delivered dependency through a new task. The old receipt must still be
  readable. Resume the plan and confirm that only ready steps run, including after restart.
- **Automatic review.** A project can run configured tests and independent AI review on submission.
  The original Worker can receive up to three automatic returns. Developers can take over a review.
  Recheck the checkout before acting on review feedback.
- **[Project checks and acceptance](../README.md#project-checks-and-acceptance).** Save a project script,
  trial it and confirm a failed run shows its output. Compare manual, supervised and autonomous
  handoffs. Verify that missing criteria and known issues require a decision. Check the final
  requirement against earlier delivery previews and verify a restart preserves the reports.
  A worktree must stay pending until a separate merge confirmation.
- **Project collaboration.** The workbench combines searchable manual entries, settled decisions,
  objective context and Markdown notes. Test pinning an API convention before starting a Worker,
  editing it from another client, then retrieving the update and sending a request to a peer.
  Compare accepted task snapshots with live worktrees. Verify that an overlapping file is flagged
  before preview, conflicts block confirmation, and changing either revision invalidates a preview.
  Successful local merges require an explicit action after acceptance.
- **Efficiency.** Compare accepted tasks by Agent or model within a role. Check timed execution,
  manual and automatic rework, first-pass rate and session token totals across restarts. Keep
  partial historical records separate from measured durations and project-wide usage.

## Delivery and rollback

Keep the inbox removable as a webview-only change. For later protocol or storage changes, review
old-client behavior, backups, migration and rollback before implementation. Keep automation opt-in
and retain the manual path. Test with fakes and recorded SDK fixtures first. Run targeted Vitest
suites during development and the [CI checks](../.github/workflows/ci.yml) before integration.
Record mock, live, Windows and Linux results separately.
