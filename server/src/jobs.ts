import { Cron } from "croner";
import { nanoid } from "nanoid";
import { ClaudeMissing } from "./claudeCode.js";
import { claudeSettings, PERMISSION_MODES } from "./claudeSettings.js";
import { bindProject, currentProject } from "./context.js";
import { db, now, parseJson } from "./db.js";
import { broadcast } from "./events.js";
import { promptText, render } from "./prompts.js";
import { getSessionRow, setSessionStatus, startSession } from "./sessions.js";
import { killTerminal, listTerminals, onTerminalExit, terminalForSession } from "./terminals.js";
import { getPreset } from "./toolset.js";

/**
 * Jobs start sessions without anyone at the keyboard: on a cron schedule, or
 * when something POSTs to the job's webhook. Every start goes through one
 * queue and runs one session at a time, because they all work in the same
 * checkout. A run ends when its session reports done (see hooks.ts) or its
 * terminal exits.
 */
/** A value a job's prompt takes as {{name}}, given when it is run; cron runs use the default. */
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
  /** The toolset preset its runs start with; null is the default preset. */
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
  /** Queued again to carry on its own session (Resume), rather than to start a new one. */
  resume: boolean;
  /** The job's parameter values this run used, defaults filled in; null for a run without a job or params. */
  params: ParamValues | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

interface JobRow {
  id: string;
  name: string;
  kind: Job["kind"];
  schedule: string;
  prompt: string;
  category: string;
  token: string;
  enabled: number;
  preset_id: string | null;
  params: string | null;
  last_run_at: string | null;
  created_at: string;
}

/** Every project's cron jobs, keyed <project id>:<job id>. */
const crons = new Map<string, Cron>();
const cronKey = (jobId: string) => `${currentProject().id}:${jobId}`;

const toJob = (row: JobRow): Job => ({
  id: row.id,
  name: row.name,
  kind: row.kind,
  schedule: row.schedule,
  prompt: row.prompt,
  category: row.category,
  presetId: row.preset_id,
  params: parseJson<JobParam[]>(row.params, []),
  token: row.token,
  enabled: Boolean(row.enabled),
  lastRunAt: row.last_run_at,
  nextRunAt: crons.get(cronKey(row.id))?.nextRun()?.toISOString() ?? null,
  createdAt: row.created_at,
});

export function listJobs(): Job[] {
  return (db.prepare("SELECT * FROM jobs ORDER BY created_at").all() as JobRow[]).map(toJob);
}

export function getJob(id: string): Job | null {
  const row = db.prepare("SELECT * FROM jobs WHERE id = ?").get(id) as JobRow | undefined;
  return row ? toJob(row) : null;
}

const PARAM_TYPES = ["number", "string", "boolean"];
const RESERVED = ["now", "payload"];

/** Checks a job's parameter list; throws what is wrong with it. */
function checkParams(input: unknown): JobParam[] {
  if (input == null) return [];
  if (!Array.isArray(input)) throw new Error("params is a list of { name, label?, type, default, description? }.");
  const seen = new Set<string>();
  return input.map((item: any) => {
    const name = String(item?.name ?? "").trim();
    if (!/^[A-Za-z_]\w*$/.test(name)) throw new Error(`Parameter name '${name}' must be letters, digits and _, not starting with a digit.`);
    if (RESERVED.includes(name)) throw new Error(`Parameter name '${name}' is reserved.`);
    if (seen.has(name)) throw new Error(`Parameter '${name}' is listed twice.`);
    seen.add(name);
    if (!PARAM_TYPES.includes(item.type)) throw new Error(`Parameter '${name}': type is number, string or boolean.`);
    const fallback = item.type === "number" ? 0 : item.type === "boolean" ? false : "";
    const param: JobParam = { name, type: item.type, default: coerce({ name, type: item.type } as JobParam, item.default ?? fallback) };
    if (item.label) param.label = String(item.label);
    if (item.description) param.description = String(item.description);
    return param;
  });
}

