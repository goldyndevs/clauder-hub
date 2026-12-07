import { findClaudeCode } from "./claudeCode.js";
import { withProject } from "./context.js";
import { globalProject } from "./projects.js";
import { getProfile, profileEnv, saveProfileToken } from "./profiles.js";
import { getTerminal, killTerminal, spawnTerminal } from "./terminals.js";

/**
 * Signing an account in with a long-lived token: `claude setup-token` runs in
 * a terminal of the hub's own, shown to the person in a dialog, who goes
 * through the browser sign-in as usual. The token it prints at the end is
 * taken from its output (asked for by the person: it is what this is for),
 * kept in the hub's database and given to that account's sessions as
 * CLAUDE_CODE_OAUTH_TOKEN. It never goes back to the page.
 */

interface Flow {
  terminalId: string;
  state: "running" | "saved" | "ended";
}

const flows = new Map<string, Flow>();

// eslint-disable-next-line no-control-regex
const ESCAPES = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?<>=]*[ -/]*[@-~]|\x1b[()][0-9A-Za-z]|\x1b[=>78DEHMc]/g;

/** The token in what the command printed: its start, and the lines that carry it on when it wraps. */
export function findToken(output: string): string | null {
  const lines = output.replace(ESCAPES, "").split(/\r?\n|\r/);
  for (let index = 0; index < lines.length; index += 1) {
    const at = lines[index].indexOf("sk-ant-oat");
    if (at === -1) continue;
    let token = lines[index].slice(at).trim();
    if (!/^[\w-]+$/.test(token)) continue;
    for (let next = index + 1; next < lines.length; next += 1) {
      const part = lines[next].trim();
      if (!part || !/^[\w-]+$/.test(part)) break;
      token += part;
    }
    if (token.length >= 60) return token;
  }
  return null;
}

export function startTokenSetup(profileId: string): { terminalId: string } {
  if (!getProfile(profileId)) throw new Error("No such account.");
  const running = flows.get(profileId);
  if (running?.state === "running" && getTerminal(running.terminalId)) return { terminalId: running.terminalId };
  const claude = findClaudeCode();
  if (!claude) throw new Error("Claude Code is not installed.");
  // The account's folder, without a token it may already have: this is the one being replaced.
  const { CLAUDE_CODE_OAUTH_TOKEN: _old, ...env } = profileEnv(profileId);
  const terminal = withProject(globalProject(), () =>
    spawnTerminal({ file: claude, args: ["setup-token"], sessionId: `setup-token-${profileId}`, cols: 100, rows: 28, env, utility: true }),
  );
  const flow: Flow = { terminalId: terminal.id, state: "running" };
  flows.set(profileId, flow);
  let output = "";
  terminal.pty.onData((data) => {
    if (flow.state !== "running") return;
    output = (output + data).slice(-200_000);
    const token = findToken(output);
    if (!token) return;
    saveProfileToken(profileId, token);
    flow.state = "saved";
    // A moment for the person to see it done before the terminal goes.
    setTimeout(() => killTerminal(terminal), 1500);
  });
  terminal.pty.onExit(() => {
    if (flow.state === "running") flow.state = "ended";
  });
  return { terminalId: terminal.id };
}

export function tokenSetupState(profileId: string): { state: Flow["state"] | "none"; terminalId: string | null } {
  const flow = flows.get(profileId);
  return { state: flow?.state ?? "none", terminalId: flow?.terminalId ?? null };
}

export function cancelTokenSetup(profileId: string): void {
  const flow = flows.get(profileId);
  const terminal = flow && getTerminal(flow.terminalId);
  if (terminal) killTerminal(terminal);
}
