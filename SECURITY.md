# Security Policy — NightBeam Deserted Islands Launcher

## Architecture & Transparency

This public repository contains the complete Electron main process, security hardening, OAuth2+PKCE authentication flow, OS keychain storage, log redactor, Minecraft/Fabric installer, Ed25519 manifest verifier, and React UI so players and security reviewers can verify there is no malware, spyware, or unauthorized data access.

### Components Intentionally Redacted
To protect event integrity against unauthorized clients and bypasses:
- **Session Handoff Framing (`src/main/minecraft/grant-broker.ts`, `src/main/minecraft/grant-client.ts`):** Replaced with typed public interface stubs. In official builds, no long-lived credentials or private keys ever touch disk or process command-line arguments.
- **Offline Signing Keys & Server Infrastructure:** Private Ed25519 release signing keys, server IPs, and backend anti-cheat/ingress verification code never exist in the launcher repository or distributed installers.

## Verifying Official Releases
Official Windows installers are distributed exclusively from:
- `https://nightbeam.dev/deserted-islands`
- `https://nightbeam.dev/di2-releases/launcher/stable/`

## Reporting a Vulnerability
If you find a security issue in the launcher or event infrastructure, please report it privately to NightBeam Studio via `contact@nightbeam.dev` or through an admin on the NAIZO MC Discord before disclosing publicly.
