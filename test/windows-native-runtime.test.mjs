import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import {
  peSubsystem,
  readVerifiedWindowsNativeRuntime,
  verifyWindowsNativeRuntimeFiles,
} from "../src/windows-native-runtime.mjs";
import { nativeRuntimeDigest, publishWindowsNativeRuntime } from "../scripts/build-windows-native-runtime.mjs";

const payloadRoot = fileURLToPath(new URL("..", import.meta.url));
const execFileAsync = promisify(execFile);

test("bundled Windows native launchers are GUI subsystem executables with pinned hashes", async () => {
  const verified = await verifyWindowsNativeRuntimeFiles(payloadRoot);
  assert.equal(verified.schemaVersion, 1);
  assert.deepEqual(Object.keys(verified.files), ["XiaoxCodexController.exe", "XiaoxCodexLauncher.exe"]);
  for (const [name, file] of Object.entries(verified.files)) {
    assert.equal(file.subsystem, 2, `${name} must use the Windows GUI subsystem`);
    assert.equal(file.sha256, createHash("sha256").update(await readFile(join(payloadRoot, "runtime", name))).digest("hex"));
    assert.equal(peSubsystem(await readFile(join(payloadRoot, "runtime", name)), name), 2);
    assert.deepEqual(
      await readFile(join(payloadRoot, "assets", "windows-runtime", name)),
      await readFile(join(payloadRoot, "runtime", name)),
    );
  }
});

test("production payload self-test verifies both native GUI launchers", async () => {
  const { stdout } = await execFileAsync(process.execPath, [
    join(payloadRoot, "scripts", "windows", "studio-self-test.mjs"),
  ], { cwd: payloadRoot, encoding: "utf8", timeout: 30_000 });
  const result = JSON.parse(stdout);
  assert.equal(result.ok, true);
  assert.equal(result.nativeRuntime.schemaVersion, 1);
  assert.deepEqual(Object.keys(result.nativeRuntime.files), ["XiaoxCodexController.exe", "XiaoxCodexLauncher.exe"]);
  for (const file of Object.values(result.nativeRuntime.files)) assert.equal(file.subsystem, 2);
});

test("native build comparison ignores only the PE timestamp, metadata MVID, and generated private type GUID", async () => {
  const original = await readFile(join(payloadRoot, "runtime", "XiaoxCodexController.exe"));
  const changed = Buffer.from(original);
  const pe = changed.readUInt32LE(0x3c);
  changed.writeUInt32LE(0, pe + 8);
  const optionalSize = changed.readUInt16LE(pe + 20);
  const optional = pe + 24;
  const magic = changed.readUInt16LE(optional);
  const directories = optional + (magic === 0x10b ? 96 : 112);
  const cliRva = changed.readUInt32LE(directories + 14 * 8);
  const sections = changed.readUInt16LE(pe + 6);
  let mvidOffset = -1;
  let textOffset = -1;
  const rvaToOffset = (rva) => {
    for (let index = 0; index < sections; index += 1) {
      const section = optional + optionalSize + index * 40;
      const virtualAddress = changed.readUInt32LE(section + 12);
      const rawSize = changed.readUInt32LE(section + 16);
      const rawOffset = changed.readUInt32LE(section + 20);
      if (rva >= virtualAddress && rva < virtualAddress + Math.max(changed.readUInt32LE(section + 8), rawSize)) {
        return rawOffset + rva - virtualAddress;
      }
    }
    throw new Error("Test PE RVA mapping failed");
  };
  for (let index = 0; index < sections; index += 1) {
    const section = optional + optionalSize + index * 40;
    const virtualAddress = changed.readUInt32LE(section + 12);
    const rawSize = changed.readUInt32LE(section + 16);
    const rawOffset = changed.readUInt32LE(section + 20);
    if (changed.toString("ascii", section, section + 5) === ".text") textOffset = rawOffset;
    if (cliRva >= virtualAddress && cliRva < virtualAddress + Math.max(changed.readUInt32LE(section + 8), rawSize)) break;
  }
  const cliOffset = rvaToOffset(cliRva);
  const metadataOffset = rvaToOffset(changed.readUInt32LE(cliOffset + 8));
  assert.equal(changed.toString("ascii", metadataOffset, metadataOffset + 4), "BSJB");
  let streamsOffset = metadataOffset + 4 + changed.readUInt32LE(metadataOffset + 12);
  assert.equal(changed.toString("ascii", streamsOffset, streamsOffset + 4), "v4.0");
  streamsOffset += 4;
  for (;;) {
    const streamOffset = changed.readUInt32LE(streamsOffset);
    const streamSize = changed.readUInt32LE(streamsOffset + 4);
    let nameEnd = streamsOffset + 8;
    while (changed[nameEnd] !== 0) nameEnd += 1;
    const streamName = changed.toString("ascii", streamsOffset + 8, nameEnd);
    streamsOffset = (nameEnd + 4) & ~3;
    if (streamName === "#GUID") {
      assert.ok(streamSize >= 16);
      mvidOffset = metadataOffset + streamOffset;
      break;
    }
  }
  assert.ok(mvidOffset >= 0 && textOffset >= 0);
  changed.fill(0xa5, mvidOffset, mvidOffset + 16);
  assert.equal(nativeRuntimeDigest(changed, "changed"), nativeRuntimeDigest(original, "original"));
  const restored = Buffer.from(changed);
  restored.writeUInt32LE(original.readUInt32LE(cliOffset + 8), cliOffset + 8);
  assert.equal(nativeRuntimeDigest(restored, "changed metadata rva"), nativeRuntimeDigest(original, "original"));
  const privateTypePrefix = "<PrivateImplementationDetails>{";
  const privateTypeOffset = original.indexOf(privateTypePrefix);
  assert.ok(privateTypeOffset >= 0);
  const privateTypeGuid = privateTypeOffset + privateTypePrefix.length;
  assert.equal(original[privateTypeGuid + 36], 0x7d);
  const renamedPrivateType = Buffer.from(restored);
  for (let index = 0; index < 36; index += 1) {
    renamedPrivateType[privateTypeGuid + index] = index === 8 || index === 13 || index === 18 || index === 23
      ? 0x2d
      : 0x41 + (index % 6);
  }
  assert.equal(nativeRuntimeDigest(renamedPrivateType, "changed generated type"), nativeRuntimeDigest(original, "original"));
  changed[textOffset] ^= 0xff;
  assert.notEqual(nativeRuntimeDigest(changed, "changed code"), nativeRuntimeDigest(original, "original"));
});

