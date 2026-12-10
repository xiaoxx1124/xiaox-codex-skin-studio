export const UPDATE_TARGETS = Object.freeze(["codex-desktop", "codex-cli", "workbuddy"]);

const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const exact = (value, keys) => plain(value) && Object.keys(value).sort().join("\0") === [...keys].sort().join("\0");
export const isManagedVersion = (value) => typeof value === "string" && value.length <= 80
  && /^(0|[1-9]\d*)(?:\.(0|[1-9]\d*)){2,3}(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?(?:\+[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?$/.test(value)
  && value.split(/[.+-]/).filter((part) => /^\d+$/.test(part)).every((part) => Number.isSafeInteger(Number(part)));

export const initialTargetPolicy = () => ({ ignoredVersions: [], pinnedVersion: null, takeoverRequested: false });
export const initialUpdatePolicy = () => ({
  schemaVersion: 2,
  paused: true,
  intervalMinutes: 60,
  targets: Object.fromEntries(UPDATE_TARGETS.map((id) => [id, initialTargetPolicy()])),
});

// A v1 policy is migrated without enabling protection or changing the user's pause choice.
export function normalizeUpdatePolicy(input) {
  const baseKeys = ["schemaVersion", "paused", "intervalMinutes"];
  if (!plain(input) || typeof input.paused !== "boolean" || !Number.isInteger(input.intervalMinutes)
    || input.intervalMinutes < 15 || input.intervalMinutes > 1440) throw new Error("更新策略损坏，已暂停自动检查；请重新保存策略");
  if (input.schemaVersion === 1 && exact(input, baseKeys)) {
    return { ...initialUpdatePolicy(), paused: input.paused, intervalMinutes: input.intervalMinutes };
  }
  if (input.schemaVersion !== 2 || !exact(input, [...baseKeys, "targets"]) || !exact(input.targets, UPDATE_TARGETS)) {
    throw new Error("更新策略版本或字段无效，已暂停自动检查");
  }
  for (const id of UPDATE_TARGETS) {
    const target = input.targets[id];
    if (!exact(target, ["ignoredVersions", "pinnedVersion", "takeoverRequested"])
      || !Array.isArray(target.ignoredVersions) || target.ignoredVersions.length > 200
      || target.ignoredVersions.some((version) => !isManagedVersion(version))
      || new Set(target.ignoredVersions).size !== target.ignoredVersions.length
      || (target.pinnedVersion !== null && !isManagedVersion(target.pinnedVersion))
      || typeof target.takeoverRequested !== "boolean") throw new Error("产品版本策略无效，已暂停自动检查");
  }
  return structuredClone(input);
}

// The backend also checks downgrade intent; it never trusts a UI-only comparison.
export function compareManagedVersions(left, right) {
  if (!isManagedVersion(left) || !isManagedVersion(right)) throw new Error("版本格式无效");
  const parse = (value) => {
    const [withoutBuild] = value.split("+");
    const separator = withoutBuild.indexOf("-");
    return {
      core: (separator < 0 ? withoutBuild : withoutBuild.slice(0, separator)).split(".").map(Number),
      pre: separator < 0 ? null : withoutBuild.slice(separator + 1).split("."),
    };
  };
  const a = parse(left), b = parse(right);
  for (let index = 0; index < Math.max(a.core.length, b.core.length); index++) {
    if ((a.core[index] ?? 0) !== (b.core[index] ?? 0)) return (a.core[index] ?? 0) < (b.core[index] ?? 0) ? -1 : 1;
  }
  if (a.pre === null || b.pre === null) return a.pre === b.pre ? 0 : a.pre === null ? 1 : -1;
  for (let index = 0; index < Math.max(a.pre.length, b.pre.length); index++) {
    const x = a.pre[index], y = b.pre[index];
    if (x === y) continue;
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    const xn = /^\d+$/.test(x), yn = /^\d+$/.test(y);
    if (xn && yn) return Number(x) < Number(y) ? -1 : 1;
    if (xn !== yn) return xn ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}
