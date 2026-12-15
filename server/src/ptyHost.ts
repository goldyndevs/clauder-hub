import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import nodeModule from "node:module";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { hubHome, runDir } from "./paths.js";

/**
 * The hub's side of the terminal host (`bin/pty-host.mjs`): the process that
 * owns the ptys, so sessions keep running when the hub stops or restarts. A
 * pty here is a handle that forwards to it; output and exits come back over
 * the same pipe. The first connect lists what the host already runs, for the
 * projects to adopt as they boot (terminals.ts `adoptTerminals`).
 */

export interface HostPty {
  readonly id: string;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
  /** What the host keeps about the terminal, handed back when a hub adopts it. */
  setMeta(meta: Record<string, unknown>): void;
  onData(listener: (data: string) => void): void;
  onExit(listener: (event: { exitCode: number }) => void): void;
}

/** A terminal the host was running when this hub connected. */
export interface HostTerminal {
  id: string;
  meta: { sessionId?: string; token?: string; projectId?: string; utility?: boolean; port?: number };
  cols: number;
  rows: number;
  startedAt: string;
  /** Set when it ended while no hub was connected. */
  exited?: number;
  backlog: string;
}

/** One host per hub home, so a test hub (CLAUDER_HUB_HOME) gets its own. */
export const hostPipe =
  process.platform === "win32"
    ? `\\\\.\\pipe\\clauder-hub-${crypto.createHash("sha1").update(hubHome.toLowerCase()).digest("hex").slice(0, 12)}`
    : path.join(hubHome, "pty-host.sock");

/** bin/pty-host.mjs from server/src (dev) and from server/dist (the bundle) alike. */
const hostScript = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "pty-host.mjs");

/**
 * Where the host runs from: its own copy under run/, with node-pty beside it.
 * npm rewrites the installed package on every update (npx clauder-hub), and a
 * host still running from there would find its pty files gone, so every new
 * session would fail. Named by content, so an update gets a new copy and a
 * running host keeps the one it started from.
 */
function hostCopy(): string {
  try {
    const ptyDir = path.dirname(nodeModule.createRequire(hostScript).resolve("@lydell/node-pty"));
    const platformName = `@lydell/node-pty-${process.platform}-${process.arch}`;
    const platformDir = path.dirname(path.dirname(nodeModule.createRequire(path.join(ptyDir, "index.js")).resolve(platformName)));
    const hash = crypto.createHash("sha1").update(fs.readFileSync(hostScript)).update(fs.readFileSync(path.join(ptyDir, "package.json"))).digest("hex").slice(0, 12);
    const base = path.join(runDir, "pty-host");
    const dir = path.join(base, hash);
    const script = path.join(dir, "pty-host.mjs");
    if (fs.existsSync(path.join(dir, ".ready"))) return script;
    fs.rmSync(dir, { recursive: true, force: true });
    const modules = path.join(dir, "node_modules", "@lydell");
    fs.cpSync(ptyDir, path.join(modules, "node-pty"), { recursive: true });
    if (path.relative(ptyDir, platformDir).startsWith("..")) fs.cpSync(platformDir, path.join(modules, path.basename(platformDir)), { recursive: true });
    fs.copyFileSync(hostScript, script);
    fs.writeFileSync(path.join(dir, ".ready"), "");
    // Older copies: called only when no host answered, so none runs from them.
    for (const old of fs.readdirSync(base)) {
      if (old === hash) continue;
      try {
        fs.rmSync(path.join(base, old), { recursive: true, force: true });
      } catch {
        // Kept for the next start.
      }
    }
    return script;
  } catch (error) {
    console.error(`  terminals: running the host from the package: ${(error as Error).message}`);
    return hostScript;
  }
}

class RemotePty implements HostPty {
  private data: Array<(data: string) => void> = [];
  private exit: Array<(event: { exitCode: number }) => void> = [];
  constructor(readonly id: string) {}
  write(data: string): void {
    send({ t: "write", id: this.id, data });
  }
  resize(cols: number, rows: number): void {
    send({ t: "resize", id: this.id, cols, rows });
  }
  kill(): void {
    send({ t: "kill", id: this.id });
  }
  setMeta(meta: Record<string, unknown>): void {
    send({ t: "meta", id: this.id, meta });
  }
  onData(listener: (data: string) => void): void {
    this.data.push(listener);
  }
  onExit(listener: (event: { exitCode: number }) => void): void {
    this.exit.push(listener);
  }
  emitData(data: string): void {
    for (const listener of this.data) listener(data);
  }
  emitExit(exitCode: number): void {
    ptys.delete(this.id);
    for (const listener of this.exit) listener({ exitCode });
  }
}

