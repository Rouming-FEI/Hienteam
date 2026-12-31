import * as http from "http";
import type { AddressInfo } from "net";
import * as os from "os";
import * as fs from "fs";
import * as path from "path";
import { spawn } from "child_process";
import { WebSocketServer, WebSocket } from "ws";
import type { SearchFilters } from "../../../shared/protocol/client";
import type { ServerMessage, SystemStatusMessage } from "../../../shared/protocol/server";
import { WorkspacePersistence } from "./persistence";
import { StreamLog } from "../workspace/stream-log";
import { RuntimeMonitor, cursorConfigured } from "./health";
import { awaitingReply } from "../project/worker-scheduler";
import {
  Workspace,
  WorkspaceCallbacks,
  type ProjectLink,
  type WorkspaceInfo,
} from "../workspace/workspace";
import {
  deleteWorkspaceState,
  loadAll,
  loadWorkspaceMessages,
  historyFile,
  historyIndexFile,
  closeHistory,
  isLoggedEvent,
  loadSettings,
  saveSettings,
  RuntimeSettings,
} from "../workspace/state";
import {
  loadConfig,
  AppConfig,
  effectiveAccount,
  isVoiceEnabled,
  pickFailoverAccount,
  taskCheckIntervals,
} from "../config/config";
import {
  AGENT_PRESETS,
  MODEL_OPTIONS,
  backendForModel,
  effortLevelsForModel,
} from "../config/presets";
import type { CommandInfo } from "../session/claude";
import { HostRegistry, LocalHost } from "../session/host";
import { DemoHost } from "../session/demo";
import { resolveWorkspacePath } from "../repo/dirs";
import { GitScanner } from "../repo/scanner";
import { HistoryService, sidebarHits, type SearchHit } from "../workspace/history-service";
import { SocketRouter, stripEventsInnerEvents } from "./socket-router";
import { ProjectManager, type ProjectHost } from "../project/manager";
import { BrowserController } from "../browser/setup";
import { Auth, listenHost, sameAuth, validateAccess } from "./auth";
import { mergeLocalCommands } from "./commands";
import { HttpHandler } from "./http";
import { QuotaMonitor } from "./quota";
import { SystemMonitor } from "./system";
import { buildWorkspaceVoiceContext } from "./voice";

// Protocol-level ping cadence; a client that misses one round is dropped.
const HEARTBEAT_INTERVAL_MS = 30_000;

export class Server {
  private httpServer: http.Server;
  // The port it listens on, once it does: the one the system chose for 0.
  readonly listening: Promise<number>;
  private wss: WebSocketServer;
  private workspaces = new Map<string, Workspace>();
  private uiClients = new Map<WebSocket, number>();
  private readonly host: string;
  private config: AppConfig;
  private baseDir: string;
  private statusTimer: ReturnType<typeof setInterval> | null = null;
  private branchTimer: ReturnType<typeof setInterval> | null = null;
  private commands: CommandInfo[] = mergeLocalCommands([]);
  private readonly persistence: WorkspacePersistence;
  private readonly logs: StreamLog;
  private readonly monitor: RuntimeMonitor;
  private readonly viewing = new Map<WebSocket, string>();
  private readonly sockets: SocketRouter;
  private uploadsDir: string;
  private hostRegistry: HostRegistry;
  private quotaTimer: ReturnType<typeof setInterval> | null = null;
  private defaultAccount: string | null = null;
  private startTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private lastAccountSwitchAt = 0;
  private archiveTimer: ReturnType<typeof setInterval> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  // Clients that answered the last protocol-level ping. Mobile browsers drop
  // sockets without a close frame (screen off, network switch); without this
  // the server keeps writing into a dead socket forever.
  private alive = new WeakSet<WebSocket>();
  private auth: Auth;
  private http: HttpHandler;
  private quota: QuotaMonitor;
  private system = new SystemMonitor();
  private git: GitScanner<Workspace>;
  private projects: ProjectManager;
  private history: HistoryService;
  private browser?: BrowserController;

