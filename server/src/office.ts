import { Cron } from "croner";
import { nanoid } from "nanoid";
import fs from "node:fs";
import { withProject } from "./context.js";
import { globalDb, now } from "./db.js";
import { broadcast } from "./events.js";
import { frontMatter, readInventory } from "./inventory.js";
import { listJobs, listRuns } from "./jobs.js";
import { getProject } from "./projects.js";
import { renderPrompt } from "./prompts.js";
import { getSessionRow, listSessions, startSession } from "./sessions.js";
import { jsonIn, askSmallModel } from "./smallModel.js";
import { activeWork } from "./transcripts.js";

/**
 * The Office page (#/global/office): every project's agents as staff in
 * departments, what each live session and its subagents are doing, and
 * today's automation. Read only, except for the department a person moves an
 * agent to.
 *
 * An agent is one desk however many projects see it: a user, plugin or
 * built-in agent is keyed by its name, a project's own by `<project id>:<name>`.
 * Its department is, first found: the one set on the Office page, the
 * `department:` in its file, the one the built-ins have, a small model's guess
 * (asked once per agent, in the background), or a guess from its words. Set
 * and guessed departments are the hub's, kept in the global database.
 */

export const DEPARTMENTS = ["Engineering", "Research", "Architecture", "QA", "DevOps", "Design", "Docs", "Data", "Security", "Support", "Operations"];

const BUILT_IN: Record<string, string> = {
  Explore: "Research",
  Plan: "Architecture",
  "general-purpose": "Engineering",
  "claude-code-guide": "Support",
  "statusline-setup": "Operations",
  "web-fetch": "Research",
};

const KEYWORDS: Array<[RegExp, string]> = [
  [/test|qa|verif|regress/i, "QA"],
  [/review|secur|audit|vulnerab/i, "Security"],
  [/deploy|ci\b|infra|docker|kube|devops|release/i, "DevOps"],
  [/design|ui\b|ux|figma|css|style/i, "Design"],
  [/doc|readme|write|writing/i, "Docs"],
  [/data|sql|analytics|metric/i, "Data"],
  [/plan|architect/i, "Architecture"],
  [/search|research|explore|fetch|find/i, "Research"],
];

globalDb.exec(`
CREATE TABLE IF NOT EXISTS office_departments (
  agent      TEXT PRIMARY KEY,
  department TEXT NOT NULL,
  source     TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`);

function departmentsBy(source: "set" | "guess"): Record<string, string> {
  const rows = globalDb.prepare("SELECT agent, department FROM office_departments WHERE source = ?").all(source) as Array<{ agent: string; department: string }>;
  return Object.fromEntries(rows.map((row) => [row.agent, row.department]));
}

function store(agent: string, department: string, source: "set" | "guess"): void {
  globalDb
    .prepare("INSERT INTO office_departments (agent, department, source, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(agent) DO UPDATE SET department = excluded.department, source = excluded.source, updated_at = excluded.updated_at")
    .run(agent, department, source, now());
}

/** Moves an agent (by its key) to a department; an empty one goes back to automatic. */
export function setDepartment(agent: unknown, department: unknown): { agent: string; department: string | null } {
  const key = String(agent ?? "").trim();
  if (!key) throw new Error("Send { agent, department }.");
  const value = String(department ?? "").trim().slice(0, 40);
  if (value) store(key, value, "set");
  else globalDb.prepare("DELETE FROM office_departments WHERE agent = ? AND source = 'set'").run(key);
  broadcast("office", {});
  return { agent: key, department: value || null };
}

let guessing = false;

/** Asks the small model once for the agents nothing places yet; the page reloads when it answers. */
function guessInBackground(agents: Array<{ key: string; name: string; description: string }>): void {
  if (guessing || agents.length === 0) return;
  guessing = true;
  const list = agents.map((agent) => `- ${agent.key}: ${agent.description.slice(0, 200)}`).join("\n");
  const prompt = `Place each of these AI agents in one department of a software company: ${DEPARTMENTS.join(", ")}.\n\n${list}\n\nAnswer with only a JSON object from agent name (as written before the colon) to department.`;
  void askSmallModel(prompt)
    .then((answer) => {
      const picked = jsonIn<Record<string, unknown>>(answer, "{") ?? {};
      // Asked once: an agent the model left out keeps its word guess rather than asking again.
      for (const agent of agents) {
        const department = String(picked[agent.key] ?? "");
        store(agent.key, DEPARTMENTS.includes(department) ? department : wordGuess(agent.name, agent.description), "guess");
      }
      broadcast("office", {});
    })
    .catch(() => undefined)
    .finally(() => (guessing = false));
}

function wordGuess(name: string, description: string): string {
  const text = `${name} ${description}`;
  return KEYWORDS.find(([pattern]) => pattern.test(text))?.[1] ?? "Engineering";
}

