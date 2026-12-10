import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { fetchRendererTargets } from "../src/cdp-client.mjs";

test("Node and Windows PowerShell use a real IPv6-only CDP fixture with strict owner checks", { skip: process.platform !== "win32" }, async () => {
  let port;
  const server = createServer((request, response) => {
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify(request.url === "/json/version" ? { Browser: "IPv6 fixture" } : [
      { id: "overlay", type: "page", url: "app://-/index.html?initialRoute=%2Favatar-overlay" },
      { id: "foreign", type: "page", url: "https://example.invalid/index.html" },
      { id: "worker", type: "worker", url: "app://-/index.html" },
      { id: "ipv6-fixture", type: "page", url: "app://-/index.html" },
    ].map(target => ({
      ...target, webSocketDebuggerUrl: `ws://[::1]:${port}/devtools/page/${target.id}`,
    }))));
  });
  try {
    await new Promise((resolve, reject) => { server.once("error", reject); server.listen({ port: 0, host: "::1", ipv6Only: true }, resolve); });
    port = server.address().port;
    const targets = await fetchRendererTargets(port);
    assert.equal(targets.length, 3);
    assert.ok(targets.some(target => target.id === "ipv6-fixture"));
    assert.equal(new URL(targets[0].webSocketDebuggerUrl).hostname, "[::1]");
    const { stdout, stderr } = await promisify(execFile)(
      join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe"),
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File",
        fileURLToPath(new URL("./windows/ipv6-cdp.test.ps1", import.meta.url)), "-Port", String(port)],
      { windowsHide: true, timeout: 30_000, maxBuffer: 1024 * 1024 });
    assert.equal(stderr.trim(), "");
    assert.match(stdout, /10 tests passed/);
  } finally { await new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }); }
});