  constructor(
    port: number,
    baseDir: string,
    webDir: string,
    private readonly options: { demo?: boolean } = {},
  ) {
    this.baseDir = baseDir;
    this.host = options.demo ? "127.0.0.1" : listenHost(process.env.AGENT_TEAM_HOST);
    this.config = loadConfig(baseDir, options.demo ? {} : process.env);
    validateAccess(this.host, this.config.auth);
    this.history = new HistoryService(historyIndexFile(baseDir), historyFile(baseDir));
    this.monitor = new RuntimeMonitor(baseDir);
    this.logs = new StreamLog(baseDir, () => this.config.server);
    this.persistence = new WorkspacePersistence(
      baseDir,
      this.workspaces,
      () => this.history.changed(),
      () => this.broadcastSystemStatus(),
    );
    this.uploadsDir = path.join(baseDir, "uploads");
    if (!fs.existsSync(this.uploadsDir)) fs.mkdirSync(this.uploadsDir, { recursive: true });
    const settings = loadSettings(baseDir);
    this.defaultAccount = settings.defaultAccount ?? null;
    if (this.defaultAccount && !this.config.accounts[this.defaultAccount]) {
      this.defaultAccount = null;
    }
    // The SDK only reports its slash commands once a Claude session runs a
    // turn; until then (and forever on codex-only teams) the list would be
    // empty, so start from the last one seen.
    this.commands = mergeLocalCommands(settings.commands ?? []);
    this.hostRegistry = this.initHosts();
    this.auth = new Auth(() => this.config.auth);
    this.quota = new QuotaMonitor(
      () => this.config.accounts,
      undefined,
      () => this.hasAgyAgents(),
    );
    this.git = new GitScanner(
      () => [...this.workspaces.values()].filter((w) => !w.isArchived),
      (w) =>
        this.broadcastUI({ type: "workspace_git_update", workspaceId: w.id, git: w.git, pr: w.pr }),
      {
        checkPullRequests: !options.demo,
        intervalMs: (workspace) => {
          for (const agent of workspace.agents.values()) if (agent.session.isRunning) return 0;
          if (!this.uiClients.size) return 300_000;
          for (const id of this.viewing.values()) if (workspace.id === id) return 0;
          return Date.now() - workspace.lastActivityAt < 3600_000 ? 15_000 : 60_000;
        },
      },
    );
    this.projects = new ProjectManager(
      baseDir,
      this.projectHost(),
      options.demo ? [] : this.config.reviewChecks,
    );
    this.sockets = new SocketRouter({
      demo: options.demo,
      projects: this.projects,
      workspaces: this.workspaces,
      uploadsDir: this.uploadsDir,
      remoteUploads: () => this.config.server.remote_uploads_url,
      ensureLoaded: (w, notify) => this.ensureLoaded(w, notify),
      unarchive: (w) => this.unarchiveWorkspace(w),
      persist: (id) => this.persistence.schedule(id),
      reply: (ws, msg) => this.sendJson(ws, msg),
      broadcast: (msg) => this.broadcastUI(msg),
      viewWorkspace: (ws, id, refresh) => this.viewWorkspace(ws, id, refresh),
      createWorkspace: (ws, msg) =>
        this.createWorkspace(ws, msg.name, msg.path, msg.hostId, msg.projectName),
      createProject: (ws, msg) => this.createProject(ws, msg.name, msg.path, msg.model),
      deleteWorkspace: (id) => this.deleteWorkspace(id),
      archiveWorkspace: (id) => this.archiveWorkspace(id, false),
      addAgent: (ws, msg) =>
        this.addAgent(
          ws,
          msg.workspaceId,
          msg.name,
          msg.model,
          msg.avatar,
          msg.color,
          msg.permissionMode,
          msg.account,
          msg.effort || undefined,
        ),
      removeAgent: (id, agentId) => this.removeAgent(id, agentId),
      abortAgent: (id, agentId) => this.abortAgent(id, agentId),
      setDefaultAccount: (ws, account) => this.setDefaultAccount(ws, account),
      search: (query, filters) => this.search(query, filters),
      restartServer: () => this.restartServer(),
    });
    if (!options.demo) {
      this.browser = new BrowserController(baseDir, {
        skipGlobalSideEffects: Boolean(process.env.VITEST),
      });
      void this.browser.init(this.config.browser).catch((e: unknown) => {
        console.error("[browser] setup failed:", e instanceof Error ? e.message : String(e));
      });
      this.watchConfig();
    }

    this.http = new HttpHandler({
      auth: this.auth,
      webDir,
      uploadsDir: this.uploadsDir,
      baseDir,
      cwdOf: (id) => this.workspaces.get(id)?.cwd,
      prBaseOf: (id) => this.workspaces.get(id)?.pr?.base,
      projectOf: (id) => this.projects.paths(id),
      notesOf: (id) => {
        const project = this.workspaces.get(id)?.projectLink?.projectId;
        return project && this.projects.paths(project)?.notesDir;
      },
      voiceConfigOf: () => this.config.voice,
      voiceContextOf: (id) => {
        const ws = this.workspaces.get(id);
        return ws ? buildWorkspaceVoiceContext(ws) : undefined;
      },
      workspacesOf: () =>
        [...this.workspaces.values()].map((w) => ({
          id: w.id,
          cwd: w.cwd,
          hostId: w.hostId,
          archived: w.isArchived,
        })),
      rootsOf: (id) => {
        const ws = this.workspaces.get(id);
        if (!ws) return [];
        const projectId = ws.projectLink?.projectId;
        if (!projectId) {
          return [
            {
              workspaceId: ws.id,
              cwd: ws.cwd,
              branch: ws.git?.branch ?? null,
              isPrimary: true,
            },
          ];
        }
        const siblings = [...this.workspaces.values()].filter(
          (w) => w.projectLink?.projectId === projectId && (w.archivedAt == null || w.id === ws.id),
        );
        return siblings.map((w) => ({
          workspaceId: w.id,
          cwd: w.cwd,
          branch: w.git?.branch ?? null,
          isPrimary: w.id === ws.id,
        }));
      },
      demo: options.demo,
      reviews: this.projects.reviews,
      exportPending: () => this.persistence.exportPending(),
      changeTask: async (request) =>
        request.action === "collaboration"
          ? {
              action: request.action,
              ...(await this.projects.collaborate(request.projectId, request.request)),
            }
          : this.projects.changeTask(request),
    });
    this.httpServer = http.createServer((req, res) => this.http.handle(req, res));
    this.wss = new WebSocketServer({
      server: this.httpServer,
      verifyClient: (info: { req: http.IncomingMessage }, done: (ok: boolean) => void) => {
        void this.http.authorizeSocket(info.req).then(
          (ok) => done(ok),
          () => done(false),
        );
      },
      // History pages and stream events are highly repetitive JSON; deflate
      // cuts them several-fold, which matters most on mobile links.
      perMessageDeflate: { threshold: 1024 },
    });
    this.wss.on("connection", (ws, req) => this.onConnect(ws, req));
    this.heartbeatTimer = setInterval(() => this.sweepDeadClients(), HEARTBEAT_INTERVAL_MS);

    this.restoreState();
    // The search index catches up with the history in the background.
    this.history.changed();
    this.statusTimer = setInterval(() => this.broadcastSystemStatus(), 3000);
    this.branchTimer = setInterval(() => {
      void this.git.scan();
    }, 3000);
    void this.git.scan();
    if (!options.demo) this.quotaTimer = setInterval(() => this.refreshQuotaIfStale(), 60_000);
    this.sweepArchives();
    this.archiveTimer = setInterval(() => this.sweepArchives(), 3600_000);

    const host = this.host;
    this.listening = new Promise((resolve) =>
      this.httpServer.listen(port, host, () => {
        const bound = (this.httpServer.address() as AddressInfo).port;
        console.log(
          `Agent Team server listening on http://${host.includes(":") ? "[" + host + "]" : host}:${bound}`,
        );
        resolve(bound);
      }),
    );
  }