/** One value as its parameter's type; throws when it is not one. */
function coerce(param: JobParam, value: unknown): number | string | boolean {
  if (param.type === "number") {
    const number = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
    if (!Number.isFinite(number)) throw new Error(`Parameter '${param.name}' must be a number, got ${JSON.stringify(value)}.`);
    return number;
  }
  if (param.type === "boolean") {
    if (value === true || value === "true") return true;
    if (value === false || value === "false") return false;
    throw new Error(`Parameter '${param.name}' must be true or false, got ${JSON.stringify(value)}.`);
  }
  if (typeof value === "object" && value !== null) throw new Error(`Parameter '${param.name}' must be a string.`);
  return String(value);
}

/** Every parameter of the job: the value given, else its default. Unknown names are refused. */
export function resolveParams(job: Job, given: unknown): ParamValues {
  if (given != null && (typeof given !== "object" || Array.isArray(given))) throw new Error("params is an object of name: value.");
  const values = (given ?? {}) as Record<string, unknown>;
  const unknown = Object.keys(values).filter((name) => !job.params.some((param) => param.name === name));
  if (unknown.length) throw new Error(`Unknown parameter${unknown.length > 1 ? "s" : ""}: ${unknown.join(", ")}. This job takes: ${job.params.map((p) => p.name).join(", ") || "none"}.`);
  const result: ParamValues = {};
  for (const param of job.params) result[param.name] = values[param.name] == null ? param.default : coerce(param, values[param.name]);
  return result;
}

export function saveJob(input: { id?: string; name: string; kind: Job["kind"]; schedule?: string; prompt: string; category?: string; presetId?: string | null; params?: unknown; enabled?: boolean }): Job {
  if (!input.name.trim()) throw new Error("A job needs a name.");
  if (!input.prompt.trim()) throw new Error("A job needs a prompt.");
  if (input.kind !== "cron" && input.kind !== "webhook") throw new Error("A job is either cron or webhook.");
  const schedule = (input.schedule ?? "").trim();
  if (input.kind === "cron") {
    try {
      new Cron(schedule, { paused: true }).stop();
    } catch (error) {
      throw new Error(`The schedule is not a valid cron expression: ${(error as Error).message}`);
    }
  }
  const id = input.id ?? nanoid(10);
  const existing = getJob(id);
  // Left out on an edit, the job keeps its parameters; [] clears them.
  const params = input.params === undefined && existing ? existing.params : checkParams(input.params);
  const token = (existing?.token ?? nanoid(32)) as string;
  db.prepare(
    `INSERT INTO jobs (id, name, kind, schedule, prompt, category, preset_id, params, token, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET name = excluded.name, kind = excluded.kind, schedule = excluded.schedule, prompt = excluded.prompt,
       category = excluded.category, preset_id = excluded.preset_id, params = excluded.params, enabled = excluded.enabled, updated_at = excluded.updated_at`,
  ).run(id, input.name.trim(), input.kind, schedule, input.prompt, input.category ?? "auto", input.presetId || null, JSON.stringify(params), token, input.enabled === false ? 0 : 1, now(), now());
  schedule_(id);
  broadcast("jobs", {});
  return getJob(id)!;
}

export function deleteJob(id: string): void {
  crons.get(cronKey(id))?.stop();
  crons.delete(cronKey(id));
  db.prepare("DELETE FROM jobs WHERE id = ?").run(id);
  broadcast("jobs", {});
}

export function rotateToken(id: string): Job {
  db.prepare("UPDATE jobs SET token = ? WHERE id = ?").run(nanoid(32), id);
  broadcast("jobs", {});
  return getJob(id)!;
}

function schedule_(id: string): void {
  const key = cronKey(id);
  crons.get(key)?.stop();
  crons.delete(key);
  const job = getJob(id);
  if (!job || !job.enabled || job.kind !== "cron") return;
  crons.set(
    key,
    new Cron(
      job.schedule,
      { protect: true },
      // A tick fires from a timer: it runs in the job's project.
      bindProject(() => {
        // A throw here would leave croner's protect flag set and the job would never fire again.
        try {
          enqueue({ job, source: "cron", payload: { firedAt: now() } });
        } catch (error) {
          console.error(`[cron] ${job.name}:`, error);
        }
      }),
    ),
  );
}

