#!/usr/bin/env node
// Private, inherited stdio transport for the Windows executable. No HTTP listener.
import { realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolveStudioPaths } from "./constants.mjs";
import { ensurePrivateUpdateRoot } from "./update-control-cli.mjs";
import { createStudioServices } from "./studio-services.mjs";
import { createWindowsStudioSkins } from "./windows-studio-skins.mjs";

export const WINDOWS_MANAGER_VERSION = "0.5.6-local";
const MAX_LINE_BYTES = 16 * 1024;
const MAX_PENDING = 32;
const ACTION_KEYS = Object.freeze({
  "update-status": [],
  "update-policy": ["paused", "intervalMinutes"],
  "update-check": ["target"],
  "update-versions": ["target"],
  "update-ignore": ["target", "version", "ignored"],
  "update-pin": ["target", "version"],
  "update-takeover": ["target", "enabled", "confirmed", "acknowledgedScope"],
  "update-install": ["target", "version", "confirmed", "allowDowngrade"],
  "update-import": ["target", "path", "version"],
  "update-stage": ["target", "version"],
  "skin-list": [],
  "skin-status": [],
  "skin-create": ["path", "name"],
  "skin-delete": ["themeId"],
  "skin-apply": ["themeId"],
  "skin-restore": [],
  "skin-pause": [],
  "skin-resume": [],
  "community-list": ["q", "sort", "offset"],
  "community-preview": ["id"],
  "community-install": ["id"],
  "manager-ping": [],
  "manager-close": [],
});

const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value)
  && Object.getPrototypeOf(value) === Object.prototype;
const exact = (value, keys) => plain(value)
  && Object.keys(value).sort().join("\0") === [...keys].sort().join("\0");
const requestId = (value) => Number.isSafeInteger(value) && value > 0;
const skinAction = (action) => action.startsWith("skin-") || action.startsWith("community-");
const validParams = (action, params) => {
  const keys = ACTION_KEYS[action];
  if (!skinAction(action)) return exact(params, keys);
  // Existing Codex-only skin callers keep working. A community operation always
  // names its target so an install cannot silently land in another library.
  if (action.startsWith("skin-") && exact(params, keys)) return true;
  return exact(params, [...keys, "product"]) && ["codex", "workbuddy"].includes(params.product);
};
const safeMessage = (error) => typeof error?.message === "string" && error.message.length
  ? error.message.slice(0, 2000) : "操作失败，请重新读取状态";

