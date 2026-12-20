// Packaging wrapper. Signing posture is explicit and never overstated:
//  - ELECTRON_BUILDER_WIN_CSC_LINK (+ ELECTRON_BUILDER_WIN_CSC_KEY_PASSWORD) present -> Authenticode signing requested.
//  - otherwise the installer is UNSIGNED and this script says so loudly; no signature claims are made.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const target = process.argv[2] ?? "win";
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));

const env = { ...process.env };
const args = ["--config", "electron-builder.yml", "--publish", "never"];
const signing = target === "win" && Boolean(env.ELECTRON_BUILDER_WIN_CSC_LINK);

if (target === "win") {
  args.push("--win", "nsis", "--x64");
  if (signing) {
    env.CSC_LINK = env.ELECTRON_BUILDER_WIN_CSC_LINK;
    if (env.ELECTRON_BUILDER_WIN_CSC_KEY_PASSWORD) env.CSC_KEY_PASSWORD = env.ELECTRON_BUILDER_WIN_CSC_KEY_PASSWORD;
    args.push("-c.win.signAndEditExecutable=true");
    if (env.ELECTRON_BUILDER_WIN_PUBLISHER_NAME) args.push(`-c.win.publisherName=${env.ELECTRON_BUILDER_WIN_PUBLISHER_NAME}`);
  } else {
    env.CSC_IDENTITY_AUTO_DISCOVERY = "false";
    delete env.CSC_LINK;
  }
} else if (target === "linux") args.push("--linux", "AppImage", "--x64");
else if (target === "mac") args.push("--mac", "dmg");
else { console.error(`unknown target ${target}`); process.exit(2); }

const rule = "=".repeat(78);
if (target === "win") {
  if (signing) console.log("Authenticode signing REQUESTED via ELECTRON_BUILDER_WIN_CSC_LINK. Verify the result with Get-AuthenticodeSignature; this script does not.");
  else console.warn(`\n${rule}\n UNSIGNED BUILD (dev/staging): no ELECTRON_BUILDER_WIN_CSC_LINK provided.\n The installer carries NO Authenticode signature; Windows SmartScreen will warn.\n Not for public distribution.\n${rule}\n`);
}

const bin = path.join(root, "node_modules", ".bin", process.platform === "win32" ? "electron-builder.cmd" : "electron-builder");
const r = spawnSync(bin, args, { cwd: root, env, stdio: "inherit", shell: process.platform === "win32" });
if (r.status !== 0) process.exit(r.status ?? 1);

const out = path.join(root, "release");
if (fs.existsSync(out)) {
  for (const f of fs.readdirSync(out)) {
    const p = path.join(out, f);
    if (fs.statSync(p).isFile() && /\.(exe|AppImage|dmg)$/.test(f)) console.log(`artifact: ${p}  (${fs.statSync(p).size} bytes)  signed: ${signing ? "requested (unverified here)" : "NO"}`);
  }
}
console.log(`packaged v${pkg.version}`);