export function startScheduler(): void {
  for (const job of listJobs()) schedule_(job.id);
}

/** Stops the current project's cron jobs. */
export function stopScheduler(): void {
  const prefix = `${currentProject().id}:`;
  for (const [key, cron] of crons) {
    if (!key.startsWith(prefix)) continue;
    cron.stop();
    crons.delete(key);
  }
}

/** {{payload}} is the whole body as JSON, {{payload.a.b}} one value in it, {{now}} the time, {{name}} a job parameter. */
function renderJobPrompt(template: string, payload: unknown, params: ParamValues): string {
  const values: Record<string, string> = { now: now(), payload: JSON.stringify(payload ?? {}, null, 2) };
  for (const [name, value] of Object.entries(params)) values[name] = String(value);
  const walk = (value: unknown, prefix: string) => {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      for (const [key, inner] of Object.entries(value)) walk(inner, `${prefix}.${key}`);
    }
    values[prefix] = typeof value === "string" ? value : JSON.stringify(value);
  };
  if (payload && typeof payload === "object") for (const [key, inner] of Object.entries(payload)) walk(inner, `payload.${key}`);
  return render(template, values);
}

interface RunRow {
  id: string;
  job_id: string | null;
  source: Run["source"];
  prompt: string;
  category: string;
  status: Run["status"];
  session_id: string | null;
  resume: number;
  params: string | null;
  permission_mode: string | null;
  created_at: string;
  queued_at: string | null;
  started_at: string | null;
  finished_at: string | null;
  job_name: string | null;
}

const toRun = (row: RunRow): Run => ({
  id: row.id,
  jobId: row.job_id,
  jobName: row.job_name,
  source: row.source,
  prompt: row.prompt,
  category: row.category,
  status: row.status,
  sessionId: row.session_id,
  resume: Boolean(row.resume),
  params: parseJson<ParamValues | null>(row.params, null),
  createdAt: row.created_at,
  startedAt: row.started_at,
  finishedAt: row.finished_at,
});

export function listRuns(limit = 100): Run[] {
  return (
    db
      .prepare("SELECT runs.*, jobs.name AS job_name FROM runs LEFT JOIN jobs ON jobs.id = runs.job_id ORDER BY runs.created_at DESC LIMIT ?")
      .all(limit) as RunRow[]
  ).map(toRun);
}

/** One run by id, however old. */
function getRun(id: string): Run | undefined {
  const row = db.prepare("SELECT runs.*, jobs.name AS job_name FROM runs LEFT JOIN jobs ON jobs.id = runs.job_id WHERE runs.id = ?").get(id) as RunRow | undefined;
  return row ? toRun(row) : undefined;
}

/** params are the job's parameter values; any left out take their default, a wrong type throws. */
export function enqueue(input: { job?: Job; source: Run["source"]; payload?: unknown; params?: unknown; prompt?: string; category?: string; permissionMode?: string }): { run: Run; position: number } {
  const params = input.job ? resolveParams(input.job, input.params) : {};
  const prompt = input.job ? renderJobPrompt(input.job.prompt, input.payload, params) : (input.prompt ?? "");
  if (!prompt.trim()) throw new Error("Nothing to run: the prompt is empty.");
  if (input.permissionMode && !PERMISSION_MODES.includes(input.permissionMode)) throw new Error(`Unknown permission mode '${input.permissionMode}'.`);
  const id = nanoid(10);
  db.prepare("INSERT INTO runs (id, job_id, source, prompt, category, status, params, permission_mode, created_at) VALUES (?, ?, ?, ?, ?, 'queued', ?, ?, ?)").run(
    id,
    input.job?.id ?? null,
    input.source,
    prompt,
    input.category ?? input.job?.category ?? "auto",
    Object.keys(params).length ? JSON.stringify(params) : null,
    input.permissionMode || null,
    now(),
  );
  if (input.job) db.prepare("UPDATE jobs SET last_run_at = ? WHERE id = ?").run(now(), input.job.id);
  broadcast("runs", {});
  broadcast("jobs", {});
  const position = queuePosition(id);
  advance();
  const run = getRun(id)!;
  return { run, position };
}

