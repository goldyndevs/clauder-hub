import type { Office, OfficeAgent, OfficeSession, OfficeTool } from "../../lib/types";
import { colourOf, GLYPHS, hashOf, LEAD_LOOK, LEAD_SHIRT, lookOf, mix, sessionColour, shade, sprite, SPRITE_W, type Dir, type Look, type Step } from "./pixel";

/**
 * The Office as a little top-down world on a 16px tile grid: a wall with two
 * whiteboards, a row of lead desks (one per live session, Claude at each), a
 * room per department with a desk per agent, and a lounge. People walk the
 * free tiles (breadth-first paths, four directions): an agent a session sends
 * out stops by that session's lead, then goes to its desk and types; a free
 * one wanders the lounge and its room.
 */

export const T = 16;
export const WALL_ROWS = 6;
const LOUNGE_W = 8;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Desk {
  x: number;
  y: number;
  look: Look;
  lead: boolean;
}

export interface Zone extends Rect {
  name: string;
  colour: string;
  lead: boolean;
}

export interface Work {
  session: OfficeSession;
  description: string;
  tool: OfficeTool | null;
}

export interface Layout {
  cols: number;
  rows: number;
  zones: Zone[];
  lounge: Rect;
  boards: [Rect, Rect];
  window: Rect;
  clock: { x: number; y: number };
  door: { x: number; y: number };
  /** Tiles nobody walks on. */
  blocked: Uint8Array;
  /** The room each tile lies in, by index in `zones`; -1 for the corridors and the lounge. */
  zoneAt: Int16Array;
  deskOf: Map<string, Desk>;
  leadDesks: Desk[];
  props: Array<{ kind: "sofa" | "coffee" | "cooler" | "plant" | "shelf" | "table" | "vending"; x: number; y: number }>;
}

export function buildLayout(cols: number, office: Office, agents: OfficeAgent[], roomOrder: string[], minRows = 0): Layout {
  const mainW = cols - LOUNGE_W - 1;
  const zones: Zone[] = [];
  const deskOf = new Map<string, Desk>();
  const leadDesks: Desk[] = [];

  // Shelf-pack rooms left to right, top to bottom, in the main area.
  let cx = 1;
  let cy = WALL_ROWS + 1;
  let rowH = 0;
  const place = (name: string, colour: string, count: number, lead: boolean) => {
    const perRow = Math.max(1, Math.min(count, Math.floor((mainW - 1) / 3)));
    const w = perRow * 3 + 1;
    const h = Math.ceil(count / perRow) * 3 + 1;
    if (cx + w > mainW + 1) {
      cx = 1;
      cy += rowH + 1;
      rowH = 0;
    }
    const zone: Zone = { name, colour, lead, x: cx, y: cy, w, h };
    zones.push(zone);
    cx += w + 1;
    rowH = Math.max(rowH, h);
    return { zone, perRow };
  };

  const leads = Math.max(3, office.sessions.length);
  const { zone: leadZone, perRow: leadPerRow } = place("Lead desks", LEAD_SHIRT, leads, true);
  for (let i = 0; i < leads; i++) {
    leadDesks.push({ x: leadZone.x + 1 + (i % leadPerRow) * 3, y: leadZone.y + 1 + Math.floor(i / leadPerRow) * 3, look: LEAD_LOOK, lead: true });
  }
  for (const room of roomOrder) {
    const staff = agents.filter((agent) => agent.department === room);
    const { zone, perRow } = place(room, colourOf(room), staff.length, false);
    staff.forEach((agent, i) => {
      deskOf.set(agent.key, { x: zone.x + 1 + (i % perRow) * 3, y: zone.y + 1 + Math.floor(i / perRow) * 3, look: lookOf(agent.name, agent.scope === "built-in"), lead: false });
    });
  }

  const contentBottom = cy + rowH + 1;
  const rows = Math.max(contentBottom, WALL_ROWS + 14, minRows);
  const lounge: Rect = { x: cols - LOUNGE_W, y: WALL_ROWS + 1, w: LOUNGE_W - 1, h: rows - WALL_ROWS - 2 };
  const half = Math.floor((mainW - 1) / 2);
  const boards: [Rect, Rect] = [
    { x: 1, y: 1, w: half, h: WALL_ROWS - 2 },
    { x: 2 + half, y: 1, w: mainW - half - 1, h: WALL_ROWS - 2 },
  ];
  const all: Layout["props"] = [
    { kind: "sofa", x: lounge.x + 1, y: lounge.y + 2 },
    { kind: "table", x: lounge.x + 2, y: lounge.y + 4 },
    { kind: "coffee", x: lounge.x + lounge.w - 1, y: lounge.y },
    { kind: "vending", x: lounge.x + lounge.w - 1, y: lounge.y + 6 },
    { kind: "cooler", x: lounge.x, y: lounge.y + lounge.h - 1 },
    { kind: "plant", x: lounge.x + lounge.w - 1, y: lounge.y + lounge.h - 1 },
    { kind: "shelf", x: lounge.x + 1, y: lounge.y + 8 },
  ];
  const props = all.filter((prop) => prop.y < lounge.y + lounge.h);

  const blocked = new Uint8Array(cols * rows);
  const block = (x: number, y: number) => x >= 0 && y >= 0 && x < cols && y < rows && (blocked[y * cols + x] = 1);
  for (let y = 0; y < WALL_ROWS; y++) for (let x = 0; x < cols; x++) block(x, y);
  for (const desk of [...leadDesks, ...deskOf.values()]) {
    block(desk.x, desk.y);
    block(desk.x + 1, desk.y);
  }
  for (const prop of props) {
    block(prop.x, prop.y);
    if (prop.kind === "sofa" || prop.kind === "table" || prop.kind === "shelf") block(prop.x + 1, prop.y);
    if (prop.kind === "sofa" || prop.kind === "shelf") block(prop.x + 2, prop.y);
  }
  // A wall down the lounge's side, with a gap to walk through.
  for (let y = WALL_ROWS + 3; y < rows; y++) if (y !== WALL_ROWS + 4 && y !== rows - 3) block(lounge.x - 1, y);
  const zoneAt = new Int16Array(cols * rows).fill(-1);
  zones.forEach((zone, index) => {
    for (let y = zone.y; y < zone.y + zone.h; y++) for (let x = zone.x; x < zone.x + zone.w; x++) zoneAt[y * cols + x] = index;
  });

  return {
    cols,
    rows,
    zones,
    lounge,
    boards,
    window: { x: cols - LOUNGE_W + 1, y: 1, w: 4, h: 3 },
    clock: { x: cols - 2, y: 2 },
    door: { x: 0, y: WALL_ROWS },
    blocked,
    zoneAt,
    deskOf,
    leadDesks,
    props,
  };
}

