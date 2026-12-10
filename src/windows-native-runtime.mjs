import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const WINDOWS_NATIVE_RUNTIME_MANIFEST = Object.freeze({
  schemaVersion: 1,
  compiler: "Microsoft.NET Framework csc.exe",
  files: Object.freeze([
    Object.freeze({ name: "XiaoxCodexController.exe", subsystem: 2 }),
    Object.freeze({ name: "XiaoxCodexLauncher.exe", subsystem: 2 }),
  ]),
});

const payloadRoot = fileURLToPath(new URL("..", import.meta.url));

function requireDigest(value, label) {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) {
    throw new TypeError(`${label} must be a lowercase SHA-256 digest`);
  }
  return value;
}

export async function readWindowsNativeRuntimeManifest(payloadRoot = fileURLToPath(new URL("..", import.meta.url))) {
  const manifest = JSON.parse(await readFile(join(payloadRoot, "runtime", "windows-native.json"), "utf8"));
  if (
    manifest === null
    || typeof manifest !== "object"
    || Array.isArray(manifest)
    || Object.keys(manifest).sort().join("\0") !== ["compiler", "files", "schemaVersion"].sort().join("\0")
    || manifest.schemaVersion !== WINDOWS_NATIVE_RUNTIME_MANIFEST.schemaVersion
    || manifest.compiler !== WINDOWS_NATIVE_RUNTIME_MANIFEST.compiler
    || !Array.isArray(manifest.files)
    || manifest.files.length !== WINDOWS_NATIVE_RUNTIME_MANIFEST.files.length
  ) throw new TypeError("Windows native runtime manifest schema is invalid");
  const seen = new Set();
  return {
    schemaVersion: manifest.schemaVersion,
    compiler: manifest.compiler,
    files: WINDOWS_NATIVE_RUNTIME_MANIFEST.files.map((expected) => {
      const file = manifest.files.find((entry) => entry?.name === expected.name);
      if (
        file === undefined
        || seen.has(file.name)
        || Object.keys(file).sort().join("\0") !== ["name", "sha256", "size", "subsystem"].sort().join("\0")
        || file.subsystem !== expected.subsystem
        || !Number.isSafeInteger(file.size)
        || file.size <= 0
        || file.size > 8 * 1024 * 1024
      ) throw new TypeError(`Windows native runtime manifest entry is invalid: ${expected.name}`);
      seen.add(file.name);
      return {
        name: file.name,
        size: file.size,
        sha256: requireDigest(file.sha256, `Windows native runtime ${file.name} SHA-256`),
        subsystem: file.subsystem,
      };
    }),
  };
}

export async function readVerifiedWindowsNativeRuntime({ name, payloadRoot: root = payloadRoot } = {}) {
  const expected = WINDOWS_NATIVE_RUNTIME_MANIFEST.files.find((entry) => entry.name === name);
  if (expected === undefined) throw new TypeError("Windows native runtime name is invalid");
  const manifest = await readWindowsNativeRuntimeManifest(root);
  const file = manifest.files.find((entry) => entry.name === name);
  const path = join(root, "runtime", name);
  const bytes = await readFile(path);
  if (bytes.length !== file.size || createHash("sha256").update(bytes).digest("hex") !== file.sha256) {
    throw new Error(`Windows native runtime file failed integrity verification: ${name}`);
  }
  const subsystem = peSubsystem(bytes, name);
  if (subsystem !== expected.subsystem) {
    throw new Error(`Windows native runtime is not a Windows GUI executable: ${name}`);
  }
  return bytes;
}

export function peSubsystem(bytes, label = "Windows native runtime") {
  if (!Buffer.isBuffer(bytes) || bytes.length < 0x200 || bytes.readUInt32LE(0) !== 0x00905a4d) {
    throw new TypeError(`${label} is not a valid PE file`);
  }
  const pe = bytes.readUInt32LE(0x3c);
  if (
    pe < 0x40
    || pe + 24 > bytes.length
    || bytes.readUInt32LE(pe) !== 0x00004550
  ) throw new TypeError(`${label} has an invalid PE header`);
  const optionalSize = bytes.readUInt16LE(pe + 20);
  const optional = pe + 24;
  const magic = bytes.readUInt16LE(optional);
  const subsystemOffset = magic === 0x10b ? optional + 68 : magic === 0x20b ? optional + 68 : -1;
  if (subsystemOffset < 0 || subsystemOffset + 2 > optional + optionalSize || subsystemOffset + 2 > bytes.length) {
    throw new TypeError(`${label} has an unsupported PE optional header`);
  }
  return bytes.readUInt16LE(subsystemOffset);
}

export async function verifyWindowsNativeRuntimeFiles(payloadRoot = fileURLToPath(new URL("..", import.meta.url))) {
  const manifest = await readWindowsNativeRuntimeManifest(payloadRoot);
  const verified = {};
  for (const file of manifest.files) {
    const bytes = await readVerifiedWindowsNativeRuntime({ name: file.name, payloadRoot });
    verified[file.name] = {
      size: bytes.length,
      sha256: file.sha256,
      subsystem: file.subsystem,
    };
  }
  return { schemaVersion: manifest.schemaVersion, compiler: manifest.compiler, files: verified };
}