  private initHosts(): HostRegistry {
    const registry = new HostRegistry();
    if (this.options.demo) {
      registry.register(new DemoHost());
      return registry;
    }
    for (const [id, cfg] of Object.entries(this.config.hosts)) {
      registry.register(new LocalHost(id, cfg.label, this.config.codex.sandbox));
    }
    console.log(
      `Hosts: ${registry
        .getAll()
        .map((h) => `${h.id} (${h.type})`)
        .join(", ")}`,
    );
    return registry;
  }

  private hasAgyAgents(): boolean {
    for (const ws of this.workspaces.values()) {
      if (ws.isArchived) continue;
      for (const a of ws.agents.values()) if (backendForModel(a.info.model) === "agy") return true;
    }
    return false;
  }

  private refreshQuotaIfStale(): void {
    if (!this.options.demo && this.uiClients.size > 0) this.quota.refreshIfStale();
  }

  private viewWorkspace(ws: WebSocket, id: string | null, refresh = false): void {
    const workspace = id && this.workspaces.get(id);
    if (!workspace || workspace.isArchived) {
      this.viewing.delete(ws);
      return;
    }
    this.viewing.set(ws, workspace.id);
    if (refresh) this.git.requestPrRefresh(workspace.cwd);
    void this.git.scan();
  }

  private getSystemStatus(): SystemStatusMessage {
    return {
      type: "system_status",
      ...this.system.snapshot(),
      quota: this.quota.entries,
      health: {
        ...this.monitor.snapshot(
          this.config,
          this.workspaces.values(),
          this.startTimers.size,
          this.options.demo,
        ),
        connections: this.uiClients.size,
        build: this.http.buildId(),
        saves: this.persistence.status(),
        index: this.history.status(),
        git: this.git.stats,
        logs: this.logs.stats,
      },
    };
  }

  private broadcastSystemStatus(): void {
    if (this.uiClients.size === 0) return;
    this.broadcastUI(this.getSystemStatus());
  }

  // settings.json holds several independent values; patch rather than
  // overwrite so one writer does not wipe the others.
  private updateSettings(patch: Partial<RuntimeSettings>): void {
    saveSettings(this.baseDir, { ...loadSettings(this.baseDir), ...patch });
  }

  private activeClient(ws: WebSocket): boolean {
    if (ws.readyState !== WebSocket.OPEN) return false;
    if ((this.uiClients.get(ws) ?? 0) > Date.now()) return true;
    this.uiClients.delete(ws);
    ws.close(1008, "Session expired");
    return false;
  }

  private sendJson(ws: WebSocket, msg: ServerMessage): void {
    if (this.activeClient(ws)) ws.send(JSON.stringify(msg));
  }

  private broadcastUI(msg: ServerMessage): void {
    const data = JSON.stringify(msg);
    for (const ws of this.uiClients.keys()) {
      if (this.activeClient(ws)) ws.send(data);
    }
  }

  private sweepDeadClients(): void {
    for (const ws of this.uiClients.keys()) {
      if (!this.activeClient(ws)) continue;
      if (!this.alive.has(ws)) {
        ws.terminate();
        continue;
      }
      this.alive.delete(ws);
      ws.ping();
    }
  }

  private onConnect(ws: WebSocket, req: http.IncomingMessage): void {
    this.uiClients.set(ws, this.auth.authenticatedUntil(req));
    this.alive.add(ws);
    ws.on("pong", () => this.alive.add(ws));
    // ws emits 'error' for frames it cannot parse (invalid UTF-8, bad
    // opcode); unhandled, that is an uncaught exception that kills every turn.
    ws.on("error", () => ws.terminate());
    if (!this.activeClient(ws)) return;

    ws.on("message", (raw) => {
      if (!this.activeClient(ws)) return;
      this.sockets.receive(ws, raw);
    });

    ws.on("close", () => {
      this.uiClients.delete(ws);
      this.viewing.delete(ws);
      this.sockets.inputs.disconnect(ws);
    });

    this.projects.showAllAwaiting();
    this.sendJson(ws, {
      type: "init",
      capabilities: { messageReceipts: true, viewWorkspace: true },
      buildId: this.http.socketBuild(req),
      workspaces: [...this.workspaces.values()].map((w) => this.listInfo(w)),
      config: {
        accounts: Object.keys(this.config.accounts),
        defaultAccount: this.defaultAccount,
        presets: AGENT_PRESETS,
        // Each with the effort levels /effort and add_agent accept for it.
        models: MODEL_OPTIONS.map((m) => ({ ...m, effortLevels: effortLevelsForModel(m.id) })),
        commands: this.commands,
        hosts: this.config.hosts,
        archiveAfterDays: this.config.workspace.archive_after_days,
        voiceEnabled: isVoiceEnabled(this.config),
      },
      hosts: this.hostRegistry.getAllInfo(),
      projects: this.projects.list(),
      issues: this.projects.issueSets(),
    });
    this.sendJson(ws, this.getSystemStatus());
    this.refreshQuotaIfStale();
  }

  private createWorkspace(
    ws: WebSocket,
    name: string,
    pathInput: string,
    hostId?: string,
    projectName?: string,
  ): void {
    const cwd = resolveWorkspacePath(pathInput ?? "");
    if (!cwd) {
      this.sendJson(ws, { type: "error", message: `Not a directory: ${pathInput}` });
      return;
    }
    // A workspace is a session of its folder's project (made, with its lead,
    // if the folder has none yet).
    this.projectAction(ws, () => {
      const project = this.projects.ensureFor(cwd, projectName);
      this.makeWorkspace(name, cwd, hostId, {
        projectId: project.id,
        role: "worker",
        unreported: true,
      });
    });
  }

