export interface Tokens {
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
}

export type ToolCounts = Record<string, { count: number; errors: number }>;

export interface ToolCall {
  id: string;
  name: string;
  ts: string;
  summary: string;
  error?: boolean;
}

/** idle: its terminal is up but Claude is not working a turn and asks nothing (fresh, interrupted, or an answer put aside). */
export type SessionStatus = "running" | "idle" | "waiting" | "done" | "exited" | "external";

export interface Session {
  id: string;
  title: string;
  origin: "manual" | "cron" | "webhook" | "queue" | "external";
  status: SessionStatus;
  live: boolean;
  terminalId: string | null;
  category: string | null;
  runId: string | null;
  openInteractions: number;
  done: { category?: string; summary?: string; deliverables?: Record<string, unknown> } | null;
  /** Set on a configuration session: what it is for. */
  purpose: { kind: PurposeKind; targetId?: string; title: string } | null;
  firstPrompt?: string | null;
  lastPrompt?: string | null;
  startedAt?: string | null;
  lastAt?: string | null;
  gitBranch?: string | null;
  permissionMode?: string | null;
  version?: string | null;
  turns?: number;
  tokens?: Tokens;
  tokensByModel?: Record<string, Tokens>;
  toolCalls?: number;
  subagentCount?: number;
  /** Bytes on disk of everything kept for it, as deleting it would free. */
  diskBytes?: number | null;
  /** Do not disturb: nothing of it goes out on a channel. */
  quiet?: boolean;
  /** The Claude account it runs under. */
  profile?: string | null;
}

/** Who a Claude config folder is signed in as, from `claude auth status`. */
export interface AuthInfo {
  loggedIn: boolean | null;
  account: string | null;
  authMethod: string | null;
  org: string | null;
  plan: string | null;
  loginExpiresAt: string | null;
}

/** A Claude account: its own config folder; "default" is ~/.claude. */
export interface Profile {
  id: string;
  name: string;
  configDir: string;
  builtIn: boolean;
  auth: AuthInfo | null;
  /** Signed in with a long-lived token from `claude setup-token`, kept by the hub; the token itself never comes here. */
  token?: { createdAt: string } | null;
}

export interface ProfilesInfo {
  profiles: Profile[];
  defaultId: string;
}

export interface Subagent {
  id: string;
  agentType: string;
  description: string;
  toolUseId: string | null;
  depth: number;
  model: string | null;
  fork: boolean;
  startedAt: string | null;
  lastAt: string | null;
  tokens: Tokens;
  tools: ToolCounts;
  skills: Record<string, number>;
  recent: ToolCall[];
}

export interface SessionDetail {
  session: Session;
  detail: {
    tools: ToolCounts;
    skills: Record<string, number>;
    subagents: Subagent[];
    recent: ToolCall[];
    lastAssistantText: string | null;
    tokens: Tokens;
    tokensByModel: Record<string, Tokens>;
    totals: { tokens: Tokens; tokensByModel: Record<string, Tokens>; tools: ToolCounts };
  } | null;
  interactions: Interaction[];
  toolset: Toolset;
  setup: SessionSetup;
  /** The configuration session's note, as markdown: its purpose, every parameter, samples, the API. */
  purposeNote: string | null;
  systemPrompt: string | null;
}

export type InteractionKind = "permission" | "question" | "turn" | "mcp" | "done";

export interface Interaction {
  id: string;
  sessionId: string;
  kind: InteractionKind;
  title: string;
  body: string;
  options: Array<{ key: string; label: string }>;
  data: Record<string, any>;
  status: "open" | "answered" | "closed";
  answeredBy: string | null;
  answer: string | null;
  createdAt: string;
  updatedAt: string;
  /** What a person should see of it; the same shape every channel draws. */
  presented?: Presented;
}

export interface Choice {
  ref: string;
  label: string;
  description?: string;
  tone?: "primary" | "danger";
}

export interface Presented {
  kind: InteractionKind;
  sessionTitle: string;
  headline: string;
  question?: string;
  questions?: Array<{ header?: string; question: string; options: Array<{ label: string; description?: string }>; multiSelect: boolean }>;
  choices: Choice[];
  quickReplies: Choice[];
  freeText: string | null;
  details?: { label: string; text: string; format: "code" | "markdown" };
  answerable: boolean;
}

export interface Stats {
  sessions: number;
  tokens: Tokens;
  byModel: Record<string, Tokens>;
  byDay: Record<string, Tokens>;
  tools: ToolCounts;
  skills: Record<string, number>;
  agents: Record<string, { count: number; tokens: Tokens }>;
}

export type Scope = "user" | "project" | "local" | "plugin" | "built-in";

export interface DefinitionItem {
  name: string;
  description: string;
  scope: Scope;
  plugin?: string;
  path: string;
  model?: string;
}