/**
 * Four-way breadth-first path over free tiles, as tile centres, excluding the
 * start. It goes through no room but the one it starts in and the one it ends
 * in, unless there is no other way.
 */
function findPath(layout: Layout, from: { x: number; y: number }, to: { x: number; y: number }, strict = true): Array<{ x: number; y: number }> {
  const { cols, rows, blocked, zoneAt } = layout;
  const start = from.y * cols + from.x;
  const goal = to.y * cols + to.x;
  if (start === goal) return [];
  const rooms = new Set([zoneAt[start], zoneAt[goal], -1]);
  const prev = new Int32Array(cols * rows).fill(-1);
  prev[start] = start;
  const queue = [start];
  for (let head = 0; head < queue.length; head++) {
    const at = queue[head];
    if (at === goal) break;
    const x = at % cols;
    const y = (at - x) / cols;
    for (const [dx, dy] of [[0, 1], [1, 0], [0, -1], [-1, 0]]) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
      const next = ny * cols + nx;
      if (prev[next] !== -1 || (blocked[next] && next !== goal) || (strict && !rooms.has(zoneAt[next]))) continue;
      prev[next] = at;
      queue.push(next);
    }
  }
  if (prev[goal] === -1) return strict ? findPath(layout, from, to, false) : [];
  const path: Array<{ x: number; y: number }> = [];
  for (let at = goal; at !== start; at = prev[at]) path.push({ x: at % cols, y: Math.floor(at / cols) });
  return path.reverse();
}

type Mode = "wander" | "rest" | "desk" | "leaving";

export interface Actor {
  id: string;
  kind: "agent" | "lead";
  name: string;
  look: Look;
  shirt: string;
  /** Pixel position of the feet. */
  px: number;
  py: number;
  tx: number;
  ty: number;
  dir: Dir;
  path: Array<{ x: number; y: number }>;
  mode: Mode;
  pause: number;
  seated: boolean;
  anim: number;
  busy: boolean;
  waiting: boolean;
  work: Work[];
  session: OfficeSession | null;
  desk: Desk | null;
  gone: boolean;
}

const SPEED = 1;

function tileOf(actor: Actor) {
  return { x: actor.tx, y: actor.ty };
}

/** A free tile in an area outside every room: the lounge, or the corridors when given the whole floor. */
function freeTile(layout: Layout, area: Rect): { x: number; y: number } | null {
  for (let tries = 0; tries < 40; tries++) {
    const x = area.x + Math.floor(Math.random() * area.w);
    const y = area.y + Math.floor(Math.random() * area.h);
    const at = y * layout.cols + x;
    if (!layout.blocked[at] && layout.zoneAt[at] === -1) return { x, y };
  }
  return null;
}

const floorOf = (layout: Layout): Rect => ({ x: 1, y: WALL_ROWS, w: layout.lounge.x - 2, h: layout.rows - WALL_ROWS - 1 });

function goTo(layout: Layout, actor: Actor, target: { x: number; y: number }, then: Mode): void {
  actor.seated = false;
  actor.path = findPath(layout, tileOf(actor), target);
  actor.mode = then;
}

function makeActor(id: string, kind: Actor["kind"], name: string, look: Look, shirt: string, at: { x: number; y: number }): Actor {
  return {
    id,
    kind,
    name,
    look,
    shirt,
    tx: at.x,
    ty: at.y,
    px: at.x * T + 8,
    py: at.y * T + 14,
    dir: "down",
    path: [],
    mode: "rest",
    pause: 0,
    seated: false,
    anim: Math.floor(Math.random() * 1000),
    busy: false,
    waiting: false,
    work: [],
    session: null,
    desk: null,
    gone: false,
  };
}

const chairOf = (desk: Desk) => ({ x: desk.x, y: desk.y + 1 });

export class World {
  layout: Layout;
  actors = new Map<string, Actor>();
  private first = true;

  constructor(layout: Layout) {
    this.layout = layout;
  }

