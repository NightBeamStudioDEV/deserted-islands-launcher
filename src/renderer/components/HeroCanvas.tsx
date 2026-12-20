import { useEffect, useRef } from "react";
import { seeded } from "../lib/scene-geometry";

export interface HeroProps {
  day: number | null;
  /** The Line's season progress, 0..1. Drives the rising water-debt amber Line and ending glow. */
  progress: number;
  lightsLit: number;
  /** Day 5 after 20:00 local. */
  bloodMoon: boolean;
  /** Day 7 event is live: the swell intensifies. */
  surge: boolean;
  /** Stop the loop: game running, window hidden, or Reduce motion (one still frame is drawn). */
  paused: boolean;
  reduceMotion: boolean;
}

const FPS_CAP_MS = 1000 / 30;
// Logical pixel-art resolution (16:9 widescreen, upscaled nearest-neighbor for crisp Minecraft-era pixels)
const PW = 320;
const PH = 180;
const HORIZON_Y = 112;

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

interface Star { x: number; y: number; big: boolean; phase: number; period: number; base: number }
interface Cloud { x: number; y: number; w: number; h: number; speed: number; shade: number }
interface Ember { x: number; y: number; vx: number; vy: number; life: number; age: number; hot: boolean }
interface Firefly { x: number; y: number; phase: number; speed: number }

/**
 * Pixel-art animated seascape for Deserted Islands Season 2 ("The Owing").
 * Renders onto an offscreen 320x180 pixel buffer and blits with nearest-neighbor scaling
 * (`imageSmoothingEnabled = false`) for crisp pixel-art edges at any window size.
 * Features: dithered night sky, cratered pixel moon (Blood Moon on Day 5), drifting clouds,
 * Hollowmast pines + Mastlight watchtower + foreground shipwrecked brigantine, The Fulcrum
 * terraced citadel + Counting House copper tower + glowing windows, Cinderstep volcanic peak
 * with 5 chimneys & rising pixel smoke/embers, Loamwake & Saltglass shores, animated pixel
 * ocean waves + shore foam + reflections, and the glowing amber Line.
 */
