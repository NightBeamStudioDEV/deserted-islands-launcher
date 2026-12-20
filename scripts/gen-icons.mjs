// Generates the custom pixel-art NightBeam: Deserted Islands Season 2 app icon (PNG/ICO) + NSIS BMPs.
// Pure Node (zlib): no external image libraries. Run automatically by scripts/build.mjs.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Season 2 ("The Owing") pixel-art palette
const PAL = {
  ".": null,                   // transparent
  "B": [0x06, 0x0a, 0x10, 255], // outer badge border
  "G": [0xf2, 0xa5, 0x34, 255], // amber gold (The Line & beacon)
  "Y": [0xff, 0xd9, 0x7d, 255], // bright lantern core
  "O": [0xd9, 0x79, 0x1b, 255], // deep amber glow
  "S": [0x0b, 0x13, 0x20, 255], // midnight sky top
  "K": [0x0e, 0x1d, 0x30, 255], // night sky mid
  "H": [0x14, 0x31, 0x4a, 255], // horizon glow
  "M": [0xdc, 0xee, 0xf8, 255], // pale moon
  "m": [0x8c, 0xc6, 0xe6, 255], // moon shadow / star
  "W": [0x11, 0x3a, 0x57, 255], // sea upper
  "w": [0x0b, 0x26, 0x3b, 255], // sea mid
  "d": [0x07, 0x17, 0x26, 255], // sea deep
  "F": [0x58, 0xa8, 0xd4, 255], // foam / wave crest
  "R": [0x18, 0x20, 0x2b, 255], // basalt rock dark
  "r": [0x26, 0x33, 0x42, 255], // basalt rock highlight
  "T": [0x1e, 0x47, 0x40, 255], // oxidized copper roof
  "t": [0x2f, 0x6b, 0x61, 255], // oxidized copper highlight
  "P": [0x14, 0x33, 0x27, 255], // pine trees
  "L": [0xc8, 0x45, 0x24, 255], // ember / volcanic glow
};

// 32x32 hand-crafted pixel-art icon: rounded obsidian-and-amber badge featuring The Fulcrum citadel,
// glowing lighthouse spire, pine & volcanic cliffs, pale pixel moon, starry night sky, waves & The Line.
const ART_32 = [
  "....BBBBBBBBBBBBBBBBBBBBBBBB....",
  "..BBGGGGGGGGGGGGGGGGGGGGGGGGBB..",
  ".BGGSSSSSSSSSSSSSSSSSSSSSSSSGGB.",
  ".BGSSSmSSSSSSSSSSSSSSSSSSSSSSGB.",
  "BGSSSSSSSSSSSSSSSSSSSSmMMmSSSSGB",
  "BGSSSSSSSSSSSmSSSSSSSSMMMMSSSSGB",
  "BGSSmSSSSSSSSSSSSSSSSSMMMMSSSSGB",
  "BGSSSSSSSSSSSSSYSSSSSSmMMmSSSSGB",
  "BGKKKKKKKKKKKKOGOKKKKKKKKKKKKKGB",
  "BGKKKKKKKKKKKOGYGOmKKKKKKKKKKKGB",
  "BGKKKKKKKKKKKrttrrKKKKKKKKKKKKGB",
  "BGKKKKKKKKKKKTtTTtKKKKKKKKKKKKGB",
  "BGKKKKKKKKKKKRrRrRKKKKKKKKKKKKGB",
  "BGHHHHHHHHHHHRrYrRHHHHHHHHHHHHGB",
  "BGHHHHHHHHHHrRrRrRrHHHHHHLHHHHGB",
  "BGHHHHPPPHHHRrRrYrRHHHHHRrRHHHGB",
  "BGHHHPPPPPHrRrRrRrRrHHHHRrRrHHGB",
  "BGHHPRrRrRrRrRrRrRrRrHHRrRrRrHGB",
  "BGHRrRrRrRrRrRrRrRrRrRrRrRrRrRGB",
  "BGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGB",
  "BGWWWWFWWWWWFFWWWWWFFWWWWWFWWWGB",
  "BGWWWWWWWWWWWWWWWWWWWWWWWWWWWWGB",
  "BGwwwFwwwwwwwOOGOOwwwwwwFwwwwwGB",
  "BGwwwwwwwwwwwwOGwwwwwwwwwwwwwwGB",
  "BGddddddddFddddOdddddddFddddddGB",
  "BGddddddddddddddddddddddddddddGB",
  "BGddddFddddddddddFddddddddddddGB",
  "BGddddddddddddddddddddddddddddGB",
  ".BGddddddddddddddddddddddddddGB.",
  ".BGGddddddddddddddddddddddddGGB.",
  "..BBGGGGGGGGGGGGGGGGGGGGGGGGBB..",
  "....BBBBBBBBBBBBBBBBBBBBBBBB....",
];

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4); }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

