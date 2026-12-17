// A tiny earnest kitchen robot, dusted in flour, proudly hoisting a
// hilariously lopsided sourdough loaf overhead like a trophy.
// Pure Node built-ins only. Draws with signed-distance shapes on a 2x
// supersampled canvas, box-downsamples, and encodes a 1024x1024 PNG.
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

type Col = [number, number, number];
type Pt = [number, number];

const S = 2; // supersample factor
const W = 1024 * S;
const px = new Float32Array(W * W * 3);

const hex = (h: string): Col => [
  parseInt(h.slice(1, 3), 16),
  parseInt(h.slice(3, 5), 16),
  parseInt(h.slice(5, 7), 16),
];
const mix = (a: Col, b: Col, t: number): Col => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

// Deterministic RNG so every run produces identical bytes.
let seed = 20261217;
const rnd = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 4294967296;
};

// Paint where sdf(x,y) < 0 (coordinates in 1024-space), with a soft edge.
function paint(
  box: [number, number, number, number],
  sdf: (x: number, y: number) => number,
  color: Col | ((x: number, y: number) => Col),
  alpha = 1,
) {
  const x0 = Math.max(0, Math.floor(box[0] * S));
  const y0 = Math.max(0, Math.floor(box[1] * S));
  const x1 = Math.min(W - 1, Math.ceil(box[2] * S));
  const y1 = Math.min(W - 1, Math.ceil(box[3] * S));
  for (let j = y0; j <= y1; j++) {
    const y = (j + 0.5) / S;
    for (let i = x0; i <= x1; i++) {
      const x = (i + 0.5) / S;
      const d = sdf(x, y);
      if (d > 1.2) continue;
      const cov = clamp01(0.5 - d / 1.6) * alpha;
      if (cov <= 0) continue;
      const c = typeof color === "function" ? color(x, y) : color;
      const k = (j * W + i) * 3;
      px[k] += (c[0] - px[k]) * cov;
      px[k + 1] += (c[1] - px[k + 1]) * cov;
      px[k + 2] += (c[2] - px[k + 2]) * cov;
    }
  }
}

const rot = (x: number, y: number, cx: number, cy: number, deg: number): Pt => {
  const a = (-deg * Math.PI) / 180;
  const dx = x - cx;
  const dy = y - cy;
  return [cx + dx * Math.cos(a) - dy * Math.sin(a), cy + dx * Math.sin(a) + dy * Math.cos(a)];
};

function ellipse(cx: number, cy: number, rx: number, ry: number, color: Col | ((x: number, y: number) => Col), deg = 0, alpha = 1) {
  const r = Math.max(rx, ry) + 4;
  paint([cx - r, cy - r, cx + r, cy + r], (x, y) => {
    const [qx, qy] = deg ? rot(x, y, cx, cy, deg) : [x, y];
    const nx = (qx - cx) / rx;
    const ny = (qy - cy) / ry;
    return (Math.sqrt(nx * nx + ny * ny) - 1) * Math.min(rx, ry);
  }, color, alpha);
}

function rrect(cx: number, cy: number, hw: number, hh: number, rad: number, color: Col | ((x: number, y: number) => Col), deg = 0, alpha = 1) {
  const r = Math.hypot(hw, hh) + 4;
  paint([cx - r, cy - r, cx + r, cy + r], (x, y) => {
    const [qx, qy] = deg ? rot(x, y, cx, cy, deg) : [x, y];
    const dx = Math.abs(qx - cx) - (hw - rad);
    const dy = Math.abs(qy - cy) - (hh - rad);
    const ax = Math.max(dx, 0);
    const ay = Math.max(dy, 0);
    return Math.hypot(ax, ay) + Math.min(Math.max(dx, dy), 0) - rad;
  }, color, alpha);
}