export function HeroCanvas(props: HeroProps & { children?: React.ReactNode }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const baseRef = useRef<HTMLCanvasElement>(null);
  const propsRef = useRef(props);
  propsRef.current = props;
  const redrawRef = useRef<() => void>(() => {});
  const syncRef = useRef<() => void>(() => {});

  useEffect(() => {
    const host = hostRef.current!;
    const out = baseRef.current!;
    const octx = out.getContext("2d", { alpha: false })!;

    // Logical pixel buffer (320x180)
    const buf = document.createElement("canvas");
    buf.width = PW;
    buf.height = PH;
    const g = buf.getContext("2d", { alpha: false })!;
    g.imageSmoothingEnabled = false;

    const rnd = seeded("di2:pixel-hero-s2");
    const stars: Star[] = Array.from({ length: 78 }, () => ({
      x: Math.floor(rnd() * PW),
      y: Math.floor(4 + rnd() * (HORIZON_Y - 24)),
      big: rnd() < 0.16,
      phase: rnd() * Math.PI * 2,
      period: 2.2 + rnd() * 4.5,
      base: 0.35 + rnd() * 0.55,
    }));

    const clouds: Cloud[] = [
      { x: 22, y: 20, w: 46, h: 7, speed: 0.9, shade: 0 },
      { x: 118, y: 12, w: 62, h: 9, speed: 0.65, shade: 1 },
      { x: 215, y: 26, w: 54, h: 8, speed: 1.05, shade: 0 },
      { x: 280, y: 15, w: 42, h: 6, speed: 0.8, shade: 1 },
      { x: 74, y: 38, w: 38, h: 6, speed: 0.55, shade: 0 },
    ];

    // Chimney tops on Cinderstep (right side of archipelago)
    const chimneyTops = [
      { x: 266, y: 78 },
      { x: 274, y: 74 },
      { x: 282, y: 71 },
      { x: 290, y: 76 },
      { x: 298, y: 81 },
    ];

    const embers: Ember[] = Array.from({ length: 34 }, (_, i) => {
      const ch = chimneyTops[i % chimneyTops.length]!;
      return {
        x: ch.x + (rnd() - 0.5) * 2,
        y: ch.y - rnd() * 34,
        vx: 1.8 + rnd() * 2.5,
        vy: -5.5 - rnd() * 6.5,
        life: 2.4 + rnd() * 2.8,
        age: rnd() * 3.5,
        hot: rnd() < 0.45,
      };
    });

    const fireflies: Firefly[] = Array.from({ length: 14 }, () => ({
      x: 42 + rnd() * 240,
      y: HORIZON_Y - 12 + rnd() * 48,
      phase: rnd() * Math.PI * 2,
      speed: 0.8 + rnd() * 1.4,
    }));

    let W = 0, H = 0;
    let blood = 0;
    let raf = 0;
    let last = 0;
    let lastT = 0;
    let running = false;
    let blurTimer = 0;
    let unfocusedLong = false;
    let resizeTimer = 0;

    const px = (x: number, y: number, w: number, h: number, color: string) => {
      g.fillStyle = color;
      g.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
    };

    function drawDitherBand(y0: number, y1: number, colA: string, colB: string) {
      for (let y = y0; y < y1; y++) {
        const t = (y - y0) / Math.max(1, y1 - y0);
        g.fillStyle = colA;
        g.fillRect(0, y, PW, 1);
        g.fillStyle = colB;
        for (let x = 0; x < PW; x++) {
          const threshold = ((x & 1) * 2 + (y & 1) + ((x ^ y) & 1)) / 4;
          if (t > threshold) g.fillRect(x, y, 1, 1);
        }
      }
    }

    function drawPixelMoon(t: number, b: number) {
      const mx = 248;
      const my = 31;
      const r = b > 0.5 ? 13 : 11;
      // Soft stepped pixel halo
      const haloRgb = b > 0.5 ? "186,58,46" : "150,210,238";
      for (let ring = 3; ring >= 1; ring--) {
        const hr = r + ring * 5;
        g.fillStyle = `rgba(${haloRgb},${0.045 * (4 - ring)})`;
        for (let dy = -hr; dy <= hr; dy++) {
          const span = Math.floor(Math.sqrt(hr * hr - dy * dy));
          g.fillRect(mx - span, my + dy, span * 2, 1);
        }
      }
      const mainCol = b > 0.5 ? "#c84638" : "#dceef8";
      const litCol = b > 0.5 ? "#e57363" : "#f4fbff";
      const craterCol = b > 0.5 ? "#8c2a21" : "#a8cadc";
      const edgeCol = b > 0.5 ? "#9c3026" : "#b8d7e8";
      for (let dy = -r; dy <= r; dy++) {
        const span = Math.floor(Math.sqrt(r * r - dy * dy));
        g.fillStyle = mainCol;
        g.fillRect(mx - span, my + dy, span * 2, 1);
        // Subtle limb shading on right edge
        if (span > 2) {
          g.fillStyle = edgeCol;
          g.fillRect(mx + span - 2, my + dy, 2, 1);
          g.fillStyle = litCol;
          g.fillRect(mx - span, my + dy, Math.min(2, span), 1);
        }
      }
      // Pixel craters
      px(mx - 4, my - 4, 3, 2, craterCol);
      px(mx + 2, my - 2, 4, 3, craterCol);
      px(mx - 6, my + 2, 2, 2, craterCol);
      px(mx + 1, my + 4, 3, 2, craterCol);
      // Subtle gleam twinkle
      if (Math.sin(t * 2.2) > 0.6) px(mx - r - 2, my - 3, 1, 1, litCol);
    }

    function drawHollowmast(t: number, lit: boolean) {
      // Far-left forested island (x: 42..118, shoreline y: 112)
      const dark = "#0e151d";
      const mid = "#17222e";
      const hi = "#233242";
      const pine1 = "#0d241c";
      const pine2 = "#15382b";
      const pine3 = "#1f4f3c";

      // Stepped basalt base
      px(44, 108, 72, 5, dark);
      px(48, 104, 62, 5, mid);
      px(54, 99, 48, 6, mid);
      px(60, 95, 36, 5, hi);
      // Basalt cliff texture blocks
      for (let x = 48; x < 108; x += 5) px(x, 106, 2, 5, dark);
      for (let x = 56; x < 98; x += 6) px(x, 100, 3, 4, dark);
      // Mossy terrace edge
      px(54, 98, 48, 2, pine1);
      px(60, 94, 36, 2, pine2);

      // Voxel pine trees along the ridge
      const trees = [
        { x: 56, y: 97, h: 9 },
        { x: 64, y: 93, h: 12 },
        { x: 72, y: 93, h: 10 },
        { x: 90, y: 94, h: 11 },
        { x: 98, y: 98, h: 8 },
      ];
      for (const tr of trees) {
        px(tr.x, tr.y - 2, 2, 3, "#2b1d14");
        for (let row = 0; row < tr.h; row++) {
          const half = Math.max(0, Math.floor((tr.h - row) * 0.48));
          const col = row % 3 === 0 ? pine3 : row % 2 === 0 ? pine2 : pine1;
          px(tr.x - half, tr.y - 3 - row, half * 2 + 2, 1, col);
        }
      }

      // Mastlight wooden watchtower (x: 78..85)
      px(79, 82, 5, 13, "#241913");
      px(80, 82, 3, 13, "#36251b");
      px(78, 80, 7, 2, "#4a3324");
      px(79, 77, 5, 3, "#1b1410");
      px(77, 76, 9, 1, "#2f4d43"); // roof eaves
      px(79, 75, 5, 1, "#2f4d43");

      // Glowing Mastlight lantern (always gently lit pre-season, brighter when watchtowers lit)
      const pulse = 0.72 + 0.28 * Math.sin(t * 2.6);
      const glowA = (lit ? 0.42 : 0.26) * pulse;
      g.fillStyle = `rgba(242,165,52,${glowA})`;
      g.fillRect(75, 73, 13, 11);
      g.fillStyle = `rgba(255,205,92,${glowA * 0.7})`;
      g.fillRect(77, 75, 9, 7);
      px(80, 77, 3, 3, "#ffc857");
      px(81, 78, 1, 1, "#fff3c4");
    }

    function drawFulcrum(t: number, progress: number) {
      // Center-right hero citadel: The Fulcrum & Counting House (x: 138..236, shoreline y: 112)
      const obs = "#0c1118";
      const bas = "#161f2b";
      const basHi = "#243142";
      const basLit = "#314257";
      const cop1 = "#1b453e";
      const cop2 = "#29695e";
      const cop3 = "#3d8f80";

      // Wide terraced basalt archipelago base
      px(136, 108, 98, 5, obs);
      px(142, 103, 86, 6, bas);
      px(148, 97, 74, 7, bas);
      px(156, 91, 58, 7, basHi);
      px(164, 86, 42, 6, basHi);

      // Voxel cliff faceting & highlights
      for (let x = 144; x < 224; x += 6) px(x, 104, 3, 6, obs);
      for (let x = 152; x < 216; x += 7) px(x, 98, 3, 5, obs);
      for (let x = 160; x < 208; x += 8) px(x, 92, 2, 4, basLit);

      // Left & right bastion wings of the Counting House
      px(158, 79, 14, 12, bas);
      px(159, 79, 12, 2, cop2);
      px(160, 77, 10, 2, cop1);
      px(198, 79, 14, 12, bas);
      px(199, 79, 12, 2, cop2);
      px(200, 77, 10, 2, cop1);

      // Central Counting House stepped obsidian & oxidized-copper tower (x: 172..198)
      px(172, 68, 26, 20, obs);
      px(174, 68, 22, 19, bas);
      px(176, 59, 18, 10, basHi);
      px(180, 52, 10, 8, basHi);
      // Weathered copper pitched roofs
      px(171, 66, 28, 2, cop1);
      px(173, 64, 24, 2, cop2);
      px(175, 57, 20, 2, cop2);
      px(177, 55, 16, 2, cop3);
      px(179, 50, 12, 2, cop2);
      px(181, 48, 8, 2, cop3);
      px(183, 45, 4, 3, cop2);
      px(184, 41, 2, 4, "#8b98a8"); // lightning/tally spire

      // Glowing amber Counting House lancet windows
      const winFlicker = 0.85 + 0.15 * Math.sin(t * 3.1);
      const winCol = winFlicker > 0.9 ? "#ffd97d" : "#f2a534";
      px(184, 54, 2, 4, winCol);
      px(179, 62, 2, 4, winCol);
      px(189, 62, 2, 4, winCol);
      px(176, 72, 2, 5, "#f2a534");
      px(184, 71, 2, 6, winCol);
      px(192, 72, 2, 5, "#f2a534");
      px(163, 82, 2, 3, "#d98a1b");
      px(205, 82, 2, 3, "#d98a1b");

      // Warm beacon glow atop the Counting House spire
      const bp = 0.78 + 0.22 * Math.sin(t * 2.1 + 1);
      g.fillStyle = `rgba(242,165,52,${0.25 * bp})`;
      g.fillRect(178, 35, 14, 13);
      g.fillStyle = `rgba(255,212,102,${0.48 * bp})`;
      g.fillRect(182, 38, 6, 6);
      px(184, 40, 2, 2, "#fff5cc");

      // Carved dark-prismarine & amber "Line" course across The Fulcrum at y = 96
      px(148, 96, 74, 1, "#1e6e68");
      const lineGlow = 0.55 + 0.35 * progress + 0.1 * Math.sin(t * 1.8);
      g.fillStyle = `rgba(242,165,52,${clamp(lineGlow, 0.4, 0.95)})`;
      g.fillRect(150, 96, 70, 1);
    }

    function drawCinderstep(t: number) {
      // Far-right volcanic kiln island (x: 246..320, shoreline y: 112)
      const obs = "#0b0e14";
      const rock = "#191c24";
      const rockHi = "#292730";
      const magma = Math.sin(t * 2.4) > 0 ? "#e85a24" : "#c7411c";
      const hot = "#ffae38";

      px(244, 107, 76, 6, obs);
      px(250, 100, 70, 8, rock);
      px(258, 92, 62, 9, rock);
      px(266, 85, 48, 8, rockHi);
      px(274, 80, 32, 6, rockHi);

      // Glowing volcanic fissures
      px(268, 95, 2, 5, magma);
      px(270, 98, 3, 2, hot);
      px(286, 88, 2, 6, magma);
      px(287, 90, 2, 2, hot);
      px(302, 96, 3, 4, magma);

      // Five leaning pixel kiln chimneys
      for (const ch of chimneyTops) {
        px(ch.x, ch.y, 4, 85 - ch.y + 4, obs);
        px(ch.x + 1, ch.y, 2, 85 - ch.y + 4, "#2c2832");
        px(ch.x, ch.y - 1, 4, 1, magma); // glowing furnace mouth
        if (Math.sin(t * 4 + ch.x) > 0.2) px(ch.x + 1, ch.y - 1, 2, 1, hot);
      }
    }

    function drawShipwreck(t: number) {
      // Foreground pixel-art shipwrecked brigantine on the left-mid ocean (bobs gently)
      const bob = Math.round(Math.sin(t * 1.45) * 1.2);
      const sx = 96;
      const sy = 123 + bob;
      const hull1 = "#1b130e";
      const hull2 = "#2e2016";
      const hull3 = "#473222";
      const sail1 = "#9c9484";
      const sail2 = "#c4baa6";

      // Reflection under hull
      g.fillStyle = "rgba(8,14,22,0.55)";
      g.fillRect(sx - 2, sy + 7, 30, 3);

      // Broken timber hull
      px(sx + 2, sy + 4, 24, 3, hull1);
      px(sx, sy + 1, 28, 3, hull2);
      px(sx - 2, sy - 1, 8, 3, hull3); // raised bow
      px(sx + 22, sy - 2, 7, 4, hull3); // stern castle
      px(sx + 4, sy + 2, 20, 1, hull3); // gunwale highlight

      // Tilted main mast + tattered square sail
      px(sx + 13, sy - 16, 2, 17, hull2);
      px(sx + 14, sy - 14, 1, 14, hull3);
      px(sx + 8, sy - 12, 12, 1, hull3); // yardarm
      // Tattered pixel sail billowing slightly
      const billow = Math.sin(t * 2.0) > 0 ? 1 : 0;
      px(sx + 9, sy - 11, 10, 4, sail2);
      px(sx + 9 + billow, sy - 7, 8, 3, sail1);
      px(sx + 10 + billow, sy - 4, 5, 2, sail1);
      px(sx + 12, sy - 2, 2, 1, sail1);

      // Fore mast stump & bowsprit
      px(sx - 6, sy - 3, 6, 1, hull3);
      px(sx - 4, sy - 2, 3, 1, hull2);

      // Warm stern lantern & water reflection
      const lp = 0.75 + 0.25 * Math.sin(t * 3.8);
      g.fillStyle = `rgba(242,165,52,${0.32 * lp})`;
      g.fillRect(sx + 24, sy - 5, 5, 5);
      px(sx + 26, sy - 3, 1, 1, "#ffe28a");
      g.fillStyle = `rgba(242,165,52,${0.3 * lp})`;
      g.fillRect(sx + 25, sy + 9, 3, 1);
      g.fillRect(sx + 26, sy + 12, 2, 1);

      // Water foam hugging the hull
      px(sx - 1, sy + 6, 6, 1, "#4e9ec8");
      px(sx + 11, sy + 6, 8, 1, "#6ec0e6");
      px(sx + 23, sy + 6, 5, 1, "#4e9ec8");
    }

    function draw(t: number, dt: number) {
      const p = propsRef.current;
      const targetBlood = p.bloodMoon ? 1 : 0;
      const k = dt > 0 ? Math.min(1, dt / 1.2) : 1;
      blood += Math.sign(targetBlood - blood) * Math.min(Math.abs(targetBlood - blood), k);
      const surge = p.surge ? 1.8 : 1;

      // 1. Dithered midnight-to-deep-ocean pixel sky
      drawDitherBand(0, 36, "#07090d", "#0a111a");
      drawDitherBand(36, 74, "#0a111a", "#0d1f30");
      drawDitherBand(74, HORIZON_Y, "#0d1f30", blood > 0.5 ? "#261821" : "#12344d");

      // 2. Twinkling pixel stars
      for (const st of stars) {
        const tw = st.base + 0.35 * Math.sin((t / st.period) * Math.PI * 2 + st.phase);
        const a = clamp(tw * lerp(1, 0.45, blood), 0.1, 0.95);
        g.fillStyle = `rgba(218,238,250,${a})`;
        g.fillRect(st.x, st.y, 1, 1);
        if (st.big && a > 0.65) {
          g.fillStyle = `rgba(180,220,242,${a * 0.45})`;
          g.fillRect(st.x - 1, st.y, 3, 1);
          g.fillRect(st.x, st.y - 1, 1, 3);
        }
      }

      // 3. Drifting pixel clouds
      for (const cl of clouds) {
        const cx = Math.floor(((cl.x + t * cl.speed) % (PW + cl.w + 20)) - cl.w - 10);
        const col1 = cl.shade ? "rgba(22,42,62,0.55)" : "rgba(18,34,50,0.5)";
        const col2 = "rgba(35,66,92,0.35)";
        px(cx, cl.y + 2, cl.w, cl.h - 2, col1);
        px(cx + 6, cl.y, cl.w - 14, 3, col2);
        px(cx + 12, cl.y - 2, Math.max(8, cl.w - 28), 2, col2);
      }

      // 4. Cratered pixel moon (turns Blood Moon on Day 5)
      drawPixelMoon(t, blood);

      // 5. Distant low islands (Loamwake & Saltglass silhouettes on the horizon)
      px(0, 106, 36, 6, "#0b141d");
      px(6, 102, 22, 5, "#111e2b");
      px(118, 107, 22, 5, "#0c1620");
      px(232, 106, 18, 6, "#0c1620");
      // Tiny shoreline torches
      if (Math.sin(t * 5) > -0.6) px(16, 104, 1, 1, "#f2a534");
      if (Math.sin(t * 4.3 + 2) > -0.6) px(128, 107, 1, 1, "#f2a534");

      // 6. Rising pixel smoke & glowing embers from Cinderstep kilns
      for (const em of embers) {
        em.age += dt;
        if (em.age >= em.life || em.y < 14) {
          const ch = chimneyTops[Math.floor(Math.random() * chimneyTops.length)]!;
          em.x = ch.x + 1 + Math.random() * 2;
          em.y = ch.y - 1;
          em.age = 0;
        }
        const ex = Math.round(em.x + em.vx * em.age + Math.sin(t * 2 + em.age) * 1.5);
        const ey = Math.round(em.y + em.vy * em.age);
        const fade = clamp(1 - em.age / em.life, 0, 1);
        if (em.hot && fade > 0.25) {
          g.fillStyle = fade > 0.6 ? `rgba(255,196,82,${fade})` : `rgba(232,90,36,${fade})`;
          g.fillRect(ex, ey, 1, 1);
        } else {
          g.fillStyle = `rgba(74,90,108,${fade * 0.45})`;
          g.fillRect(ex, ey, fade < 0.5 ? 3 : 2, 2);
        }
      }

      // 7. Three hero pixel-art islands
      drawHollowmast(t, p.lightsLit > 0);
      drawFulcrum(t, p.progress);
      drawCinderstep(t);

      // 8. Pixel-art night ocean
      drawDitherBand(HORIZON_Y, 134, "#103a54", "#0c2b40");
      drawDitherBand(134, 158, "#0c2b40", "#081b2a");
      drawDitherBand(158, PH, "#081b2a", "#050d15");

      // 9. Dark water reflections of islands
      g.fillStyle = "rgba(6,13,20,0.48)";
      g.fillRect(46, HORIZON_Y + 1, 68, 8);
      g.fillRect(140, HORIZON_Y + 1, 90, 12);
      g.fillRect(166, HORIZON_Y + 13, 38, 9);
      g.fillRect(248, HORIZON_Y + 1, 70, 9);

      // 10. Pixel shore foam lapping around the archipelago
      const foamShift = Math.round(Math.sin(t * 2.2) * 1);
      g.fillStyle = "rgba(130,204,236,0.45)";
      g.fillRect(44 + foamShift, HORIZON_Y, 72, 1);
      g.fillRect(136 - foamShift, HORIZON_Y, 98, 1);
      g.fillRect(244 + foamShift, HORIZON_Y, 76, 1);

      // 11. Animated pixel ocean waves & moonlight glitter column
      for (let row = 0; row < 12; row++) {
        const u = row / 11;
        const wy = Math.round(HORIZON_Y + 3 + u * u * (PH - HORIZON_Y - 8));
        const waveSpeed = (4 + row * 1.4) * surge;
        const count = 5 + (row % 4);
        for (let j = 0; j < count; j++) {
          const segW = 6 + ((row * 7 + j * 13) % 14);
          const wx = Math.floor(((j * 68 + row * 29 + t * waveSpeed) % (PW + 24)) - 12);
          g.fillStyle = row < 5 ? "rgba(48,128,172,0.34)" : "rgba(26,86,122,0.28)";
          g.fillRect(wx, wy, segW, 1);
          if ((j + row) % 3 === 0) {
            g.fillStyle = "rgba(162,216,242,0.22)";
            g.fillRect(wx + 2, wy, Math.max(2, Math.floor(segW / 3)), 1);
          }
        }
      }

      // Moon shimmer column on the ocean
      const moonCol = blood > 0.5 ? "rgba(218,86,72," : "rgba(213,234,245,";
      for (let i = 0; i < 22; i++) {
        const v = i / 21;
        const sy = Math.round(HORIZON_Y + 2 + v * (PH - HORIZON_Y - 12));
        const sway = Math.round(Math.sin(t * (1.8 + (i % 4) * 0.4) + i * 1.3) * (4 + v * 12));
        const sw = Math.max(2, Math.round((10 - v * 4) * (0.6 + 0.4 * Math.sin(t * 3 + i))));
        const alpha = (0.34 - v * 0.16) * (0.65 + 0.35 * Math.sin(t * 2.5 + i * 1.7));
        g.fillStyle = `${moonCol}${clamp(alpha, 0.05, 0.45)})`;
        g.fillRect(248 + sway - Math.floor(sw / 2), sy, sw, 1);
      }

      // Fulcrum & Mastlight warm amber reflections on the sea
      for (let i = 0; i < 8; i++) {
        const sy = HORIZON_Y + 4 + i * 4;
        const sway = Math.round(Math.sin(t * 2.4 + i) * 2);
        const a = clamp(0.32 - i * 0.032, 0.04, 0.32);
        g.fillStyle = `rgba(242,165,52,${a})`;
        g.fillRect(182 + sway, sy, Math.max(2, 7 - i), 1);
        g.fillRect(80 - sway, sy, Math.max(1, 4 - Math.floor(i / 2)), 1);
      }

      // 12. Foreground shipwrecked brigantine
      drawShipwreck(t);

      // 13. Floating amber embers / sea fireflies
      for (const ff of fireflies) {
        const fx = Math.round(ff.x + Math.sin(t * ff.speed + ff.phase) * 6);
        const fy = Math.round(ff.y + Math.cos(t * ff.speed * 0.8 + ff.phase) * 3);
        const fa = 0.25 + 0.55 * Math.max(0, Math.sin(t * 2.2 + ff.phase));
        g.fillStyle = `rgba(255,204,88,${fa})`;
        g.fillRect(fx, fy, 1, 1);
      }

      // 14. The amber Line (rises from y=144 toward horizon y=112 as the season progresses)
      const ly = Math.round(lerp(144, HORIZON_Y, clamp(p.progress, 0, 1)));
      const linePulse = p.day === 7 ? 0.65 + 0.35 * Math.sin(t * 2.4) : 0.8;
      g.fillStyle = `rgba(242,165,52,${0.14 * linePulse})`;
      g.fillRect(0, ly - 1, PW, 3);
      g.fillStyle = `rgba(242,165,52,${0.78 * linePulse})`;
      g.fillRect(0, ly, PW, 1);

      // Blit 320x180 pixel canvas to display canvas with crisp nearest-neighbor scaling ("cover" fit)
      octx.imageSmoothingEnabled = false;
      const scale = Math.max(W / PW, H / PH);
      const dw = Math.ceil(PW * scale);
      const dh = Math.ceil(PH * scale);
      const dx = Math.floor((W - dw) / 2);
      const dy = Math.floor((H - dh) / 2);
      octx.fillStyle = "#07090d";
      octx.fillRect(0, 0, W, H);
      octx.drawImage(buf, dx, dy, dw, dh);
    }

    function layout() {
      const r = host.getBoundingClientRect();
      W = Math.max(2, Math.round(r.width));
      H = Math.max(2, Math.round(r.height));
      out.width = W;
      out.height = H;
      octx.imageSmoothingEnabled = false;
      draw(lastT, 0);
    }

    redrawRef.current = () => {
      if (!running) draw(lastT, 0);
    };

    function frame(now: number) {
      raf = requestAnimationFrame(frame);
      if (now - last < FPS_CAP_MS) return;
      const dt = last ? (now - last) / 1000 : 0;
      last = now;
      lastT = now / 1000;
      draw(lastT, Math.min(dt, 0.25));
    }

    function shouldRun(): boolean {
      const p = propsRef.current;
      return !p.paused && !p.reduceMotion && document.visibilityState === "visible" && !unfocusedLong;
    }
    function sync() {
      const want = shouldRun();
      if (want && !running) {
        running = true;
        last = 0;
        raf = requestAnimationFrame(frame);
      } else if (!want && running) {
        running = false;
        cancelAnimationFrame(raf);
        draw(lastT, 0);
      }
    }
    syncRef.current = sync;

    const ro = new ResizeObserver(() => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(layout, 100);
    });
    ro.observe(host);
    const onVis = () => sync();
    const onBlur = () => {
      window.clearTimeout(blurTimer);
      blurTimer = window.setTimeout(() => {
        unfocusedLong = true;
        sync();
      }, 10_000);
    };
    const onFocus = () => {
      window.clearTimeout(blurTimer);
      unfocusedLong = false;
      sync();
    };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);

    layout();
    sync();
    return () => {
      running = false;
      cancelAnimationFrame(raf);
      window.clearTimeout(blurTimer);
      window.clearTimeout(resizeTimer);
      ro.disconnect();
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  useEffect(() => {
    syncRef.current();
    redrawRef.current();
  }, [props.paused, props.reduceMotion, props.lightsLit, props.bloodMoon, props.surge, props.day, props.progress]);

  return (
    <div ref={hostRef} className="hero-canvas" aria-hidden="true">
      <canvas ref={baseRef} />
      {props.children}
    </div>
  );
}
