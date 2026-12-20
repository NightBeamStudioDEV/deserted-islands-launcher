import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ArchiveError, extractTarGz, extractZip } from "../src/main/minecraft/archive";
import { makeTarGz, makeZip, rmrf, tmpDir } from "./helpers";

let dir = "";
let dest = "";
beforeEach(() => {
  dir = tmpDir();
  dest = path.join(dir, "out");
  fs.mkdirSync(dest);
});
afterEach(() => rmrf(dir));

const writeZip = (entries: Parameters<typeof makeZip>[0]) => {
  const f = path.join(dir, "a.zip");
  fs.writeFileSync(f, makeZip(entries));
  return f;
};
const writeTar = (entries: Parameters<typeof makeTarGz>[0]) => {
  const f = path.join(dir, "a.tar.gz");
  fs.writeFileSync(f, makeTarGz(entries));
  return f;
};
const outsideEscaped = () => fs.existsSync(path.join(dir, "evil.txt")) || fs.existsSync(path.join(dir, "..", "evil.txt"));

describe("extractZip", () => {
  it("extracts a normal runtime archive (deflate + stored, nested dirs)", async () => {
    const f = writeZip([
      { name: "jdk-21.0.5+11-jre/" },
      { name: "jdk-21.0.5+11-jre/bin/" },
      { name: "jdk-21.0.5+11-jre/bin/java.exe", data: Buffer.from("MZ-fake-java"), deflate: true },
      { name: "jdk-21.0.5+11-jre/release", data: Buffer.from('JAVA_VERSION="21.0.5"\n') },
    ]);
    await extractZip(f, dest);
    expect(fs.readFileSync(path.join(dest, "jdk-21.0.5+11-jre/bin/java.exe"), "utf8")).toBe("MZ-fake-java");
    expect(fs.readFileSync(path.join(dest, "jdk-21.0.5+11-jre/release"), "utf8")).toContain("21.0.5");
  });

  it("rejects zip-slip (../ in an entry name) and writes nothing outside", async () => {
    await expect(extractZip(writeZip([{ name: "../evil.txt", data: Buffer.from("x") }]), dest)).rejects.toThrow();
    await expect(extractZip(writeZip([{ name: "a/../../evil.txt", data: Buffer.from("x") }]), dest)).rejects.toThrow();
    expect(outsideEscaped()).toBe(false);
  });

  it("rejects absolute paths and drive letters", async () => {
    await expect(extractZip(writeZip([{ name: "/evil.txt", data: Buffer.from("x") }]), dest)).rejects.toThrow();
    await expect(extractZip(writeZip([{ name: "C:/evil.txt", data: Buffer.from("x") }]), dest)).rejects.toThrow();
  });

  it("rejects symlink entries (unix mode 0120000)", async () => {
    const f = writeZip([{ name: "link", data: Buffer.from("/etc/passwd"), mode: 0o120777 }]);
    await expect(extractZip(f, dest)).rejects.toThrow(/symlink/i);
    expect(fs.existsSync(path.join(dest, "link"))).toBe(false);
  });

  it("rejects device/fifo entries", async () => {
    await expect(extractZip(writeZip([{ name: "dev", data: Buffer.alloc(0), mode: 0o020666 }]), dest)).rejects.toThrow(/special/i);
    await expect(extractZip(writeZip([{ name: "fifo", data: Buffer.alloc(0), mode: 0o010644 }]), dest)).rejects.toThrow(/special/i);
  });

  it("rejects Windows reserved device names", async () => {
    await expect(extractZip(writeZip([{ name: "bin/CON.jar", data: Buffer.from("x") }]), dest)).rejects.toThrow();
    await expect(extractZip(writeZip([{ name: "aux", data: Buffer.from("x") }]), dest)).rejects.toThrow();
  });

  it("rejects case-insensitive duplicate entries", async () => {
    const f = writeZip([
      { name: "bin/java.exe", data: Buffer.from("a") },
      { name: "BIN/JAVA.EXE", data: Buffer.from("b") },
    ]);
    await expect(extractZip(f, dest)).rejects.toThrow(/duplicate/i);
  });

  it("rejects a zip bomb by compression ratio", async () => {
    const f = writeZip([{ name: "zeros.bin", data: Buffer.alloc(8 * 1024 * 1024), deflate: true }]);
    await expect(extractZip(f, dest)).rejects.toThrow(/ratio/i);
  });

  it("enforces the total uncompressed size limit", async () => {
    const data = Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 7919) % 251));
    const f = writeZip([{ name: "a.bin", data }, { name: "b.bin", data }]);
    await expect(extractZip(f, dest, { maxEntries: 100, maxTotalBytes: 6000, maxRatio: 100 })).rejects.toThrow(ArchiveError);
  });

  it("enforces the entry count limit", async () => {
    const entries = Array.from({ length: 12 }, (_, i) => ({ name: `f${i}.txt`, data: Buffer.from("x") }));
    await expect(extractZip(writeZip(entries), dest, { maxEntries: 10, maxTotalBytes: 1 << 20, maxRatio: 100 })).rejects.toThrow(/entries/);
  });

  it("does not follow a pre-existing file when an entry collides (wx)", async () => {
    fs.writeFileSync(path.join(dest, "a.txt"), "keep");
    await expect(extractZip(writeZip([{ name: "a.txt", data: Buffer.from("new") }]), dest)).rejects.toThrow();
    expect(fs.readFileSync(path.join(dest, "a.txt"), "utf8")).toBe("keep");
  });
});

describe("extractTarGz", () => {
  it("extracts regular files and directories", async () => {
    const f = writeTar([
      { name: "jdk-21/", type: "5" },
      { name: "jdk-21/bin/", type: "5" },
      { name: "jdk-21/bin/java", data: Buffer.from("#!java") },
    ]);
    await extractTarGz(f, dest);
    expect(fs.readFileSync(path.join(dest, "jdk-21/bin/java"), "utf8")).toBe("#!java");
  });

  it("rejects symlink entries", async () => {
    const f = writeTar([{ name: "jdk-21/link", type: "2", linkname: "/etc/passwd" }]);
    await expect(extractTarGz(f, dest)).rejects.toThrow(/symlink/i);
    expect(fs.existsSync(path.join(dest, "jdk-21/link"))).toBe(false);
  });

  it("rejects hard links", async () => {
    await expect(extractTarGz(writeTar([{ name: "h", type: "1", linkname: "x" }]), dest)).rejects.toThrow(/link/i);
  });

  it("rejects device nodes", async () => {
    await expect(extractTarGz(writeTar([{ name: "dev", type: "3" }]), dest)).rejects.toThrow(/special/i);
  });

  it("rejects path traversal and absolute entries", async () => {
    await expect(extractTarGz(writeTar([{ name: "../evil.txt", data: Buffer.from("x") }]), dest)).rejects.toThrow();
    await expect(extractTarGz(writeTar([{ name: "/evil.txt", data: Buffer.from("x") }]), dest)).rejects.toThrow();
    expect(outsideEscaped()).toBe(false);
  });

  it("rejects case-insensitive duplicates", async () => {
    const f = writeTar([{ name: "a/Java", data: Buffer.from("1") }, { name: "a/java", data: Buffer.from("2") }]);
    await expect(extractTarGz(f, dest)).rejects.toThrow(/duplicate/i);
  });

  it("rejects a gzip bomb by ratio", async () => {
    const f = writeTar([{ name: "zeros.bin", data: Buffer.alloc(40 * 1024 * 1024) }]);
    await expect(extractTarGz(f, dest)).rejects.toThrow(/ratio|size/i);
  });
});