  /** New data: places everyone, sends the newly busy to their desks, brings leads in and out. */
  sync(layout: Layout, office: Office, agents: OfficeAgent[], work: Map<string, Work[]>): void {
    const relaid = layout !== this.layout;
    this.layout = layout;
    const seen = new Set<string>();

    office.sessions.forEach((session, index) => {
      const id = `lead:${session.id}`;
      seen.add(id);
      const desk = layout.leadDesks[index];
      let actor = this.actors.get(id);
      if (!actor) {
        actor = makeActor(id, "lead", session.title, LEAD_LOOK, LEAD_SHIRT, this.first ? chairOf(desk) : layout.door);
        this.actors.set(id, actor);
        if (this.first) actor.seated = true;
      }
      actor.session = session;
      actor.name = session.title;
      actor.waiting = session.status === "waiting";
      actor.busy = session.status === "running";
      if (actor.desk !== desk || relaid) {
        actor.desk = desk;
        if (!this.first) goTo(layout, actor, actor.waiting ? { x: desk.x + 1, y: desk.y + 1 } : chairOf(desk), "desk");
      }
      const chair = chairOf(desk);
      const beside = { x: desk.x + 1, y: desk.y + 1 };
      const want = actor.waiting ? beside : chair;
      const at = actor.path.length ? actor.path[actor.path.length - 1] : tileOf(actor);
      if (at.x !== want.x || at.y !== want.y) goTo(layout, actor, want, "desk");
    });

    for (const agent of agents) {
      const id = `agent:${agent.key}`;
      seen.add(id);
      const desk = layout.deskOf.get(agent.key) ?? null;
      let actor = this.actors.get(id);
      if (!actor) {
        // A free agent starts in the lounge; one already at work, at its desk (below).
        const start = freeTile(layout, layout.lounge) ?? layout.door;
        actor = makeActor(id, "agent", agent.name, lookOf(agent.name, agent.scope === "built-in"), colourOf(agent.department), start);
        actor.pause = 60 + Math.random() * 400;
        this.actors.set(id, actor);
      }
      actor.shirt = colourOf(agent.department);
      const jobs = work.get(agent.key) ?? [];
      const wasBusy = actor.busy;
      actor.busy = jobs.length > 0;
      actor.work = jobs;
      actor.session = jobs[0]?.session ?? null;
      if (actor.desk !== desk || relaid) {
        actor.desk = desk;
        if (desk && actor.seated && actor.busy) {
          actor.tx = chairOf(desk).x;
          actor.ty = chairOf(desk).y;
          actor.px = actor.tx * T + 8;
          actor.py = actor.ty * T + 14;
        }
      }
      if (actor.busy && !wasBusy && desk) {
        // Takes the brief from its lead first, then sits down.
        const leadIndex = office.sessions.findIndex((session) => session.id === jobs[0].session.id);
        const lead = layout.leadDesks[leadIndex];
        const brief = lead && !this.first ? findPath(layout, tileOf(actor), { x: lead.x, y: lead.y + 2 }) : [];
        const from = brief.length ? brief[brief.length - 1] : tileOf(actor);
        actor.seated = false;
        actor.path = [...brief, ...findPath(layout, from, chairOf(desk))];
        actor.mode = "desk";
        if (this.first) {
          const chair = chairOf(desk);
          Object.assign(actor, { tx: chair.x, ty: chair.y, px: chair.x * T + 8, py: chair.y * T + 14, path: [], seated: true });
        }
      } else if (!actor.busy && wasBusy) {
        // Done: back to the lounge after a moment.
        actor.mode = "rest";
        actor.pause = 30 + Math.random() * 60;
      }
    }

    for (const [id, actor] of this.actors) {
      if (seen.has(id) || actor.mode === "leaving") continue;
      if (actor.kind === "lead") {
        goTo(layout, actor, layout.door, "leaving");
        actor.busy = false;
        actor.waiting = false;
      } else this.actors.delete(id);
    }
    this.first = false;
  }

  /** One tick, at sixty a second. */
  step(): void {
    const layout = this.layout;
    for (const actor of this.actors.values()) {
      actor.anim += 1;
      if (actor.path.length) {
        const next = actor.path[0];
        const gx = next.x * T + 8;
        const gy = next.y * T + 14;
        const dx = Math.sign(gx - actor.px);
        const dy = Math.sign(gy - actor.py);
        if (dx) actor.dir = dx > 0 ? "right" : "left";
        else if (dy) actor.dir = dy > 0 ? "down" : "up";
        actor.px += dx * SPEED;
        actor.py += dy * SPEED;
        if (actor.px === gx && actor.py === gy) {
          actor.tx = next.x;
          actor.ty = next.y;
          actor.path.shift();
        }
        continue;
      }
      if (actor.mode === "leaving") {
        actor.gone = true;
        continue;
      }
      if (actor.kind === "lead" || actor.mode === "desk") {
        const desk = actor.desk;
        if (desk && actor.tx === desk.x && actor.ty === desk.y + 1) {
          actor.seated = true;
          actor.dir = "up";
        } else {
          actor.seated = false;
          actor.dir = "down";
        }
        continue;
      }
      // Free: rest a while, then wander the lounge or the corridors, never into a room.
      if (actor.pause > 0) {
        actor.pause -= 1;
        if (!actor.seated && actor.pause % 180 === 0) actor.dir = (["down", "left", "right", "up"] as Dir[])[Math.floor(Math.random() * 4)];
        continue;
      }
      const target = freeTile(layout, Math.random() < 0.7 || layout.zoneAt[actor.ty * layout.cols + actor.tx] !== -1 ? layout.lounge : floorOf(layout));
      actor.pause = 120 + Math.random() * 420;
      if (target) goTo(layout, actor, target, "wander");
    }
    for (const [id, actor] of this.actors) if (actor.gone) this.actors.delete(id);
    // Whoever ends a walk to work on its own chair sits.
    for (const actor of this.actors.values()) {
      if (actor.busy && !actor.path.length && actor.desk && actor.tx === actor.desk.x && actor.ty === actor.desk.y + 1 && actor.kind === "agent") {
        actor.seated = true;
        actor.dir = "up";
      }
    }
  }

  /** The person under a pixel of the map, front-most first. */
  hit(x: number, y: number): Actor | null {
    const list = [...this.actors.values()].sort((a, b) => b.py - a.py);
    return list.find((actor) => x >= actor.px - 8 && x < actor.px + 8 && y >= actor.py - (actor.seated ? 28 : 25) && y < actor.py + (actor.seated ? 6 : 0)) ?? null;
  }
}

// --- drawing --------------------------------------------------------------

function rect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, colour: string): void {
  ctx.fillStyle = colour;
  ctx.fillRect(x, y, w, h);
}

function dot(ctx: CanvasRenderingContext2D, x: number, y: number, colour: string): void {
  rect(ctx, x, y, 1, 1, colour);
}

/** A soft shadow on the floor. */
function shadow(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, alpha = 0.16): void {
  ctx.fillStyle = `rgba(40,20,10,${alpha})`;
  ctx.fillRect(x + 1, y, w - 2, h);
  ctx.fillRect(x, y + 1, w, Math.max(0, h - 2));
}

