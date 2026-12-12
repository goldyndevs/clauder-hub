#!/usr/bin/env node
/**
 * The terminal host: owns every `claude` pty the hub starts, so they outlive
 * the hub, the way tmux keeps a shell. The hub talks to it over a local pipe
 * (newline-delimited JSON), one hub at a time; while none is connected the
 * host keeps running its terminals and their recent output, and hands both
 * over when a hub connects again. It quits by itself once it has no terminal
 * and no hub for a minute.
 *
 *   pty-host.mjs --launch <pipe>   starts the host detached and returns at once
 *   pty-host.mjs --serve <pipe>    is the host
 *
 * Launched through --launch so its parent is gone: a tree kill of the hub
 * (Ctrl+C in a dev runner, taskkill /T) does not reach it.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import { fileURLToPath } from "node:url";
import * as pty from "@lydell/node-pty";

const VERSION = 1;
const BACKLOG_LIMIT = 2 * 1024 * 1024;
const IDLE_MS = 60_000;

const [mode, pipe] = process.argv.slice(2);
if (!pipe || (mode !== "--launch" && mode !== "--serve")) {
  console.error("usage: pty-host.mjs --launch|--serve <pipe>");
  process.exit(2);
}

if (mode === "--launch") {
  spawn(process.execPath, [fileURLToPath(import.meta.url), "--serve", pipe], { detached: true, stdio: "ignore", windowsHide: true }).unref();
  process.exit(0);
}

/** id -> { id, meta, cols, rows, startedAt, backlog: string[], size, child, exited?: number } */
const terminals = new Map();
let hub = null;
let idleSince = Date.now();

function send(message) {
  if (hub && !hub.destroyed) hub.write(`${JSON.stringify(message)}\n`);
}

function startTerminal(message) {
  const { id, file, args, cwd, env, cols, rows, meta } = message;
  let child;
  try {
    child = pty.spawn(file, args ?? [], { name: "xterm-256color", cols: cols ?? 120, rows: rows ?? 32, cwd, env });
  } catch (error) {
    send({ t: "exit", id, code: -1, error: String(error?.message ?? error) });
    return;
  }
  const terminal = { id, meta: meta ?? {}, cols, rows, startedAt: new Date().toISOString(), backlog: [], size: 0, child };
  terminals.set(id, terminal);
  child.onData((data) => {
    terminal.backlog.push(data);
    terminal.size += data.length;
    while (terminal.size > BACKLOG_LIMIT && terminal.backlog.length > 1) terminal.size -= terminal.backlog.shift().length;
    send({ t: "data", id, data });
  });
  child.onExit(({ exitCode }) => {
    if (hub) {
      send({ t: "exit", id, code: exitCode });
      terminals.delete(id);
    } else {
      // Told to the next hub, which then knows the session ended on its own.
      terminal.exited = exitCode;
      terminal.backlog = [];
      terminal.size = 0;
    }
  });
}

function handle(message) {
  const terminal = message.id ? terminals.get(message.id) : undefined;
  switch (message.t) {
    case "list": {
      const list = [...terminals.values()].map((item) => ({
        id: item.id,
        meta: item.meta,
        cols: item.cols,
        rows: item.rows,
        startedAt: item.startedAt,
        exited: item.exited,
        backlog: item.exited === undefined ? item.backlog.join("") : "",
      }));
      for (const item of [...terminals.values()]) if (item.exited !== undefined) terminals.delete(item.id);
      send({ t: "list", version: VERSION, pid: process.pid, terminals: list });
      return;
    }
    case "spawn":
      return startTerminal(message);
    case "write":
      if (terminal && terminal.exited === undefined) terminal.child.write(message.data);
      return;
    case "resize":
      if (!terminal || terminal.exited !== undefined) return;
      terminal.cols = message.cols;
      terminal.rows = message.rows;
      try {
        terminal.child.resize(message.cols, message.rows);
      } catch {
        // On its way out.
      }
      return;
    case "meta":
      if (terminal) terminal.meta = { ...terminal.meta, ...message.meta };
      return;
    case "kill":
      try {
        terminal?.child.kill();
      } catch {
        // Already gone.
      }
      return;
  }
}

const server = net.createServer((socket) => {
  // One hub at a time: a newer one replaces one that did not let go.
  if (hub) hub.destroy();
  hub = socket;
  socket.setEncoding("utf8");
  let buffer = "";
  socket.on("data", (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      try {
        handle(JSON.parse(line));
      } catch (error) {
        console.error("[pty-host]", error);
      }
    }
  });
  const gone = () => {
    if (hub === socket) {
      hub = null;
      idleSince = Date.now();
    }
  };
  socket.on("close", gone);
  socket.on("error", gone);
});

function listen() {
  server.listen(pipe);
}
server.on("error", (error) => {
  if (error.code !== "EADDRINUSE") throw error;
  // A socket file (not Windows) left by a host that died: taken over when nothing answers on it.
  const probe = net.connect(pipe);
  probe.once("connect", () => process.exit(0));
  probe.once("error", () => {
    if (process.platform === "win32") process.exit(0);
    fs.rmSync(pipe, { force: true });
    listen();
  });
});
listen();

setInterval(() => {
  const live = [...terminals.values()].some((item) => item.exited === undefined);
  if (hub || live) idleSince = Date.now();
  else if (Date.now() - idleSince > IDLE_MS) process.exit(0);
}, 10_000);