function capsule(a: Pt, b: Pt, rad: number, color: Col | ((x: number, y: number) => Col), alpha = 1) {
  const pad = rad + 4;
  paint(
    [Math.min(a[0], b[0]) - pad, Math.min(a[1], b[1]) - pad, Math.max(a[0], b[0]) + pad, Math.max(a[1], b[1]) + pad],
    (x, y) => {
      const vx = b[0] - a[0];
      const vy = b[1] - a[1];
      const t = clamp01(((x - a[0]) * vx + (y - a[1]) * vy) / (vx * vx + vy * vy || 1));
      return Math.hypot(x - (a[0] + vx * t), y - (a[1] + vy * t)) - rad;
    },
    color,
    alpha,
  );
}

// Thick stroke through sampled points (for steam curls, smiles, brows).
function stroke(pts: Pt[], rad: number, color: Col, alpha = 1) {
  for (let i = 0; i + 1 < pts.length; i++) capsule(pts[i], pts[i + 1], rad, color, alpha);
}

function bezier(p0: Pt, p1: Pt, p2: Pt, p3: Pt, n = 28): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const u = 1 - t;
    out.push([
      u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
      u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1],
    ]);
  }
  return out;
}

// Filled closed polygon (signed distance via edge distance + winding sign).
function polygon(pts: Pt[], color: Col | ((x: number, y: number) => Col), alpha = 1) {
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  for (const [x, y] of pts) {
    x0 = Math.min(x0, x); y0 = Math.min(y0, y);
    x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  paint([x0 - 3, y0 - 3, x1 + 3, y1 + 3], (x, y) => {
    let d = 1e18;
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [ax, ay] = pts[j];
      const [bx, by] = pts[i];
      const vx = bx - ax;
      const vy = by - ay;
      const t = clamp01(((x - ax) * vx + (y - ay) * vy) / (vx * vx + vy * vy || 1));
      const dd = Math.hypot(x - (ax + vx * t), y - (ay + vy * t));
      if (dd < d) d = dd;
      if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
    }
    return inside ? -d : d;
  }, color, alpha);
}

function sparkle(cx: number, cy: number, r: number, color: Col, alpha = 1) {
  const pts: Pt[] = [];
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4 - Math.PI / 2;
    const rr = i % 2 === 0 ? r : r * 0.28;
    pts.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr]);
  }
  polygon(pts, color, alpha);
}

// Palette
const INK = hex("#4a2c20");
const WALL_TOP = hex("#f9e7c8");
const WALL_BOT = hex("#f3cf9f");
const ARCH = hex("#fdf3dc");
const FLOOR = hex("#c98a5a");
const FLOOR_D = hex("#b27647");
const MINT = hex("#7fc8b5");
const MINT_D = hex("#55a58e");
const CREAM = hex("#fff6e8");
const RED = hex("#e4573d");
const GOLD = hex("#f2b64f");

// ---------- background: warm, quiet kitchen ----------
paint([0, 0, 1024, 1024], () => -10, (_x, y) => mix(WALL_TOP, WALL_BOT, clamp01(y / 820)));
// soft arch of window light behind the hero
rrect(512, 430, 330, 390, 300, ARCH, 0, 0.85);
// faint wall tiles low on the wall
for (let r = 0; r < 3; r++)
  for (let c = 0; c < 12; c++)
    rrect(48 + c * 86 + (r % 2) * 43, 742 + r * 34, 40, 15, 6, hex("#eec493"), 0, 0.5);