/** A box with a lit top edge and a dark bottom edge: most furniture is one. */
function box(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, colour: string): void {
  rect(ctx, x, y, w, h, colour);
  rect(ctx, x, y, w, 1, shade(colour, 0.25));
  rect(ctx, x, y + h - 1, w, 1, shade(colour, -0.3));
  rect(ctx, x, y, 1, h, shade(colour, 0.1));
  rect(ctx, x + w - 1, y, 1, h, shade(colour, -0.2));
}

function plant(ctx: CanvasRenderingContext2D, x: number, y: number, size: number): void {
  const leaf = "#3e9e52";
  box(ctx, x + 3, y + size + 2, size - 6, 6, "#b8643c");
  rect(ctx, x + 3, y + size + 2, size - 6, 2, "#cf7c50");
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2;
    const lx = Math.round(x + size / 2 + Math.cos(a) * (size / 3));
    const ly = Math.round(y + size / 2 + 1 + Math.sin(a) * (size / 4));
    rect(ctx, lx - 2, ly - 2, 5, 4, i % 2 ? leaf : shade(leaf, 0.2));
    dot(ctx, lx, ly - 2, shade(leaf, 0.45));
  }
  rect(ctx, Math.round(x + size / 2 - 2), Math.round(y + size / 2 - 1), 5, 4, shade(leaf, -0.15));
}