/** A queued run's place in line: by when it joined the queue (a resumed run joins at the back). */
const IN_LINE = "COALESCE(queued_at, created_at)";
function queuePosition(id: string): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM runs WHERE status = 'queued' AND ${IN_LINE} <= (SELECT ${IN_LINE} FROM runs WHERE id = ?)`).get(id) as { n: number }).n;
}

/**
 * Stops a running run: its terminal closes, the conversation is kept, and the
 * queue moves on. Resume it later with resumeRun.
 */
export function stopRun(id: string): void {
  const run = getRun(id);
  if (!run || run.status !== "running" || !run.sessionId) throw new Error("That run is not running.");
  const terminal = terminalForSession(run.sessionId);
  if (!terminal) throw new Error("That run has no running terminal.");
  killTerminal(terminal);
}

/**
 * Queues a stopped run again to carry on its own session (claude --resume),
 * at the back of the line, within the project's limit of runs at a time.
 */
export function resumeRun(id: string): { run: Run; position: number } {
  const run = getRun(id);
  if (!run?.sessionId) throw new Error("That run never started, so there is nothing to resume.");
  if (run.status === "queued" || run.status === "running") throw new Error("That run is already queued or running.");
  if (terminalForSession(run.sessionId)) throw new Error("Its session is already open.");
  db.prepare("UPDATE runs SET status = 'queued', resume = 1, queued_at = ?, finished_at = NULL WHERE id = ?").run(now(), id);
  broadcast("runs", {});
  const position = queuePosition(id);
  advance();
  return { run: getRun(id)!, position };
}

export function cancelRun(id: string): void {
  db.prepare("UPDATE runs SET status = 'cancelled', finished_at = ? WHERE id = ? AND status = 'queued'").run(now(), id);
  broadcast("runs", {});
}

function finishRun(runId: string, status: "done" | "exited"): void {
  db.prepare("UPDATE runs SET status = ?, finished_at = ? WHERE id = ? AND status = 'running'").run(status, now(), runId);
  broadcast("runs", {});
}

let advancing = false;

/**
 * Runs the queue again a moment later, in this project. A project removed
 * meanwhile has its database closed: that is not an error, and a throw from a
 * timer would take the whole hub down.
 */
function advanceSoon(ms: number): void {
  const run = bindProject(advance);
  setTimeout(() => {
    try {
      run();
    } catch (error) {
      console.error("[queue]", (error as Error).message);
    }
  }, ms);
}

/** Projects whose queue waits for Claude Code to be installed or signed in, with one retry timer each. */
const waitingForClaude = new Set<string>();

/** How many of this project's runs may run side by side (the settings key 'maxRuns'); 1 unless changed. */
export const MAX_RUNS_LIMIT = 10;
export function maxRuns(): number {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'maxRuns'").get() as { value: string } | undefined;
  const n = Number(row?.value);
  return Number.isInteger(n) && n >= 1 ? Math.min(n, MAX_RUNS_LIMIT) : 1;
}

export function setMaxRuns(value: unknown): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > MAX_RUNS_LIMIT) throw new Error(`Runs at a time is a whole number from 1 to ${MAX_RUNS_LIMIT}.`);
  db.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('maxRuns', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").run(String(n), now());
  broadcast("runs", {});
  // A higher limit lets queued runs start now.
  advance();
  return n;
}

/** Starts the oldest queued runs while fewer than maxRuns() of the project's runs are running. */
export function advance(): void {
  if (advancing) return;
  advancing = true;
  try {
    while (startNext()) {
      // Each pass starts one run; it stops when the project is full, the queue is empty or a start failed.
    }
  } finally {
    advancing = false;
  }
}

/** Starts the oldest queued run if there is room; true when one started. */
function startNext(): boolean {
  const running = (db.prepare("SELECT COUNT(*) AS n FROM runs WHERE status = 'running'").get() as { n: number }).n;
  if (running >= maxRuns()) return false;
  const next = db.prepare(`SELECT * FROM runs WHERE status = 'queued' ORDER BY ${IN_LINE} LIMIT 1`).get() as RunRow | undefined;
  if (!next) return false;
  const job = next.job_id ? getJob(next.job_id) : null;
  try {
    // A resumed run carries on its own conversation; it keeps its unattended mode and toolset from the session row.
    const terminal = next.resume && next.session_id
      ? startSession({ resumeId: next.session_id, prompt: promptText("typed.resumeRun"), runId: next.id, permissionMode: next.permission_mode || claudeSettings().runPermissionMode, handedOver: next.permission_mode === "bypassPermissions" })
      : startSession({
      prompt: next.prompt,
      origin: next.source === "manual" ? "queue" : next.source,
      runId: next.id,
      category: next.category || "auto",
      // Unattended runs use their own mode from Claude settings; "" leaves it to the user's settings.
      permissionMode: next.permission_mode || claudeSettings().runPermissionMode,
      // Asked for with the run (the Office's), not taken from Claude settings.
      handedOver: next.permission_mode === "bypassPermissions",
      // A job's own preset; without one, startSession falls back to the default preset.
      toolset: job?.presetId ? getPreset(job.presetId)?.toolset : undefined,
      name: job ? `${job.name} ${new Date().toISOString().slice(0, 16).replace("T", " ")}` : undefined,
    });
    db.prepare("UPDATE runs SET status = 'running', session_id = ?, started_at = ? WHERE id = ?").run(terminal.sessionId, now(), next.id);
    broadcast("runs", {});
    return true;
  } catch (error) {
    // Claude Code missing or signed out is fixed on the machine, not in the run: it waits queued and is tried again.
    if (error instanceof ClaudeMissing) {
      if (!waitingForClaude.has(currentProject().id)) {
        waitingForClaude.add(currentProject().id);
        console.error("[queue] waiting for Claude Code:", error.message);
        const retry = bindProject(() => {
          waitingForClaude.delete(currentProject().id);
          advance();
        });
        setTimeout(() => {
          try {
            retry();
          } catch (failure) {
            console.error("[queue]", (failure as Error).message);
          }
        }, 60_000);
      }
      return false;
    }
    console.error("[queue] could not start a run:", (error as Error).message);
    db.prepare("UPDATE runs SET status = 'exited', finished_at = ? WHERE id = ?").run(now(), next.id);
    broadcast("runs", {});
    advanceSoon(1000);
    return false;
  }
}

/** A session's terminal closing settles its run and lets the next one start. */
export function watchRunExits(): void {
  onTerminalExit((terminal) => {
    // Restarted at once: that ends neither the session nor its run.
    if (terminal.restarting) return;
    const row = getSessionRow(terminal.sessionId);
    if (row && row.status !== "done") setSessionStatus(terminal.sessionId, "exited");
    if (row?.run_id) finishRun(row.run_id, row.status === "done" ? "done" : "exited");
    advanceSoon(500);
  });
}

/**
 * At start-up: what was live in the hub's last life and has no terminal now
 * ended with it (the terminal host went too, or the session ended on its
 * own). Sessions whose terminal the host kept, adopted before this, run on.
 */
export function recoverRuns(): number {
  const live = listTerminals().map((terminal) => terminal.sessionId);
  const notLive = (column: string) => (live.length ? ` AND (${column} IS NULL OR ${column} NOT IN (${live.map(() => "?").join(", ")}))` : "");
  const stranded = db.prepare(`UPDATE runs SET status = 'exited', finished_at = ? WHERE status = 'running'${notLive("session_id")}`).run(now(), ...live).changes;
  db.prepare(`UPDATE sessions SET status = 'exited' WHERE status IN ('running', 'waiting')${notLive("id")}`).run(...live);
  db.prepare(`UPDATE interactions SET status = 'closed', answered_by = 'hub restart' WHERE status = 'open'${notLive("session_id")}`).run(...live);
  return stranded;
}
