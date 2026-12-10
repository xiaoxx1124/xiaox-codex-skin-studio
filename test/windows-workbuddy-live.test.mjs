import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  applyWorkBuddyThemeWithTracking,
  recordWorkBuddyExperimentalCleanup,
} from "../tools/verify-windows-workbuddy-live.mjs";

test("failed WorkBuddy JSON records real changes after first success and second failure", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "xiaox-workbuddy-report-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const report = { realClientChanges: false, themes: [] };
  const attempts = [];
  const apply = async ({ activeId }) => {
    attempts.push(activeId);
    if (activeId === "second") throw new Error("injected second apply failure");
    return { activeId };
  };
  for (const activeId of ["first", "second"]) {
    try {
      const applied = await applyWorkBuddyThemeWithTracking(apply, report, { activeId });
      report.themes.push({ id: applied.activeId, ok: true });
    } catch (error) {
      report.error = error.message;
    }
  }
  const output = join(root, "failed-report.json");
  await writeFile(output, JSON.stringify(report, null, 2) + "\n");
  const persisted = JSON.parse(await readFile(output, "utf8"));
  assert.deepEqual(attempts, ["first", "second"]);
  assert.deepEqual(persisted.themes, [{ id: "first", ok: true }]);
  assert.match(persisted.error, /injected second apply failure/);
  assert.equal(persisted.realClientChanges, true);
  assert.equal(persisted.mutationAttempted, true);
  assert.equal(persisted.realClientChangesUnknown, true);
});

test("WorkBuddy failure before mutation evidence keeps realClientChanges false", async () => {
  const report = { realClientChanges: false, mutationAttempted: false, realClientChangesUnknown: false };
  await assert.rejects(
    applyWorkBuddyThemeWithTracking(async () => { throw new Error("renderer unavailable before mutation"); }, report, { activeId: "first" }),
    /renderer unavailable before mutation/,
  );
  assert.equal(report.realClientChanges, false);
  assert.equal(report.mutationAttempted, true);
  assert.equal(report.realClientChangesUnknown, true);
});

test("WorkBuddy experimental cleanup records only an actual DOM mutation", () => {
  const report = { realClientChanges: false };
  recordWorkBuddyExperimentalCleanup(report, { present: false, remaining: false });
  assert.equal(report.experimentalStyleRemoved, true);
  assert.equal(report.experimentalStylePresentBeforeCleanup, false);
  assert.equal(report.realClientChanges, false);
  recordWorkBuddyExperimentalCleanup(report, { present: true, remaining: false });
  assert.equal(report.experimentalStylePresentBeforeCleanup, true);
  assert.equal(report.realClientChanges, true);
});
