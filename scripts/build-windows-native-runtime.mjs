#!/usr/bin/env node
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { copyFile, link, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { readVerifiedWindowsNativeRuntime } from "../src/windows-native-runtime.mjs";

const execFileAsync = promisify(execFile);
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));

export function normalizePe(bytes, label) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 0x200 || bytes.readUInt32LE(0) !== 0x00905a4d) {
    throw new TypeError(`${label} is not a valid PE file`);
  }
  const pe = bytes.readUInt32LE(0x3c);
  if (pe < 0x40 || pe + 24 > bytes.length || bytes.readUInt32LE(pe) !== 0x00004550) {
    throw new TypeError(`${label} has an invalid PE header`);
  }
  const result = Buffer.from(bytes);
  result.writeUInt32LE(0, pe + 8);
  const sectionCount = result.readUInt16LE(pe + 6);
  const optionalSize = result.readUInt16LE(pe + 20);
  const optional = pe + 24;
  const magic = result.readUInt16LE(optional);
  const directoryOffset = magic === 0x10b ? optional + 96 : magic === 0x20b ? optional + 112 : -1;
  if (directoryOffset < 0 || directoryOffset + 15 * 8 > optional + optionalSize) {
    throw new TypeError(`${label} has an unsupported PE optional header`);
  }
  const rvaToOffset = (rva, size) => {
    for (let index = 0; index < sectionCount; index += 1) {
      const section = optional + optionalSize + index * 40;
      if (section + 40 > result.length) throw new TypeError(`${label} has a truncated PE section table`);
      const virtualAddress = result.readUInt32LE(section + 12);
      const rawSize = result.readUInt32LE(section + 16);
      const rawOffset = result.readUInt32LE(section + 20);
      const span = Math.max(result.readUInt32LE(section + 8), rawSize);
      if (rva >= virtualAddress && rva + size <= virtualAddress + span) {
        const offset = rawOffset + rva - virtualAddress;
        if (offset < 0 || offset + size > result.length) break;
        return offset;
      }
    }
    throw new TypeError(`${label} has an invalid PE RVA mapping`);
  };
  let mvidNormalized = false;
  for (let index = 0; index < sectionCount; index += 1) {
    const cliRva = result.readUInt32LE(directoryOffset + 14 * 8);
    const cliSize = result.readUInt32LE(directoryOffset + 14 * 8 + 4);
    if (cliRva === 0 || cliSize < 72) continue;
    const cliOffset = rvaToOffset(cliRva, 72);
    const metadataRva = result.readUInt32LE(cliOffset + 8);
    const metadataOffset = rvaToOffset(metadataRva, 20);
    if (result.readUInt32LE(metadataOffset) !== 0x424a5342) {
      throw new TypeError(`${label} has an invalid CLI metadata root`);
    }
    const streamsOffset = metadataOffset + 4 + result.readUInt32LE(metadataOffset + 12);
    if (streamsOffset + 8 > result.length) throw new TypeError(`${label} has a truncated metadata stream header`);
    let mvidOffset = -1;
    for (let position = streamsOffset + 4; position + 8 <= result.length;) {
      const offset = result.readUInt32LE(position);
      const size = result.readUInt32LE(position + 4);
      let nameEnd = position + 8;
      while (nameEnd < result.length && result[nameEnd] !== 0) nameEnd += 1;
      if (nameEnd >= result.length || nameEnd - position > 64) throw new TypeError(`${label} has an invalid metadata stream name`);
      const name = result.toString("ascii", position + 8, nameEnd);
      position = (nameEnd + 4) & ~3;
      if (name === "#GUID") {
        if (size < 16 || offset + size > result.length - metadataOffset) {
          throw new TypeError(`${label} has an invalid metadata GUID stream`);
        }
        mvidOffset = metadataOffset + offset;
        break;
      }
    }
    if (mvidOffset < 0) throw new TypeError(`${label} has no metadata MVID`);
    result.fill(0, mvidOffset, mvidOffset + 16);
    mvidNormalized = true;
    break;
  }
  if (!mvidNormalized) throw new TypeError(`${label} has no managed CLI header`);
  // csc gives its compiler-generated array storage type a fresh name on each
  // build. Keep the prefix and normalize only the GUID; ordinary source type
  // names cannot use this reserved name.
  let privateImplementationOffset = -1;
  while ((privateImplementationOffset = result.indexOf("<PrivateImplementationDetails>{", privateImplementationOffset + 1)) >= 0) {
    const guidOffset = privateImplementationOffset + "<PrivateImplementationDetails>{".length;
    const closingBrace = result.indexOf("}", guidOffset);
    if (closingBrace < 0 || closingBrace - guidOffset !== 36) continue;
    let valid = true;
    for (let index = 0; index < 36; index += 1) {
      const byte = result[guidOffset + index];
      if ((byte >= 0x30 && byte <= 0x39) || (byte >= 0x41 && byte <= 0x46)) continue;
      if ((index === 8 || index === 13 || index === 18 || index === 23) && byte === 0x2d) continue;
      valid = false;
      break;
    }
    if (!valid) continue;
    result.fill(0, guidOffset, guidOffset + 36);
  }
  return result;
}