  private makeWorkspace(
    name: string,
    cwd: string,
    hostId?: string,
    projectLink?: ProjectLink,
  ): Workspace {
    const resolvedHostId = hostId || this.hostRegistry.getDefault()?.id || "local";
    const id = genId("ws");
    const workspace = new Workspace(
      id,
      name,
      path.basename(cwd),
      resolvedHostId,
      cwd,
      this.hostRegistry,
      this.makeCallbacks(),
    );

    // Same-folder workspaces share the scanner's cache; seed from it so the
    // header has branch/PR info from the first frame.
    const cached = this.git.cached(cwd);
    if (cached) {
      workspace.git = cached.git;
      workspace.pr = cached.pr;
    }
    workspace.projectLink = projectLink;
    this.workspaces.set(id, workspace);
    try {
      this.persistence.flush(id);
      this.persistence.saveIndex();
    } catch (e) {
      this.workspaces.delete(id);
      this.persistence.forget(id);
      workspace.dispose();
      throw e;
    }
    this.broadcastUI({ type: "workspace_created", workspace: workspace.getInfo() });
    return workspace;
  }

  // Deleting a project's lead deletes the project; a worker leaves its
  // objectives.
  private deleteWorkspace(workspaceId: string): void {
    const ws = this.workspaces.get(workspaceId);
    if (!ws) return;
    const link = ws.projectLink;
    if (link?.role === "lead" && this.projects.get(link.projectId)) {
      this.projects.delete(link.projectId);
      return;
    }
    this.projects.forget(ws);
    this.removeWorkspace(workspaceId);
  }

  private removeWorkspace(workspaceId: string): void {
    const ws = this.workspaces.get(workspaceId);
    if (!ws) return;
    for (const id of ws.agents.keys()) this.cancelStart(workspaceId, id);
    ws.dispose();
    this.persistence.forget(workspaceId);
    this.logs.discard(workspaceId);
    this.workspaces.delete(workspaceId);
    deleteWorkspaceState(this.baseDir, workspaceId);
    this.history.changed();
    this.persistence.saveIndex();
    this.broadcastUI({ type: "workspace_deleted", workspaceId });
  }

  private addAgent(
    ws: WebSocket,
    workspaceId: string,
    name: string,
    model: string,
    avatar: string,
    color: string,
    permissionMode?: string,
    account?: string,
    effort?: string,
  ): void {
    const workspace = this.workspaces.get(workspaceId);
    if (!workspace) {
      this.sendJson(ws, { type: "error", message: "Workspace not found" });
      return;
    }

    try {
      if (account && !this.config.accounts[account]) {
        this.sendJson(ws, { type: "error", message: `Unknown account: ${account}` });
        return;
      }
      if (effort && !effortLevelsForModel(model).includes(effort)) {
        this.sendJson(ws, { type: "error", message: `${model} has no effort ${effort}` });
        return;
      }
      this.addAgentTo(workspace, name, model, avatar, color, permissionMode, account, effort);
    } catch (e) {
      this.sendJson(ws, {
        type: "error",
        message: `${e instanceof Error ? e.message : String(e)}`,
      });
    }
  }

  private addAgentTo(
    workspace: Workspace,
    name: string,
    model: string,
    avatar: string,
    color: string,
    permissionMode?: string,
    account?: string,
    effort?: string,
  ): void {
    const preset = MODEL_OPTIONS.find((m) => m.id === model);
    const backend = backendForModel(model);
    const agent = workspace.addAgent(
      name,
      model,
      avatar,
      color,
      {
        backend,
        effort: effort ?? preset?.effort,
        permissionMode: backend === "claude" ? (permissionMode ?? "bypassPermissions") : undefined,
        providerEnv: this.sessionEnv(model, account),
      },
      account,
    );
    const tools = this.projects.toolsFor(workspace);
    if (tools) workspace.agents.get(agent.id)?.session.setPanelTools?.(tools);
    this.persistence.flush(workspace.id);
    // With its runtime state (effort, the levels it takes), as agent_updated sends it.
    const entry = workspace.agents.get(agent.id);
    this.broadcastUI({
      type: "agent_added",
      workspaceId: workspace.id,
      agent: entry ? workspace.agentInfo(entry) : agent,
    });
  }

  // Long-lived OAuth token (from `claude setup-token`) for a named account;
  // the env var takes precedence over the locally logged-in credentials in
  // the spawned session, which is exactly the multi-account switch we want.
  private resolveAccountEnv(account?: string): Record<string, string> | undefined {
    const token = account ? this.config.accounts[account]?.oauth_token : undefined;
    return token ? { CLAUDE_CODE_OAUTH_TOKEN: token } : undefined;
  }

  private sessionEnv(model: string, account?: string): Record<string, string> | undefined {
    // agy runs on its own Google login.
    if (backendForModel(model) === "agy") return undefined;
    if (backendForModel(model) === "cursor") {
      const key = this.config.cursor?.api_key;
      return key ? { CURSOR_API_KEY: key } : undefined;
    }
    const resolved = effectiveAccount(account, this.defaultAccount, this.config.accounts);
    const provider = this.resolveProviderEnv(model);
    const acct = this.resolveAccountEnv(resolved);
    if (!provider && !acct) return undefined;
    return { ...provider, ...acct };
  }

  // Re-resolve credentials for every live session (after a config reload or a
  // default-account switch). Idle Claude sessions restart their query on the
  // next message, resuming the same session id under the new account.
  private reapplyAccountEnv(): void {
    for (const ws of this.workspaces.values()) {
      for (const entry of ws.agents.values()) {
        entry.session.setProviderEnv?.(this.sessionEnv(entry.info.model, entry.info.account));
      }
    }
  }

  private setDefaultAccount(ws: WebSocket, account: string | null): void {
    if (account && !this.config.accounts[account]) {
      this.sendJson(ws, { type: "error", message: `Unknown account: ${account}` });
      return;
    }
    this.defaultAccount = account;
    this.updateSettings({ defaultAccount: account });
    this.reapplyAccountEnv();
    this.broadcastUI({ type: "default_account", account });
  }

