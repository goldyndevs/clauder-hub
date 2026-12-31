import { SerializeAddon } from "@xterm/addon-serialize";
import headless from "@xterm/headless";
import { nanoid } from "nanoid";
import type { WebSocket } from "ws";
import { bindProject, currentProject } from "./context.js";
import { broadcast } from "./events.js";
import { projectRoot } from "./paths.js";
import { adoptPty, spawnPty, type HostPty, type HostTerminal } from "./ptyHost.js";

/**
 * A terminal is a real `claude` process in a pseudo-terminal. The dashboard
 * shows it with xterm.js and adds nothing to it: what you see and type is the
 * Claude Code TUI itself. It outlives the browser tab; closing the page only
 * detaches, the way tmux does, and reopening replays what was missed. It
 * outlives the hub too: the pty belongs to the terminal host (ptyHost.ts), and
 * a hub that starts again adopts what it still runs.
 */
export interface Terminal {
  id: string;
  /** The Claude Code session it runs. Learned from the SessionStart hook if it changes on resume. */
  sessionId: string;
  /** Authenticates this terminal's hook calls. */
  token: string;
  /** The project it runs in; its hooks and its exit are handled there. */
  projectId: string;
  pty: HostPty;
  startedAt: string;
  clients: Set<WebSocket>;
  /** Clients attaching now: what is printed until the screen is handed to them, sent right after it. */
  joining: Map<WebSocket, string[]>;
  /** When it last printed anything (ms), for telling a run that waits from one that works (watchdog.ts). */
  lastOutputAt: number;
  cols: number;
  rows: number;
  /** The screen as a terminal would show it now, kept on the hub, so a dialog is read from its real lines (watchdog.ts). */
  screen: InstanceType<typeof headless.Terminal>;
  /** Writes the screen (and its scrollback) out as the escapes that draw it again: what a client that attaches gets. */
  serializer: SerializeAddon;
  /** Stopped on purpose to be resumed at once (an MCP was installed), so its exit ends nothing. */
  restarting?: boolean;
  /** Closed by the hub because the task is done. */
  finished?: boolean;
  /** Claude is working a turn (its "esc to interrupt" line shows), read from the screen by watchdog.ts; unset until first read. */
  busy?: boolean;
  /** The hub's own (`claude setup-token`): no session, so never listed with them. */
  utility?: boolean;
}

/** Lines above the screen a client that attaches gets back. */
const SCROLLBACK = 1000;
const terminals = new Map<string, Terminal>();
const exitListeners = new Set<(terminal: Terminal, exitCode: number) => void>();

export function onTerminalExit(listener: (terminal: Terminal, exitCode: number) => void): void {
  exitListeners.add(listener);
}

/**
 * Markers a parent Claude Code session leaves in its children's environment.
 * A hub started from inside a session would hand them on, and the sessions it
 * starts would then think they are subagents (and, for one, stop saving their
 * transcript).
 */
const INHERITED_MARKERS = [
  "CLAUDECODE",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_EXECPATH",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_PID",
  "CLAUDE_EFFORT",
  "AI_AGENT",
];

export function childEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !INHERITED_MARKERS.includes(key)) env[key] = value;
  }
  // The page draws every pty with xterm.js. Started from PowerShell there is no TERM, and Claude Code
  // then falls back to ASCII (">" for its prompt and selection), which the screen readers here do not expect.
  return { ...env, TERM: env.TERM || "xterm-256color", CLAUDER_HUB: "1", FORCE_COLOR: "1" };
}

export function spawnTerminal(input: { file: string; args: string[]; sessionId: string; token?: string; cols?: number; rows?: number; env?: Record<string, string>; utility?: boolean }): Terminal {
  const cols = input.cols ?? 120;
  const rows = input.rows ?? 32;
  const id = nanoid(10);
  const token = input.token ?? nanoid(24);
  const projectId = currentProject().id;
  const child = spawnPty({
    id,
    file: input.file,
    args: input.args,
    cwd: projectRoot(),
    env: { ...childEnv(), ...(input.env ?? {}) },
    cols,
    rows,
    meta: { sessionId: input.sessionId, token, projectId, utility: input.utility },
  });
  return track({ id, sessionId: input.sessionId, token, projectId, pty: child, startedAt: new Date().toISOString(), cols, rows, utility: input.utility }, "");
}

