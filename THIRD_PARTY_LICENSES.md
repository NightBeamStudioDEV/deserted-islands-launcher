# Third-party licenses

NightBeam: Deserted Islands Launcher ships, links or downloads the following third-party works.
Full license texts for the components that require them to travel with the software are in
`licenses/` (installed next to the launcher in `resources/licenses/`) and reproduced below.

## X Minecraft Launcher (XMCL) libraries: MIT

The game engine of this launcher (Minecraft version/library/asset resolution and installation, Fabric
installation, game launching, Microsoft/Xbox/Minecraft account exchange, resumable file transfer) is
built on the XMCL packages by ci010 and contributors:

| Package | Use |
|---|---|
| `@xmcl/core` | version parsing, classpath/argument resolution, `launch()` |
| `@xmcl/installer` | Minecraft, libraries, assets and Fabric loader installation |
| `@xmcl/user` | Xbox Live / XSTS / Minecraft services exchange for the optional Microsoft profile |
| `@xmcl/file-transfer` | segmented, resumable downloads |
| `@xmcl/unzip` (transitive, pinned to 2.1.2) | zip reading used by the installer |

Source: https://github.com/Voxelum/x-minecraft-launcher (MIT). The NightBeam launcher is an independent
application and is not affiliated with or endorsed by the XMCL project.

```
MIT License

Copyright (c) 2023 ci010 (cijhn@hotmail.com)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Fonts: SIL Open Font License 1.1

The fonts are bundled unmodified as local files (no network fonts are used). Each license is reproduced in full in
the matching file under `licenses/`.

| Font | Copyright | License text |
|---|---|---|
| Instrument Serif (Regular, Italic) | Copyright 2022 The Instrument Serif Project Authors (https://github.com/Instrument/instrument-serif) | `licenses/InstrumentSerif-OFL.txt` |
| Instrument Sans (Variable) | Copyright 2022 The Instrument Sans Project Authors (https://github.com/Instrument/instrument-sans) | `licenses/InstrumentSans-OFL.txt` |
| Monocraft | Copyright (c) 2022-2025 Idrees Hassan (https://github.com/IdreesInc/Monocraft), Reserved Font Name "Monocraft" | `licenses/Monocraft-OFL.txt` |

## Eclipse Temurin (Adoptium) JRE 21: GPL-2.0 with Classpath Exception

The launcher downloads (it does not bundle) an Eclipse Temurin 21 JRE on first play, verifies its SHA-256 and
installs it into the launcher's own data folder. Temurin is licensed under the GNU General Public License,
version 2, with the Classpath Exception. Source and license: https://adoptium.net/ and
https://github.com/adoptium/temurin21-binaries.

## Minecraft

Minecraft is a trademark of Mojang Studios / Microsoft. This launcher downloads the game files from Mojang's official
servers; it does not redistribute them. It is not an official Minecraft product and is not approved by or associated
with Mojang or Microsoft.

## Fabric

Fabric Loader (Apache-2.0) and Fabric Installer metadata are downloaded from https://maven.fabricmc.net/ and
https://meta.fabricmc.net/ by `@xmcl/installer`.

## Runtime and tooling

Electron (MIT) and Chromium (BSD-3-Clause and others), React (MIT), Tailwind CSS (MIT), Zod (MIT), electron-updater (MIT),
yauzl (MIT), node-tar (BlueOak-1.0.0), yaml (ISC). Electron's own third-party notices ship with the application as
`LICENSES.chromium.html` and `LICENSE` in the install folder.

Run `npx license-checker --production` (or `npm ls --all`) in `launcher/` to list the exact transitive set for a release;
the bundled application contains only the packages above, compiled into `dist/main/index.cjs`, `dist/preload/index.cjs`
and `dist/renderer/`.
