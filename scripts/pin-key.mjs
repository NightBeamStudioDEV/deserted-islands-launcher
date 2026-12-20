// Pins a release verification key into release-keys.json.
//   node scripts/pin-key.mjs <path-to-public-key.pem>           add
//   node scripts/pin-key.mjs --revoke <keyId>                   revoke (the launcher refuses it from then on)
// Accepts the PUBLIC key PEM written by modpack/scripts/keygen.mjs. Refuses private keys.
import { createHash, createPublicKey } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "release-keys.json");
const cfg = JSON.parse(fs.readFileSync(file, "utf8"));
cfg.keys ??= {};
cfg.revoked ??= [];
const [a, b] = process.argv.slice(2);

if (a === "--revoke" && b) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(b)) throw new Error("malformed keyId");
  delete cfg.keys[b];
  if (!cfg.revoked.includes(b)) cfg.revoked.push(b);
  console.log(`revoked ${b}`);
} else if (a && !a.startsWith("--")) {
  const pem = fs.readFileSync(path.resolve(a), "utf8");
  if (/PRIVATE KEY/.test(pem)) throw new Error("refusing a private key: pass the public key PEM");
  const key = createPublicKey(pem);
  if (key.asymmetricKeyType !== "ed25519") throw new Error("not an Ed25519 key");
  const der = key.export({ type: "spki", format: "der" });
  const keyId = `nb-di2-ed25519-${createHash("sha256").update(der).digest("hex").slice(0, 16)}`; // same derivation as modpack/scripts/verify-manifest.mjs
  if (cfg.revoked.includes(keyId)) throw new Error(`${keyId} is revoked`);
  cfg.keys[keyId] = der.subarray(der.length - 32).toString("base64url");
  console.log(`pinned ${keyId}`);
} else {
  console.error("usage: node scripts/pin-key.mjs <public-key.pem> | --revoke <keyId>");
  process.exit(2);
}
fs.writeFileSync(file, `${JSON.stringify(cfg, null, 2)}\n`);
