import assert from "node:assert/strict";
import test from "node:test";

import {
  CdpSession,
  fetchRendererTargets,
  filterRendererTargets,
  waitForRendererTargets,
} from "../src/cdp-client.mjs";

const LOOPBACK_SOCKET_URL = "ws://127.0.0.1:9341/devtools/page/target-a";

function rendererTarget(overrides = {}) {
  return {
    id: "target-a",
    title: "Codex",
    type: "page",
    url: "app://codex/index.html",
    webSocketDebuggerUrl: LOOPBACK_SOCKET_URL,
    ...overrides,
  };
}

function okResponse(body) {
  return {
    ok: true,
    status: 200,
    statusText: "OK",
    json: async () => body,
  };
}

class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances = [];

  static reset() {
    FakeWebSocket.instances = [];
  }

  constructor(url) {
    this.url = url;
    this.readyState = FakeWebSocket.CONNECTING;
    this.sent = [];
    this.closeCalls = 0;
    FakeWebSocket.instances.push(this);
  }

  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.({ type: "open" });
  }

  send(payload) {
    if (this.readyState !== FakeWebSocket.OPEN) {
      throw new Error("socket is not open");
    }
    this.sent.push(JSON.parse(payload));
  }

  respond(id, result) {
    this.onmessage?.({ data: JSON.stringify({ id, result }) });
  }

  respondWithError(id, error) {
    this.onmessage?.({ data: JSON.stringify({ id, error }) });
  }

  respondRaw(data) {
    this.onmessage?.({ data });
  }

  emitError(error) {
    this.onerror?.({ error, message: error.message, type: "error" });
  }

  remoteClose(code = 1006, reason = "abnormal closure") {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code, reason, wasClean: false, type: "close" });
  }

  close() {
    this.closeCalls += 1;
    if (this.readyState === FakeWebSocket.CLOSED) return;
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code: 1000, reason: "", wasClean: true, type: "close" });
  }
}

async function openFakeSession({ commandTimeoutMs = 100, evaluateTimeoutMs = 100 } = {}) {
  FakeWebSocket.reset();
  const session = new CdpSession(LOOPBACK_SOCKET_URL, {
    WebSocketImpl: FakeWebSocket,
    commandTimeoutMs,
    evaluateTimeoutMs,
  });
  const opening = session.open();
  const socket = FakeWebSocket.instances[0];

  assert.ok(socket, "open() should construct a WebSocket");
  assert.equal(socket.url, LOOPBACK_SOCKET_URL);
  socket.open();
  assert.deepEqual(
    socket.sent.map(({ method }) => method),
    ["Runtime.enable", "Page.enable"],
  );
  for (const { id } of socket.sent) socket.respond(id, {});
  await opening;

  return { session, socket };
}

test("keeps all loopback-debuggable page candidates for strict product classification", () => {
  const targetB = rendererTarget({
    id: "target-b",
    webSocketDebuggerUrl: "ws://127.0.0.1:9341/devtools/page/target-b",
  });
  const targetA = rendererTarget();
  const inputs = [
    targetB,
    null,
    "not a target",
    rendererTarget({ id: "worker", type: "worker" }),
    rendererTarget({ id: "web", url: "https://example.com" }),
    rendererTarget({ id: "missing-socket", webSocketDebuggerUrl: "" }),
    rendererTarget({
      id: "remote-socket",
      webSocketDebuggerUrl: "ws://192.0.2.10:9341/devtools/page/remote",
    }),
    targetA,
  ];

  const forward = filterRendererTargets(inputs);
  const reversed = filterRendererTargets([...inputs].reverse());

  assert.deepEqual(forward.map(({ id }) => id), ["target-a", "target-b", "web"]);
  assert.deepEqual(reversed.map(({ id }) => id), ["target-a", "target-b", "web"]);
  assert.deepEqual(inputs[0], targetB, "filtering should not mutate target objects");
});