// hanging lamp, top right
capsule([862, 0], [862, 92], 4, hex("#8a5a3b"));
polygon([[806, 150], [918, 150], [884, 88], [840, 88]], hex("#e88f4d"));
ellipse(862, 152, 56, 10, hex("#f7c873"));
ellipse(862, 190, 90, 60, hex("#ffe9b0"), 0, 0.35);
// little shelf with jars, top left
rrect(128, 196, 108, 9, 5, hex("#a96f42"));
rrect(66, 152, 26, 38, 10, hex("#b7d8cf"));
rrect(66, 112, 28, 8, 4, hex("#8a5a3b"));
rrect(132, 140, 30, 50, 12, hex("#f4d9a0"));
rrect(132, 88, 32, 8, 4, hex("#8a5a3b"));
ellipse(132, 150, 18, 26, hex("#e8b96a"), 0, 0.8);
rrect(196, 158, 22, 32, 9, hex("#f2b8a0"));
rrect(196, 124, 24, 7, 4, hex("#8a5a3b"));
// floor
paint([0, 812, 1024, 1024], (_x, y) => 812 - y, (_x, y) => mix(FLOOR, FLOOR_D, clamp01((y - 812) / 212)));
for (let i = -4; i <= 4; i++) capsule([512 + i * 90, 812], [512 + i * 190, 1024], 3, FLOOR_D, 0.55);
capsule([0, 884], [1024, 884], 3, FLOOR_D, 0.4);
capsule([0, 958], [1024, 958], 3, FLOOR_D, 0.4);
// rug
ellipse(512, 952, 330, 62, hex("#d96f52"));
ellipse(512, 952, 292, 50, hex("#e8836a"));
ellipse(512, 952, 240, 38, hex("#f0a184"), 0, 0.8);
// hero shadow
ellipse(512, 938, 235, 40, hex("#8a4f2c"), 0, 0.45);

// flour sack, right
polygon([[806, 936], [822, 806], [856, 782], [922, 782], [950, 806], [958, 936]], hex("#e9d3ac"));
polygon([[822, 806], [856, 782], [922, 782], [950, 806], [922, 824], [856, 824]], hex("#d9bd8a"));
ellipse(889, 792, 42, 14, CREAM);
rrect(889, 878, 44, 34, 10, hex("#f6e8c8"));
capsule([889, 902], [889, 856], 4, hex("#c9973f"));
for (let i = 0; i < 4; i++) {
  ellipse(876, 866 + i * 11, 9, 5, hex("#dda94e"), -35);
  ellipse(902, 866 + i * 11, 9, 5, hex("#dda94e"), 35);
}
ellipse(889, 940, 84, 16, CREAM, 0, 0.85);
// rolling pin, left floor
capsule([96, 922], [252, 892], 21, hex("#e3aa6d"));
capsule([66, 930], [98, 921], 10, hex("#b27647"));
capsule([250, 893], [284, 884], 10, hex("#b27647"));
ellipse(168, 946, 96, 18, CREAM, 0, 0.8);

// ---------- arms raised high (behind loaf, in front of body later) ----------
const armL: Pt[] = [...bezier([408, 716], [316, 636], [282, 480], [304, 348])];
const armR: Pt[] = [...bezier([616, 716], [720, 652], [752, 560], [696, 456])];
stroke(armL, 34, INK);
stroke(armR, 34, INK);
stroke(armL, 27, MINT);
stroke(armR, 27, MINT);
stroke(armL, 12, hex("#a5ddcb"), 0.7);