/** Floor, rooms, walls, boards and lounge: everything that does not move. */
export function drawBackground(ctx: CanvasRenderingContext2D, layout: Layout, hour: number): void {
  const W = layout.cols * T;
  const H = layout.rows * T;
  const top = WALL_ROWS * T;

  // Wooden floor: staggered planks, each its own tone, with grain and the odd knot.
  for (let y = top, row = 0; y < H; y += 8, row++) {
    for (let x = -(row % 2) * 24, n = 0; x < W; x += 48, n++) {
      const tone = ["#dcb07c", "#d6a873", "#e0b684", "#d2a26c"][hashOf(`${row}:${n}`) % 4];
      rect(ctx, x, y, 48, 8, tone);
      rect(ctx, x, y, 48, 1, shade(tone, 0.18));
      rect(ctx, x, y + 7, 48, 1, shade(tone, -0.2));
      rect(ctx, x, y, 1, 8, shade(tone, -0.25));
      const grain = hashOf(`g${row}:${n}`);
      rect(ctx, x + 6 + (grain % 20), y + 3, 10, 1, shade(tone, -0.07));
      rect(ctx, x + 20 + (grain % 14), y + 5, 8, 1, shade(tone, -0.07));
      if (grain % 7 === 0) {
        dot(ctx, x + 30, y + 3, shade(tone, -0.3));
        dot(ctx, x + 31, y + 4, shade(tone, -0.2));
      }
    }
  }

  // Wall: patterned paper, a crown moulding, wood panelling under a rail, a skirting board.
  rect(ctx, 0, 0, W, top, "#f2e6cc");
  for (let y = 6; y < top - 34; y += 8) for (let x = (y / 8) % 2 >= 1 ? 4 : 0; x < W; x += 8) dot(ctx, x, y, "#e2d0ae");
  rect(ctx, 0, 0, W, 3, "#b88a5c");
  rect(ctx, 0, 3, W, 1, "#d8b080");
  const rail = top - 30;
  rect(ctx, 0, rail, W, 3, "#b07c4c");
  rect(ctx, 0, rail, W, 1, "#d09c6c");
  rect(ctx, 0, rail + 3, W, top - rail - 3, "#c89464");
  for (let x = 4; x < W; x += 24) {
    rect(ctx, x, rail + 6, 18, top - rail - 14, "#bc8858");
    rect(ctx, x, rail + 6, 18, 1, "#a87444");
    rect(ctx, x, rail + 6, 1, top - rail - 14, "#a87444");
    rect(ctx, x, top - 9, 18, 1, "#d8a878");
  }
  rect(ctx, 0, top - 5, W, 5, "#7a5234");
  rect(ctx, 0, top - 5, W, 1, "#9a6c48");
  shadow(ctx, 0, top, W, 3, 0.18);

  // Door, at the far left of the walkway.
  box(ctx, 1, top - 34, 14, 34, "#8c5a34");
  rect(ctx, 3, top - 31, 10, 12, "#a06c42");
  rect(ctx, 3, top - 16, 10, 12, "#a06c42");
  dot(ctx, 12, top - 18, "#f8d84a");
  dot(ctx, 12, top - 17, "#c8a020");

  // Rooms: a rug with a border and a woven pattern in the department's colour.
  for (const zone of layout.zones) {
    const x = zone.x * T + 2;
    const y = zone.y * T + 2;
    const w = zone.w * T - 4;
    const h = zone.h * T - 4;
    shadow(ctx, x, y + h, w, 2, 0.12);
    rect(ctx, x, y, w, h, mix(zone.colour, "#ffffff", 0.2));
    rect(ctx, x + 2, y + 2, w - 4, h - 4, mix(zone.colour, "#ffffff", 0.82));
    rect(ctx, x + 3, y + 3, w - 6, h - 6, mix(zone.colour, "#ffffff", 0.62));
    const motif = mix(zone.colour, "#ffffff", 0.5);
    for (let i = 8; i < w - 6; i += 8)
      for (let j = 8; j < h - 6; j += 8) {
        dot(ctx, x + i, y + j - 1, motif);
        dot(ctx, x + i - 1, y + j, motif);
        dot(ctx, x + i + 1, y + j, motif);
        dot(ctx, x + i, y + j + 1, motif);
      }
    for (let i = 4; i < w - 4; i += 4) {
      dot(ctx, x + i, y + 1, mix(zone.colour, "#ffffff", 0.75));
      dot(ctx, x + i, y + h - 2, mix(zone.colour, "#ffffff", 0.75));
    }
  }

  // Lounge: glossy tiles and a low wall with a cap.
  const l = layout.lounge;
  for (let i = 0; i < l.w; i++)
    for (let j = 0; j < l.h; j++) {
      const x = (l.x + i) * T;
      const y = (l.y + j) * T;
      const tile = (i + j) % 2 ? "#cfe0e8" : "#b8d0dc";
      rect(ctx, x, y, T, T, tile);
      rect(ctx, x, y, T, 1, shade(tile, -0.12));
      rect(ctx, x, y, 1, T, shade(tile, -0.12));
      dot(ctx, x + 3, y + 3, shade(tile, 0.5));
      dot(ctx, x + 4, y + 3, shade(tile, 0.3));
    }
  for (let y = WALL_ROWS + 3; y < layout.rows; y++) {
    if (!layout.blocked[y * layout.cols + l.x - 1]) continue;
    const x = (l.x - 1) * T + 4;
    rect(ctx, x, y * T, 8, T, "#c4a07c");
    rect(ctx, x, y * T, 2, T, "#e0c098");
    rect(ctx, x + 6, y * T, 2, T, "#9c7854");
    shadow(ctx, x + 8, y * T, 3, T, 0.12);
  }

  // Whiteboards; the words go on top as page text.
  for (const board of layout.boards) {
    const x = board.x * T;
    const y = board.y * T - 6;
    const w = board.w * T;
    const h = board.h * T + 8;
    rect(ctx, x - 4, y - 4, w + 8, h + 8, "#6c7a90");
    rect(ctx, x - 3, y - 3, w + 6, h + 6, "#b8c2d0");
    rect(ctx, x - 3, y - 3, w + 6, 1, "#dce2ea");
    rect(ctx, x, y, w, h, "#fbfcfe");
    rect(ctx, x + w - 30, y + 3, 24, 1, "#eef2f8");
    rect(ctx, x + w - 22, y + 6, 14, 1, "#eef2f8");
    box(ctx, x + 6, y + h + 3, w - 12, 4, "#8a96aa");
    rect(ctx, x + 12, y + h + 1, 8, 3, "#3456d6");
    rect(ctx, x + 22, y + h + 1, 8, 3, "#d63a3a");
    rect(ctx, x + 32, y + h + 1, 8, 3, "#249a56");
    box(ctx, x + w - 26, y + h + 1, 12, 4, "#f0f0f0");
  }

  // Window with curtains; the sky is the hour's.
  const win = layout.window;
  const night = hour < 6 || hour >= 19;
  const dusk = hour >= 17 && hour < 19;
  const wx = win.x * T;
  const wy = win.y * T - 6;
  const ww = win.w * T;
  const wh = win.h * T;
  rect(ctx, wx - 4, wy - 4, ww + 8, wh + 8, "#f4f4f4");
  rect(ctx, wx - 4, wy + wh + 2, ww + 8, 3, "#d8d8d8");
  const sky = night ? ["#141c44", "#283068"] : dusk ? ["#f08a5a", "#f8c888"] : ["#5aaef0", "#a8dcff"];
  for (let i = 0; i < wh; i++) rect(ctx, wx, wy + i, ww, 1, mix(sky[0], sky[1], i / wh));
  rect(ctx, wx, wy + wh - 12, ww, 12, night ? "#1c2448" : "#5aa85a");
  for (let i = 0; i < ww; i += 10) rect(ctx, wx + i, wy + wh - 16 + ((i * 7) % 5), 9, 6, night ? "#222c58" : "#4c9a4c");
  if (night) {
    rect(ctx, wx + ww - 18, wy + 6, 9, 9, "#f8f0c0");
    rect(ctx, wx + ww - 15, wy + 6, 6, 6, "#141c44");
    for (const [sx, sy] of [[8, 8], [20, 14], [30, 6], [14, 22]]) dot(ctx, wx + sx, wy + sy, "#ffffff");
  } else {
    rect(ctx, wx + ww - 18, wy + 6, 10, 10, dusk ? "#f06a3a" : "#ffe060");
    rect(ctx, wx + ww - 16, wy + 7, 6, 1, dusk ? "#f89060" : "#fff0a0");
    rect(ctx, wx + 6, wy + 12, 16, 4, "#ffffff");
    rect(ctx, wx + 10, wy + 9, 8, 3, "#ffffff");
    rect(ctx, wx + 6, wy + 15, 16, 1, "#d8e8f8");
  }
  rect(ctx, wx + ww / 2 - 1, wy, 2, wh, "#f4f4f4");
  rect(ctx, wx, wy + wh / 2 - 1, ww, 2, "#f4f4f4");
  for (const side of [wx - 6, wx + ww - 2]) {
    rect(ctx, side, wy - 6, 8, wh + 10, "#d05a5a");
    for (let i = 1; i < 8; i += 3) rect(ctx, side + i, wy - 6, 1, wh + 10, "#b04444");
  }
  rect(ctx, wx - 8, wy - 7, ww + 16, 2, "#7a5234");

  for (const prop of layout.props) drawProp(ctx, prop.kind, prop.x * T, prop.y * T);
}

