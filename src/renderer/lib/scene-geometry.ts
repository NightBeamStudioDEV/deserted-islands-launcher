// The five silhouettes of art direction 4.3, hand-authored in a 1600 x 1000 viewBox. The horizon is y = 620.
// Only the Hollowmast treeline teeth and the Loamwake canopy arcs are generated, from the same seeded generator as the
// stars, so every machine draws identical islands.

export const VB_W = 1600;
export const VB_H = 1000;
export const HORIZON = 620;
export const BASE = 623; // islands dip 3 units under the horizon so no hairline of sky shows under them

/** Seeded generator: xmur3 string hash into mulberry32. */
export function seeded(seed: string): () => number {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) {
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let a = Math.imul(h ^ (h >>> 16), 2246822507) ^ Math.imul(h ^ (h >>> 13), 3266489909);
  a = (a ^ (a >>> 16)) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const f = (n: number) => (Math.round(n * 10) / 10).toString();

function hollowmast(): string {
  const rnd = seeded("di2:hollowmast");
  // peak at x 150, long shoulder falling right
  const left: [number, number][] = [[60, BASE], [78, 604], [102, 562], [124, 522], [140, 490], [150, 470]];
  const shoulder: [number, number][] = [[160, 490], [180, 506], [204, 522], [232, 546], [266, 576], [300, 602], [330, BASE]];
  let d = `M${left[0]![0]},${left[0]![1]}`;
  for (const [x, y] of left.slice(1)) d += ` L${x},${y}`;
  // saw-edge of spruce along the shoulder: 2 to 4 unit teeth, irregular spacing
  let [px, py] = left[left.length - 1]!;
  for (const [x, y] of shoulder) {
    const len = Math.hypot(x - px, y - py);
    let t = 0;
    while (t < len - 6) {
      const step = 4 + rnd() * 5;
      t += step;
      if (t >= len - 3) break;
      const bx = px + ((x - px) * t) / len;
      const by = py + ((y - py) * t) / len;
      const h = 2 + rnd() * 2;
      d += ` L${f(bx - step * 0.3)},${f(by)} L${f(bx)},${f(by - h)}`;
    }
    d += ` L${x},${y}`;
    px = x;
    py = y;
  }
  return d + " Z";
}

function loamwake(): string {
  const rnd = seeded("di2:loamwake");
  let d = `M250,${BASE} L262,598 L284,566 L312,544 L346,530`;
  // lumpy canopy: overlapping arcs across the crown, x 346 to 520
  let x = 346;
  let y = 530;
  while (x < 520) {
    const w = 14 + rnd() * 14;
    const nx = Math.min(520, x + w);
    const ny = 520 + Math.abs(Math.sin((nx - 346) / 54)) * -2 + (nx > 470 ? (nx - 470) * 0.35 : 0);
    const r = w * (0.62 + rnd() * 0.25);
    d += ` A${f(r)},${f(r)} 0 0 1 ${f(nx)},${f(ny)}`;
    x = nx;
    y = ny;
  }
  // seven steps on the right flank: 12 unit treads, 7 unit risers
  let sx = x;
  let sy = Math.max(y, 534);
  d += ` L${f(sx)},${f(sy)}`;
  for (let i = 0; i < 7; i++) {
    sx += 12;
    d += ` L${f(sx)},${f(sy)}`;
    sy += 7;
    d += ` L${f(sx)},${f(sy)}`;
  }
  d += ` L620,${BASE} Z`;
  return d;
}

// Perfectly symmetric about x = 800; flat top exactly horizontal; shallow notch between two cliff shoulders.
const FULCRUM =
  `M700,${BASE} L703,598 L716,572 L722,560 L766,560 L776,570 L824,570 L834,560 L878,560 L884,572 L897,598 L900,${BASE} Z`;

const CINDERSTEP =
  `M1010,${BASE} L1010,592 L1052,592 L1052,548 L1104,548 L1104,500 L1268,500 L1268,548 L1300,548 L1300,${BASE} Z`;

const SALTGLASS =
  `M1280,${BASE} L1298,614 L1342,610 L1422,608 L1480,606 L1500,598 L1512,588 L1522,585 L1532,590 L1542,602 L1562,${BASE} Z`;

export const ISLANDS = {
  hollowmast: { d: hollowmast(), far: true, fill: "#0e131a" },
  cinderstep: { d: CINDERSTEP, far: true, fill: "#0e131a" },
  fulcrum: { d: FULCRUM, far: false, fill: "#0b0d10" },
  loamwake: { d: loamwake(), far: false, fill: "#0b0d10" },
  saltglass: { d: SALTGLASS, far: false, fill: "#0b0d10" },
} as const;

/** Three thin chimneys on Cinderstep's left foot, leaning 8 degrees away from the centre. */
export const CHIMNEYS: { x1: number; y1: number; x2: number; y2: number }[] = [
  { x: 1018, h: 20 },
  { x: 1030, h: 16 },
  { x: 1042, h: 14 },
].map(({ x, h }) => ({ x1: x, y1: 593, x2: x - Math.tan((8 * Math.PI) / 180) * h, y2: 593 - h }));

/** Watchtower lights on each home island's highest point, lit in this order. The Fulcrum has none. */
export const LIGHTS: { x: number; y: number }[] = [
  { x: 150, y: 470 }, // Hollowmast peak
  { x: 424, y: 520 }, // Loamwake crown
  { x: 1262, y: 500 }, // right end of Cinderstep's table
  { x: 1522, y: 585 }, // Saltglass bluff
];

export const MOON = { x: 1280, y: 200 }; // (0.80W, 0.20 of the 1000-high scene)
export const FULCRUM_CENTRE = { x: 800, y: 590 };

/** y of the Line in scene units for season progress p in 0..1 (0.88H at the start, 0.62H at the Day 7 event start). */
export function lineY(p: number): number {
  const c = Math.min(1, Math.max(0, p));
  return 880 + (620 - 880) * c;
}

export interface Star { x: number; y: number; r: number; a: number; twinkle: boolean; period: number; phase: number }
export function makeStars(): Star[] {
  const rnd = seeded("di2");
  const stars: Star[] = [];
  while (stars.length < 160) {
    const x = rnd() * VB_W;
    const y = rnd() * 560;
    // density falls toward the horizon: reject with probability rising with y
    if (rnd() > 1 - (y / 560) * 0.85) continue;
    stars.push({ x, y, r: 0.5 + rnd() * 0.7, a: 0.25 + rnd() * 0.55, twinkle: false, period: 3 + rnd() * 4, phase: rnd() * Math.PI * 2 });
  }
  for (let i = 0; i < 8; i++) stars[Math.floor((i * stars.length) / 8)]!.twinkle = true;
  return stars;
}