async function nativePublicationFixture(t) {
  const root = await mkdtemp(join(tmpdir(), "xiaox-native-publish-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const output = join(root, "runtime");
  const assets = join(root, "assets", "windows-runtime");
  const stagingRoot = join(assets, ".staging-fixture");
  await mkdir(output, { recursive: true });
  await mkdir(assets, { recursive: true });
  const names = ["XiaoxCodexController.exe", "XiaoxCodexLauncher.exe", "XiaoxWorkBuddyLauncher.exe"];
  const compiled = new Map();
  const published = new Map();
  for (const name of names) {
    const bytes = await readFile(join(payloadRoot, "runtime", name));
    compiled.set(name, bytes);
    for (const directory of [output, assets]) {
      const path = join(directory, name);
      await writeFile(path, bytes);
      published.set(path, bytes);
    }
  }
  const manifest = await readFile(join(payloadRoot, "runtime", "windows-native.json"));
  await writeFile(join(output, "windows-native.json"), manifest);
  published.set(join(output, "windows-native.json"), manifest);
  return { output, assets, stagingRoot, compiled, published };
}

async function assertPublishedBytes(published) {
  for (const [path, expected] of published) assert.deepEqual(await readFile(path), expected, path);
}

test("native runtime second-rename failure rolls back only attempted targets and preserves a foreign third target", async (t) => {
  const fixture = await nativePublicationFixture(t);
  fixture.compiled.set("XiaoxCodexController.exe", fixture.compiled.get("XiaoxCodexLauncher.exe"));
  const thirdDestination = join(fixture.assets, "XiaoxCodexLauncher.exe");
  const foreign = Buffer.from("foreign third destination");
  let renameCount = 0;
  await assert.rejects(publishWindowsNativeRuntime({
    ...fixture,
    io: {
      async rename(from, to) {
        renameCount += 1;
        if (renameCount === 2) {
          await writeFile(thirdDestination, foreign);
          throw new Error("injected second rename failure");
        }
        const { rename } = await import("node:fs/promises");
        await rename(from, to);
      },
    },
  }), /injected second rename failure/);
  assert.ok(renameCount >= 2);
  fixture.published.set(thirdDestination, foreign);
  await assertPublishedBytes(fixture.published);
});

test("native runtime rollback preserves and reports a foreign overwrite of an attempted target", async (t) => {
  const fixture = await nativePublicationFixture(t);
  fixture.compiled.set("XiaoxCodexController.exe", fixture.compiled.get("XiaoxCodexLauncher.exe"));
  const firstDestination = join(fixture.assets, "XiaoxCodexController.exe");
  const foreign = Buffer.from("foreign overwrite after first publish");
  let renameCount = 0;
  await assert.rejects(publishWindowsNativeRuntime({
    ...fixture,
    io: {
      async rename(from, to) {
        renameCount += 1;
        if (renameCount === 2) {
          await writeFile(firstDestination, foreign);
          throw new Error("injected second rename failure");
        }
        const { rename } = await import("node:fs/promises");
        await rename(from, to);
      },
    },
  }), (error) => {
    assert.equal(error.cause?.message, "injected second rename failure");
    assert.ok(error.errors.some((item) => item.message === `Rollback preserved foreign destination: ${firstDestination}`), JSON.stringify(error.errors?.map((item) => ({ code: item.code, message: item.message, cause: item.cause?.code }))));
    return true;
  });
  fixture.published.set(firstDestination, foreign);
  await assertPublishedBytes(fixture.published);
});

test("native runtime rollback restores an original removed by a failed publish rename", async (t) => {
  const fixture = await nativePublicationFixture(t);
  fixture.compiled.set("XiaoxCodexController.exe", fixture.compiled.get("XiaoxCodexLauncher.exe"));
  let renameCount = 0;
  await assert.rejects(publishWindowsNativeRuntime({
    ...fixture,
    io: {
      async rename(from, to) {
        renameCount += 1;
        if (renameCount === 2) {
          await rm(to);
          throw new Error("injected rename failure after destination removal");
        }
        const { rename } = await import("node:fs/promises");
        await rename(from, to);
      },
    },
  }), /injected rename failure after destination removal/);
  await assertPublishedBytes(fixture.published);
});

test("native runtime no-clobber rollback restore preserves a rollback-entry foreign write", async (t) => {
  const fixture = await nativePublicationFixture(t);
  fixture.compiled.set("XiaoxCodexController.exe", fixture.compiled.get("XiaoxCodexLauncher.exe"));
  const firstDestination = join(fixture.assets, "XiaoxCodexController.exe");
  const foreign = Buffer.from("foreign write at rollback restore entry");
  let renameCount = 0;
  let injected = false;
  await assert.rejects(publishWindowsNativeRuntime({
    ...fixture,
    io: {
      async rename(from, to) {
        renameCount += 1;
        if (renameCount === 2) throw new Error("injected second rename failure");
        const { rename } = await import("node:fs/promises");
        await rename(from, to);
      },
      async link(from, to) {
        if (to === firstDestination && !injected) {
          injected = true;
          await writeFile(to, foreign);
        }
        const { link } = await import("node:fs/promises");
        await link(from, to);
      },
    },
  }), (error) => {
    assert.equal(error.cause?.message, "injected second rename failure");
    assert.ok(error.errors.some((item) => item.message === `Rollback preserved foreign destination: ${firstDestination}`));
    return true;
  });
  assert.equal(injected, true);
  fixture.published.set(firstDestination, foreign);
  await assertPublishedBytes(fixture.published);
});

test("native runtime quarantined deletion preserves a rollback-entry foreign write", async (t) => {
  const fixture = await nativePublicationFixture(t);
  fixture.compiled.set("XiaoxCodexController.exe", fixture.compiled.get("XiaoxCodexLauncher.exe"));
  const absentDestination = join(fixture.output, "XiaoxCodexController.exe");
  const foreign = Buffer.from("foreign write at rollback delete entry");
  await rm(absentDestination);
  fixture.published.delete(absentDestination);
  let renameCount = 0;
  let injected = false;
  await assert.rejects(publishWindowsNativeRuntime({
    ...fixture,
    io: {
      async rename(from, to) {
        renameCount += 1;
        if (renameCount === 3) throw new Error("injected third rename failure");
        const { rename } = await import("node:fs/promises");
        await rename(from, to);
      },
      async rm(path, options) {
        if (path.includes(".rollback-") && !injected) {
          injected = true;
          await writeFile(absentDestination, foreign);
        }
        const { rm } = await import("node:fs/promises");
        await rm(path, options);
      },
    },
  }), (error) => {
    assert.equal(error.cause?.message, "injected third rename failure");
    assert.ok(error.errors.some((item) => item.message === `Rollback preserved foreign destination: ${absentDestination}`));
    return true;
  });
  assert.equal(injected, true);
  fixture.published.set(absentDestination, foreign);
  await assertPublishedBytes(fixture.published);
});

test("native runtime backup failure never starts publication or rollback", async (t) => {
  const fixture = await nativePublicationFixture(t);
  let copyCount = 0;
  let renameCount = 0;
  await assert.rejects(publishWindowsNativeRuntime({
    ...fixture,
    io: {
      async copyFile(from, to) {
        copyCount += 1;
        if (copyCount === 3) throw new Error("injected backup failure");
        const { copyFile } = await import("node:fs/promises");
        await copyFile(from, to);
      },
      async rename() {
        renameCount += 1;
        throw new Error("rename must not run after backup failure");
      },
    },
  }), /injected backup failure/);
  assert.equal(renameCount, 0);
  await assertPublishedBytes(fixture.published);
});

test("native runtime staging manifest failure leaves every published file untouched", async (t) => {
  const fixture = await nativePublicationFixture(t);
  fixture.compiled.set("XiaoxCodexController.exe", fixture.compiled.get("XiaoxCodexLauncher.exe"));
  let renameCount = 0;
  await assert.rejects(publishWindowsNativeRuntime({
    ...fixture,
    io: {
      async writeFile(path, contents) {
        if (path === join(fixture.stagingRoot, "payload", "runtime", "windows-native.json")) {
          throw new Error("injected manifest write failure");
        }
        const { writeFile: write } = await import("node:fs/promises");
        await write(path, contents);
      },
      async rename() {
        renameCount += 1;
        throw new Error("production rename must not start before the staged manifest is complete");
      },
    },
  }), /injected manifest write failure/);
  assert.equal(renameCount, 0);
  await assertPublishedBytes(fixture.published);
});

test("native runtime verification rejects a changed byte and a console-subsystem launcher", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "xiaox-native-runtime-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "runtime"));
  const manifest = JSON.parse(await readFile(join(payloadRoot, "runtime", "windows-native.json"), "utf8"));
  const launcher = await readFile(join(payloadRoot, "runtime", "XiaoxCodexLauncher.exe"));
  const changed = Buffer.from(launcher);
  changed[changed.length - 1] ^= 0xff;
  await writeFile(join(root, "runtime", "windows-native.json"), JSON.stringify(manifest));
  await writeFile(join(root, "runtime", "XiaoxCodexLauncher.exe"), changed);

  await assert.rejects(
    readVerifiedWindowsNativeRuntime({ name: "XiaoxCodexLauncher.exe", payloadRoot: root }),
    /integrity verification/,
  );
  await writeFile(join(root, "runtime", "XiaoxCodexLauncher.exe"), launcher);
  const pe = launcher.readUInt32LE(0x3c);
  const subsystemOffset = pe + 24 + 68;
  launcher.writeUInt16LE(3, subsystemOffset);
  await writeFile(join(root, "runtime", "XiaoxCodexLauncher.exe"), launcher);
  manifest.files.find(({ name }) => name === "XiaoxCodexLauncher.exe").sha256 =
    createHash("sha256").update(launcher).digest("hex");
  await writeFile(join(root, "runtime", "windows-native.json"), JSON.stringify(manifest));

  await assert.rejects(
    readVerifiedWindowsNativeRuntime({ name: "XiaoxCodexLauncher.exe", payloadRoot: root }),
    /not a Windows GUI executable/,
  );
});

test("native runtime manifest rejects duplicate, missing, and unknown fields", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "xiaox-native-manifest-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "runtime"));
  const manifest = JSON.parse(await readFile(join(payloadRoot, "runtime", "windows-native.json"), "utf8"));
  for (const mutate of [
    (value) => { value.files[1] = value.files[0]; },
    (value) => { value.files.pop(); },
    (value) => { value.files[0].unexpected = true; },
    (value) => { value.files[0].subsystem = 3; },
    (value) => { value.files[0].sha256 = "A".repeat(64); },
  ]) {
    const candidate = structuredClone(manifest);
    mutate(candidate);
    await writeFile(join(root, "runtime", "windows-native.json"), JSON.stringify(candidate));
    await assert.rejects(verifyWindowsNativeRuntimeFiles(root), /manifest|SHA-256/i);
  }
});