interface ProjectRef {
  id: string;
  name: string;
}

export interface OfficeAgent {
  key: string;
  name: string;
  description: string;
  scope: string;
  model: string | null;
  /** The project a project's own agent belongs to; null for one every project shares. */
  project: ProjectRef | null;
  department: string;
  source: "set" | "file" | "built-in" | "guess";
}

type TodayStatus = "upcoming" | "queued" | "running" | "done" | "stopped" | "cancelled";

export interface TodayItem {
  key: string;
  project: ProjectRef;
  jobId: string | null;
  name: string;
  at: string;
  source: string;
  status: TodayStatus;
  runId: string | null;
  sessionId: string | null;
}

function startOfDay(date = new Date()): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/** One project's runs today, and what its cron jobs will still start before midnight. */
function today(project: ProjectRef): TodayItem[] {
  const from = startOfDay();
  const until = new Date(from.getTime() + 24 * 3600_000);
  const items: TodayItem[] = listRuns(500)
    .filter((run) => new Date(run.createdAt) >= from)
    .map((run) => ({
      key: `${project.id}:${run.id}`,
      project,
      jobId: run.jobId,
      name: run.jobName ?? run.prompt.slice(0, 60),
      at: run.startedAt ?? run.createdAt,
      source: run.source,
      status: run.status === "exited" ? "stopped" : run.status,
      runId: run.id,
      sessionId: run.sessionId,
    }));
  for (const job of listJobs()) {
    if (job.kind !== "cron" || !job.enabled) continue;
    try {
      const cron = new Cron(job.schedule, { paused: true });
      for (const at of cron.nextRuns(48)) {
        if (at >= until) break;
        items.push({ key: `${project.id}:${job.id}@${at.toISOString()}`, project, jobId: job.id, name: job.name, at: at.toISOString(), source: "cron", status: "upcoming", runId: null, sessionId: null });
      }
      cron.stop();
    } catch {
      // A schedule croner cannot read starts nothing either.
    }
  }
  return items;
}

// ---- Goals -----------------------------------------------------------------------
//
// A goal is work given to a project: a session started on it (bypassPermissions, the done protocol
// on), which moves it from todo to doing; the session reporting done moves it to review, with its
// summary; the person approves it (done) or sends it back with feedback, typed into the same
// session (doing again). Kept in the global database, since the board shows every project.

/** Whatever the Office starts runs without asking: the person chose to hand the work over. */
export const OFFICE_PERMISSION_MODE = "bypassPermissions";

globalDb.exec(`
CREATE TABLE IF NOT EXISTS office_goals (
  id         TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  title      TEXT NOT NULL,
  criteria   TEXT NOT NULL DEFAULT '',
  status     TEXT NOT NULL DEFAULT 'todo',
  session_id TEXT,
  summary    TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`);

type GoalStatus = "todo" | "doing" | "review" | "done";
const GOAL_STATUSES: GoalStatus[] = ["todo", "doing", "review", "done"];

interface GoalRow {
  id: string;
  project_id: string;
  title: string;
  criteria: string;
  status: GoalStatus;
  session_id: string | null;
  summary: string | null;
  created_at: string;
  updated_at: string;
}

export interface Goal {
  id: string;
  project: ProjectRef;
  title: string;
  criteria: string;
  status: GoalStatus;
  sessionId: string | null;
  /** The goal's session as it is now; null before it starts, or once it is gone. */
  session: { status: string; live: boolean } | null;
  summary: string | null;
  createdAt: string;
  updatedAt: string;
}

function goalRow(id: string): GoalRow {
  const row = globalDb.prepare("SELECT * FROM office_goals WHERE id = ?").get(id) as GoalRow | undefined;
  if (!row) throw new Error("No such goal.");
  return row;
}

function updateGoal(id: string, patch: Partial<Pick<GoalRow, "title" | "criteria" | "status" | "session_id" | "summary">>): void {
  const row = { ...goalRow(id), ...patch };
  globalDb
    .prepare("UPDATE office_goals SET title = ?, criteria = ?, status = ?, session_id = ?, summary = ?, updated_at = ? WHERE id = ?")
    .run(row.title, row.criteria, row.status, row.session_id, row.summary, now(), id);
}

/** Runs in the goal's project, which must still be open in the hub. */
function inProject<T>(projectId: string, run: () => T): T {
  const project = getProject(projectId);
  if (!project) throw new Error("That project is not open in the hub.");
  return withProject(project, run);
}

const sizeOf = (size: { cols?: unknown; rows?: unknown }) => ({
  cols: typeof size.cols === "number" ? size.cols : undefined,
  rows: typeof size.rows === "number" ? size.rows : undefined,
});

