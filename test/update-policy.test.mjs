import test from "node:test";
import assert from "node:assert/strict";
import { normalizeUpdatePolicy, initialUpdatePolicy, isManagedVersion, compareManagedVersions } from "../src/update-policy.mjs";

test("v1 policies migrate without enabling automatic work or takeover", () => {
  const migrated = normalizeUpdatePolicy({ schemaVersion: 1, paused: false, intervalMinutes: 30 });
  assert.equal(migrated.schemaVersion, 2);
  assert.equal(migrated.paused, false);
  assert.equal(migrated.intervalMinutes, 30);
  for (const target of Object.values(migrated.targets)) assert.deepEqual(target, { ignoredVersions: [], pinnedVersion: null, takeoverRequested: false });
});

test("version policies round trip and reject unknown fields, products and malformed versions", () => {
  const policy = initialUpdatePolicy();
  policy.targets.workbuddy.ignoredVersions = ["5.11.3", "5.12.0-beta.2"];
  policy.targets["codex-desktop"].pinnedVersion = "26.1111.2228.0";
  assert.deepEqual(normalizeUpdatePolicy(policy), policy);
  const bad = structuredClone(policy); bad.targets.workbuddy.command = "exec";
  assert.throws(() => normalizeUpdatePolicy(bad));
  const duplicate = structuredClone(policy); duplicate.targets.workbuddy.ignoredVersions.push("5.11.3");
  assert.throws(() => normalizeUpdatePolicy(duplicate));
  assert.throws(() => normalizeUpdatePolicy({ ...policy, schemaVersion: 99 }));
  assert.throws(() => normalizeUpdatePolicy({ ...policy, targets: {} }));
  for (const version of ["1.2", "v1.2.3", "1.2.3 & calc", "01.2.3", "9".repeat(80) + ".1.1"]) assert.equal(isManagedVersion(version), false);
});

test("downgrades compare package versions and prereleases numerically", () => {
  assert.equal(compareManagedVersions("26.1111.2228.0", "26.1112.1.0"), -1);
  assert.equal(compareManagedVersions("5.11.3", "5.9.9"), 1);
  assert.equal(compareManagedVersions("1.2.3-beta.9", "1.2.3-beta.10"), -1);
  assert.equal(compareManagedVersions("1.2.3-43", "1.2.3"), -1);
  assert.equal(compareManagedVersions("1.2.3+build.1", "1.2.3+build.2"), 0);
});
