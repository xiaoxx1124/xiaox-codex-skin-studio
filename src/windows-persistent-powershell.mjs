import { spawn as defaultSpawn } from "node:child_process";
import { createHash } from "node:crypto";
import { win32 } from "node:path";
import { fileURLToPath } from "node:url";

const MAX_INPUT_BYTES = 128 * 1024;
const MAX_OUTPUT_BYTES = 512 * 1024;
const MAX_QUEUED_REQUESTS = 64;
const workers = new Map();

const workerScript = fileURLToPath(new URL("../scripts/windows/lib/windows-probe-worker.ps1", import.meta.url));
const knownProbeScripts = new Set([
  "windows-runtime-probe.ps1",
  "windows-process-identity-probe.ps1",
  "windows-workbuddy-probe.ps1",
].map((name) => win32.normalize(fileURLToPath(
  new URL(`../scripts/windows/lib/${name}`, import.meta.url),
)).toLowerCase()));

function resolveProbeScript(value) {
  if (process.platform !== "win32") throw new TypeError("PowerShell worker requires Windows");
  if (typeof value !== "string" || !win32.isAbsolute(value) || win32.normalize(value) !== value
    || !knownProbeScripts.has(win32.normalize(value).toLowerCase())) {
    throw new TypeError("PowerShell worker probe is invalid");
  }
  return win32.normalize(value);
}

function boundedPayload(value) {
  if (typeof value !== "string") throw new TypeError("PowerShell worker payload must be a string");
  const bytes = Buffer.from(value, "utf8");
  if (bytes.length === 0 || bytes.length > MAX_INPUT_BYTES || /[\r\n]/.test(value)) {
    throw new Error("PowerShell worker payload exceeds the input bound");
  }
  return bytes.toString("base64");
}

function environmentDigest(env) {
  const entries = Object.entries(env).map(([key, value]) => [key.toLowerCase(), String(value)])
    .sort(([left], [right]) => left.localeCompare(right));
  return createHash("sha256").update(JSON.stringify(entries)).digest("hex");
}