export interface Inventory {
  agents: DefinitionItem[];
  skills: DefinitionItem[];
  commands: DefinitionItem[];
  mcpServers: Array<{ name: string; scope: Scope; plugin?: string; transport: string; target: string; source: string; disabled?: boolean }>;
  hooks: Array<{ event: string; matcher: string; type: string; scope: Scope; plugin?: string; source: string; summary: string }>;
  plugins: Array<{ id: string; version: string; scope: string; enabled: boolean; path: string }>;
}

export interface Category {
  id: string;
  name: string;
  description: string;
  deliverables: Array<{ name: string; description: string; required: boolean }>;
}

export interface PromptDefinition {
  key: string;
  label: string;
  audience: "claude-system" | "claude-typed" | "channel";
  description: string;
  placeholders: string[];
  text: string;
  defaultText: string;
  overridden: boolean;
}

export interface MemoryFile {
  path: string;
  label: string;
  group: "memory" | "rules" | "auto-memory" | "agent" | "skill" | "command";
  scope: Scope;
  exists: boolean;
}

export interface ChannelKindInfo {
  kind: string;
  label: string;
  twoWay: boolean;
  fields: Array<{ key: string; label: string; secret?: boolean; placeholder?: string; hint?: string; options?: string[] }>;
}

export interface Channel {
  id: string;
  kind: string;
  name: string;
  enabled: boolean;
  config: Record<string, string>;
  kinds: string[];
  createdAt: string;
  status: { ok: boolean; detail: string };
}

/** A value a job's prompt takes as {{name}}; Run now asks for it, cron runs use the default. */
export interface JobParam {
  name: string;
  label?: string;
  type: "number" | "string" | "boolean";
  default: number | string | boolean;
  description?: string;
}

export type ParamValues = Record<string, number | string | boolean>;

export interface Job {
  id: string;
  name: string;
  kind: "cron" | "webhook";
  schedule: string;
  prompt: string;
  category: string;
  presetId: string | null;
  params: JobParam[];
  token: string;
  enabled: boolean;
  lastRunAt: string | null;
  nextRunAt: string | null;
  createdAt: string;
}