test("prefers the fixed IPv4 loopback endpoint when it is available", async () => {
  const calls = [];
  const targets = await fetchRendererTargets(9341, {
    fetchImpl: async (...args) => {
      calls.push(args);
      return okResponse([rendererTarget()]);
    },
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "http://127.0.0.1:9341/json/list");
  assert.equal(calls[0][1].redirect, "error");
  assert.ok(calls[0][1].signal instanceof AbortSignal);
  assert.deepEqual(targets.map(({ id }) => id), ["target-a"]);
});

test("discovers IPv6-only CDP and binds returned sockets to that exact address and port", async () => {
  const calls = [];
  const ipv6 = rendererTarget({ webSocketDebuggerUrl: "ws://[::1]:9341/devtools/page/target-a" });
  const targets = await fetchRendererTargets(9341, {
    fetchImpl: async (url, options) => {
      calls.push(url);
      assert.equal(options.redirect, "error");
      if (url.startsWith("http://127.0.0.1:")) throw new Error("ECONNREFUSED");
      return okResponse([ipv6, rendererTarget(), rendererTarget({
        id: "wrong-port", webSocketDebuggerUrl: "ws://[::1]:9444/devtools/page/wrong-port",
      })]);
    },
  });
  assert.deepEqual(calls, ["http://127.0.0.1:9341/json/list", "http://[::1]:9341/json/list"]);
  assert.deepEqual(targets, [ipv6]);
  assert.doesNotThrow(() => new CdpSession(ipv6.webSocketDebuggerUrl, { WebSocketImpl: FakeWebSocket }));
});

test("IPv6 support still rejects wildcard, mapped, remote and DNS debugger sockets", () => {
  for (const host of ["[::]", "[::ffff:127.0.0.1]", "[2001:db8::1]", "localhost", "127.1"]) {
    assert.throws(() => new CdpSession(`ws://${host}:9341/devtools/page/target-a`), /127\.0\.0\.1/);
  }
});

test("a reachable invalid IPv4 endpoint does not fail over to another discovery origin", async () => {
  let calls = 0;
  await assert.rejects(fetchRendererTargets(9341, { fetchImpl: async () => {
    calls++;
    return { ok: false, status: 403, statusText: "Forbidden" };
  } }), /403/);
  assert.equal(calls, 1);
});

test("discovery accepts only page sockets on the same verified CDP port", async () => {
  const targets = await fetchRendererTargets(9341, {
    fetchImpl: async () => okResponse([
      rendererTarget(),
      rendererTarget({
        id: "other-port",
        webSocketDebuggerUrl: "ws://127.0.0.1:9444/devtools/page/other-port",
      }),
      rendererTarget({
        id: "browser-socket",
        webSocketDebuggerUrl: "ws://127.0.0.1:9341/devtools/browser/browser-a",
      }),
      rendererTarget({
        id: "query-socket",
        webSocketDebuggerUrl: "ws://127.0.0.1:9341/devtools/page/query?redirect=1",
      }),
    ]),
  });
  assert.deepEqual(targets.map(({ id }) => id), ["target-a"]);
});

test("discovery rejects oversized streamed bodies and target floods", async () => {
  const oversized = new Uint8Array(1024 * 1024 + 1);
  oversized.fill(0x20);
  await assert.rejects(fetchRendererTargets(9341, {
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      statusText: "OK",
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(oversized);
          controller.close();
        },
      }),
    }),
  }), /discovery.*body.*large|1048576/i);

  await assert.rejects(fetchRendererTargets(9341, {
    fetchImpl: async () => okResponse(Array.from({ length: 257 }, (_, index) => rendererTarget({
      id: `target-${index}`,
      webSocketDebuggerUrl: `ws://127.0.0.1:9341/devtools/page/target-${index}`,
    }))),
  }), /target.*256|too many/i);
});

test("renderer discovery times out a fetch that never settles", async () => {
  await assert.rejects(
    fetchRendererTargets(9341, {
      timeoutMs: 10,
      fetchImpl: async () => new Promise(() => {}),
    }),
    /discovery.*timed out.*10ms/i,
  );
});

test("renderer discovery times out a JSON body that never settles", async () => {
  await assert.rejects(
    fetchRendererTargets(9341, {
      timeoutMs: 10,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => new Promise(() => {}),
      }),
    }),
    /discovery.*timed out.*10ms/i,
  );
});