export function nativeRuntimeDigest(bytes, label) {
  return createHash("sha256").update(normalizePe(bytes, label)).digest("hex");
}

export async function publishWindowsNativeRuntime({ stagingRoot, output, assets, compiled, io = {} }) {
  const fs = { readFile, readdir, rename, rm, writeFile, copyFile, link, ...io };
  const payloadRoot = join(stagingRoot, "payload");
  const stagedOutput = join(payloadRoot, "runtime");
  const stagedAssets = join(payloadRoot, "assets", "windows-runtime");
  await mkdir(stagedOutput, { recursive: true });
  await mkdir(stagedAssets, { recursive: true });
  const files = [];
  const targets = [];
  const previous = await fs.readFile(join(output, "windows-native.json"), "utf8")
    .then((text) => JSON.parse(text))
    .catch((error) => {
      if (error?.code === "ENOENT" || error instanceof SyntaxError) return null;
      throw error;
    });
  for (const [name, bytes] of compiled) {
    const prior = previous?.files?.find((entry) => entry.name === name);
    const existing = await fs.readFile(join(output, name)).catch((error) => {
      if (error?.code === "ENOENT") return null;
      throw error;
    });
    const verifiedExisting = existing !== null && prior?.size === existing.length
      && prior?.sha256 === createHash("sha256").update(existing).digest("hex")
      ? existing
      : null;
    const outputBytes = verifiedExisting !== null && nativeRuntimeDigest(verifiedExisting, name) === nativeRuntimeDigest(bytes, name)
      ? existing
      : bytes;
    const stagedAsset = join(stagedAssets, name);
    const stagedRuntime = join(stagedOutput, name);
    await fs.writeFile(stagedAsset, outputBytes);
    await fs.writeFile(stagedRuntime, outputBytes);
    targets.push(
      { staged: stagedAsset, destination: join(assets, name) },
      { staged: stagedRuntime, destination: join(output, name) },
    );
    if (name === "XiaoxWorkBuddyLauncher.exe") continue;
    files.push({
      name,
      size: outputBytes.length,
      sha256: createHash("sha256").update(outputBytes).digest("hex"),
      subsystem: 2,
    });
  }
  const manifest = { schemaVersion: 1, compiler: "Microsoft.NET Framework csc.exe", files };
  const stagedManifest = join(stagedOutput, "windows-native.json");
  await fs.writeFile(stagedManifest, `${JSON.stringify(manifest, null, 2)}\n`);
  targets.push({ staged: stagedManifest, destination: join(output, "windows-native.json") });

  // Validate the complete candidate, including both copies of every executable,
  // before touching any published byte.
  for (const file of files) await readVerifiedWindowsNativeRuntime({ name: file.name, payloadRoot });
  for (const name of compiled.keys()) {
    assertBytesEqual(await fs.readFile(join(stagedAssets, name)), await fs.readFile(join(stagedOutput, name)), name);
  }
  const actualAssets = (await fs.readdir(assets)).sort();
  const expectedAssets = [...compiled.keys()].sort();
  const publishedAssets = actualAssets.filter((name) => !name.startsWith(".staging-"));
  if (publishedAssets.length !== expectedAssets.length || !publishedAssets.every((name, index) => name === expectedAssets[index])) {
    throw new Error("assets/windows-runtime contains unexpected files");
  }

  for (const target of targets) {
    target.stagedSha256 = createHash("sha256").update(await fs.readFile(target.staged)).digest("hex");
  }
  const backups = [];
  const backupRoot = join(stagingRoot, "backup");
  await mkdir(backupRoot);
  // Backup failures happen before publication and therefore require no rollback.
  for (const target of targets) {
    const backup = { ...target, path: join(backupRoot, String(backups.length)), existed: true, originalSha256: null };
    try {
      await fs.copyFile(target.destination, backup.path);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      backup.existed = false;
    }
    if (backup.existed) {
      backup.originalSha256 = createHash("sha256").update(await fs.readFile(backup.path)).digest("hex");
    }
    backups.push(backup);
  }

  const readOptional = async (path) => fs.readFile(path).catch((readError) => {
    if (readError?.code === "ENOENT") return null;
    throw readError;
  });
  const restoreByLink = async (source, destination) => {
    try {
      // Hard-link creation is the atomic no-clobber restore primitive. EEXIST
      // leaves a concurrently created foreign destination completely untouched.
      await fs.link(source, destination);
    } catch (linkError) {
      if (linkError?.code === "EEXIST") {
        throw new Error(`Rollback preserved foreign destination: ${destination}`, { cause: linkError });
      }
      throw linkError;
    }
  };
  const foreignConflict = (target) => new Error(`Rollback preserved foreign destination: ${target.destination}`);

  const attempted = [];
  try {
    for (const [index, target] of targets.entries()) {
      // A rename may fail before or after replacing its destination. Record the
      // attempt, but never roll back targets whose rename has not been attempted.
      attempted.push({ ...target, ...backups[index] });
      await fs.rename(target.staged, target.destination);
    }
    for (const file of files) {
      await readVerifiedWindowsNativeRuntime({ name: file.name, payloadRoot: resolve(output, "..") });
    }
    return manifest;
  } catch (error) {
    const rollbackErrors = [];
    for (const target of attempted.reverse()) {
      try {
        const current = await readOptional(target.destination);
        const currentSha256 = current === null ? null : createHash("sha256").update(current).digest("hex");
        if (currentSha256 === target.originalSha256) continue;
        if (current === null) {
          // A failed rename may have removed the old destination without moving
          // the staged file into place. Restore without clobbering a new writer.
          if (target.existed) {
            await restoreByLink(target.path, target.destination);
            await fs.rm(target.path, { force: true });
          }
          continue;
        }

        // Atomically take ownership of the exact directory entry inspected next.
        // A concurrent replacement after this rename gets a different destination
        // entry and is never removed with our quarantined bytes.
        const quarantine = join(dirname(target.destination), `.rollback-${process.pid}-${randomUUID()}`);
        try {
          await fs.rename(target.destination, quarantine);
        } catch (renameError) {
          if (renameError?.code !== "ENOENT") throw renameError;
          if (target.existed) {
            await restoreByLink(target.path, target.destination);
            await fs.rm(target.path, { force: true });
          }
          continue;
        }
        const quarantinedSha256 = createHash("sha256").update(await fs.readFile(quarantine)).digest("hex");
        if (quarantinedSha256 === target.originalSha256) {
          await restoreByLink(quarantine, target.destination);
          await fs.rm(quarantine, { force: true });
          continue;
        }
        if (quarantinedSha256 !== target.stagedSha256) {
          // Return foreign bytes when possible; on a new conflict both the new
          // destination and this quarantine remain intact for diagnosis.
          await restoreByLink(quarantine, target.destination);
          await fs.rm(quarantine, { force: true });
          throw foreignConflict(target);
        }
        if (target.existed) {
          await restoreByLink(target.path, target.destination);
          await fs.rm(quarantine, { force: true });
          await fs.rm(target.path, { force: true });
        } else {
          await fs.rm(quarantine, { force: true });
          if (await readOptional(target.destination) !== null) throw foreignConflict(target);
        }
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }
    }
    if (rollbackErrors.length > 0) {
      throw new AggregateError([error, ...rollbackErrors], "Windows native runtime publication and rollback failed", { cause: error });
    }
    throw error;
  }
}