export function createPersistentPowerShell({
  powershellPath,
  env,
  probe,
  scriptPath,
  spawnImpl = defaultSpawn,
  timeoutMs = 25_000,
}) {
  if (typeof powershellPath !== "string" || powershellPath.length === 0 || typeof env !== "object" || env === null) {
    throw new TypeError("PowerShell worker configuration is invalid");
  }
  const trustedProbeScript = resolveProbeScript(probe ?? scriptPath);
  let active = null;
  let closed = false;
  let workerKey = null;
  let registryOptions = null;
  const queued = [];
  const api = {
    get workerKey() { return workerKey; },
    set workerKey(value) { workerKey = value; },
    get registryOptions() { return registryOptions; },
    set registryOptions(value) { registryOptions = value; },
    run(value) {
      const payload = boundedPayload(value);
      if (closed || queued.length >= MAX_QUEUED_REQUESTS) {
        return Promise.reject(new Error("Windows PowerShell worker is closed or has too many queued requests"));
      }
      let resolveRequest;
      let rejectRequest;
      const result = new Promise((resolve, reject) => { resolveRequest = resolve; rejectRequest = reject; });
      queued.push({ payload: payload, resolve: resolveRequest, reject: rejectRequest });
      if (active === null) {
        try { active = start(); }
        catch (error) { rejectQueued(error); }
    } else if (active.ready && active.pending === null) {
        sendNext(active);
      }
      return result;
    },
    close() {
      closed = true;
      if (active !== null) fail(active, new Error("Windows PowerShell worker was closed"));
      else rejectQueued(new Error("Windows PowerShell worker was closed"));
    },
  };

  function attach() {
    const state = active;
    if (state === null || state.attached) return;
    state.child.ref();
    for (const stream of [state.child.stdin, state.child.stdout, state.child.stderr]) stream.ref();
    state.attached = true;
  }

  function detach() {
    const state = active;
    if (state === null || !state.attached || state.pending !== null || queued.length > 0) return;
    state.child.unref();
    for (const stream of [state.child.stdin, state.child.stdout, state.child.stderr]) stream.unref();
    state.attached = false;
  }

  function clearTimer(state) {
    if (state.timer !== null) clearTimeout(state.timer);
    state.timer = null;
  }

  function arm(state, milliseconds, message) {
    clearTimer(state);
    state.timer = setTimeout(() => fail(state, new Error(message)), milliseconds);
  }

  function rejectQueued(error) {
    const requests = queued.splice(0);
    for (const request of requests) request.reject(error);
  }

  function fail(state, error) {
    if (state === null || state.closed) return;
    state.closed = true;
    clearTimer(state);
    if (active === state) active = null;
    if (workerKey !== null && workers.get(workerKey) === api) workers.delete(workerKey);
    try { if (!state.child.killed) state.child.kill(); } catch {}
    state.pending?.reject(error);
    state.pending = null;
    rejectQueued(error);
  }

  function sendNext(state) {
    if (!state.ready || state.closed || state.pending !== null) return;
    const request = queued.shift();
    if (request === undefined) { detach(); return; }
    state.pending = request;
    attach();
    arm(state, timeoutMs, `Windows PowerShell worker timed out after ${timeoutMs}ms`);
    state.child.stdin.write(String(request.payload) + "\r\n", "utf8", (error) => {
      if (error) fail(state, new Error("Windows PowerShell worker write failed", { cause: error }));
    });
  }

  function parseLine(state, line) {
    if (line.length === 0) return;
    let value;
    try { value = JSON.parse(line); }
    catch (cause) { fail(state, new Error("Windows PowerShell worker returned invalid JSON", { cause })); return; }
    if (value?.schemaVersion === 1 && value.ok === true && value.ready === true
      && Object.keys(value).sort().join("\0") === ["ok", "ready", "schemaVersion"].sort().join("\0")) {
      if (state.ready) { fail(state, new Error("Windows PowerShell worker returned a duplicate ready signal")); return; }
      state.ready = true;
      sendNext(state);
      return;
    }
    const request = state.pending;
    if (request === null) { fail(state, new Error("Windows PowerShell worker returned an unsolicited result")); return; }
    state.pending = null;
    clearTimer(state);
    try {
      if (value?.schemaVersion === 1 && value.ok === false && typeof value.error === "string") {
        throw new Error(`Windows PowerShell worker failed: ${value.error.slice(0, 2048)}`);
      }
      if (value?.ok === false) throw new Error("Windows PowerShell worker returned a failure without an error message");
      request.resolve(line);
    } catch (error) { request.reject(error); }
    sendNext(state);
    detach();
  }

  function start() {
    if (closed) throw new Error("Windows PowerShell worker is closed");
    const child = spawnImpl(powershellPath, [
      "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", workerScript,
    ], { env, windowsHide: true, shell: false, stdio: ["pipe", "pipe", "pipe"] });
    if (!child?.stdin || !child.stdout || !child.stderr) throw new Error("Windows PowerShell worker could not be started");
    const state = {
      child, closed: false, ready: false, pending: null, stdout: "", stderr: "", timer: null, attached: false,
    };
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    arm(state, Math.min(timeoutMs, 5_000), "Windows PowerShell worker initialization timed out");
    child.stdout.on("data", (chunk) => {
      if (state.closed) return;
      state.stdout += chunk;
      if (state.stdout.length > MAX_OUTPUT_BYTES) { fail(state, new Error("Windows PowerShell worker output exceeds the bound")); return; }
      let newline;
      while ((newline = state.stdout.indexOf("\n")) >= 0) {
        const line = state.stdout.slice(0, newline).trim();
        state.stdout = state.stdout.slice(newline + 1);
        parseLine(state, line);
      }
    });
    child.stderr.on("data", (chunk) => {
      if (!state.closed) state.stderr = (state.stderr + chunk).slice(-8_192);
    });
    child.stdin.on("error", (error) => fail(state, new Error("Windows PowerShell worker input failed", { cause: error })));
    child.on("error", (error) => fail(state, new Error("Windows PowerShell worker failed to start", { cause: error })));
    child.on("exit", (code, signal) => {
      if (state.closed) return;
      const detail = state.stderr.trim();
      fail(state, new Error(`Windows PowerShell worker exited unexpectedly (${code ?? signal ?? "unknown"})`
        + (detail ? `: ${detail.slice(0, 2048)}` : "")));
    });
    child.stdin.write(Buffer.from(JSON.stringify({ scriptPath: trustedProbeScript }), "utf8").toString("base64") + "\r\n", "utf8", (error) => {
      if (error) fail(state, new Error("Windows PowerShell worker initialization failed", { cause: error }));
    });
    return state;
  }

  return api;
}

export function persistentWindowsPowerShell(key, options) {
  if (typeof key !== "string" || key.length === 0 || key.length > 1024) throw new TypeError("PowerShell worker key is invalid");
  const registryKey = `${key}:${environmentDigest(options?.env ?? {})}`;
  let worker = workers.get(registryKey);
  if (worker === undefined) {
    resolveProbeScript(options?.probe ?? options?.scriptPath);
    worker = createPersistentPowerShell(options);
    worker.workerKey = registryKey;
    worker.registryOptions = options;
    workers.set(registryKey, worker);
  }
  return worker;
}

export async function closeWindowsPowerShellWorkers() {
  const current = [...workers.values()];
  workers.clear();
  process.off("exit", closeWindowsPowerShellWorkers);
  process.once("exit", closeWindowsPowerShellWorkers);
  await Promise.allSettled(current.map((worker) => worker.close()));
}

process.once("exit", closeWindowsPowerShellWorkers);