export function addGoal(input: { projectId?: unknown; title?: unknown; criteria?: unknown }): { id: string } {
  const projectId = String(input.projectId ?? "");
  const title = String(input.title ?? "").trim().slice(0, 300);
  if (!getProject(projectId)) throw new Error("Pick a project open in the hub.");
  if (!title) throw new Error("A goal needs a title.");
  const id = nanoid(10);
  globalDb
    .prepare("INSERT INTO office_goals (id, project_id, title, criteria, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'todo', ?, ?)")
    .run(id, projectId, title, String(input.criteria ?? "").trim().slice(0, 4000), now(), now());
  broadcast("office", {});
  return { id };
}

export function editGoal(id: string, input: { title?: unknown; criteria?: unknown; status?: unknown }): { id: string } {
  const patch: Parameters<typeof updateGoal>[1] = {};
  if (typeof input.title === "string" && input.title.trim()) patch.title = input.title.trim().slice(0, 300);
  if (typeof input.criteria === "string") patch.criteria = input.criteria.trim().slice(0, 4000);
  if (typeof input.status === "string") {
    if (!GOAL_STATUSES.includes(input.status as GoalStatus)) throw new Error(`Unknown goal status '${input.status}'.`);
    patch.status = input.status as GoalStatus;
  }
  updateGoal(id, patch);
  broadcast("office", {});
  return { id };
}

export function deleteGoal(id: string): { id: string } {
  globalDb.prepare("DELETE FROM office_goals WHERE id = ?").run(id);
  broadcast("office", {});
  return { id };
}

/** Hands a goal to a new session in its project. */
export function startGoal(id: string, size: { cols?: unknown; rows?: unknown }): { sessionId: string } {
  const goal = goalRow(id);
  const terminal = inProject(goal.project_id, () =>
    startSession({
      prompt: renderPrompt("typed.officeGoal", { goal: goal.title, criteria: goal.criteria || "you judge that the goal is met" }),
      category: "auto",
      name: `Goal: ${goal.title}`.slice(0, 120),
      permissionMode: OFFICE_PERMISSION_MODE,
      handedOver: true,
      origin: "manual",
      ...sizeOf(size),
    }),
  );
  updateGoal(id, { status: "doing", session_id: terminal.sessionId, summary: null });
  broadcast("office", {});
  return { sessionId: terminal.sessionId };
}

/**
 * A goal told to Claude in a new terminal rather than written in a form: the session starts empty
 * (done protocol on, bypassPermissions) and the goal is in doing at once, titled as its session is.
 */
export function openGoal(input: { projectId?: unknown; cols?: unknown; rows?: unknown }): { id: string; sessionId: string } {
  const projectId = String(input.projectId ?? "");
  const terminal = inProject(projectId, () =>
    startSession({ category: "auto", permissionMode: OFFICE_PERMISSION_MODE, handedOver: true, origin: "manual", ...sizeOf(input) }),
  );
  const id = nanoid(10);
  globalDb
    .prepare("INSERT INTO office_goals (id, project_id, title, criteria, status, session_id, created_at, updated_at) VALUES (?, ?, '', '', 'doing', ?, ?, ?)")
    .run(id, projectId, terminal.sessionId, now(), now());
  broadcast("office", {});
  return { id, sessionId: terminal.sessionId };
}

/** Sends a goal back from review: the feedback typed into its own session, resumed. */
export function sendBackGoal(id: string, feedback: unknown, size: { cols?: unknown; rows?: unknown }): { sessionId: string } {
  const goal = goalRow(id);
  const text = String(feedback ?? "").trim();
  if (!text) throw new Error("Say what is still missing.");
  if (!goal.session_id) return startGoal(id, size);
  const terminal = inProject(goal.project_id, () =>
    startSession({ resumeId: goal.session_id!, prompt: renderPrompt("typed.officeGoalFeedback", { feedback: text }), permissionMode: OFFICE_PERMISSION_MODE, handedOver: true, ...sizeOf(size) }),
  );
  updateGoal(id, { status: "doing", session_id: terminal.sessionId, summary: null });
  broadcast("office", {});
  return { sessionId: terminal.sessionId };
}