/**
 * The current project's terminals the host kept running while no hub was
 * there, made this hub's again with the screen they had. Returns the
 * sessions of the ones that ended meanwhile: those ended on their own.
 */
export function adoptTerminals(list: HostTerminal[]): { adopted: number; ended: string[] } {
  const projectId = currentProject().id;
  const ended: string[] = [];
  let adopted = 0;
  for (const item of list) {
    if (item.meta.projectId !== projectId || !item.meta.sessionId || !item.meta.token || terminals.has(item.id)) continue;
    // A hub task (setup-token) was its old hub's alone: nothing here waits on it any more.
    if (item.meta.utility) {
      if (item.exited === undefined) adoptPty(item.id).kill();
      continue;
    }
    if (item.exited !== undefined) {
      ended.push(item.meta.sessionId);
      continue;
    }
    track(
      { id: item.id, sessionId: item.meta.sessionId, token: item.meta.token, projectId, pty: adoptPty(item.id), startedAt: item.startedAt, cols: item.cols, rows: item.rows, utility: item.meta.utility },
      item.backlog,
    );
    adopted += 1;
  }
  return { adopted, ended };
}

/** What no project took (a project removed meanwhile, a hub task): stopped, since nothing would show it. */
export function stopUnadopted(list: HostTerminal[]): void {
  for (const item of list) if (item.exited === undefined && !terminals.has(item.id)) adoptPty(item.id).kill();
}

function track(base: Pick<Terminal, "id" | "sessionId" | "token" | "projectId" | "pty" | "startedAt" | "cols" | "rows" | "utility">, backlog: string): Terminal {
  const child = base.pty;
  const terminal: Terminal = {
    ...base,
    clients: new Set(),
    joining: new Map(),
    lastOutputAt: Date.now(),
    screen: new headless.Terminal({ cols: base.cols, rows: base.rows, scrollback: SCROLLBACK, allowProposedApi: true }),
    serializer: new SerializeAddon(),
  };
  terminal.screen.loadAddon(terminal.serializer);
  if (backlog) terminal.screen.write(backlog);
  terminals.set(terminal.id, terminal);

  // Output arrives from the host's pipe: each handler is put back in this terminal's project.
  child.onData(bindProject((data: string) => {
    terminal.screen.write(data);
    terminal.lastOutputAt = Date.now();
    for (const early of terminal.joining.values()) early.push(data);
    const frame = JSON.stringify({ type: "output", data });
    for (const client of terminal.clients) if (client.readyState === client.OPEN) client.send(frame);
  }));

  child.onExit(bindProject(({ exitCode }: { exitCode: number }) => {
    terminals.delete(terminal.id);
    terminal.screen.dispose();
    const frame = JSON.stringify({ type: "exit", code: exitCode });
    for (const client of terminal.clients) {
      if (client.readyState === client.OPEN) client.send(frame);
      client.close();
    }
    for (const listener of exitListeners) {
      try {
        listener(terminal, exitCode);
      } catch (error) {
        console.error("[terminal] exit listener failed:", error);
      }
    }
    broadcast("sessions", {});
  }));

  broadcast("sessions", {});
  return terminal;
}

export function getTerminal(id: string): Terminal | undefined {
  return terminals.get(id);
}

/** The current project's terminal running that session. */
export function terminalForSession(sessionId: string): Terminal | undefined {
  const projectId = currentProject().id;
  for (const terminal of terminals.values()) if (terminal.sessionId === sessionId && terminal.projectId === projectId && !terminal.utility) return terminal;
  return undefined;
}

/** The current project's terminals. */
export function listTerminals(): Terminal[] {
  const projectId = currentProject().id;
  return [...terminals.values()].filter((terminal) => terminal.projectId === projectId && !terminal.utility);
}