test("rejects invalid renderer discovery ports before fetching", async () => {
  const invalidPorts = [1023, 65536, 9341.5, "9341", Number.NaN, null];

  for (const port of invalidPorts) {
    let called = false;
    await assert.rejects(
      fetchRendererTargets(port, {
        fetchImpl: async () => {
          called = true;
          return okResponse([]);
        },
      }),
      /port.*integer.*1024.*65535/i,
    );
    assert.equal(called, false);
  }
});

test("rejects non-ok renderer discovery responses", async () => {
  await assert.rejects(
    fetchRendererTargets(9341, {
      fetchImpl: async () => ({
        ok: false,
        status: 503,
        statusText: "Service Unavailable",
        json: async () => [],
      }),
    }),
    /503.*Service Unavailable/,
  );
});

test("rejects malformed renderer discovery JSON", async () => {
  await assert.rejects(
    fetchRendererTargets(9341, {
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => {
          throw new SyntaxError("Unexpected token");
        },
      }),
    }),
    /malformed.*Unexpected token/i,
  );

  await assert.rejects(
    fetchRendererTargets(9341, {
      fetchImpl: async () => okResponse({ targets: [] }),
    }),
    /malformed.*array/i,
  );
});

test("polling recovers from discovery errors and empty target lists", async () => {
  let attempt = 0;
  const sleeps = [];
  const targets = await waitForRendererTargets(9341, {
    timeoutMs: 50,
    pollMs: 10,
    fetchImpl: async () => {
      attempt += 1;
      if (attempt === 1) throw new Error("connection refused");
      if (attempt === 2) return okResponse([]);
      return okResponse([rendererTarget()]);
    },
    sleep: async (milliseconds) => {
      sleeps.push(milliseconds);
    },
  });

  assert.equal(attempt, 3);
  assert.deepEqual(sleeps, [10]);
  assert.deepEqual(targets.map(({ id }) => id), ["target-a"]);
});

test("polling timeout reports the last discovery error", async () => {
  let attempt = 0;
  let lastDiscoveryError;

  await assert.rejects(
    waitForRendererTargets(9341, {
      timeoutMs: 20,
      pollMs: 10,
      fetchImpl: async () => {
        attempt += 1;
        lastDiscoveryError = new Error(`connection refused on attempt ${attempt}`);
        throw lastDiscoveryError;
      },
      sleep: async () => {},
    }),
    (error) => {
      assert.match(error.message, /timed out.*20ms.*connection refused/i);
      assert.match(error.cause?.message ?? "", /connection refused/i);
      assert.ok(error.message.includes(lastDiscoveryError.message));
      assert.equal(error.cause?.cause, lastDiscoveryError);
      return true;
    },
  );

  // The wall-clock deadline can shorten a polling round or dual-stack fallback.
  // Its contract is a timeout carrying the last failure, not a fixed fetch count.
  assert.ok(attempt > 0);
});

test("CdpSession refuses non-loopback debugger sockets", () => {
  assert.throws(
    () => new CdpSession("ws://192.0.2.10:9341/devtools/page/remote"),
    /127\.0\.0\.1/,
  );
  assert.throws(
    () => new CdpSession("ws://127.0.0.1:9341/devtools/browser/browser-a"),
    /devtools.*page/i,
  );
});

test("open enables the Runtime and Page domains", async () => {
  const { session } = await openFakeSession();
  session.close();
});

test("open can skip optional event domains for direct renderer evaluation", async () => {
  FakeWebSocket.reset();
  const session = new CdpSession(LOOPBACK_SOCKET_URL, {
    WebSocketImpl: FakeWebSocket,
    enableDomains: false,
  });
  const opening = session.open();
  const socket = FakeWebSocket.instances[0];
  socket.open();
  await opening;
  assert.deepEqual(socket.sent, []);
  session.close();
});