const ptys = new Map<string, RemotePty>();
let socket: net.Socket | null = null;
let connecting: Promise<HostTerminal[]> | null = null;
let closing = false;
/** Connected and listed: lines go straight to the host. */
let ready = false;
/** Lines written while the pipe was down, sent once it is up. */
let queue: string[] = [];
let listed: ((list: HostTerminal[]) => void) | null = null;
/** What the host ran when this hub first connected, for the projects to adopt as they boot. */
let atStart: HostTerminal[] | null = null;
export const hostTerminalsAtStart = (): HostTerminal[] => atStart ?? [];
/** Once every project has booted: a project added later starts with nothing to adopt. */
export const forgetHostTerminalsAtStart = (): void => {
  atStart = [];
};

function send(message: Record<string, unknown>): void {
  const line = `${JSON.stringify(message)}\n`;
  if (ready && socket && !socket.destroyed) socket.write(line);
  else {
    queue.push(line);
    if (!connecting && !closing) void connectHost().catch((error) => console.error(`  terminals: ${(error as Error).message}`));
  }
}

function receive(message: { t: string; id?: string; data?: string; code?: number; error?: string; terminals?: HostTerminal[] }): void {
  if (message.t === "list") {
    listed?.(message.terminals ?? []);
    listed = null;
    return;
  }
  const target = message.id ? ptys.get(message.id) : undefined;
  if (!target) return;
  if (message.t === "data" && typeof message.data === "string") target.emitData(message.data);
  else if (message.t === "exit") {
    if (message.error) console.error(`  terminals: could not start: ${message.error}`);
    target.emitExit(Number(message.code ?? -1));
  }
}

function tryConnect(): Promise<net.Socket | null> {
  return new Promise((resolve) => {
    const candidate = net.connect(hostPipe);
    candidate.once("connect", () => resolve(candidate));
    candidate.once("error", () => resolve(null));
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Connects to the host, starting it when none runs, and returns what it
 * already runs. Called at start-up; again by itself if the host went away.
 */
export function connectHost(): Promise<HostTerminal[]> {
  if (connecting) return connecting;
  connecting = (async () => {
    let found = await tryConnect();
    if (!found) {
      spawn(process.execPath, [hostCopy(), "--launch", hostPipe], { stdio: "ignore", windowsHide: true }).on("error", () => {});
      for (let attempt = 0; attempt < 50 && !found; attempt += 1) {
        await sleep(100);
        found = await tryConnect();
      }
    }
    if (!found) throw new Error("the terminal host did not start, so no session can run.");
    socket = found;
    found.setEncoding("utf8");
    let buffer = "";
    found.on("data", (chunk: string) => {
      buffer += chunk;
      let newline: number;
      while ((newline = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        try {
          receive(JSON.parse(line));
        } catch (error) {
          console.error("  terminals:", error);
        }
      }
    });
    found.on("error", () => {});
    found.on("close", () => {
      if (socket !== found) return;
      socket = null;
      ready = false;
      if (closing) return;
      // The host died, and its terminals with it.
      console.error("  terminals: the terminal host stopped; its sessions ended with it.");
      for (const pty of [...ptys.values()]) pty.emitExit(-1);
    });
    const list = await new Promise<HostTerminal[]>((resolve) => {
      listed = resolve;
      found!.write(`${JSON.stringify({ t: "list" })}\n`);
    });
    for (const line of queue) found.write(line);
    queue = [];
    ready = true;
    atStart ??= list;
    return list;
  })().finally(() => {
    connecting = null;
  });
  return connecting;
}

export function spawnPty(input: { id: string; file: string; args: string[]; cwd: string; env: Record<string, string>; cols: number; rows: number; meta: HostTerminal["meta"] }): HostPty {
  const pty = new RemotePty(input.id);
  ptys.set(input.id, pty);
  send({ t: "spawn", ...input });
  return pty;
}

/** A handle on a terminal the host already runs. */
export function adoptPty(id: string): HostPty {
  const pty = new RemotePty(id);
  ptys.set(id, pty);
  return pty;
}

/** The hub stopping: it lets go of the pipe, and the host runs on. */
export function disconnectHost(): void {
  closing = true;
  socket?.end();
}