/** Every project's, for finding a hook's terminal by its token. */
export function allTerminals(): Terminal[] {
  return [...terminals.values()];
}

export function attachClient(terminal: Terminal, socket: WebSocket): void {
  // The screen as it is now, not the raw output that drew it: replaying a cut-off stream of a TUI that
  // redraws in place leaves a garbled screen, and what is typed at the prompt looks gone. Output that
  // arrives before the screen has taken in everything up to here follows it, in order.
  const early: string[] = [];
  terminal.joining.set(socket, early);
  terminal.screen.write("", () => {
    terminal.joining.delete(socket);
    if (socket.readyState !== socket.OPEN) return;
    const data = terminal.serializer.serialize({ scrollback: SCROLLBACK }) + early.join("");
    if (data) socket.send(JSON.stringify({ type: "output", data }));
    terminal.clients.add(socket);
  });
  socket.on("message", (raw) => {
    let message: any;
    try {
      message = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (message?.type === "input" && typeof message.data === "string") terminal.pty.write(message.data);
    else if (message?.type === "resize") resizeTerminal(terminal, Number(message.cols), Number(message.rows));
  });
  socket.on("close", () => {
    terminal.clients.delete(socket);
    terminal.joining.delete(socket);
  });
}

function resizeTerminal(terminal: Terminal, cols: number, rows: number): void {
  if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 10 || rows < 4) return;
  if (cols === terminal.cols && rows === terminal.rows) return;
  terminal.cols = cols;
  terminal.rows = rows;
  try {
    terminal.pty.resize(cols, rows);
    terminal.screen.resize(cols, rows);
  } catch {
    // The process is on its way out.
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The lines on the terminal's screen now (the alternate screen when Claude
 * draws full screen), once everything it printed has been taken in.
 */
export function screenLines(terminal: Terminal): Promise<string[]> {
  return new Promise((resolve) =>
    terminal.screen.write("", () => {
      const buffer = terminal.screen.buffer.active;
      const lines: string[] = [];
      for (let row = 0; row < terminal.screen.rows; row += 1) lines.push(buffer.getLine(buffer.baseY + row)?.translateToString(true) ?? "");
      resolve(lines);
    }),
  );
}

/** Raw keys, for answering a dialog: "1", "\x1b", "\r". */
export async function pressKeys(terminal: Terminal, ...keys: string[]): Promise<void> {
  for (const key of keys) {
    terminal.pty.write(key);
    await sleep(120);
  }
}

/**
 * Types a message into Claude Code's prompt and submits it, as if typed. A
 * multi-line message goes in as a bracketed paste, so its newlines stay
 * newlines instead of each one submitting.
 */
export async function typeMessage(terminal: Terminal, text: string): Promise<void> {
  const body = text.replace(/\r\n/g, "\n");
  terminal.pty.write(body.includes("\n") ? `\x1b[200~${body}\x1b[201~` : body);
  await sleep(250);
  terminal.pty.write("\r");
}

export function killTerminal(terminal: Terminal): void {
  try {
    terminal.pty.kill();
  } catch {
    // Already gone.
  }
}

export function waitForExit(terminal: Terminal, timeoutMs = 10_000): Promise<void> {
  return new Promise((resolve) => {
    const started = Date.now();
    const check = () => {
      if (!terminals.has(terminal.id) || Date.now() - started > timeoutMs) return resolve();
      setTimeout(check, 100);
    };
    check();
  });
}

/**
 * Stop all, asked for by the person: every session's terminal ends, as if each
 * were closed. Stopping the hub does not do this; its terminals run on.
 */
export function stopAllTerminals(): number {
  const all = [...terminals.values()].filter((terminal) => !terminal.utility);
  for (const terminal of all) killTerminal(terminal);
  return all.length;
}

/** A project removed from the hub takes its sessions with it; returns them, to wait for their exits. */
export function killProjectTerminals(projectId: string): Terminal[] {
  const killed = [...terminals.values()].filter((terminal) => terminal.projectId === projectId);
  for (const terminal of killed) killTerminal(terminal);
  return killed;
}