test("open retries timed-out domain enables on the same socket", async () => {
  FakeWebSocket.reset();
  const originalSend = FakeWebSocket.prototype.send;
  FakeWebSocket.prototype.send = function sendWithoutInitialReplies(payload) {
    originalSend.call(this, payload);
    if (this.sent.length === 2) {
      FakeWebSocket.prototype.send = originalSend;
    }
  };
  try {
  const session = new CdpSession(LOOPBACK_SOCKET_URL, {
    WebSocketImpl: FakeWebSocket,
    enableTimeoutMs: 10,
    enableAttempts: 3,
    enableRetryDelayMs: 1,
  });
  const opening = session.open();
  const socket = FakeWebSocket.instances[0];
  socket.open();
  const until = async () => {
    const deadline = Date.now() + 1000;
    while (socket.sent.length < 4 && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 1));
    }
  };
  await until();
  assert.deepEqual(socket.sent.map(({ method }) => method), [
    "Runtime.enable", "Page.enable", "Runtime.enable", "Page.enable",
  ]);
  for (const { id } of socket.sent.slice(2)) socket.respond(id, {});
  await opening;
  session.close();
  } finally { FakeWebSocket.prototype.send = originalSend; }
});

test("open preserves a non-timeout enable failure without retrying", async () => {
  FakeWebSocket.reset();
  let releaseFirstAttempt;
  const firstAttempt = new Promise(resolve => { releaseFirstAttempt = resolve; });
  const session = new CdpSession(LOOPBACK_SOCKET_URL, {
    WebSocketImpl: FakeWebSocket,
    enableTimeoutMs: 100,
    enableAttempts: 3,
    sleep: async milliseconds => {
      if (milliseconds === 100) await firstAttempt;
    },
  });
  const opening = session.open();
  const socket = FakeWebSocket.instances[0];
  socket.open();
  const pending = new Map();
  for (const { id, method } of [...socket.sent]) pending.set(id, method);
  const rejectOpening = assert.rejects(opening, /Runtime\.enable.*enable denied/);
  for (const [id, method] of pending) {
    if (method === "Runtime.enable") socket.respondWithError(id, { code: -32000, message: "enable denied" });
    else socket.respond(id, {});
  }
  await new Promise(resolve => setImmediate(resolve));
  releaseFirstAttempt();
  await rejectOpening;
  assert.deepEqual(socket.sent.map(({ method }) => method), ["Runtime.enable", "Page.enable"]);
});

test("open times out a stalled WebSocket connection and closes it", async () => {
  FakeWebSocket.reset();
  const session = new CdpSession(LOOPBACK_SOCKET_URL, {
    WebSocketImpl: FakeWebSocket,
    connectTimeoutMs: 10,
  });
  const opening = session.open();
  const socket = FakeWebSocket.instances[0];

  await assert.rejects(opening, /WebSocket.*connect.*timed out.*10ms/i);
  assert.equal(socket.closeCalls, 1);
  assert.equal(socket.readyState, FakeWebSocket.CLOSED);
});

test("correlates out-of-order command responses with numeric IDs", async () => {
  const { session, socket } = await openFakeSession();
  const first = session.send("Test.first", { value: 1 });
  const second = session.send("Test.second", { value: 2 });
  const [firstRequest, secondRequest] = socket.sent.slice(-2);

  assert.equal(typeof firstRequest.id, "number");
  assert.equal(typeof secondRequest.id, "number");
  assert.notEqual(firstRequest.id, secondRequest.id);
  socket.respond(secondRequest.id, { value: "second" });
  socket.respond(firstRequest.id, { value: "first" });

  assert.deepEqual(await first, { value: "first" });
  assert.deepEqual(await second, { value: "second" });
  session.close();
});

test("times out an individual command", async () => {
  const { session } = await openFakeSession({ commandTimeoutMs: 100 });

  await assert.rejects(
    session.send("Slow.command", {}, { timeoutMs: 10 }),
    (error) => {
      assert.match(error.message, /Slow\.command.*timed out.*10ms/i);
      assert.equal(error.cdpMethod, "Slow.command");
      assert.equal(error.kind, "timeout");
      return true;
    },
  );
  session.close();
});

test("renderer evaluation has its own longer default budget than commands", async () => {
  const { session } = await openFakeSession();
  const evaluated = session.evaluate("new Promise(() => {})");
  await assert.rejects(evaluated, /Runtime\.evaluate.*timed out.*100ms/i);
  session.close();
});

