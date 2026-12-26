import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { hubHome } from "./paths.js";

/**
 * How loaded the machine is, for the global sidebar: CPU since the last read,
 * memory in use, and the disk the hub's home is on. Lets the person see when
 * to stop a few sessions.
 */

type Sample = { idle: number; total: number };
const sample = (): Sample =>
  os.cpus().reduce(
    (sum, cpu) => {
      const times = cpu.times;
      sum.idle += times.idle;
      sum.total += times.user + times.nice + times.sys + times.idle + times.irq;
      return sum;
    },
    { idle: 0, total: 0 },
  );

let last: Sample | null = null;

export async function systemUsage(): Promise<{ cpu: number; memory: { used: number; total: number }; disk: { path: string; used: number; total: number } | null }> {
  if (!last) {
    last = sample();
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  const now = sample();
  const total = now.total - last.total;
  const cpu = total > 0 ? Math.round(100 * (1 - (now.idle - last.idle) / total)) : 0;
  last = now;

  const memory = { used: os.totalmem() - os.freemem(), total: os.totalmem() };

  let disk: { path: string; used: number; total: number } | null = null;
  try {
    const root = path.parse(hubHome).root;
    const stats = fs.statfsSync(root);
    const size = stats.blocks * stats.bsize;
    disk = { path: root, used: size - stats.bavail * stats.bsize, total: size };
  } catch {
    // Not readable here: the sidebar leaves it out.
  }
  return { cpu: Math.max(0, Math.min(100, cpu)), memory, disk };
}