// ---------- the gloriously lopsided loaf, hoisted overhead ----------
// One huge proud bulge on the left; the right end gives up and droops.
const loafOutline: Pt[] = [
  ...bezier([272, 322], [222, 206], [282, 96], [414, 82]),
  ...bezier([414, 82], [530, 72], [618, 132], [694, 216]),
  ...bezier([694, 216], [782, 306], [824, 398], [792, 468]),
  ...bezier([792, 468], [766, 514], [700, 492], [656, 440]),
  ...bezier([656, 440], [572, 388], [486, 376], [400, 366]),
  ...bezier([400, 366], [332, 362], [286, 352], [272, 322]),
];
// outline pass: fat stroke around the silhouette
stroke([...loafOutline, loafOutline[0]], 9, INK);
polygon(loafOutline, (x, y) => {
  const t = clamp01((y - 80) / 360);
  const base = mix(hex("#eda94f"), hex("#b96a28"), t * t);
  const glow = clamp01(1 - Math.hypot(x - 410, y - 170) / 330);
  return mix(base, hex("#ffd98a"), glow * 0.45);
});
// darker baked underside
polygon(
  [...bezier([300, 348], [460, 380], [590, 420], [668, 436]),
   ...bezier([668, 436], [560, 372], [420, 344], [312, 324])],
  hex("#9a551f"), 0.5,
);
// flour dusting on the crust
ellipse(420, 140, 150, 42, hex("#fff3da"), -8, 0.5);
ellipse(612, 214, 80, 28, hex("#fff3da"), 28, 0.4);
ellipse(332, 226, 62, 34, hex("#fff3da"), -22, 0.35);
// the proud score marks — big sweeping slashes that open pale
const slash = (cx: number, cy: number, len: number, deg: number) => {
  ellipse(cx, cy, len, len * 0.30, hex("#8a4d1c"), deg, 0.85);
  ellipse(cx, cy - 3, len * 0.92, len * 0.24, hex("#ffe3ae"), deg);
  ellipse(cx, cy - 5, len * 0.6, len * 0.13, hex("#fff3d0"), deg);
};
slash(376, 190, 94, -28);
slash(540, 248, 76, -6);
slash(684, 362, 50, 42);
// a few heroic cracks on the droopy tip
stroke(bezier([744, 424], [760, 442], [770, 456], [778, 474]), 4, hex("#8a4d1c"), 0.7);
stroke(bezier([712, 452], [728, 464], [738, 476], [744, 492]), 4, hex("#8a4d1c"), 0.6);
// steam curls
for (const [sx, sy, sc] of [[352, 66, 1], [508, 52, 1.25], [650, 110, 0.85]] as const) {
  const curl = bezier([sx, sy + 44 * sc], [sx - 26 * sc, sy + 16 * sc], [sx + 26 * sc, sy - 8 * sc], [sx, sy - 40 * sc]);
  stroke(curl, 10 * sc, hex("#ffffff"), 0.75);
  stroke(curl, 5 * sc, hex("#ffffff"), 0.9);
}
sparkle(150, 268, 24, GOLD);
sparkle(838, 252, 24, GOLD);
sparkle(806, 128, 17, hex("#f7c873"));
sparkle(228, 404, 18, hex("#f7c873"));

// hands gripping the loaf from underneath
for (const [hx, hy] of [[306, 340], [692, 448]] as Pt[]) {
  ellipse(hx, hy, 40, 34, INK);
  ellipse(hx, hy, 34, 28, MINT);
  for (let f = -1; f <= 1; f++) ellipse(hx + f * 20, hy - 24, 11, 16, MINT);
  ellipse(hx - 10, hy - 8, 16, 10, hex("#a5ddcb"), -20, 0.8);
  // floury fingerprints
  ellipse(hx + 8, hy + 6, 14, 9, CREAM, 15, 0.85);
}

// ---------- tiny body ----------
ellipse(452, 896, 34, 30, MINT_D); // legs
ellipse(572, 896, 34, 30, MINT_D);
rrect(512, 772, 128, 118, 58, INK); // torso outline
rrect(512, 772, 120, 110, 52, (x, y) => mix(hex("#93d6c2"), MINT_D, clamp01((y - 680) / 210)));
// apron
polygon(
  [...bezier([448, 706], [512, 726], [576, 706], [592, 760]),
   ...bezier([592, 760], [600, 830], [588, 866], [512, 872]),
   ...bezier([512, 872], [436, 866], [424, 830], [432, 760]),
   ...bezier([432, 760], [436, 728], [442, 714], [448, 706])],
  (x, y) => mix(CREAM, hex("#f0dfc2"), clamp01((y - 700) / 180)),
);
capsule([452, 712], [410, 676], 9, hex("#f0dfc2")); // apron straps
capsule([572, 712], [614, 676], 9, hex("#f0dfc2"));
// apron pocket with a tiny heart
rrect(512, 818, 46, 34, 12, hex("#f6e8c8"));
ellipse(499, 820, 13, 12, RED);
ellipse(525, 820, 13, 12, RED);
polygon([[487, 826], [537, 826], [512, 852]], RED);
// neckerchief
polygon([[452, 668], [572, 668], [512, 736]], RED);
ellipse(512, 674, 17, 14, hex("#c73e28"));
// big shoes
for (const sx of [446, 578]) {
  ellipse(sx, 928, 58, 26, INK);
  ellipse(sx, 924, 52, 22, RED);
  ellipse(sx - 16, 914, 24, 9, hex("#ff9a7a"), -8, 0.85);
  ellipse(sx + 22, 916, 18, 8, CREAM, 10, 0.8); // flour on shoe
}