test("propagates CDP command errors with their code and data", async () => {
  const { session, socket } = await openFakeSession();
  const command = session.send("Page.navigate", { url: "app://codex/settings" });
  const request = socket.sent.at(-1);
  socket.respondWithError(request.id, {
    code: -32000,
    message: "Navigation failed",
    data: "renderer unavailable",
  });

  await assert.rejects(command, (error) => {
    assert.match(error.message, /Page\.navigate.*Navigation failed/);
    assert.equal(error.code, -32000);
    assert.equal(error.data, "renderer unavailable");
    return true;
  });
  session.close();
});

test("evaluate awaits promises, returns values, and requests by-value results", async () => {
  const { session, socket } = await openFakeSession();
  const evaluated = session.evaluate("Promise.resolve(42)");
  const request = socket.sent.at(-1);

  assert.equal(request.method, "Runtime.evaluate");
  assert.deepEqual(request.params, {
    expression: "Promise.resolve(42)",
    awaitPromise: true,
    returnByValue: true,
  });
  socket.respond(request.id, {
    result: { type: "number", value: 42 },
  });

  assert.equal(await evaluated, 42);
  session.close();
});

test("evaluate propagates Runtime exception details", async () => {
  const { session, socket } = await openFakeSession();
  const evaluated = session.evaluate("Promise.reject(new Error(\"boom\"))");
  const request = socket.sent.at(-1);
  const exceptionDetails = {
    text: "Uncaught (in promise)",
    exception: {
      type: "object",
      subtype: "error",
      description: "Error: boom",
    },
  };
  socket.respond(request.id, {
    result: {
      type: "object",
      subtype: "error",
      description: "Error: boom",
    },
    exceptionDetails,
  });

  await assert.rejects(evaluated, (error) => {
    assert.match(error.message, /Runtime\.evaluate.*Error: boom/);
    assert.deepEqual(error.exceptionDetails, exceptionDetails);
    return true;
  });
  session.close();
});

test("socket close rejects every pending command", async () => {
  const { session, socket } = await openFakeSession();
  const first = session.send("Page.reload");
  const second = session.send("Runtime.getIsolateId");

  socket.remoteClose(1006, "renderer gone");

  await assert.rejects(first, /closed.*1006.*renderer gone/i);
  await assert.rejects(second, /closed.*1006.*renderer gone/i);
  await assert.rejects(session.send("Page.reload"), /closed/i);
});

test("socket errors reject every pending command", async () => {
  const { session, socket } = await openFakeSession();
  const command = session.send("Page.reload");

  socket.emitError(new Error("socket exploded"));

  await assert.rejects(command, /socket exploded/i);
});

test("an oversized CDP message closes the session before JSON parsing", async () => {
  const { session, socket } = await openFakeSession();
  const command = session.send("Runtime.getIsolateId");
  socket.respondRaw(" ".repeat(1024 * 1024 + 1));
  await assert.rejects(command, /message.*1048576|message.*large/i);
  assert.equal(socket.closeCalls, 1);
});

test("dispatches CDP events and notifies close listeners exactly once", async () => {
  const { session, socket } = await openFakeSession();
  const events = [];
  const closes = [];
  const removeLoad = session.on("Page.loadEventFired", (params) => events.push(params));
  session.on("Page.loadEventFired", () => { throw new Error("listener failures must stay isolated"); });
  const removeClose = session.onClose((error) => closes.push(error.message));
  assert.equal(typeof removeLoad, "function");
  assert.equal(typeof removeClose, "function");

  socket.onmessage({
    data: JSON.stringify({ method: "Page.loadEventFired", params: { timestamp: 42 } }),
  });
  socket.onmessage({ data: JSON.stringify({ method: "Runtime.executionContextDestroyed" }) });
  assert.deepEqual(events, [{ timestamp: 42 }]);

  removeLoad();
  socket.onmessage({
    data: JSON.stringify({ method: "Page.loadEventFired", params: { timestamp: 43 } }),
  });
  assert.deepEqual(events, [{ timestamp: 42 }]);

  socket.remoteClose(1006, "renderer gone");
  assert.equal(closes.length, 1);
  assert.match(closes[0], /closed.*1006.*renderer gone/i);
  session.close();
  assert.equal(closes.length, 1);
});

test("close is idempotent", async () => {
  const { session, socket } = await openFakeSession();

  session.close();
  session.close();

  assert.equal(socket.closeCalls, 1);
});