  // Polling survives the atomic rename-writes editors do, unlike fs.watch.
  private watchConfig(): void {
    const configPath = path.join(this.baseDir, "config.toml");
    fs.watchFile(configPath, { interval: 2000 }, () => {
      try {
        const next = loadConfig(this.baseDir);
        validateAccess(this.host, next.auth);
        if (
          (this.config.auth && !next.auth) ||
          this.config.codex.sandbox !== next.codex.sandbox ||
          JSON.stringify(this.config.reviewChecks) !== JSON.stringify(next.reviewChecks)
        ) {
          this.monitor.config = "restart";
          this.broadcastUI({
            type: "error",
            message:
              "config.toml reload rejected. Disabling login or changing the Codex sandbox or review checks requires a service restart. The previous settings are still active.",
          });
          return;
        }
        const changed = !sameAuth(this.config.auth, next.auth);
        this.config = next;
        this.monitor.config = "loaded";
        if (changed) {
          for (const ws of this.uiClients.keys()) ws.close(1008, "Authentication changed");
          this.uiClients.clear();
        }
      } catch {
        this.monitor.config = "invalid";
        this.broadcastUI({
          type: "error",
          message:
            "config.toml reload failed. Check the configuration. The previous settings are still active.",
        });
        return;
      }
      if (this.defaultAccount && !this.config.accounts[this.defaultAccount]) {
        this.defaultAccount = null;
        this.updateSettings({ defaultAccount: null });
        this.broadcastUI({ type: "default_account", account: null });
      }
      this.reapplyAccountEnv();
      for (const project of this.projects.list())
        this.broadcastUI({ type: "project_updated", project });
      void this.browser?.apply(this.config.browser).catch((e: unknown) => {
        console.error("[browser] reload failed:", e instanceof Error ? e.message : String(e));
      });
      this.quota.invalidate();
      this.refreshQuotaIfStale();
      for (const ws of this.workspaces.values()) {
        if (!ws.isArchived) ws.refreshTaskWatchdogs();
      }
      this.broadcastUI({
        type: "config_update",
        accounts: Object.keys(this.config.accounts),
        defaultAccount: this.defaultAccount,
        voiceEnabled: isVoiceEnabled(this.config),
      });
      console.log("[config] reloaded config.toml");
    });
  }

  private resolveProviderEnv(model: string): Record<string, string> | undefined {
    for (const [name, cfg] of Object.entries(this.config.providers)) {
      if (model.startsWith(name)) {
        return {
          ANTHROPIC_BASE_URL: cfg.base_url,
          ANTHROPIC_AUTH_TOKEN: cfg.api_key,
          ANTHROPIC_MODEL: model,
          ANTHROPIC_DEFAULT_OPUS_MODEL: model,
          ANTHROPIC_DEFAULT_SONNET_MODEL: model,
          ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
        };
      }
    }
    return undefined;
  }

  private removeAgent(workspaceId: string, agentId: string): void {
    const workspace = this.workspaces.get(workspaceId);
    if (!workspace) return;

    const dropped = workspace.removeAgent(agentId);
    if (!dropped) return;
    this.cancelStart(workspaceId, agentId);
    this.persistence.flush(workspaceId);
    for (const messageId of dropped) {
      this.broadcastUI({ type: "message_removed", workspaceId, messageId });
    }
    this.broadcastUI({ type: "agent_removed", workspaceId, agentId });
  }

  private abortAgent(workspaceId: string, agentId?: string): void {
    const workspace = this.workspaces.get(workspaceId);
    if (!workspace) return;
    if (agentId) {
      workspace.abortAgent(agentId);
    } else {
      workspace.abortAll();
    }
  }

  private restartServer(): void {
    if (this.persistence.status().failures.length) {
      throw new Error("有会话尚未保存，请在保存恢复后重试。");
    }
    console.log("[restart] Stopping active turns and persisting all state before restart...");
    for (const ws of this.workspaces.values()) {
      try {
        ws.abortAll("restart");
      } catch (e) {
        console.error(`[restart] ${ws.id}:`, e);
      }
    }
    this.logs.flush();
    try {
      if (!this.persistence.flushAll(false)) throw new Error("保存会话失败，已取消重启。");
    } catch (error) {
      for (const ws of this.workspaces.values()) {
        ws.cancelRestart();
        this.resumeQueues(ws, true);
      }
      throw error;
    }
    this.broadcastUI({ type: "error", message: "Server is restarting..." });

    const script = `#!/bin/bash
sleep 1
systemctl --user restart agent-team-server
`;
    const tmpScript = path.join(os.tmpdir(), "agent-team-restart.sh");
    fs.writeFileSync(tmpScript, script, { mode: 0o755 });

    const child = spawn("bash", [tmpScript], {
      detached: true,
      stdio: "ignore",
    });
    child.unref();

    console.log("[restart] Detached restart script launched, shutting down...");
    setTimeout(() => process.exit(0), 500);
  }

  private unload(ws: Workspace): void {
    this.persistence.flush(ws.id, true);
    ws.unloadMessages();
  }

  private restoreState(): void {
    const states = loadAll(this.baseDir);
    if (states.length === 0) return;

    for (const wsState of states) {
      for (const agent of wsState.agents) {
        agent.session.config.providerEnv = this.sessionEnv(agent.model, agent.account);
      }
      const workspace = Workspace.fromState(wsState, this.hostRegistry, this.makeCallbacks());
      if (workspace.isArchived) workspace.unloadMessages();
      this.workspaces.set(workspace.id, workspace);
      // Turns the stop cut short are written (and searchable) right away.
      if (workspace.hasChanges()) this.persistence.flush(workspace.id);
      const tools = this.projects.toolsFor(workspace);
      if (tools) for (const a of workspace.agents.values()) a.session.setPanelTools?.(tools);
    }
    // Messages still queued when the server went down, and retries of turns
    // a rate limit paused; spaced out so a restart does not start many CLI
    // sessions at once.
    for (const workspace of this.workspaces.values()) this.resumeQueues(workspace, true);

    try {
      this.projects.adoptAll();
    } catch (e) {
      console.error("[projects] workspaces from before projects stay on their own", e);
    }
    this.projects.archiveShelved();
    this.projects.recheckWorkers();
    const archived = [...this.workspaces.values()].filter((w) => w.isArchived).length;
    console.log(`Restored ${this.workspaces.size} workspace(s), ${archived} archived`);
  }

