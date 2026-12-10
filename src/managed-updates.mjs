import { constants } from "node:fs";
import { lstat, open, realpath, rename, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { readBoundedFile } from "./resource-limits.mjs";
import { UPDATE_TARGETS, initialUpdatePolicy, normalizeUpdatePolicy, isManagedVersion, compareManagedVersions } from "./update-policy.mjs";

export { UPDATE_TARGETS } from "./update-policy.mjs";
export const UPDATE_SCOPE = "暂停控制 HeiGe 自动检查；客户端自更新是否被阻止，以各产品的接管验证结果为准。固定版本和忽略列表不会自行安装软件。";
const safeError = (error) => String(error?.message || "操作失败").slice(0, 350);

export function createUpdatePolicyStore(stateRoot, { withTransaction = (action) => action() } = {}) {
  const file = join(stateRoot, "managed-updates.json");
  const requireRoot = async () => {
    if (resolve(stateRoot) !== stateRoot) throw new Error("更新状态目录必须是规范绝对路径");
    const info = await lstat(stateRoot);
    if (!info.isDirectory() || info.isSymbolicLink() || await realpath(stateRoot) !== stateRoot) throw new Error("更新状态目录不安全");
  };
  const read = async () => {
      await requireRoot();
      try {
        const info = await lstat(file);
        if (!info.isFile() || info.isSymbolicLink() || await realpath(file) !== file) throw new Error("更新策略文件不是规范普通文件");
        return normalizeUpdatePolicy(JSON.parse((await readBoundedFile(file, { maxBytes: 128 * 1024, label: "更新策略" })).bytes.toString("utf8")));
      } catch (error) {
        if (error.code === "ENOENT") return initialUpdatePolicy();
        throw error;
      }
  };
  const write = async (policy) => {
      const normalized = normalizeUpdatePolicy(policy);
      await requireRoot();
      const temporary = join(stateRoot, `.managed-updates-${randomUUID()}.tmp`);
      const handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
      try {
        await handle.writeFile(JSON.stringify(normalized) + "\n");
        await handle.sync();
      } finally { await handle.close(); }
      try { await rename(temporary, file); }
      finally { await rm(temporary, { force: true }); }
  };
  return {
    read,
    write: (policy) => withTransaction(() => write(policy)),
    update: (transform) => withTransaction(async () => {
      const desired = normalizeUpdatePolicy(transform(await read()));
      await write(desired);
      return desired;
    }),
  };
}

export async function createManagedUpdates({ store, adapters, protection, withTransaction = (_scope, action) => action(), now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let policy = initialUpdatePolicy();
  let policyError = null;
  try { policy = normalizeUpdatePolicy(await store.read()); } catch (error) { policyError = safeError(error); }
  let persistedPolicy = structuredClone(policy);
  const states = new Map(UPDATE_TARGETS.map((id) => [id, { id, status: "unchecked", currentVersion: null, latestVersion: null, checkedAt: null, error: null }]));
  const checks = new Map();
  const mutations = new Set();
  const mutatingTargets = new Set();
  let timer = null;
  let nextCheckAt = null;
  let closed = false;
  let policyQueue = Promise.resolve();
  let protectionQueue = Promise.resolve();
  let installTask = null;
  let installPromise = null;
  let statusPromise = null;
  let policyGeneration = 0;
  let publication = 0;
  const targetId = (id) => { if (!UPDATE_TARGETS.includes(id)) throw new Error("更新目标无效"); return id; };
  const assertOpen = () => { if (closed) throw new Error("更新管理器已关闭"); };
  const withProtection = (action) => {
    const next = protectionQueue.then(() => withTransaction("protection", action));
    protectionQueue = next.catch(() => {});
    return next;
  };
  const assertIdle = (id) => {
    if (mutatingTargets.has(id)) throw new Error("该产品的版本或接管操作正在进行");
    if (checks.has(id)) throw new Error("该产品的版本检查正在进行，请稍后再试");
  };
  const decorate = (state) => {
    const target = policy.targets[state.id];
    let status = state.status;
    if (!["checking", "error", "unchecked"].includes(status)) {
      if (target.pinnedVersion && isManagedVersion(state.currentVersion) && compareManagedVersions(state.currentVersion, target.pinnedVersion) !== 0) status = "drift";
      else if (target.pinnedVersion) status = "pinned";
      else if (status === "update-available" && target.ignoredVersions.includes(state.latestVersion)) status = "ignored";
    }
    return { ...state, ...target, status, availableStatus: state.status,
      notificationSuppressed: status === "ignored" || status === "pinned",
    };
  };
  const snapshot = () => structuredClone({ revision: ++publication, policy, policyError, scope: UPDATE_SCOPE, nextCheckAt, targets: [...states.values()].map(decorate), installTask });
  const cancelAuto = () => {
    if (timer !== null) clearTimer(timer);
    timer = null;
    nextCheckAt = null;
    for (const task of checks.values()) if (task.automatic) task.controller.abort(new Error("自动更新已暂停"));
  };
  const check = async (id, { automatic = false, signal } = {}) => {
    targetId(id);
    if (closed || (automatic && (policy.paused || policyError))) return snapshot();
    if (mutatingTargets.has(id)) { if (automatic) return snapshot(); throw new Error("该产品的版本或接管操作正在进行"); }
    if (automatic) {
      const generation = policyGeneration;
      try {
        const persisted = normalizeUpdatePolicy(await store.read());
        if (closed || policy.paused || generation !== policyGeneration || persisted.paused) {
          if (persisted.paused) { policy = persisted; persistedPolicy = structuredClone(persisted); cancelAuto(); }
          return snapshot();
        }
        policy = persisted;
        persistedPolicy = structuredClone(persisted);
      } catch (error) {
        policy = { ...policy, paused: true };
        policyError = "读取更新策略失败，已暂停：" + safeError(error);
        cancelAuto();
        return snapshot();
      }
    }
    // Policy I/O above yields before this check has been registered. An accepted
    // installer or takeover may have claimed the target in the meantime.
    if (closed || (automatic && (policy.paused || policyError))) return snapshot();
    if (mutatingTargets.has(id)) { if (automatic) return snapshot(); throw new Error("该产品的版本或接管操作正在进行"); }
    if (checks.has(id)) { await checks.get(id).promise; return snapshot(); }
    if (id === "codex-cli" && installTask?.status === "running") {
      if (automatic) return snapshot();
      throw new Error("CLI 更新执行中，请完成后再检查");
    }
    const controller = new AbortController();
    const abort = () => controller.abort(signal.reason);
    if (signal?.aborted) return snapshot();
    signal?.addEventListener("abort", abort, { once: true });
    const previous = states.get(id);
    const task = { controller, automatic, promise: null };
    checks.set(id, task);
    states.set(id, { ...previous, status: "checking", error: null });
    task.promise = (async () => {
      try {
        if (automatic && policy.paused) return;
        // A network outage must not hide the independent local protection probe.
        const [checked] = await Promise.allSettled([
          Promise.resolve().then(() => adapters.check(id, { signal: controller.signal })),
        ]);
        if (controller.signal.aborted || closed) return;
        const publish = (verifiedProtection) => {
          if (!controller.signal.aborted && !closed) {
            states.set(id, { ...previous, ...(checked.status === "fulfilled" ? checked.value : { status: "error" }),
              protection: verifiedProtection, id, checkedAt: new Date(now()).toISOString(),
              error: checked.status === "fulfilled" ? null : safeError(checked.reason) });
          }
        };
        if (protection) {
          try {
            // Inspect after the network request, and publish under the same lease
            // as takeover so another controller cannot interleave a system change.
            await withProtection(async () => publish(await protection.inspect(id)));
          } catch (error) { publish({ supported: false, active: false, status: "error", reason: safeError(error) }); }
        } else publish(previous.protection);
      } catch (error) {
        if (!controller.signal.aborted && !closed) states.set(id, { ...previous, status: "error", error: safeError(error), checkedAt: new Date(now()).toISOString() });
      } finally {
        signal?.removeEventListener("abort", abort);
        if (controller.signal.aborted) states.set(id, previous);
        checks.delete(id);
      }
    })();
    await task.promise;
    return snapshot();
  };
  const schedule = () => {
    cancelAuto();
    if (closed || policy.paused || policyError) return;
    nextCheckAt = now() + policy.intervalMinutes * 60000;
    timer = setTimer(async () => {
      timer = null;
      if (closed || policy.paused || policyError) return;
      await Promise.allSettled(UPDATE_TARGETS.map((id) => check(id, { automatic: true })));
      schedule();
    }, policy.intervalMinutes * 60000);
    timer?.unref?.();
  };
  // All writes share one queue, including global pause and per-product settings.
  // Each operation derives from the last successful write so concurrent changes cannot erase each other.
  const changePolicy = (transform, { explicitResume = false, accepted = false } = {}) => {
    if (!accepted) assertOpen();
    const generation = ++policyGeneration;
    policy = { ...policy, paused: true };
    cancelAuto();
    const operation = policyQueue.then(async () => {
      try {
        const apply = (latest) => {
          const desired = normalizeUpdatePolicy(transform(latest));
          if (policyError && !explicitResume) desired.paused = true;
          return desired;
        };
        const desired = typeof store.update === "function"
          ? await store.update(apply)
          : apply(structuredClone(persistedPolicy));
        if (typeof store.update !== "function") await store.write(desired);
        persistedPolicy = structuredClone(desired);
        if (generation === policyGeneration) { policy = desired; policyError = null; schedule(); }
      } catch (error) {
        persistedPolicy = { ...persistedPolicy, paused: true };
        policy = { ...policy, paused: true };
        policyError = "保存更新策略失败，自动检查保持暂停：" + safeError(error);
        cancelAuto();
        throw new Error(policyError);
      }
      return snapshot();
    });
    policyQueue = operation.catch(() => {});
    return operation;
  };
  const targetPolicy = (id, transform) => changePolicy((next) => { next.targets[id] = transform(next.targets[id]); return next; }, { accepted: true });
  const tracked = (action) => {
    const promise = action();
    mutations.add(promise);
    promise.finally(() => mutations.delete(promise)).catch(() => {});
    return promise;
  };
  const validCatalog = (catalog) => {
    if (!catalog || !Array.isArray(catalog.versions) || catalog.versions.length > 20000
      || catalog.versions.some((entry) => !isManagedVersion(entry.version))) throw new Error("版本目录无效");
    return catalog;
  };
  const publishCatalog = (id, catalog) => {
    const previous = states.get(id);
    states.set(id, { ...previous, catalog, channel: catalog.channel ?? previous.channel,
      currentVersion: catalog.currentVersion ?? previous.currentVersion, latestVersion: catalog.latestVersion ?? previous.latestVersion });
  };
  const readCurrent = async (id) => typeof adapters.readCurrentVersion === "function"
    ? { currentVersion: await adapters.readCurrentVersion(id) }
    : adapters.check(id);
  const listVersions = async (id, { signal } = {}) => {
    targetId(id); assertOpen(); assertIdle(id);
    if (typeof adapters.listVersions !== "function") throw new Error("当前渠道没有可用版本目录");
    mutatingTargets.add(id);
    return tracked(async () => {
      try {
        const catalog = validCatalog(await adapters.listVersions(id, { signal }));
        signal?.throwIfAborted();
        publishCatalog(id, catalog);
        return snapshot();
      } finally { mutatingTargets.delete(id); }
    });
  };
  const install = async (id, { version, confirmed, allowDowngrade = false }, legacy = false) => {
    targetId(id); assertOpen(); assertIdle(id);
    if (confirmed !== true) throw new Error("必须确认本次安装");
    if (!isManagedVersion(version) || typeof allowDowngrade !== "boolean") throw new Error(legacy ? "请先检查 npm 渠道的 Codex CLI 版本" : "安装版本或降级确认无效");
    if (installTask?.status === "running") throw new Error("版本安装正在进行");
    const current = states.get(id);
    if (legacy) {
      if (current.status !== "update-available" || current.channel !== "npm" || version !== current.latestVersion) throw new Error("请先检查 npm 渠道的 Codex CLI 版本");
    } else {
      const entry = current.catalog?.versions.find((candidate) => candidate.version === version && candidate.installable === true);
      if (!current.catalog?.supported || !entry) throw new Error("请先刷新版本目录或导入已验证的官方安装包");
    }
    if (!isManagedVersion(current.currentVersion)) throw new Error("无法确认当前版本，请先手动检查");
    if (compareManagedVersions(version, current.currentVersion) < 0 && !allowDowngrade) throw new Error("降级需要单独明确确认");
    const pinned = policy.targets[id].pinnedVersion;
    if (pinned && version !== pinned) throw new Error("版本已固定，请先解除固定版本");
    if (checks.has(id)) throw new Error("版本检查正在进行，请稍后再试");
    mutatingTargets.add(id);
    installTask = { target: id, status: "running", version, previousVersion: current.currentVersion,
      downgrade: compareManagedVersions(version, current.currentVersion) < 0, startedAt: new Date(now()).toISOString(), finishedAt: null, error: null };
    installPromise = tracked(async () => {
      try {
        await withTransaction("installation", async () => {
          await policyQueue;
          // A second controller's pin must also be respected before handing off to a package manager.
          const disk = normalizeUpdatePolicy(await store.read());
          if (disk.targets[id].pinnedVersion && disk.targets[id].pinnedVersion !== version) throw new Error("磁盘策略已固定其他版本，请刷新后重试");
          const before = await readCurrent(id);
          if (!isManagedVersion(before.currentVersion)) throw new Error("安装前无法再次核实当前版本，已阻止安装");
          const downgrade = compareManagedVersions(version, before.currentVersion) < 0;
          if (downgrade && !allowDowngrade) throw new Error("当前版本已变化，本次操作会降级，需要重新明确确认");
          installTask = { ...installTask, previousVersion: before.currentVersion, downgrade };
          if (legacy) await adapters.installCli(version);
          else await adapters.installVersion(id, version);
          const observed = await readCurrent(id);
          if (!isManagedVersion(observed.currentVersion) || compareManagedVersions(observed.currentVersion, version) !== 0) {
            throw new Error("安装命令已结束，但检测到的版本与目标不一致：" + (observed.currentVersion || "未知"));
          }
          const previous = states.get(id);
          let verifiedProtection = previous.protection;
          if (protection) {
            try { verifiedProtection = await withProtection(() => protection.inspect(id)); }
            catch (error) { verifiedProtection = { supported: false, active: false, status: "error", reason: safeError(error) }; }
          }
          const status = isManagedVersion(previous.latestVersion) && isManagedVersion(observed.currentVersion)
            ? compareManagedVersions(observed.currentVersion, previous.latestVersion) < 0 ? "update-available" : "latest"
            : observed.status || "manual";
          states.set(id, { ...previous, ...observed, status, protection: verifiedProtection, checkedAt: new Date(now()).toISOString(), error: null });
          installTask = { ...installTask, status: "succeeded", finishedAt: new Date(now()).toISOString() };
        });
      } catch (error) {
        installTask = { ...installTask, status: "failed", finishedAt: new Date(now()).toISOString(), error: safeError(error) };
      } finally { mutatingTargets.delete(id); }
    });
    return snapshot();
  };
  schedule();
  return {
    snapshot,
    async status() {
      if (closed || !protection) return snapshot();
      if (statusPromise) return statusPromise;
      statusPromise = tracked(async () => {
        for (const id of UPDATE_TARGETS) {
          if (closed || mutatingTargets.has(id) || checks.has(id)) continue;
          try {
            await withProtection(async () => {
              if (closed || mutatingTargets.has(id) || checks.has(id)) return;
              const actual = await protection.inspect(id);
              if (!closed && !mutatingTargets.has(id) && !checks.has(id)) states.set(id, { ...states.get(id), protection: actual });
            });
          } catch (error) {
            if (!closed && !mutatingTargets.has(id) && !checks.has(id)) states.set(id, { ...states.get(id), protection: {
              supported: false, active: false, status: "error", reason: safeError(error),
            } });
          }
        }
        return snapshot();
      }).finally(() => { statusPromise = null; });
      return statusPromise;
    },
    check,
    listVersions,
    async setPolicy({ paused, intervalMinutes = policy.intervalMinutes }) {
      if (typeof paused !== "boolean" || !Number.isInteger(intervalMinutes) || intervalMinutes < 15 || intervalMinutes > 1440) throw new Error("自动检查间隔必须在 15 到 1440 分钟之间");
      return changePolicy((next) => ({ ...next, paused, intervalMinutes }), { explicitResume: !paused });
    },
    async setIgnored({ target, version, ignored }) {
      targetId(target); assertOpen(); assertIdle(target);
      if (!isManagedVersion(version) || typeof ignored !== "boolean") throw new Error("忽略版本参数无效");
      const state = states.get(target);
      if (ignored && version !== state.latestVersion && !state.catalog?.versions.some((entry) => entry.version === version)) throw new Error("只能忽略已经检查到的版本");
      return targetPolicy(target, (next) => {
        const ignoredVersions = new Set(next.ignoredVersions);
        if (ignored) ignoredVersions.add(version); else ignoredVersions.delete(version);
        if (ignoredVersions.size > 200) throw new Error("忽略版本数量已达上限，请先恢复部分版本提醒");
        return { ...next, ignoredVersions: [...ignoredVersions] };
      });
    },
    async setPinned({ target, version }) {
      targetId(target); assertOpen(); assertIdle(target);
      if (version !== null && (!isManagedVersion(version) || version !== states.get(target).currentVersion)) throw new Error("只能固定刚检查到的当前版本，请先手动检查");
      mutatingTargets.add(target);
      return tracked(async () => {
        try {
          return await withTransaction("installation", async () => {
            if (version !== null) {
              const observed = await readCurrent(target);
              if (observed.currentVersion !== version) throw new Error("当前版本已变化，请重新检查后固定");
            }
            return targetPolicy(target, (next) => ({ ...next, pinnedVersion: version }));
          });
        } finally { mutatingTargets.delete(target); }
      });
    },
    async setTakeover({ target, enabled, confirmed, acknowledgedScope }) {
      targetId(target); assertOpen(); assertIdle(target);
      if (typeof enabled !== "boolean" || confirmed !== true) throw new Error("必须明确确认接管操作");
      if (!protection || typeof protection.setEnabled !== "function") throw new Error("当前平台没有经过验证的更新接管适配器");
      mutatingTargets.add(target);
      return tracked(async () => {
        try {
          return await withTransaction("installation", () => withProtection(async () => {
            const before = await protection.inspect(target);
            states.set(target, { ...states.get(target), protection: before });
            const canChange = enabled ? before.supported : before.supported || before.owned === true;
            if (!canChange || !before.scope || acknowledgedScope !== before.scope) throw new Error(before.reason || "请确认接管影响范围后重试");
            if (!enabled && before.active && before.owned === false) throw new Error("该保护由其他系统策略设置，本工具不能解除");
            const actual = await protection.setEnabled(target, enabled, { acknowledgedScope });
            states.set(target, { ...states.get(target), protection: actual });
            if (actual.active !== enabled) throw new Error(actual.reason || "更新接管验证未通过");
            try {
              return await targetPolicy(target, (next) => ({ ...next, takeoverRequested: enabled }));
            } catch (error) {
              // The independently verified protection remains visible if saving its preference fails.
              throw new Error("系统接管已变更，但偏好保存失败；请刷新状态：" + safeError(error));
            }
          }));
        } catch (error) {
          try { states.set(target, { ...states.get(target), protection: await protection.inspect(target) }); }
          catch { states.set(target, { ...states.get(target), protection: { supported: false, active: false, owned: false, status: "error", reason: "操作后无法核实系统保护状态，请重新检查" } }); }
          throw error;
        } finally { mutatingTargets.delete(target); }
      });
    },
    async importInstaller({ target, path, version }, { signal } = {}) {
      targetId(target); assertOpen(); assertIdle(target);
      if (typeof path !== "string" || path.length > 2048 || !path || !isManagedVersion(version)) throw new Error("安装包路径或版本无效");
      if (typeof adapters.importInstaller !== "function") throw new Error("当前平台不支持本地官方安装包导入");
      mutatingTargets.add(target);
      return tracked(async () => {
        try {
          const catalog = validCatalog(await adapters.importInstaller(target, { path, version }, { signal }));
          signal?.throwIfAborted();
          publishCatalog(target, catalog);
          return snapshot();
        } finally { mutatingTargets.delete(target); }
      });
    },
    async stageVersion({ target, version }, { signal } = {}) {
      targetId(target); assertOpen(); assertIdle(target);
      if (!isManagedVersion(version) || !states.get(target).catalog?.versions.some((entry) => entry.version === version && entry.downloadable === true)) throw new Error("请先刷新版本目录并选择可从官方源下载的版本");
      if (typeof adapters.stageVersion !== "function") throw new Error("当前渠道不支持下载安装包");
      mutatingTargets.add(target);
      return tracked(async () => {
        try {
          const catalog = validCatalog(await adapters.stageVersion(target, version, { signal }));
          signal?.throwIfAborted();
          publishCatalog(target, catalog);
          return snapshot();
        } finally { mutatingTargets.delete(target); }
      });
    },
    installVersion: (input) => install(input.target, input),
    installCli: (input) => install("codex-cli", input, true),
    async close() {
      closed = true;
      cancelAuto();
      for (const task of checks.values()) task.controller.abort();
      await Promise.allSettled([...checks.values()].map((task) => task.promise));
      await policyQueue;
      // Do not kill a user-confirmed package transaction during controller handoff.
      if (installPromise) await installPromise;
      await Promise.allSettled([...mutations]);
    },
  };
}