// ---------- head ----------
ellipse(348, 566, 30, 44, INK); // ear knobs
ellipse(676, 566, 30, 44, INK);
ellipse(348, 566, 23, 37, MINT_D);
ellipse(676, 566, 23, 37, MINT_D);
ellipse(348, 566, 11, 20, GOLD);
ellipse(676, 566, 11, 20, GOLD);
rrect(512, 556, 172, 138, 96, INK);
rrect(512, 556, 164, 130, 90, (x, y) => {
  const t = clamp01((y - 430) / 260);
  const base = mix(hex("#fdf1dc"), hex("#f3d9ae"), t);
  const glow = clamp01(1 - Math.hypot(x - 440, y - 500) / 300);
  return mix(base, hex("#ffffff"), glow * 0.5);
});
// face plate blush of colour
ellipse(512, 576, 140, 104, hex("#fbe3c2"), 0, 0.65);
// chef hat, tilted with pride
const hatTilt = -9;
for (const [hx, hy, hr] of [[438, 408, 62], [512, 382, 76], [586, 408, 62]] as const) {
  const [qx, qy] = rot(hx, hy, 512, 448, hatTilt);
  ellipse(qx, qy, hr + 7, hr * 0.82 + 7, INK, hatTilt);
}
for (const [hx, hy, hr] of [[438, 408, 62], [512, 382, 76], [586, 408, 62]] as const) {
  const [qx, qy] = rot(hx, hy, 512, 448, hatTilt);
  ellipse(qx, qy, hr, hr * 0.82, (x, y) => mix(hex("#ffffff"), hex("#eeddc0"), clamp01((y - 320) / 150)), hatTilt);
}
rrect(512, 452, 138, 34, 16, INK, hatTilt);
rrect(512, 452, 131, 28, 13, hex("#fffaf0"), hatTilt);
stroke(bezier(...(rot(452, 430, 512, 448, hatTilt) as Pt), ...(rot(452, 474, 512, 448, hatTilt) as Pt),
  ...(rot(452, 474, 512, 448, hatTilt) as Pt), ...(rot(452, 474, 512, 448, hatTilt) as Pt)), 3, hex("#e3cfa6"));