  // ---- Projects ---------------------------------------------------------

  private createProject(ws: WebSocket, name: string, pathInput: string, model?: string): void {
    const root = resolveWorkspacePath(pathInput ?? "");
    if (!root) {
      this.sendJson(ws, { type: "error", message: `Not a directory: ${pathInput}` });
      return;
    }
    this.projectAction(ws, () =>
      this.projects.create(name?.trim() || path.basename(root), root, model || undefined),
    );
  }

  private projectAction(ws: WebSocket, action: () => unknown): void {
    try {
      action();
    } catch (e) {
      this.sendJson(ws, { type: "error", message: e instanceof Error ? e.message : String(e) });
    }
  }

  // What was said, in every history.
  private search(query: string, filters?: SearchFilters): Promise<SearchHit[]> {
    const sessions = Array.from(this.workspaces.values(), (w) => ({
      id: w.id,
      name: w.name,
      projectId: w.projectLink?.projectId,
    }));
    return sidebarHits(this.history, query, sessions, 50, filters);
  }

  // A workspace as the list shows it: no history.
  private listInfo(w: Workspace): WorkspaceInfo {
    const info = w.getInfo(false);
    if (!this.projects.awaitsUser(w)) return info;
    const reply = awaitingReply(w);
    info.awaitsUser = true;
    if (reply)
      info.pendingQuestion = { text: reply.content.trim().slice(0, 160), at: reply.timestamp };
    return info;
  }

  private projectHost(): ProjectHost {
    return {
      workspaces: () => this.workspaces.values(),
      workspace: (id) => this.workspaces.get(id),
      createWorkspace: (name, cwd, link) => this.makeWorkspace(name, cwd, undefined, link),
      addAgent: (w, name, model, avatar, color, effort) =>
        this.addAgentTo(w, name, model, avatar, color, undefined, undefined, effort),
      projectDefaults: () => this.config.projects,
      demo: this.options.demo,
      cursorReady: () =>
        !!this.options.demo ||
        cursorConfigured(this.config.cursor?.api_key, process.env.CURSOR_API_KEY),
      removeWorkspace: (id) => this.removeWorkspace(id),
      archiveWorkspaces: (...members) => {
        if (members.some((w) => !w.isIdle)) return false;
        this.archive(members.filter((w) => !w.isArchived));
        return true;
      },
      restoreWorkspace: (w) => this.unarchiveWorkspace(w),
      loadWorkspace: (w) => this.ensureLoaded(w),
      history: this.history,
      persistWorkspace: (w) => this.persistence.schedule(w.id),
      saveWorkspaceNow: (w) => this.persistence.flush(w.id),
      workspaceChanged: (w) =>
        this.broadcastUI({ type: "workspace_updated", workspace: this.listInfo(w) }),
      broadcast: (msg) => this.broadcastUI(msg),
    };
  }

  // ---- Archiving -------------------------------------------------------
  // An archived workspace stays in the list but costs nothing: its history
  // is on disk only, its idle CLI child processes are gone, and the branch
  // scanner skips it. Any interaction that needs the history restores it.

  // False when the history on disk cannot be read; the workspace then stays
  // unloaded so nothing saves an empty history over it.
  private ensureLoaded(ws: Workspace, notify = true): boolean {
    if (ws.messagesLoaded) return true;
    let recovered = false;
    try {
      const messages = loadWorkspaceMessages(this.baseDir, ws.id);
      // Project recovery may already have reconciled and scheduled this history.
      if (!ws.messagesLoaded) {
        ws.setMessages(messages);
        recovered = true;
      }
    } catch (e) {
      console.error(`[state] ${ws.id}: history unreadable`, e);
      if (notify)
        this.broadcastUI({
          type: "error",
          message: `History of "${ws.name}" could not be read.`,
        });
      return false;
    }
    if (ws.hasChanges()) this.persistence.schedule(ws.id);
    if (recovered && !ws.isArchived) {
      this.resumeQueues(ws, false);
      if (ws.isQuiet) this.projects.workerIdle(ws);
    }
    return true;
  }

  private archiveWorkspace(workspaceId: string, auto: boolean): void {
    const ws = this.workspaces.get(workspaceId);
    if (!ws || ws.isArchived) return;
    if (ws.projectLink?.role === "lead") {
      if (!auto) {
        this.broadcastUI({
          type: "error",
          message: "A lead goes with its project: archive the project",
        });
      }
      return;
    }
    if (!ws.isIdle) {
      if (!auto) this.broadcastUI({ type: "error", message: "Workspace is still busy" });
      return;
    }
    this.archive([ws]);
  }

  private archive(live: readonly Workspace[]): void {
    const archivedAt = Date.now();
    this.persistence.saveArchives(live, archivedAt);
    for (const ws of live) {
      ws.settleForArchive();
      ws.abortAll();
      for (const id of ws.agents.keys()) this.cancelStart(ws.id, id);
      ws.unloadMessages();
      this.broadcastUI({ type: "workspace_archived", workspaceId: ws.id, archivedAt });
    }
  }

  private unarchiveWorkspace(ws: Workspace): boolean {
    if (!this.ensureLoaded(ws)) return false;
    if (!ws.isArchived) return true;
    const archivedAt = ws.archivedAt;
    ws.archivedAt = null;
    try {
      this.persistence.flush(ws.id);
    } catch {
      ws.archivedAt = archivedAt;
      return false;
    }
    const linked = !!ws.projectLink;
    try {
      this.projects.restored(ws);
    } catch (e) {
      if (linked) {
        ws.archivedAt = archivedAt;
        this.persistence.flush(ws.id);
        throw e;
      }
      console.error(`[projects] ${ws.id} stays outside a project`, e);
    }
    this.broadcastUI({ type: "workspace_unarchived", workspaceId: ws.id });
    this.resumeQueues(ws, true);
    this.projects.showAwaiting(ws);
    return true;
  }