export interface Run {
  id: string;
  jobId: string | null;
  jobName: string | null;
  source: "cron" | "webhook" | "manual";
  prompt: string;
  category: string;
  status: "queued" | "running" | "done" | "exited" | "cancelled";
  sessionId: string | null;
  /** Queued again to carry on its own session. */
  resume: boolean;
  /** The parameter values it ran with, defaults filled in. */
  params: ParamValues | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface Suggestion {
  id: string;
  sessionId: string;
  name: string;
  reason: string;
  command: string;
  docs: string | null;
  status: "suggested" | "installed" | "failed" | "dismissed";
  output: string | null;
  runs: string | null;
  refused: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Health {
  ok: boolean;
  version: string;
  projectId: string;
  projectRoot: string;
  project: string;
  claude: string | null;
  claudeStatus: ClaudeStatus | null;
  transcriptsDir: string;
}

/** Whether Claude Code can run here: installed, starts, signed in. Null fields are unknown. */
/** The machine's load, for the global sidebar (server/src/system.ts). Bytes. */
export interface SystemLoad {
  cpu: number;
  memory: { used: number; total: number };
  disk: { path: string; used: number; total: number } | null;
}

export interface ClaudeStatus {
  path: string | null;
  version: string | null;
  loggedIn: boolean | null;
  account: string | null;
  authMethod: string | null;
  org: string | null;
  plan: string | null;
  loginExpiresAt: string | null;
  problem: "missing" | "broken" | "signedOut" | null;
  message: string | null;
  fix: string | null;
  checkedAt: number;
}

/** A project the hub manages, with what it is doing now. */
export interface ProjectInfo {
  id: string;
  name: string;
  root: string;
  addedAt: string;
  openedAt: string;
  exists: boolean;
  running: number;
  waiting: number;
}

/** A session as the live panel lists it. */
export interface LiveSession {
  id: string;
  title: string;
  status: Session["status"];
  /** Its terminal is running; the panel also keeps stopped ones until they are closed there. */
  live: boolean;
  openInteractions: number;
  lastAt: string | null;
}

/** A project with a live session, for the live panel: those, and its latest ended ones to resume. */
export interface LiveProject {
  id: string;
  name: string;
  root: string;
  muted: boolean;
  paused: boolean;
  /** Open in the live panel, in the order they were opened. */
  open: LiveSession[];
  recent: LiveSession[];
}

/** One project's card on #/global. */
export interface GlobalProject {
  id: string;
  name: string;
  root: string;
  running: number;
  waiting: number;
  queued: number;
  /** The run going now: its job's name, "a run", or null. */
  runningRun: string | null;
  nextCron: { name: string; at: string } | null;
  activeToday: number;
  /** Sent and written in the sessions active today, cache reads left out. */
  tokensToday: number;
  /** The global channels do not hear from it. */
  muted: boolean;
  /** Do not disturb: its notifications are paused on every channel. */
  paused: boolean;
}

/** Something waiting on a person, with the project it is in. */
export type GlobalInboxItem = Interaction & { project: { id: string; name: string } };

/** A folder listing for the Open folder dialog, from the hub's machine. */
export interface Folders {
  path: string;
  parent: string | null;
  home: string;
  drives: string[];
  folders: Array<{ name: string; path: string; git: boolean }>;
}

/** What is turned off for a session; everything else is on. */
export interface Toolset {
  agents: string[];
  skills: string[];
  mcp: string[];
  plugins: string[];
}

export interface CatalogItem {
  kind: keyof Toolset;
  id: string;
  label: string;
  description: string;
  scope: "built-in" | "user" | "project" | "local" | "plugin" | "connector";
  plugin?: string;
  /** False when turning it off only blocks its use and it still costs context. */
  leavesContext: boolean;
}

/** A session's own notes and named values, appended to its system prompt. */
export interface SessionSetup {
  notes: string;
  variables: Array<{ name: string; value: string }>;
}

export interface ClaudeSettings {
  permissionMode: string;
  runPermissionMode: string;
  model: string;
  fallbackModel: string;
  effort: string;
  addDirs: string[];
  chrome: string;
  /** The Claude account new sessions of the project use; "" for the hub's default. */
  account: string;
}

export interface Preset {
  id: string;
  name: string;
  toolset: Toolset;
  isDefault: boolean;
}

export type PurposeKind =
  | "hub"
  | "create-job"
  | "edit-job"
  | "queue-run"
  | "create-category"
  | "edit-category"
  | "create-preset"
  | "edit-preset"
  | "create-channel"
  | "edit-channel"
  | "add-mcp";

/** A well-known MCP server the MCP servers page recommends. */
export interface McpCatalogEntry {
  id: string;
  name: string;
  vendor: string;
  category: string;
  description: string;
  transport: "http" | "sse" | "stdio";
  auth?: "oauth" | "header" | "none";
  params: Array<{ name: string; kind: string; key: string; required: boolean; secret: boolean; description: string; example: string }>;
  serverName: string;
  addCommand: string;
  docs: string;
  installed: boolean;
}

/** A value Claude Code gets from its own files: an MCP server's env or header, or a settings env. */
export interface Variable {
  id: string;
  name: string;
  file: string;
  scope: "user" | "project" | "local";
  where: string;
  server: string | null;
  /** Plain when not a secret, masked when it is. */
  shown: string;
  secret: boolean;
  reference: string | null;
  resolved: boolean | null;
  kind: string | null;
  expiresAt: string | null;
  expirySource: "token" | "check" | "noted" | null;
  check: { at: string; ok: boolean; detail: string; expiresAt: string | null } | null;
  checkable: boolean;
  editable: boolean;
}

/** A project as the Office page names it. */
export interface OfficeProject {
  id: string;
  name: string;
}

/** An agent as staff on the Office page: one desk, whichever projects see it. */
export interface OfficeAgent {
  /** Its name, or `<project id>:<name>` for a project's own agent. */
  key: string;
  name: string;
  description: string;
  scope: Scope;
  model: string | null;
  /** The project a project's own agent belongs to; null for one every project shares. */
  project: OfficeProject | null;
  department: string;
  /** Where the department came from: set on the page, the agent's file, built in, or guessed. */
  source: "set" | "file" | "built-in" | "guess";
}

export interface OfficeTool {
  name: string;
  summary: string;
}

/** A live session on the Office page: its lead at a desk and the subagents it has out. */
export interface OfficeSession {
  id: string;
  project: OfficeProject;
  title: string;
  status: SessionStatus;
  origin: Session["origin"];
  runId: string | null;
  openInteractions: number;
  tool: OfficeTool | null;
  /** `agentKey` is the desk the subagent works at: its project's own agent of that name, else the shared one. */
  subagents: Array<{ id: string; agentType: string; agentKey: string; description: string; tool: OfficeTool | null }>;
}

export interface OfficeTodayItem {
  key: string;
  project: OfficeProject;
  jobId: string | null;
  name: string;
  at: string;
  source: string;
  status: "upcoming" | "queued" | "running" | "done" | "stopped" | "cancelled";
  runId: string | null;
  sessionId: string | null;
}

/** Work handed to a project from the Office's goals board. */
export interface OfficeGoal {
  id: string;
  project: OfficeProject;
  title: string;
  criteria: string;
  /** todo: not started; doing: its session works on it; review: the session reported done; done: approved. */
  status: "todo" | "doing" | "review" | "done";
  sessionId: string | null;
  session: { status: string; live: boolean } | null;
  summary: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Office {
  agents: OfficeAgent[];
  departments: string[];
  sessions: OfficeSession[];
  today: OfficeTodayItem[];
  goals: OfficeGoal[];
}