function drawProp(ctx: CanvasRenderingContext2D, kind: Layout["props"][number]["kind"], x: number, y: number): void {
  switch (kind) {
    case "sofa": {
      const c = "#c04c4c";
      shadow(ctx, x, y + 15, 48, 3);
      box(ctx, x, y - 2, 48, 9, shade(c, -0.12));
      box(ctx, x + 2, y + 6, 22, 8, c);
      box(ctx, x + 24, y + 6, 22, 8, c);
      rect(ctx, x + 4, y + 7, 18, 1, shade(c, 0.3));
      rect(ctx, x + 26, y + 7, 18, 1, shade(c, 0.3));
      box(ctx, x - 1, y + 1, 4, 14, shade(c, -0.25));
      box(ctx, x + 45, y + 1, 4, 14, shade(c, -0.25));
      box(ctx, x + 8, y + 1, 9, 6, "#f0d070");
      break;
    }
    case "table":
      shadow(ctx, x + 2, y + 13, 28, 3);
      box(ctx, x + 2, y + 3, 28, 9, "#a87448");
      rect(ctx, x + 2, y + 12, 28, 2, "#7c5030");
      box(ctx, x + 6, y + 4, 5, 5, "#ffffff");
      rect(ctx, x + 7, y + 5, 3, 1, "#7a4a2a");
      box(ctx, x + 19, y + 5, 8, 5, "#e8508e");
      rect(ctx, x + 20, y + 6, 6, 1, "#ffffff");
      break;
    case "coffee":
      shadow(ctx, x + 1, y + 14, 14, 3);
      box(ctx, x + 1, y - 10, 14, 24, "#40404c");
      rect(ctx, x + 3, y - 8, 10, 6, "#7ccaf4");
      rect(ctx, x + 4, y - 7, 3, 1, "#c8ecff");
      rect(ctx, x + 4, y + 1, 8, 7, "#202028");
      box(ctx, x + 6, y + 4, 4, 4, "#ffffff");
      dot(ctx, x + 12, y - 1, "#f84848");
      dot(ctx, x + 12, y + 10, "#48f848");
      break;
    case "vending":
      shadow(ctx, x, y + 14, 16, 3);
      box(ctx, x, y - 14, 16, 28, "#d83c3c");
      rect(ctx, x + 2, y - 12, 9, 18, "#1c2838");
      for (let r = 0; r < 4; r++) for (let c = 0; c < 3; c++) rect(ctx, x + 3 + c * 3, y - 11 + r * 4, 2, 3, ["#ffd84a", "#4ac8ff", "#7ae07a", "#ff7ab0"][(r + c) % 4]);
      rect(ctx, x + 2, y - 12, 1, 18, "#4a5a70");
      box(ctx, x + 12, y - 8, 3, 6, "#e8e8e8");
      rect(ctx, x + 2, y + 8, 9, 3, "#101018");
      break;
    case "cooler":
      shadow(ctx, x + 3, y + 14, 10, 3);
      box(ctx, x + 4, y - 6, 8, 9, "#7ccaf8");
      rect(ctx, x + 5, y - 5, 2, 6, "#c8ecff");
      box(ctx, x + 3, y + 3, 10, 11, "#e4e4ec");
      dot(ctx, x + 5, y + 6, "#3c7ce0");
      dot(ctx, x + 10, y + 6, "#e03c3c");
      break;
    case "plant":
      shadow(ctx, x + 2, y + 14, 12, 3);
      plant(ctx, x, y - 6, 16);
      break;
    case "shelf":
      shadow(ctx, x, y + 14, 48, 3);
      box(ctx, x, y - 12, 48, 26, "#8a5a36");
      for (let row = 0; row < 3; row++) {
        rect(ctx, x + 2, y - 10 + row * 8, 44, 7, "#5c3a22");
        for (let b = 0, bx = x + 3; bx < x + 44; b++) {
          const width = Math.min(2 + (hashOf(`b${row}${b}`) % 3), x + 45 - bx);
          const height = 4 + (hashOf(`h${row}${b}`) % 3);
          const colour = ["#d84040", "#3c5ccc", "#e0b030", "#3ca45c", "#8c5cc4", "#e07a30", "#f0f0f0"][hashOf(`c${row}${b}`) % 7];
          rect(ctx, bx, y - 3 + row * 8 - height, width, height, colour);
          dot(ctx, bx, y - 3 + row * 8 - height, shade(colour, 0.35));
          bx += width + (hashOf(`s${row}${b}`) % 4 === 0 ? 2 : 0);
        }
        rect(ctx, x + 2, y - 3 + row * 8, 44, 1, "#a87448");
      }
      break;
  }
}

const DESK_TONES = [
  { top: "#c48c54", edge: "#94602e" },
  { top: "#e8e2d4", edge: "#b8ae9c" },
  { top: "#7a6048", edge: "#56402e" },
];

function drawItem(ctx: CanvasRenderingContext2D, item: number, x: number, y: number, tick: number): void {
  switch (item) {
    case 0: // potted plant
      plant(ctx, x, y - 4, 13);
      break;
    case 1: // mug, steaming
      box(ctx, x + 3, y + 3, 7, 7, "#ffffff");
      rect(ctx, x + 10, y + 4, 2, 4, "#e8e8e8");
      rect(ctx, x + 4, y + 3, 5, 2, "#7a4628");
      for (const [sx, phase] of [[5, 0], [7, 25]]) {
        const lift = (tick + phase) % 50;
        if (lift < 35) dot(ctx, x + sx + (lift % 20 < 10 ? 0 : 1), y + 1 - Math.floor(lift / 10), "#e8e8e8");
      }
      break;
    case 2: // sleeping cat
      box(ctx, x + 1, y + 4, 12, 7, "#f2a450");
      box(ctx, x + 8, y + 1, 6, 6, "#f2a450");
      dot(ctx, x + 8, y, "#f2a450");
      dot(ctx, x + 13, y, "#f2a450");
      rect(ctx, x + 9, y + 3, 2, 1, "#3a2a20");
      rect(ctx, x + 12, y + 3, 1, 1, "#3a2a20");
      rect(ctx, x + 3, y + 6, 4, 1, "#d08038");
      rect(ctx, x, y + (tick % 120 < 60 ? 8 : 9), 2, 3, "#f2a450");
      if (tick % 240 < 120) dot(ctx, x + 14, y - 2 - Math.floor((tick % 120) / 40), "#9090c0");
      break;
    case 3: // books
      box(ctx, x + 1, y + 8, 12, 3, "#3c5ccc");
      box(ctx, x + 2, y + 5, 11, 3, "#e8508e");
      box(ctx, x + 1, y + 2, 12, 3, "#3ca45c");
      rect(ctx, x + 12, y + 2, 1, 9, "#f0f0e0");
      break;
    case 4: // lamp
      box(ctx, x + 3, y + 9, 8, 3, "#505060");
      rect(ctx, x + 6, y + 3, 2, 6, "#606070");
      box(ctx, x + 2, y, 10, 4, "#ffd84a");
      ctx.fillStyle = "rgba(255,230,120,0.25)";
      ctx.fillRect(x + 1, y + 4, 12, 7);
      break;
    case 5: // rubber duck
      box(ctx, x + 2, y + 5, 9, 6, "#ffd23a");
      box(ctx, x + 6, y + 1, 6, 6, "#ffd23a");
      rect(ctx, x + 12, y + 3, 2, 2, "#f48a20");
      dot(ctx, x + 9, y + 2, "#202028");
      dot(ctx, x + 7, y + 6, "#ffe880");
      break;
    case 6: // cactus
      box(ctx, x + 3, y + 7, 8, 5, "#d09060");
      box(ctx, x + 5, y - 1, 4, 9, "#56a064");
      box(ctx, x + 2, y + 2, 3, 4, "#56a064");
      box(ctx, x + 9, y + 1, 3, 4, "#56a064");
      dot(ctx, x + 6, y - 2, "#f86898");
      dot(ctx, x + 7, y - 2, "#f86898");
      break;
    case 7: // trophy
      box(ctx, x + 3, y + 9, 8, 3, "#7a5a2c");
      rect(ctx, x + 6, y + 6, 2, 3, "#e0b030");
      box(ctx, x + 3, y, 8, 6, "#f8d048");
      dot(ctx, x + 4, y + 1, "#fff0a0");
      dot(ctx, x + 2, y + 2, "#f8d048");
      dot(ctx, x + 11, y + 2, "#f8d048");
      break;
    case 8: // tiny aquarium
      box(ctx, x + 1, y + 2, 12, 9, "#8ad4f4");
      rect(ctx, x + 2, y + 8, 10, 2, "#e0c890");
      rect(ctx, x + 3 + (Math.floor(tick / 20) % 6), y + 5, 3, 2, "#f86a3a");
      dot(ctx, x + 9, y + 4 - Math.floor((tick % 60) / 20), "#ffffff");
      break;
    default: // a handheld console
      box(ctx, x + 2, y + 2, 10, 9, "#8a8a9a");
      rect(ctx, x + 3, y + 3, 8, 4, "#8bac0f");
      dot(ctx, x + 4, y + 9, "#202028");
      dot(ctx, x + 9, y + 9, "#c83434");
      break;
  }
}