  private sweepArchives(): void {
    void this.logs.prune();
    const days = this.config.workspace.archive_after_days;
    if (!days) return;
    const cutoff = Date.now() - days * 86400_000;
    for (const ws of this.workspaces.values()) {
      try {
        if (ws.isArchived) {
          if (ws.messagesLoaded && ws.isIdle) this.unload(ws);
        } else if (ws.lastActivityAt <= cutoff && ws.projectLink?.role !== "lead") {
          this.archiveWorkspace(ws.id, true);
        }
      } catch (error) {
        console.error(`[archive] ${ws.id}: still loaded`, error);
      }
    }
  }

  private resumeQueues(ws: Workspace, restoreRetries: boolean): void {
    if (ws.isArchived) return;
    for (const [agentId, entry] of ws.agents) {
      if (entry.retryPending) {
        if (restoreRetries) {
          this.scheduleRetry(ws.id, agentId, (entry.pausedUntil ?? 0) - Date.now());
        }
      } else if (ws.hasQueuedMessage(agentId)) {
        const slot = this.projects.takeStartSlot(1000);
        this.scheduleStart(ws.id, agentId, slot, (w) => w.dequeueNext(agentId));
      }
    }
  }

  private cancelStart(wsId: string, agentId: string): void {
    const key = `${wsId}:${agentId}`;
    clearTimeout(this.startTimers.get(key));
    this.startTimers.delete(key);
  }

  private scheduleStart(
    wsId: string,
    agentId: string,
    delay: number,
    start: (w: Workspace) => void,
  ): void {
    const key = `${wsId}:${agentId}`;
    clearTimeout(this.startTimers.get(key));
    const timer = setTimeout(() => {
      this.startTimers.delete(key);
      const w = this.workspaces.get(wsId);
      if (w && !w.isArchived && w.agents.has(agentId)) start(w);
    }, delay);
    this.startTimers.set(key, timer);
  }

  // Rate-limit recovery policy:
  //  - five_hour: hold the agent's queue and auto-retry the failed prompt
  //    shortly after the window resets ("wait it out"); a turn the CLI
  //    started is no prompt of ours, the agent is told to carry on instead
  //  - weekly-type limits (seven_day / fable pools): fail over the DEFAULT
  //    account to another credential and retry immediately — agents pinned to
  //    an explicit account are left alone (switching under them would be
  //    surprising), they just get the error message.
  // Agents limited in the same window share its reset: their retries take
  // start slots like any start. The pause is saved with the agent, so a
  // restart schedules the retry again.
  private scheduleRetry(wsId: string, agentId: string, delay: number): void {
    const slot = this.projects.takeStartSlot(Math.max(delay, 1000));
    this.scheduleStart(wsId, agentId, slot, (w) => {
      // A turn whose output could not be saved does not run; try later.
      if (!this.ensureLoaded(w)) {
        this.scheduleRetry(wsId, agentId, 60_000);
        return;
      }
      if (!w.retryLast(agentId)) w.dequeueNext(agentId);
      this.persistence.schedule(wsId);
      this.projects.workerIdle(w);
    });
  }

  private handleRateLimit(
    wsId: string,
    agentId: string,
    info: { rateLimitType?: string; resetsAt?: number },
  ): void {
    const ws = this.workspaces.get(wsId);
    const entry = ws?.agents.get(agentId);
    if (!ws || !entry) return;
    const agentName = entry.info.name;
    // A limit on a turn the CLI started itself: no prompt of ours to retry.
    if (!entry.currentMsg && !entry.retryPending) entry.lastPrompt = undefined;

    // The accounts below are Claude logins: a Codex limit of any window
    // waits for its reset.
    const codex = backendForModel(entry.info.model) === "codex";
    if (!info.rateLimitType || info.rateLimitType === "five_hour" || codex) {
      // A wake-up or a task's report the same limit refused while the
      // retry waits: that retry stands, its time and start slot too.
      const now = Date.now();
      if (entry.retryPending && (entry.pausedUntil ?? 0) > now) return;
      // Retry one minute after the reset; a reset already past (clock skew,
      // a limit lifting late) or none named, in half an hour. Never sooner
      // than 1 min, nor later than 6 h from now unless a weekly reset is
      // named: then at that reset, every refused try in between being lost.
      const reset = info.resetsAt ? info.resetsAt * 1000 + 60_000 : 0;
      const retryAt = reset > now ? reset : now + 31 * 60_000;
      const cap = codex && info.rateLimitType === "seven_day" ? 8 * 86400_000 : 6 * 3600_000;
      const delay = Math.min(Math.max(retryAt - now, 60_000), cap);
      ws.pauseAgent(agentId, now + delay, true);
      const at = new Date(now + delay).toLocaleTimeString();
      const limit = info.rateLimitType === "seven_day" ? "weekly" : "5-hour";
      ws.postSystemMessage(
        entry.lastPrompt
          ? `⏳ **${agentName}** hit the ${limit} limit — auto-retrying at ${at}.`
          : `⏳ **${agentName}** hit the ${limit} limit — it will be told to carry on at ${at}.`,
      );
      this.persistence.schedule(wsId);
      this.scheduleRetry(wsId, agentId, delay);
      return;
    }

    // Weekly-type limit.
    if (entry.info.account) {
      ws.postSystemMessage(
        `🚫 **${agentName}** hit the ${info.rateLimitType.replace(/_/g, "-")} limit on its pinned account \`${entry.info.account}\`. Switch its account manually if needed.`,
      );
      return;
    }
    // Debounce: if both credentials are exhausted the rotations would
    // ping-pong; allow one auto-switch per 5 minutes.
    if (Date.now() - this.lastAccountSwitchAt < 5 * 60_000) return;

    const current = effectiveAccount(undefined, this.defaultAccount, this.config.accounts);
    const next = pickFailoverAccount(current, this.config.accounts);
    if (next === undefined) return; // nowhere to go — the error message stands

    this.lastAccountSwitchAt = Date.now();
    this.defaultAccount = next;
    this.updateSettings({ defaultAccount: next });
    this.reapplyAccountEnv();
    this.broadcastUI({ type: "default_account", account: next });
    ws.postSystemMessage(
      `🔁 ${info.rateLimitType.replace(/_/g, "-")} limit on \`${current ?? "local"}\` — switched the default account to \`${next ?? "local"}\` and retrying.`,
    );
    ws.pauseAgent(agentId, Date.now() + 1000, true);
    this.scheduleStart(wsId, agentId, 1000, (w) => {
      // The old query was started with the previous account's credentials
      // (setProviderEnv couldn't abort it because the turn was still
      // processing). Kill it so the retry starts a fresh query; unless the
      // retry already went (the user wrote meanwhile) or was dropped.
      const e = w.agents.get(agentId);
      if (!e?.retryPending) return;
      e.session.abort();
      if (!w.retryLast(agentId)) w.dequeueNext(agentId);
    });
  }