function renderPixelIcon(size) {
  const buf = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    const sy = Math.min(31, Math.floor((y * 32) / size));
    const row = ART_32[sy];
    for (let x = 0; x < size; x++) {
      const sx = Math.min(31, Math.floor((x * 32) / size));
      const rgba = PAL[row[sx]];
      if (!rgba) continue;
      const i = (y * size + x) * 4;
      buf[i] = rgba[0];
      buf[i + 1] = rgba[1];
      buf[i + 2] = rgba[2];
      buf[i + 3] = rgba[3];
    }
  }
  return buf;
}

function ico(sizes) {
  const images = sizes.map((s) => png(s, s, renderPixelIcon(s)));
  const head = Buffer.alloc(6); head.writeUInt16LE(1, 2); head.writeUInt16LE(images.length, 4);
  let offset = 6 + 16 * images.length;
  const dir = images.map((img, i) => {
    const e = Buffer.alloc(16); const s = sizes[i];
    e[0] = s >= 256 ? 0 : s; e[1] = s >= 256 ? 0 : s; e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6); e.writeUInt32LE(img.length, 8); e.writeUInt32LE(offset, 12);
    offset += img.length; return e;
  });
  return Buffer.concat([head, ...dir, ...images]);
}

function bmp24(w, h, pixel) {
  const rowSize = Math.ceil((w * 3) / 4) * 4;
  const data = Buffer.alloc(rowSize * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const [r, g, b] = pixel(x, y); const o = (h - 1 - y) * rowSize + x * 3;
    data[o] = b; data[o + 1] = g; data[o + 2] = r;
  }
  const hdr = Buffer.alloc(54); hdr.write("BM", 0); hdr.writeUInt32LE(54 + data.length, 2); hdr.writeUInt32LE(54, 10);
  hdr.writeUInt32LE(40, 14); hdr.writeInt32LE(w, 18); hdr.writeInt32LE(h, 22); hdr.writeUInt16LE(1, 26); hdr.writeUInt16LE(24, 28); hdr.writeUInt32LE(data.length, 34);
  return Buffer.concat([hdr, data]);
}
const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const OBSIDIAN = [0x0b, 0x0d, 0x10];
const AMBER = [0xf2, 0xa5, 0x34];
const OCEAN = [0x0a, 0x22, 0x33];

export function generate() {
  const out = path.join(root, "build");
  const assets = path.join(root, "dist", "assets");
  fs.mkdirSync(out, { recursive: true });
  fs.mkdirSync(assets, { recursive: true });
  fs.writeFileSync(path.join(out, "icon.ico"), ico([16, 24, 32, 48, 64, 128, 256]));
  fs.writeFileSync(path.join(out, "icon.png"), png(512, 512, renderPixelIcon(512)));
  fs.writeFileSync(path.join(assets, "icon.png"), png(256, 256, renderPixelIcon(256)));
  fs.writeFileSync(path.join(assets, "tray.png"), png(32, 32, renderPixelIcon(32)));

  // NSIS sidebar 164x314: pixel-stepped night sky, Fulcrum silhouette, and The Line.
  const peakX = 82, horizon = 192;
  fs.writeFileSync(path.join(out, "installerSidebar.bmp"), bmp24(164, 314, (x, y) => {
    const px = Math.floor(x / 4) * 4;
    const py = Math.floor(y / 4) * 4;
    if (py < horizon) {
      const peakH = Math.max(0, 68 - Math.abs(px - peakX) * 0.9);
      if (py >= horizon - peakH) return [0x14, 0x1c, 0x26];
      return mix(OBSIDIAN, OCEAN, Math.pow(py / horizon, 1.5));
    }
    if (Math.abs(py - 252) <= 2) return AMBER;
    return mix(OCEAN, OBSIDIAN, Math.min(1, (py - horizon) / (314 - horizon)));
  }));

  // NSIS header 150x57: obsidian bar with our pixel-art icon on the right.
  const g48 = renderPixelIcon(48);
  fs.writeFileSync(path.join(out, "installerHeader.bmp"), bmp24(150, 57, (x, y) => {
    const ix = x - (150 - 52);
    const iy = y - 4;
    if (ix >= 0 && ix < 48 && iy >= 0 && iy < 48) {
      const i = (iy * 48 + ix) * 4;
      if (g48[i + 3] > 0) return [g48[i], g48[i + 1], g48[i + 2]];
    }
    return OBSIDIAN;
  }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) generate();
