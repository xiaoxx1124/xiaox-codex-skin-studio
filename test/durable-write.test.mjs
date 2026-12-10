import assert from "node:assert/strict";
import { lstat, mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { createDurableWrite } from "../src/durable-write.mjs";

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "heige-durable-write-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, target: join(root, "nested", "state.json") };
}

function parentValidator(expectedPath) {
  return async (path) => {
    assert.equal(path, expectedPath);
    const parent = dirname(path);
    await mkdir(parent, { recursive: true });
    return parent;
  };
}

test("durable writer publishes canonical JSON, replaces it, and cleans temporary files", async (t) => {
  const { root, target } = await fixture(t);
  const durableWrite = createDurableWrite(parentValidator(target));

  await durableWrite(target, { z: 1, a: "first" });
  assert.equal(await readFile(target, "utf8"), `{"z":1,"a":"first"}\n`);
  if (process.platform !== "win32") assert.equal((await lstat(target)).mode & 0o777, 0o600);

  await durableWrite(target, { ok: true });
  assert.equal(await readFile(target, "utf8"), `{"ok":true}\n`);
  assert.deepEqual(await readdir(root), ["nested"]);
  assert.deepEqual(await readdir(dirname(target)), ["state.json"]);
});

test("exclusive publication preserves an existing destination and removes its temporary file", async (t) => {
  const { target } = await fixture(t);
  const durableWrite = createDurableWrite(parentValidator(target));

  await durableWrite(target, { revision: 1 }, { exclusive: true });
  await assert.rejects(
    durableWrite(target, { revision: 2 }, { exclusive: true }),
    (error) => error?.code === "EEXIST",
  );
  assert.equal(await readFile(target, "utf8"), `{"revision":1}\n`);
  assert.deepEqual(await readdir(dirname(target)), ["state.json"]);
});

test("serialization and parent-validation failures preserve the original error and clean up", async (t) => {
  const { root, target } = await fixture(t);
  const durableWrite = createDurableWrite(parentValidator(target));
  const circular = {};
  circular.self = circular;

  await assert.rejects(durableWrite(target, circular), TypeError);
  assert.deepEqual(await readdir(dirname(target)), []);

  const marker = new Error("invalid private parent");
  const rejectingWrite = createDurableWrite(async () => { throw marker; });
  await assert.rejects(rejectingWrite(target, { ok: true }), (error) => error === marker);
  assert.deepEqual(await readdir(dirname(target)), []);
});