function assertBytesEqual(actual, expected, label) {
  if (!actual.equals(expected)) throw new Error(`staged asset/runtime bytes differ for ${label}`);
}

export async function buildWindowsNativeRuntime() {
  if (process.platform !== "win32" || process.arch !== "x64") {
    throw new Error("Windows native runtime rebuild requires Windows x64");
  }
  const compiler = join(process.env.SystemRoot || "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
  await readFile(compiler);
  const icon = join(root, "assets", "xiaox", "studio.ico");
  const output = join(root, "runtime");
  const assets = join(root, "assets", "windows-runtime");
  await mkdir(assets, { recursive: true });
  // csc embeds the output basename in generated static field data. Keep the
  // basename identical to the EXE builder and stage privately before publish.
  const stagingRoot = join(assets, ".staging-" + process.pid + "-" + Date.now());
  await mkdir(stagingRoot, { recursive: false });
  try {
    const sources = [
      ["XiaoxCodexController.exe", join(root, "native", "windows-manager", "XiaoxCodexController.cs"), []],
      ["XiaoxCodexLauncher.exe", join(root, "native", "windows-manager", "CodexSkinLauncher.cs"), ["/r:System.Windows.Forms.dll"]],
      ["XiaoxWorkBuddyLauncher.exe", join(root, "native", "windows-manager", "WorkBuddySkinLauncher.cs"), ["/r:System.Windows.Forms.dll"]],
    ];
    const compiled = new Map();
    for (const [name, source, references] of sources) {
      const candidate = join(stagingRoot, basename(name));
      try {
        await execFileAsync(compiler, [
          "/nologo", "/langversion:5", "/codepage:65001", "/target:winexe", "/platform:x64",
          "/optimize+", "/utf8output", `/out:${candidate}`, `/win32icon:${icon}`, ...references, source,
        ], { cwd: root, maxBuffer: 1024 * 1024, timeout: 60_000 });
        compiled.set(name, await readFile(candidate));
      } finally {
        await rm(candidate, { force: true });
      }
    }
    return await publishWindowsNativeRuntime({ stagingRoot, output, assets, compiled });
  } finally {
    await rm(stagingRoot, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const manifest = await buildWindowsNativeRuntime();
    console.log(JSON.stringify({ ok: true, ...manifest }, null, 2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