/** Every goal; one whose session has reported done since is moved to review, with its summary. */
function goals(projects: Map<string, ProjectRef>): Goal[] {
  const rows = globalDb.prepare("SELECT * FROM office_goals ORDER BY created_at").all() as GoalRow[];
  // Listed once per project, not once per goal: listing reads every transcript.
  const views = new Map<string, ReturnType<typeof listSessions>>();
  const viewsOf = (projectId: string) => {
    if (!views.has(projectId)) views.set(projectId, listSessions());
    return views.get(projectId)!;
  };
  return rows.map((row) => {
    let session: Goal["session"] = null;
    // A goal opened as a terminal has no title of its own: it is what its session is called.
    let title = row.title;
    const project = getProject(row.project_id);
    if (row.session_id && project) {
      try {
        withProject(project, () => {
          const found = getSessionRow(row.session_id!);
          if (!found) return;
          const view = viewsOf(project.id).find((item) => item.id === row.session_id);
          session = { status: found.status, live: view?.live ?? false };
          if (!title && view) title = view.title;
          if (row.status !== "doing" || found.status !== "done") return;
          let summary = "";
          try {
            summary = String((JSON.parse(found.done_json ?? "{}") as { summary?: unknown }).summary ?? "");
          } catch {
            // An unreadable report still ends the work; the session holds the rest.
          }
          updateGoal(row.id, { status: "review", summary });
          row.status = "review";
          row.summary = summary;
        });
      } catch (error) {
        console.error("[office] goal", row.id, (error as Error).message);
      }
    }
    return {
      id: row.id,
      project: projects.get(row.project_id) ?? { id: row.project_id, name: row.project_id },
      title,
      criteria: row.criteria,
      status: row.status,
      sessionId: row.session_id,
      session,
      summary: row.summary,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  });
}

const SHARED_SCOPES = new Set(["user", "plugin", "built-in"]);

/** Reads every project in its own context; given by routes.ts, which owns that loop. */
type Across = <T>(read: (info: { id: string; name: string }) => T) => T[];

/**
 * A project's agents, read again at most every half minute: the office redraws on every transcript
 * line of a live session, and the inventory reads every settings, plugin and agent file.
 */
const AGENTS_MS = 30_000;
const agentsRead = new Map<string, { at: number; agents: ReturnType<typeof readInventory>["agents"] }>();
function agentsOf(projectId: string): ReturnType<typeof readInventory>["agents"] {
  const held = agentsRead.get(projectId);
  if (held && Date.now() - held.at < AGENTS_MS) return held.agents;
  const agents = readInventory().agents;
  agentsRead.set(projectId, { at: Date.now(), agents });
  return agents;
}

export function office(across: Across) {
  const set = departmentsBy("set");
  const guesses = departmentsBy("guess");
  const agents = new Map<string, OfficeAgent & { path: string }>();

  const perProject = across((info) => {
    const project = { id: info.id, name: info.name };
    for (const agent of agentsOf(info.id)) {
      const shared = SHARED_SCOPES.has(agent.scope);
      const key = shared ? agent.name : `${info.id}:${agent.name}`;
      if (agents.has(key)) continue;
      agents.set(key, { key, name: agent.name, description: agent.description, scope: agent.scope, model: agent.model ?? null, project: shared ? null : project, department: "", source: "guess", path: agent.path });
    }
    const sessions = listSessions()
      .filter((session) => session.live)
      .map((session) => {
        const work = session.status === "running" || session.status === "waiting" ? activeWork(session.id) : null;
        return {
          id: session.id,
          project,
          title: session.title,
          status: session.status,
          origin: session.origin,
          runId: session.runId,
          openInteractions: session.openInteractions,
          tool: work?.tool ? { name: work.tool.name, summary: work.tool.summary } : null,
          subagents: (work?.subagents ?? []).map((sub) => ({
            id: sub.id,
            agentType: sub.agentType,
            agentKey: sub.agentType,
            description: sub.description,
            tool: sub.tool ? { name: sub.tool.name, summary: sub.tool.summary } : null,
          })),
        };
      });
    return { project, sessions, today: today(project) };
  });

  const unplaced: Array<{ key: string; name: string; description: string }> = [];
  const list: OfficeAgent[] = [...agents.values()].map(({ path, ...agent }) => {
    if (set[agent.key]) return { ...agent, department: set[agent.key], source: "set" };
    let fromFile = "";
    if (path) {
      try {
        fromFile = frontMatter(fs.readFileSync(path, "utf8")).department ?? "";
      } catch {
        // Gone since the inventory was read.
      }
    }
    if (fromFile) return { ...agent, department: fromFile, source: "file" };
    if (agent.scope === "built-in" && BUILT_IN[agent.name]) return { ...agent, department: BUILT_IN[agent.name], source: "built-in" };
    if (!guesses[agent.key]) unplaced.push(agent);
    return { ...agent, department: guesses[agent.key] ?? wordGuess(agent.name, agent.description), source: "guess" };
  });
  guessInBackground(unplaced);

  // A subagent works at its own project's agent of that name, else at the shared one.
  const sessions = perProject.flatMap((item) => item.sessions);
  for (const session of sessions)
    for (const sub of session.subagents) {
      const own = `${session.project.id}:${sub.agentType}`;
      if (agents.has(own)) sub.agentKey = own;
    }

  return {
    agents: list,
    departments: DEPARTMENTS,
    sessions,
    today: perProject.flatMap((item) => item.today).sort((a, b) => a.at.localeCompare(b.at)),
    goals: goals(new Map(perProject.map((item) => [item.project.id, item.project]))),
  };
}
