# NightBeam — Deserted Islands Launcher (Open Source)

Official desktop launcher for **NightBeam — Deserted Islands Season 2 ("The Owing")**, published openly so every player can audit exactly what the launcher installs, what permissions it uses, and what network endpoints it contacts.

- **Event Website & Official Signed Downloads:** https://nightbeam.dev/deserted-islands
- **Community Discord (NAIZO MC):** https://discord.gg/MGPCxVXdSF

## Security & Privacy Guarantees (Verifiable in This Repo)

1. **Zero Hidden Telemetry or Background Services**
   - Strictly allowlisted network origins only:
     - `https://nightbeam.dev` (OAuth2+PKCE sign-in, event status, signed manifests, official releases)
     - `https://cdn.modrinth.com/data/` (verified open-source Fabric mods & Complementary Shaders)
     - Official Mojang, Fabric Meta, and Eclipse Adoptium (Temurin Java 21) download hosts
   - All remote requests from the Electron renderer process are blocked by default (`src/main/security/policy.ts`).
2. **Hardened Electron Sandbox**
   - `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, strict Content-Security-Policy (`no unsafe-inline / unsafe-eval`), and Electron Fuses enabled at pack time (`scripts/after-pack.cjs`).
3. **OS-Encrypted Credential Storage**
   - OAuth2 PKCE tokens are stored exclusively via Electron `safeStorage` (Windows DPAPI / macOS Keychain / Linux Secret Service) — never in plaintext files and automatically redacted from all logs (`src/main/logging/redact.ts`).
4. **Ed25519-Signed Modpack & Auto-Updates**
   - Every modpack file, runtime archive, and launcher update is verified against an offline Ed25519 signature + SHA-256 hash before extraction or execution (`src/main/updater/manifest.ts`, `release-keys.json`).

## What Is Redacted for Fair Play & Anti-Cheat

To keep Deserted Islands fair for all players and prevent modded/spoofed client impersonation, two narrow server-security internals are omitted from this public mirror and injected only during official signed builds:

- The proprietary stdio session-grant framing (`src/main/minecraft/grant-broker.ts`, `src/main/minecraft/grant-client.ts`)
- Private server-side anti-cheat, ingress verification, and offline signing keys (none of which ever ship in the launcher binary)

See [SECURITY.md](./SECURITY.md) for full details and responsible disclosure instructions.

## Inspect & Typecheck Locally

```bash
npm install
npm run typecheck
```