  private makeCallbacks(): WorkspaceCallbacks {
    return {
      restoreForInput: (w) => this.unarchiveWorkspace(w),
      onNewMessage: (wsId, msg) => {
        if (msg.kind === "agent") this.projects.resources.begin(this.workspaces.get(wsId), msg);
        this.broadcastUI({ type: "new_message", workspaceId: wsId, message: msg });
      },
      onRetry: (msg) => this.projects.resources.retry(msg),
      onStreamEvent: (wsId, agentMsg, event) => {
        if (isLoggedEvent(event)) {
          this.logs.append(wsId, { timestamp: Date.now(), messageId: agentMsg.id, event });
        }
        this.broadcastUI({
          type: "stream_event",
          workspaceId: wsId,
          messageId: agentMsg.id,
          event,
        });
        // A finished message changed later (a background task's end): its
        // turn will not save it.
        if (agentMsg.status !== "streaming") this.persistence.schedule(wsId);
      },
      onMessageDone: (wsId, msgId, status, content, events, patch) => {
        const workspace = this.workspaces.get(wsId);
        if (workspace && (status === "done" || status === "error")) {
          for (const { currentMsg } of workspace.agents.values()) {
            if (currentMsg?.id === msgId) {
              this.projects.resources.finish(currentMsg);
              if (currentMsg.model) this.monitor.record(currentMsg.model, status === "error");
              break;
            }
          }
        }
        this.broadcastUI({
          type: "message_done",
          workspaceId: wsId,
          messageId: msgId,
          status,
          content,
          events: events ? stripEventsInnerEvents(events) : undefined,
          ...patch,
        });
        this.logs.flush(wsId);
        this.persistence.schedule(wsId);
      },
      onAgentBusy: (wsId, agentId) => {
        this.broadcastUI({ type: "agent_busy", workspaceId: wsId, agentId });
      },
      onAgentIdle: (wsId, agentId) => {
        this.broadcastUI({ type: "agent_idle", workspaceId: wsId, agentId });
        // A finished turn is the moment a PR is likely to have appeared or
        // moved; refresh it on the next scan instead of waiting a minute.
        const ws = this.workspaces.get(wsId);
        if (ws) this.git.requestPrRefresh(ws.cwd);
        if (ws) this.projects.workerIdle(ws);
      },
      onAgentState: (wsId, agentId, state) => {
        this.broadcastUI({ type: "agent_state", workspaceId: wsId, agentId, state });
        const ws = this.workspaces.get(wsId);
        if (ws && state === "idle") this.projects.workerIdle(ws);
      },
      onCommandsChanged: (_wsId, commands) => {
        this.commands = mergeLocalCommands(commands);
        this.updateSettings({ commands });
        this.broadcastUI({ type: "commands_update", commands: this.commands });
      },
      onRateLimit: (wsId, agentId, info) => this.handleRateLimit(wsId, agentId, info),
      onCodexQuota: (limits) => this.quota.noteCodex(limits),
      onMessageRemoved: (wsId, messageId) =>
        this.broadcastUI({ type: "message_removed", workspaceId: wsId, messageId }),
      onAgentUpdated: (wsId, agent, transient) => {
        this.broadcastUI({ type: "agent_updated", workspaceId: wsId, agent });
        if (!transient) this.persistence.schedule(wsId);
      },
      onAgentActivity: (wsId, agentId, activity) => {
        this.broadcastUI({ type: "agent_activity", workspaceId: wsId, agentId, activity });
      },
      onAgentContext: (wsId, agentId, context, messageId) => {
        this.broadcastUI({
          type: "agent_context",
          workspaceId: wsId,
          agentId,
          context,
          ...(messageId ? { messageId } : {}),
        });
      },
      onUnhandled: (wsId, agentId, msg) => {
        this.logs.append(wsId, { timestamp: Date.now(), agentId, unhandled: msg });
      },
      sessionEnv: (model, account) => this.sessionEnv(model, account),
      taskCheckIntervalsMs: () =>
        taskCheckIntervals(this.config.workspace.background_check_minutes),
    };
  }

  close(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.browser?.close();
    this.projects.close();
    if (!this.options.demo) fs.unwatchFile(path.join(this.baseDir, "config.toml"));
    for (const t of this.startTimers.values()) clearTimeout(t);
    if (this.statusTimer) clearInterval(this.statusTimer);
    if (this.branchTimer) clearInterval(this.branchTimer);
    if (this.archiveTimer) clearInterval(this.archiveTimer);
    if (this.quotaTimer) clearInterval(this.quotaTimer);
    // Turns cut short are saved as such.
    for (const ws of this.workspaces.values()) {
      try {
        ws.abortAll("restart");
      } catch (e) {
        console.error(`[close] ${ws.id}:`, e);
      }
    }
    this.monitor.close();
    this.logs.flush();
    this.persistence.flushAll(true);
    void this.history.close();
    closeHistory(this.baseDir);
    this.wss.close();
    this.httpServer.close();
  }
}

function genId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}