export async function runWindowsManagerBridge({
  input = process.stdin,
  output = process.stdout,
  errorOutput = process.stderr,
  paths = resolveStudioPaths({ product: "codex" }),
  resolveProductPaths = (product) => product === "codex" ? paths : resolveStudioPaths({ product }),
  ensureState = ensurePrivateUpdateRoot,
  createServices = createStudioServices,
  createSkins = createWindowsStudioSkins,
  payloadRoot = resolve(dirname(fileURLToPath(import.meta.url)), ".."),
  signals = process,
} = {}) {
  let services;
  const skinServices = new Map();
  let closing = false;
  let finishPromise;
  let outputQueue = Promise.resolve();
  let outputFailed = false;
  let pendingBytes = Buffer.alloc(0);
  let discardingOversize = false;
  const activeIds = new Set();
  const pending = new Set();
  let resolveDone;
  const done = new Promise((resolveDoneValue) => { resolveDone = resolveDoneValue; });
  const getSkins = (product) => {
    if (!skinServices.has(product)) {
      const creation = Promise.resolve().then(() => createSkins({
        payloadRoot, product, paths: resolveProductPaths(product),
      })).then(async (service) => {
        if (typeof service?.request !== "function" || typeof service?.close !== "function") {
          await service?.close?.();
          throw new Error("无效皮肤服务");
        }
        return service;
      });
      skinServices.set(product, creation);
      void creation.catch(() => {
        if (skinServices.get(product) === creation) skinServices.delete(product);
      });
    }
    return skinServices.get(product);
  };
  const closeSkins = () => [...skinServices.values()].map(async (creation) => (await creation).close());
  const writeLine = (value) => {
    const text = JSON.stringify(value) + "\n";
    outputQueue = outputQueue.then(() => new Promise((resolveWrite, rejectWrite) => {
      if (outputFailed) { rejectWrite(new Error("stdio closed")); return; }
      output.write(text, "utf8", (error) => error ? rejectWrite(error) : resolveWrite());
    })).catch(() => { outputFailed = true; });
    return outputQueue;
  };
  const fail = (id, message) => writeLine({ id: requestId(id) ? id : null, ok: false, message });
  const onOutputError = () => { outputFailed = true; void finish(); };
  const detach = () => {
    input.off("data", onData);
    input.off("end", onEnd);
    input.off("error", onInputError);
    output.off("error", onOutputError);
    signals?.off?.("SIGINT", onSignal);
    signals?.off?.("SIGTERM", onSignal);
    input.pause?.();
  };
  const finish = (closeId) => {
    if (finishPromise) return finishPromise;
    closing = true;
    finishPromise = (async () => {
      await Promise.allSettled([...pending]);
      const closed = await Promise.allSettled([
        Promise.resolve().then(() => services?.close()),
        ...closeSkins(),
      ]);
      const closeError = closed.find((result) => result.status === "rejected")?.reason;
      if (requestId(closeId)) {
        await writeLine(closeError
          ? { id: closeId, ok: false, message: safeMessage(closeError) }
          : { id: closeId, ok: true, result: { closed: true } });
      }
      await outputQueue;
      detach();
      resolveDone(outputFailed || closeError ? 1 : 0);
    })();
    return finishPromise;
  };
  const dispatch = (bytes) => {
    let value;
    try { value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
    catch { void fail(null, "请求必须是有效 UTF-8 JSON"); return; }
    const id = requestId(value?.id) ? value.id : null;
    if (!exact(value, ["id", "action", "params"]) || id === null || typeof value.action !== "string"
      || !Object.hasOwn(ACTION_KEYS, value.action) || !validParams(value.action, value.params)) {
      void fail(id, "请求格式或操作不受支持"); return;
    }
    if (closing) { void fail(id, "管理器正在关闭，不再接受新操作"); return; }
    if (activeIds.has(id)) { void fail(id, "请求编号正在使用"); return; }
    if (value.action === "manager-close") { void finish(id); return; }
    if (pending.size >= MAX_PENDING) { void fail(id, "操作过多，请等待当前操作完成"); return; }
    activeIds.add(id);
    const work = (async () => {
      try {
        let result;
        if (value.action === "manager-ping") {
          result = { version: WINDOWS_MANAGER_VERSION, transport: "stdio", protocolVersion: 1 };
        } else if (skinAction(value.action)) {
          const { product = "codex", ...params } = value.params;
          result = await (await getSkins(product)).request({ action: value.action, params });
        } else {
          result = await services.request({ action: value.action, params: value.params });
        }
        await writeLine({ id, ok: true, result });
      } catch (error) { await fail(id, safeMessage(error)); }
      finally { activeIds.delete(id); }
    })();
    pending.add(work);
    void work.finally(() => pending.delete(work));
  };
  const onData = (data) => {
    const chunk = Buffer.isBuffer(data) ? data : Buffer.from(data, "utf8");
    let offset = 0;
    while (offset < chunk.length) {
      const newline = chunk.indexOf(10, offset);
      const end = newline === -1 ? chunk.length : newline;
      const length = end - offset;
      if (!discardingOversize && pendingBytes.length + length > MAX_LINE_BYTES) {
        pendingBytes = Buffer.alloc(0);
        discardingOversize = true;
      }
      if (!discardingOversize && length) pendingBytes = Buffer.concat([pendingBytes, chunk.subarray(offset, end)]);
      if (newline === -1) break;
      if (discardingOversize) void fail(null, "请求超过 16 KiB 限制");
      else {
        const line = pendingBytes.at(-1) === 13 ? pendingBytes.subarray(0, -1) : pendingBytes;
        dispatch(line);
      }
      pendingBytes = Buffer.alloc(0);
      discardingOversize = false;
      offset = newline + 1;
    }
  };
  const onEnd = () => {
    if (!closing && (pendingBytes.length || discardingOversize)) {
      if (discardingOversize) void fail(null, "请求超过 16 KiB 限制");
      else dispatch(pendingBytes);
    }
    pendingBytes = Buffer.alloc(0);
    void finish();
  };
  const onInputError = () => { void finish(); };
  const onSignal = () => { void finish(); };
  output.on("error", onOutputError);
  try {
    await ensureState(paths);
    services = await createServices({ paths });
    if (typeof services?.request !== "function" || typeof services?.close !== "function") throw new Error("无效服务");
    await getSkins("codex");
    await writeLine({ event: "ready", version: WINDOWS_MANAGER_VERSION });
    if (outputFailed) { await finish(); return done; }
  } catch {
    errorOutput.write("Xiaox Codex Skin Studio 服务初始化失败。\n");
    await writeLine({ event: "fatal", message: "工作室服务初始化失败，请检查本机私有状态目录权限。" });
    await Promise.allSettled([
      Promise.resolve().then(() => services?.close()),
      ...closeSkins(),
    ]);
    output.off("error", onOutputError);
    return 1;
  }
  input.on("data", onData);
  input.on("end", onEnd);
  input.on("error", onInputError);
  signals?.on?.("SIGINT", onSignal);
  signals?.on?.("SIGTERM", onSignal);
  input.resume?.();
  if (input.readableEnded) onEnd();
  return done;
}

function isMainEntry() {
  if (!process.argv[1]) return false;
  let entry = resolve(process.argv[1]);
  try { entry = realpathSync(entry); } catch {}
  return pathToFileURL(entry).href === import.meta.url;
}

if (isMainEntry()) process.exitCode = await runWindowsManagerBridge();