// flour smudge on the hat
{
  const [fx, fy] = rot(566, 396, 512, 448, hatTilt);
  ellipse(fx, fy, 30, 16, hex("#f3e2bc"), hatTilt - 14, 0.9);
}
// raised, earnest brows
stroke(bezier([398, 522], [430, 502], [462, 500], [486, 516]), 9, INK);
stroke(bezier([538, 516], [562, 500], [594, 502], [626, 522]), 9, INK);
// huge eyes gazing up at the loaf
for (const ex of [442, 582]) {
  ellipse(ex, 566, 43, 52, INK);
  ellipse(ex, 566, 38, 47, hex("#ffffff"));
  ellipse(ex, 552, 27, 34, hex("#3a2418")); // pupil high = looking up
  ellipse(ex, 546, 20, 26, hex("#5a3a22"));
  ellipse(ex - 9, 536, 10, 13, hex("#ffffff"));
  ellipse(ex + 11, 562, 5, 7, hex("#ffffff"), 0, 0.9);
}
// rosy cheeks
ellipse(402, 624, 34, 20, hex("#f49a7e"), -8, 0.85);
ellipse(622, 624, 34, 20, hex("#f49a7e"), 8, 0.85);
// tiny nose + open proud grin
ellipse(512, 606, 11, 8, hex("#e8a06a"));
polygon(
  [...bezier([462, 630], [486, 676], [538, 676], [562, 630]),
   ...bezier([562, 630], [536, 646], [488, 646], [462, 630])],
  hex("#7a3524"),
);
ellipse(512, 656, 26, 13, hex("#f2786a")); // tongue
stroke(bezier([462, 630], [488, 648], [536, 648], [562, 630]), 7, INK);
// flour dusted across face and head
ellipse(382, 500, 34, 20, CREAM, -24, 0.9);
ellipse(648, 520, 26, 16, CREAM, 20, 0.85);
ellipse(596, 648, 22, 12, CREAM, 12, 0.8);
ellipse(430, 664, 18, 10, CREAM, -10, 0.75);
for (let i = 0; i < 26; i++) {
  const a = rnd() * Math.PI * 2;
  const rr = 90 + rnd() * 80;
  ellipse(512 + Math.cos(a) * rr, 556 + Math.sin(a) * rr * 0.78, 3 + rnd() * 6, 2 + rnd() * 4, CREAM, 0, 0.75);
}
// flour handprint on the apron + splatters
ellipse(452, 788, 17, 20, hex("#ffffff"), -14, 0.9);
for (let f = 0; f < 4; f++) ellipse(434 + f * 12, 762 - Math.abs(f - 1.5) * 4, 6, 11, hex("#ffffff"), -10 + f * 7, 0.9);
ellipse(574, 764, 20, 12, hex("#ffffff"), 18, 0.85);
ellipse(560, 846, 14, 9, hex("#ffffff"), -8, 0.8);
// flour puffs around the feet + drifting motes
for (const [fx, fy, fr] of [[356, 934, 34], [404, 948, 26], [640, 940, 30], [692, 928, 22]] as const) {
  ellipse(fx, fy, fr * 1.25, fr * 0.38, CREAM, 0, 0.9);
  ellipse(fx - fr * 0.4, fy - fr * 0.2, fr * 0.6, fr * 0.26, hex("#ffffff"), 0, 0.9);
}
for (let i = 0; i < 90; i++) {
  const x = 120 + rnd() * 784;
  const y = 120 + rnd() * 760;
  if (Math.hypot(x - 512, y - 560) < 210) continue;
  ellipse(x, y, 2 + rnd() * 4, 2 + rnd() * 3, hex("#ffffff"), 0, 0.35 + rnd() * 0.4);
}

// ---------- downsample + PNG encode ----------
const out = new Uint8Array(1024 * 1024 * 3);
for (let j = 0; j < 1024; j++)
  for (let i = 0; i < 1024; i++) {
    for (let c = 0; c < 3; c++) {
      let sum = 0;
      for (let dj = 0; dj < S; dj++)
        for (let di = 0; di < S; di++) sum += px[((j * S + dj) * W + i * S + di) * 3 + c];
      out[(j * 1024 + i) * 3 + c] = Math.max(0, Math.min(255, Math.round(sum / (S * S))));
    }
  }

const crcTable = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c;
}
const crc32 = (buf: Buffer) => {
  let c = -1;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
};
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(1024, 0);
ihdr.writeUInt32BE(1024, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 2; // truecolor RGB
const raw = Buffer.alloc(1024 * (1 + 1024 * 3));
for (let j = 0; j < 1024; j++) {
  raw[j * (1 + 3072)] = 0; // filter: none
  Buffer.from(out.buffer, j * 3072, 3072).copy(raw, j * (1 + 3072) + 1);
}
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk("IHDR", ihdr),
  chunk("IDAT", deflateSync(raw, { level: 9 })),
  chunk("IEND", Buffer.alloc(0)),
]);

let dir = process.env.OUTPUT_DIR || "/output";
try {
  mkdirSync(dir, { recursive: true });
} catch {
  dir = join(process.cwd(), "output");
  mkdirSync(dir, { recursive: true });
}
writeFileSync(join(dir, "entry.png"), png);
console.log(`wrote ${join(dir, "entry.png")} (${png.length} bytes)`);
