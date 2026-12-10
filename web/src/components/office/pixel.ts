/**
 * The Office's pixel art: 16x24 people in four directions with two walking
 * frames, built from text templates, shaded and outlined in code, and
 * palette-swapped per agent.
 */

export type Dir = "down" | "up" | "left" | "right";
/** 0 standing, 1 and 2 the two steps. */
export type Step = 0 | 1 | 2;

/** A sprite's size on its canvas: the 16x24 figure plus a pixel of outline all round. */
export const SPRITE_W = 18;
export const SPRITE_H = 26;

function rgb(hex: string): [number, number, number] {
  const full = hex.length === 4 ? hex.replace(/^#(.)(.)(.)$/, "#$1$1$2$2$3$3") : hex;
  const n = parseInt(full.slice(1, 7), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const hex = (r: number, g: number, b: number) => `#${[r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("")}`;

/** Towards white (amount > 0) or black (amount < 0), a little warm or cool as pixel artists shade. */
export function shade(colour: string, amount: number): string {
  const [r, g, b] = rgb(colour);
  if (amount >= 0) return hex(r + (255 - r) * amount, g + (255 - g) * amount, b + (255 - b) * amount * 0.9);
  const k = 1 + amount;
  return hex(r * k, g * k * 0.97, b * k + 18 * -amount);
}

export function mix(a: string, b: string, amount: number): string {
  const x = rgb(a);
  const y = rgb(b);
  return hex(x[0] + (y[0] - x[0]) * amount, x[1] + (y[1] - x[1]) * amount, x[2] + (y[2] - x[2]) * amount);
}

export function hashOf(text: string): number {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return hash >>> 0;
}

export const DEPARTMENT_COLOURS: Record<string, string> = {
  Engineering: "#3c74e0",
  Research: "#22a585",
  Architecture: "#8558cc",
  QA: "#e09a22",
  DevOps: "#e2622f",
  Design: "#e4498f",
  Docs: "#6e9a24",
  Data: "#1c9cbf",
  Security: "#c83434",
  Support: "#cf8424",
  Operations: "#6f8098",
  Visitors: "#9a9aa8",
};

function hsl(h: number, s: number, l: number): string {
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return 255 * (l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
  };
  return hex(f(0), f(8), f(4));
}

export const colourOf = (department: string) => DEPARTMENT_COLOURS[department] ?? hsl(hashOf(department) % 360, 55, 50);
export const sessionColour = (id: string) => hsl(hashOf(id) % 360, 70, 55);

const SKINS = ["#ffe0c8", "#f7cfae", "#eab58c", "#c98d62", "#9a6440"];
const HAIRS = ["#3a2c3e", "#6e4630", "#f0c95c", "#e05a3e", "#5c82e0", "#f08fbc", "#9a74dc", "#eceaf4", "#3aa888", "#24407a", "#c0c4cc", "#2c2c34"];
const EYES = ["#3c78e0", "#2c9c78", "#a84830", "#7c50cc", "#d88830", "#cc3c6c", "#3c4c60"];
const PANTS = ["#2c3458", "#46403a", "#545c70", "#3a2e3a", "#4c6650", "#5a4a70"];
const CHAIRS = ["#c84040", "#3c5cc8", "#3ca45c", "#6c4c90", "#38383f", "#d08030"];

export interface Look {
  skin: string;
  hair: string;
  eyes: string;
  pants: string;
  /** 0 short, 1 long, 2 spiky, 3 cap, 4 pigtails, 5 top bun. */
  style: number;
  /** 0 none, 1 glasses, 2 headphones, 3 hair clip, 4 ribbon. */
  extra: number;
  /** What stands on its desk. */
  item: number;
  desk: number;
  chair: string;
  /** A built-in agent: a robot, its metal in `skin`, its glow in `eyes`. */
  robot?: boolean;
}

const METALS = ["#b8c0cc", "#9aacbe", "#d4b676", "#8cb4cc", "#cfd2da", "#a4bc94"];
const GLOWS = ["#4ae0ff", "#7cff8c", "#ffb040", "#ff6a8a", "#c48cff"];

export function lookOf(name: string, robot = false): Look {
  const h = hashOf(name);
  const pick = <T,>(list: T[], shift: number) => list[(h >>> shift) % list.length];
  if (robot) {
    const metal = pick(METALS, 0);
    return { skin: metal, hair: metal, eyes: pick(GLOWS, 7), pants: "#4a5060", style: 0, extra: 0, item: (h >>> 19) % 10, desk: (h >>> 23) % 3, chair: pick(CHAIRS, 26), robot: true };
  }
  return {
    skin: pick(SKINS, 0),
    hair: pick(HAIRS, 3),
    eyes: pick(EYES, 7),
    pants: pick(PANTS, 10),
    style: (h >>> 13) % 6,
    extra: (h >>> 16) % 5,
    item: (h >>> 19) % 10,
    desk: (h >>> 23) % 3,
    chair: pick(CHAIRS, 26),
  };
}

/** Claude at a lead desk: always the same face. */
export const LEAD_LOOK: Look = { skin: "#ffe0c8", hair: "#7a3a26", eyes: "#c05a30", pants: "#3a2e3a", style: 0, extra: 2, item: 1, desk: 2, chair: "#d97757" };
export const LEAD_SHIRT = "#d97757";

// --- templates ------------------------------------------------------------
// h hair, H hair shade, i hair shine, s skin, S skin shade, e eye, E catchlight,
// r iris, m blush, M mouth, c shirt, C shirt shade, w collar, p pants, P pants
// shade, b shoe. Outlines are added around the shape in code.

const mirror = (half: string[]) => half.map((row) => row + [...row].reverse().join(""));
const flip = (rows: string[]) => rows.map((row) => [...row].reverse().join(""));

const FRONT = mirror([
  "........",
  ".....hhh",
  "...hhhhh",
  "..hhhhhh",
  "..hhiiih",
  ".hhhhhhh",
  ".hHhhhhh",
  ".hHshhsh",
  ".hhseess",
  ".hhsErss",
  ".hhsrrss",
  ".hhmsssM",
  "..HSssss",
  "......SS",
  "...cccww",
  "..cccccc",
  "..Cccccc",
  "..Cccccc",
  "..sccccc",
  "....pppp",
  "....ppp.",
  "....pPp.",
  "....bbb.",
  "........",
]);

const BACK = mirror([
  "........",
  ".....hhh",
  "...hhhhh",
  "..hhhhhh",
  "..hhiiih",
  ".hhhhhhh",
  ".hhhhhhh",
  ".hHhhhhh",
  ".hHhhhhh",
  ".hHhhhhh",
  ".hHhhhhh",
  "..HHhhhh",
  "...HHHhh",
  "......SS",
  "...ccccc",
  "..cccccc",
  "..Cccccc",
  "..Cccccc",
  "..sccccc",
  "....pppp",
  "....ppp.",
  "....pPp.",
  "....bbb.",
  "........",
]);

// Robots: s metal, S metal shade, l shine, v visor, q glow, a antenna light.
const ROBOT_FRONT = mirror([
  ".......a",
  ".......s",
  "...sssss",
  "..slllll",
  "..ssssss",
  "..svvvvv",
  "..svqvvv",
  "..svqvvv",
  "..svvvvv",
  "..ssssss",
  "..sSsSsS",
  "..SSSSSS",
  "...SSSSS",
  "......SS",
  "...ccccc",
  "..cccccq",
  "..Cccccc",
  "..Cccccc",
  "..sccccc",
  "....pppp",
  "....ppp.",
  "....pPp.",
  "....bbb.",
  "........",
]);

const ROBOT_BACK = mirror([
  ".......a",
  ".......s",
  "...sssss",
  "..slllll",
  "..ssssss",
  "..ssssss",
  "..sssSSS",
  "..ssssss",
  "..sssSSS",
  "..ssssss",
  "..ssssss",
  "..SSSSSS",
  "...SSSSS",
  "......SS",
  "...ccccc",
  "..cccccc",
  "..Cccccc",
  "..Cccccc",
  "..sccccc",
  "....pppp",
  "....ppp.",
  "....pPp.",
  "....bbb.",
  "........",
]);

const ROBOT_SIDE = [
  "........a.......",
  "........s.......",
  "....ssssssss....",
  "...sllllllllS...",
  "...ssssssssss...",
  "..svvvssssssS...",
  "..sqvvssssssS...",
  "..sqvvssssssS...",
  "..svvvssssssS...",
  "..ssssssssssS...",
  "..sSsSssssssS...",
  "...SSSSSSSSS....",
  "....SSSSSSS.....",
  "......SS........",
  ".....cccccc.....",
  ".....cccccc.....",
  ".....ccCCcc.....",
  ".....ccCCcc.....",
  ".....ccsscc.....",
  "......pppp......",
  "......pppp......",
  "......pPpp......",
  ".....bbbbb......",
  "................",
];

const FRONT_STEP_LEGS = ["....pppppppp....", "....ppp..ppp....", "....bbb..pPp....", ".........bbb....", "................"];

const SIDE = [
  "................",
  "......hhhhh.....",
  "....hhhhhhhh....",
  "...hhhiiihhhh...",
  "...hhhhhhhhhhh..",
  "..hhhhhhhhhhhh..",
  "..hhhhhhhhhHhh..",
  "..shhhshhhhHhh..",
  "..sseshhhhhHhh..",
  "..sErshhhhhHhh..",
  "..srrsshhhHhh...",
  "..smsssShHhh....",
  "...SsssSHH......",
  "......SS........",
  ".....cccccc.....",
  ".....cccccc.....",
  ".....ccCCcc.....",
  ".....ccCCcc.....",
  ".....ccsscc.....",
  "......pppp......",
  "......pppp......",
  "......pPpp......",
  ".....bbbbb......",
  "................",
];
const SIDE_STEP_A = ["......pppp......", ".....pp..pp.....", "....pP....pp....", "...bbb....bbb...", "................"];
const SIDE_ARM_A = [".....cCCcccc....", ".....sCccccc....", ".....s.ccccc...."];
const SIDE_ARM_B = [".....ccccCCc....", ".....cccccCs....", ".....ccccc.s...."];

function put(g: string[][], r: number, c: number, ch: string): void {
  if (g[r] && g[r][c] !== undefined) g[r][c] = ch;
}

function rows(g: string[][], from: number, list: string[]): void {
  list.forEach((row, i) => (g[from + i] = [...row]));
}

/** The character grid for a look, direction and step; "right" is "left" mirrored by the caller. */
function grid(look: Look, dir: Exclude<Dir, "right">, step: Step): string[][] {
  const g = (look.robot ? (dir === "down" ? ROBOT_FRONT : dir === "up" ? ROBOT_BACK : ROBOT_SIDE) : dir === "down" ? FRONT : dir === "up" ? BACK : SIDE).map((row) => [...row]);
  const front = dir === "down";
  const side = dir === "left";
  if (step) {
    if (side) {
      rows(g, 19, SIDE_STEP_A);
      rows(g, 16, step === 1 ? SIDE_ARM_A : SIDE_ARM_B);
    } else {
      rows(g, 19, step === 1 ? FRONT_STEP_LEGS : flip(FRONT_STEP_LEGS));
      // The arm on the far side of the leading leg swings forward.
      const hand = step === 1 ? 13 : 2;
      put(g, 18, hand, "c");
      put(g, 17, hand, "s");
    }
  }
  if (look.robot) return g;
  switch (look.style) {
    case 1: // long hair over the shoulders, down the back
      if (side) for (let r = 12; r <= 17; r++) for (const c of [9, 10]) put(g, r, c, r > 15 ? "H" : "h");
      else
        for (let r = 12; r <= 17; r++) {
          for (const c of [1, 2, 13, 14]) put(g, r, c, c === 2 || c === 13 ? "H" : "h");
          if (dir === "up") for (let c = 3; c <= 12; c++) put(g, r, c, r === 17 ? "H" : "h");
        }
      break;
    case 2: // spiky
      rows(g, 0, [side ? "....h.h.h.h....." : "...h..h..h..h..."]);
      rows(g, 1, [side ? "....hhhhhhh....." : "...hh.hhhh.hh..."]);
      break;
    case 3: // cap
      for (let r = 1; r <= 5; r++) g[r] = g[r].map((ch) => (ch === "h" || ch === "i" ? "k" : ch === "H" ? "K" : ch));
      if (front) for (let c = 2; c <= 13; c++) put(g, 6, c, "K");
      if (side) for (let c = 0; c <= 4; c++) put(g, 6, c, "K");
      break;
    case 4: // pigtails
      if (side) for (let r = 6; r <= 13; r++) put(g, r, 14, r > 10 ? "H" : "h");
      else
        for (let r = 6; r <= 13; r++) {
          put(g, r, 0, "h");
          put(g, r, 15, "h");
          put(g, r, 1, r > 10 ? "H" : "h");
          put(g, r, 14, r > 10 ? "H" : "h");
        }
      break;
    case 5: // top bun
      if (side) for (const c of [7, 8, 9]) put(g, 0, c, "h");
      else for (const c of [6, 7, 8, 9]) put(g, 0, c, c === 7 ? "i" : "h");
      break;
  }
  switch (look.extra) {
    case 1: // glasses
      if (front) {
        for (const c of [3, 6, 9, 12]) for (const r of [8, 9, 10]) put(g, r, c, "g");
        for (const c of [4, 5, 10, 11]) put(g, 8, c, "g");
        put(g, 9, 7, "g");
        put(g, 9, 8, "g");
      } else if (side) for (const r of [8, 9, 10]) put(g, r, 5, "g");
      break;
    case 2: // headphones
      if (!side) {
        for (let c = 4; c <= 11; c++) put(g, 1, c, "x");
        for (const r of [7, 8, 9, 10]) {
          put(g, r, 1, "X");
          put(g, r, 14, "X");
        }
      } else {
        for (let c = 5; c <= 10; c++) put(g, 1, c, "x");
        for (const r of [7, 8, 9, 10]) for (const c of [7, 8]) put(g, r, c, "X");
      }
      break;
    case 3: // a star clip
      put(g, 4, side ? 10 : 11, "y");
      put(g, 5, side ? 10 : 11, "y");
      break;
    case 4: // ribbon
      if (!side) for (const c of [10, 11, 13, 14]) put(g, 2, c, "R");
      if (!side) put(g, 2, 12, "y");
      else for (const c of [9, 10, 11]) put(g, 1, c, "R");
      break;
  }
  return g;
}

const cache = new Map<string, HTMLCanvasElement>();

/**
 * One frame of a person on an 18x26 canvas (the figure and its outline);
 * `sitting` keeps the top nineteen rows of the figure.
 */
export function sprite(look: Look, shirt: string, dir: Dir, step: Step, sitting = false): HTMLCanvasElement {
  const key = `${JSON.stringify(look)}|${shirt}|${dir}|${step}|${sitting}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const accent = shade(shirt, -0.25);
  const colours: Record<string, string> = {
    h: look.hair,
    H: shade(look.hair, -0.3),
    i: shade(look.hair, 0.45),
    s: look.skin,
    S: shade(look.skin, -0.16),
    e: "#2a2238",
    E: "#ffffff",
    r: look.eyes,
    m: mix(look.skin, "#ff7088", 0.45),
    M: "#b04858",
    c: shirt,
    C: shade(shirt, -0.22),
    w: "#f8f8fc",
    p: look.pants,
    P: shade(look.pants, -0.3),
    b: look.robot ? "#363a46" : "#4a3428",
    k: accent,
    K: shade(accent, -0.25),
    g: "#30303c",
    x: "#3a3a46",
    X: accent,
    y: "#ffd84a",
    R: "#ff5a7a",
    l: shade(look.skin, 0.4),
    v: "#1c2230",
    q: look.eyes,
    a: look.eyes,
  };
  let g = grid(look, dir === "right" ? "left" : dir, step);
  if (dir === "right") g = g.map((row) => [...row].reverse());
  if (sitting) g = g.slice(0, 19);
  const h = g.length + 2;
  const fill: Array<string | null> = new Array(SPRITE_W * h).fill(null);
  g.forEach((row, y) => row.forEach((ch, x) => ch !== "." && (fill[(y + 1) * SPRITE_W + x + 1] = colours[ch] ?? "#ff00ff")));
  // Outline each empty pixel that touches the figure, in a dark tone of what it touches.
  const outline: Array<string | null> = new Array(SPRITE_W * h).fill(null);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < SPRITE_W; x++) {
      if (fill[y * SPRITE_W + x]) continue;
      const near = [
        [x, y - 1],
        [x, y + 1],
        [x - 1, y],
        [x + 1, y],
      ]
        .map(([nx, ny]) => (nx >= 0 && ny >= 0 && nx < SPRITE_W && ny < h ? fill[ny * SPRITE_W + nx] : null))
        .find(Boolean);
      if (near) outline[y * SPRITE_W + x] = shade(near, -0.68);
    }
  const canvas = document.createElement("canvas");
  canvas.width = SPRITE_W;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  for (let i = 0; i < fill.length; i++) {
    const colour = fill[i] ?? outline[i];
    if (!colour) continue;
    ctx.fillStyle = colour;
    ctx.fillRect(i % SPRITE_W, Math.floor(i / SPRITE_W), 1, 1);
  }
  cache.set(key, canvas);
  return canvas;
}

/** Small glyphs for the bubbles over heads, 5 wide. */
export const GLYPHS: Record<string, string[]> = {
  "!": ["..x..", "..x..", "..x..", ".....", "..x.."],
  dots: [".....", ".....", ".....", ".....", "x.x.x"],
  z: ["xxxx.", "..x..", ".x...", "xxxx.", "....."],
  note: ["..xx.", "..x.x", "..x..", "xxx..", "xx..."],
  heart: [".x.x.", "xxxxx", "xxxxx", ".xxx.", "..x.."],
};