/** The chair's back, drawn over whoever sits on it. */
function chairBack(ctx: CanvasRenderingContext2D, x: number, y: number, colour: string): void {
  box(ctx, x + 3, y, 12, 9, colour);
  rect(ctx, x + 5, y + 2, 8, 1, shade(colour, 0.3));
  rect(ctx, x + 8, y + 9, 2, 2, "#404048");
}

function drawDesk(ctx: CanvasRenderingContext2D, desk: Desk, active: boolean, colour: string, tick: number, seated: boolean): void {
  const x = desk.x * T;
  const y = desk.y * T;
  const tone = desk.lead ? { top: "#d8a464", edge: "#a87034" } : DESK_TONES[desk.look.desk];
  // Chair: a round seat on a five-star base; its back goes over a sitter.
  const cy = y + T;
  rect(ctx, x + 3, cy + 12, 11, 1, "#303038");
  for (const wx of [3, 8, 13]) dot(ctx, x + wx, cy + 13, "#202028");
  box(ctx, x + 2, cy + 4, 13, 8, desk.look.chair);
  rect(ctx, x + 4, cy + 5, 9, 1, shade(desk.look.chair, 0.3));
  if (!seated) chairBack(ctx, x - 1, cy + 6, desk.look.chair);

  // Desk: a top with grain, a front with a drawer, a shadow under it.
  shadow(ctx, x, y + T, 2 * T, 3, 0.2);
  rect(ctx, x, y, 2 * T, 12, tone.top);
  rect(ctx, x, y, 2 * T, 1, shade(tone.top, 0.3));
  for (let i = 3; i < 2 * T - 3; i += 7) rect(ctx, x + i, y + 4 + (i % 3), 4, 1, shade(tone.top, -0.06));
  rect(ctx, x, y + 12, 2 * T, 4, tone.edge);
  rect(ctx, x, y + 12, 2 * T, 1, shade(tone.edge, 0.2));
  rect(ctx, x + 19, y + 13, 8, 2, shade(tone.edge, -0.2));
  dot(ctx, x + 23, y + 13, "#e8d080");

  // Monitor on a stand: code scrolls in the session's colour while someone works at it.
  rect(ctx, x + 6, y + 4, 5, 3, "#3a3a44");
  box(ctx, x + 1, y - 9, 16, 13, "#2c2c34");
  rect(ctx, x + 3, y - 7, 12, 9, active ? shade(colour, -0.55) : "#3a4a5c");
  if (active) {
    for (let i = 0; i < 4; i++) {
      const len = (hashOf(`${Math.floor(tick / 12) + i}`) % 7) + 2;
      rect(ctx, x + 4 + (i % 2) * 2, y - 6 + i * 2, len, 1, i % 2 ? shade(colour, 0.4) : "#e8f0ff");
    }
  } else {
    dot(ctx, x + 4, y - 6, "#5a6e84");
    dot(ctx, x + 5, y - 6, "#5a6e84");
  }
  dot(ctx, x + 14, y - 7, active ? "#ffffff" : "#6a7e94");
  // Keyboard and mouse.
  box(ctx, x + 2, y + 8, 14, 3, "#d8d8e0");
  for (let i = 3; i < 15; i += 2) dot(ctx, x + i, y + 9, "#a8a8b4");
  box(ctx, x + 17, y + 8, 3, 3, "#d8d8e0");

  if (desk.lead) {
    box(ctx, x + 21, y + 1, 9, 7, "#ffffff");
    rect(ctx, x + 23, y + 3, 5, 1, "#a0a0b0");
    rect(ctx, x + 23, y + 5, 4, 1, "#a0a0b0");
    dot(ctx, x + 29, y + 2, "#d97757");
  } else drawItem(ctx, desk.look.item, x + 18, y - 4, tick);
}

