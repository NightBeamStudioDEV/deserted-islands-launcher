// Build: esbuild (main + preload, CJS, only `electron` external) + vite (renderer) + assets + build-info.
import { build as esbuild } from "esbuild";
import { build as viteBuild } from "vite";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { generate } from "./gen-icons.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dev = process.argv.includes("--dev");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));

function loadReleaseKeys() {
  const file = JSON.parse(fs.readFileSync(path.join(root, "release-keys.json"), "utf8"));
  const keys = { ...(file.keys ?? {}) };
  const revoked = [...(file.revoked ?? [])];
  const env = process.env.NB_DI2_RELEASE_PUBKEYS; // JSON: {"keys":{"<keyId>":"<base64 spki/raw>"},"revoked":[]}
  if (env) {
    const parsed = JSON.parse(env);
    Object.assign(keys, parsed.keys ?? {});
    revoked.push(...(parsed.revoked ?? []));
  }
  return { keys, revoked };
}

const releaseKeys = loadReleaseKeys();
const authenticode = Boolean(process.env.ELECTRON_BUILDER_WIN_CSC_LINK);
const defines = {
  __NB_RELEASE_KEYS__: JSON.stringify(releaseKeys),
  __NB_MS_CLIENT_ID__: JSON.stringify(process.env.NB_MS_CLIENT_ID ?? ""),
  __NB_APP_VERSION__: JSON.stringify(pkg.version),
  __NB_AUTHENTICODE__: JSON.stringify(authenticode),
  "process.env.NODE_ENV": JSON.stringify(dev ? "development" : "production"),
};

const dist = path.join(root, "dist");
fs.rmSync(path.join(dist, "main"), { recursive: true, force: true });
fs.rmSync(path.join(dist, "preload"), { recursive: true, force: true });
fs.mkdirSync(dist, { recursive: true });

if (!fs.existsSync(path.join(root, "build", "icon.ico"))) generate();
else generate(); // cheap and deterministic; keeps dist/assets in sync

const common = { bundle: true, platform: "node", target: "node22", format: "cjs", external: ["electron"], define: defines, sourcemap: dev ? "inline" : false, minify: false, legalComments: "none", logLevel: "warning" };
await esbuild({ ...common, entryPoints: [path.join(root, "src/main/index.ts")], outfile: path.join(dist, "main/index.cjs") });
await esbuild({ ...common, entryPoints: [path.join(root, "src/preload/index.ts")], outfile: path.join(dist, "preload/index.cjs") });
await viteBuild({ configFile: path.join(root, "vite.config.ts"), logLevel: "warn", mode: dev ? "development" : "production" });

// Renderer must satisfy the CSP: no inline <script>/<style>, no data: fonts, no remote URLs.
const html = fs.readFileSync(path.join(dist, "renderer/index.html"), "utf8");
const problems = [];
if (/<script(?![^>]*\bsrc=)[^>]*>/i.test(html)) problems.push("inline <script> in index.html");
if (/<style[\s>]/i.test(html)) problems.push("inline <style> in index.html");
if (/\sstyle\s*=/i.test(html)) problems.push("inline style attribute in index.html");
if (/https?:\/\//i.test(html)) problems.push("remote URL in index.html");
for (const f of fs.readdirSync(path.join(dist, "renderer/assets"))) {
  if (!f.endsWith(".css")) continue;
  const css = fs.readFileSync(path.join(dist, "renderer/assets", f), "utf8");
  if (/url\(\s*["']?data:/i.test(css)) problems.push(`data: URL in ${f}`);
  if (/url\(\s*["']?https?:/i.test(css) || /@import\s+(url\()?["']?https?:/i.test(css)) problems.push(`remote URL in ${f}`);
}
if (problems.length) { console.error("Renderer CSP audit FAILED:\n - " + problems.join("\n - ")); process.exit(1); }

const info = {
  version: pkg.version,
  builtAt: new Date().toISOString(),
  releaseKeysPinned: Object.keys(releaseKeys.keys).length,
  microsoftClientIdConfigured: Boolean(process.env.NB_MS_CLIENT_ID),
  authenticode: authenticode,
};
fs.writeFileSync(path.join(dist, "build-info.json"), JSON.stringify(info, null, 2));

const rule = "=".repeat(78);
if (info.releaseKeysPinned === 0) {
  console.warn(`\n${rule}\n WARNING: NO RELEASE SIGNING KEY IS PINNED (release-keys.json is empty).\n This launcher will REFUSE every modpack/launcher/runtime manifest.\n Generate a key with modpack/scripts/keygen.mjs and add its public half to\n launcher/release-keys.json (or set NB_DI2_RELEASE_PUBKEYS) before shipping.\n${rule}\n`);
}
if (!info.microsoftClientIdConfigured) console.warn("note: NB_MS_CLIENT_ID is not set; the Microsoft profile mode will show 'not configured'.");
console.log(`build ok: v${pkg.version}  keys pinned: ${info.releaseKeysPinned}  authenticode: ${authenticode}`);
