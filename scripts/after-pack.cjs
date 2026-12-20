// electron-builder afterPack hook: embeds custom Windows icon + metadata via rcedit, then flips Electron fuses.
const fs = require("node:fs");
const path = require("node:path");

exports.default = async function afterPack(context) {
  const { flipFuses, FuseVersion, FuseV1Options } = require("@electron/fuses");
  const { electronPlatformName, appOutDir, packager } = context;
  const productFilename = packager.appInfo.productFilename;
  let exe;
  if (electronPlatformName === "darwin") exe = path.join(appOutDir, `${productFilename}.app`);
  else if (electronPlatformName === "win32") exe = path.join(appOutDir, `${productFilename}.exe`);
  else exe = path.join(appOutDir, packager.executableName);

  // Embed custom NightBeam Deserted Islands icon & version info directly into the Windows PE executable
  // BEFORE flipping fuses, so Desktop/Start Menu/Taskbar shortcuts never fall back to the default Electron icon.
  if (electronPlatformName === "win32") {
    const iconIco = path.resolve(__dirname, "..", "build", "icon.ico");
    const ver = packager.appInfo.version;
    if (fs.existsSync(iconIco) && fs.existsSync(exe)) {
      const { rcedit } = require("rcedit");
      await rcedit(exe, {
        icon: iconIco,
        "file-version": ver,
        "product-version": ver,
        "version-string": {
          CompanyName: "NightBeam Studio",
          FileDescription: "NightBeam Deserted Islands Launcher",
          ProductName: "NightBeam Deserted Islands",
          InternalName: "nightbeam-di2-launcher",
          OriginalFilename: `${productFilename}.exe`,
        },
      });
      console.log(`  \u2022 icon & metadata embedded via rcedit: ${exe}`);
    }
  }

  await flipFuses(exe, {
    version: FuseVersion.V1,
    resetAdHocDarwinSignature: electronPlatformName === "darwin",
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
    [FuseV1Options.EnableCookieEncryption]: true,
    [FuseV1Options.GrantFileProtocolExtraPrivileges]: false,
  });
  console.log(`  \u2022 fuses flipped: ${exe}`);
};