function drawBubble(ctx: CanvasRenderingContext2D, x: number, y: number, glyph: keyof typeof GLYPHS, border: string, ink: string): void {
  const bx = Math.round(x - 6);
  const by = Math.round(y - 11);
  rect(ctx, bx + 1, by, 11, 10, "#202028");
  rect(ctx, bx, by + 1, 13, 8, "#202028");
  rect(ctx, bx + 1, by + 1, 11, 8, "#ffffff");
  rect(ctx, bx + 1, by + 1, 11, 1, border);
  rect(ctx, bx + 5, by + 10, 3, 1, "#202028");
  dot(ctx, bx + 6, by + 11, "#202028");
  rect(ctx, bx + 5, by + 9, 3, 1, "#ffffff");
  GLYPHS[glyph].forEach((row, r) => [...row].forEach((ch, c) => ch === "x" && dot(ctx, bx + 4 + c, by + 3 + r, ink)));
}

function drawClock(ctx: CanvasRenderingContext2D, layout: Layout, now: Date): void {
  const cx = layout.clock.x * T + 8;
  const cy = layout.clock.y * T + 2;
  rect(ctx, cx - 8, cy - 10, 16, 20, "#6a4628");
  rect(ctx, cx - 10, cy - 8, 20, 16, "#6a4628");
  rect(ctx, cx - 9, cy - 9, 18, 18, "#6a4628");
  rect(ctx, cx - 7, cy - 8, 14, 16, "#fffdf4");
  rect(ctx, cx - 8, cy - 7, 16, 14, "#fffdf4");
  for (let h = 0; h < 12; h++) {
    const a = (h * Math.PI) / 6;
    dot(ctx, Math.round(cx + Math.sin(a) * 6.5), Math.round(cy - Math.cos(a) * 6.5), h % 3 ? "#b0a898" : "#3a3a44");
  }
  const hand = (angle: number, length: number, colour: string) => {
    for (let i = 0; i <= length; i++) dot(ctx, Math.round(cx + Math.sin(angle) * i), Math.round(cy - Math.cos(angle) * i), colour);
  };
  hand(((now.getHours() % 12) + now.getMinutes() / 60) * (Math.PI / 6), 3.5, "#2a2a34");
  hand(now.getMinutes() * (Math.PI / 30), 5.5, "#2a2a34");
  hand(now.getSeconds() * (Math.PI / 30), 5.5, "#d83434");
  dot(ctx, cx, cy, "#d83434");
}

/** Everything that moves, over the background, in depth order. */
export function drawFrame(ctx: CanvasRenderingContext2D, background: HTMLCanvasElement, world: World, tick: number, now: Date, hover: Actor | null): void {
  const layout = world.layout;
  ctx.drawImage(background, 0, 0);
  drawClock(ctx, layout, now);

  const sitters = new Map<Desk, Actor>();
  for (const actor of world.actors.values()) if (actor.desk && actor.seated) sitters.set(actor.desk, actor);
  const items: Array<{ y: number; draw: () => void }> = [];
  for (const desk of [...layout.leadDesks, ...layout.deskOf.values()]) {
    const sitter = sitters.get(desk);
    const active = Boolean(sitter && sitter.busy);
    const colour = sitter?.session ? sessionColour(sitter.session.id) : (sitter?.shirt ?? "#5a6e84");
    items.push({ y: desk.y * T + T, draw: () => drawDesk(ctx, desk, active, colour, tick, Boolean(sitter)) });
  }
  for (const actor of world.actors.values()) {
    items.push({
      y: actor.py + (actor.seated ? T : 0),
      draw: () => {
        const moving = actor.path.length > 0;
        const phase = Math.floor(actor.anim / 8) % 4;
        const step: Step = moving ? (phase === 1 ? 1 : phase === 3 ? 2 : 0) : 0;
        const bob = actor.seated && actor.busy ? Math.floor(actor.anim / 7) % 2 : 0;
        const img = sprite(actor.look, actor.shirt, actor.seated ? "up" : actor.dir, step, actor.seated);
        const x = Math.round(actor.px - SPRITE_W / 2);
        const y = Math.round(actor.seated ? actor.py - 26 + bob : actor.py - 25 + (moving && step ? -1 : 0));
        if (!actor.seated) shadow(ctx, x + 4, Math.round(actor.py) - 1, 10, 3, 0.22);
        ctx.drawImage(img, x, y);
        if (actor.seated && actor.desk) chairBack(ctx, actor.desk.x * T - 1, actor.desk.y * T + T + 6, actor.desk.look.chair);
        if (hover === actor) {
          const ay = y - 4 - (Math.floor(actor.anim / 15) % 2);
          rect(ctx, x + 6, ay, 6, 1, "#202028");
          rect(ctx, x + 7, ay + 1, 4, 1, "#ffd84a");
          dot(ctx, x + 8, ay + 2, "#ffd84a");
          dot(ctx, x + 9, ay + 2, "#ffd84a");
        }
        const headY = y - (hover === actor ? 6 : 1);
        const own = hashOf(actor.id);
        if (actor.waiting) drawBubble(ctx, actor.px, headY - (Math.floor(tick / 20) % 2), "!", "#d83434", "#d83434");
        else if (actor.busy && actor.seated) drawBubble(ctx, actor.px, headY, "dots", actor.session ? sessionColour(actor.session.id) : actor.shirt, "#202028");
        else if (actor.kind === "agent" && !actor.busy && actor.seated && (actor.anim + own) % 700 < 220) drawBubble(ctx, actor.px, headY, "z", "#8090b0", "#5060a8");
        else if (actor.kind === "agent" && !actor.busy && !moving && !actor.seated && (actor.anim + own) % 900 < 130) drawBubble(ctx, actor.px, headY, own % 2 ? "note" : "heart", "#e8508e", "#e8508e");
      },
    });
  }
  items.sort((a, b) => a.y - b.y);
  for (const item of items) item.draw();

  const hour = now.getHours();
  if (hour < 6 || hour >= 19) {
    ctx.fillStyle = "rgba(20,20,70,0.2)";
    ctx.fillRect(0, 0, layout.cols * T, layout.rows * T);
  }
}
