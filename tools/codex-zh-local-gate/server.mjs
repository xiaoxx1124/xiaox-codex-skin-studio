import { createServer } from "node:https";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const pfxPath = join(root, "certs", "ab.chatgpt.com.pfx");
const passPath = join(root, "certs", "pfx-password.txt");
const logPath = join(root, "server.log");
const port = Number(process.env.CODEX_ZH_PORT ?? 443);

if (!existsSync(pfxPath) || !existsSync(passPath)) {
  console.error("缺少证书，请先运行 setup.ps1。");
  process.exit(1);
}

const log = (message) => {
  const line = `${new Date().toISOString()} ${message}\n`;
  try { appendFileSync(logPath, line); } catch {}
  process.stdout.write(line);
};

// Statsig 初始化响应：只伪造界面语言开关，其它开关一律保持“无值”，
// 避免让 Codex 误以为别的灰度功能已开放。
const initializePayload = () => {
  const config = {
    value: { enable_i18n: true },
    rule_id: "local-pin",
    secondary_exposures: [],
    is_device_based: false,
  };
  return {
    feature_gates: {
      "72216192": { value: true, rule_id: "local-pin", secondary_exposures: [], id_type: "stableID" },
    },
    dynamic_configs: { "72216192": config },
    layer_configs: {
      "72216192": {
        ...config,
        explicit_parameters: ["enable_i18n"],
        undelegated_secondary_exposures: [],
      },
    },
    param_stores: {},
    has_updates: true,
    time: Date.now(),
  };
};

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
  "Access-Control-Allow-Headers": "*",
  "Access-Control-Allow-Private-Network": "true",
  "Access-Control-Max-Age": "600",
};

const server = createServer(
  {
    pfx: readFileSync(pfxPath),
    passphrase: readFileSync(passPath, "utf8").trim(),
    minVersion: "TLSv1.2",
  },
  (request, response) => {
    const path = (request.url ?? "/").split("?")[0];
    if (request.method === "OPTIONS") {
      response.writeHead(204, cors);
      response.end();
      return;
    }
    if (path === "/v1/initialize") {
      const body = JSON.stringify(initializePayload());
      response.writeHead(200, { ...cors, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
      response.end(body);
      log(`initialize -> 200 (${body.length}B)`);
      return;
    }
    if (path === "/v1/log_event" || path === "/v1/sdk_exception") {
      response.writeHead(200, { ...cors, "Content-Type": "application/json" });
      response.end("{}");
      log(`${path} -> 200`);
      return;
    }
    response.writeHead(200, { ...cors, "Content-Type": "application/json" });
    response.end("{}");
    log(`${path} -> 200 (default)`);
  },
);

server.on("error", (error) => {
  log(`server error: ${error.code ?? ""} ${error.message}`);
  console.error(error.message);
  process.exit(1);
});

server.listen(port, "127.0.0.1", () => {
  log(`local gate listening on https://127.0.0.1:${port}`);
  console.log(`本地语言开关服务已启动：https://ab.chatgpt.com/v1（端口 ${port}）`);
  console.log("这个窗口关掉即停止服务。");
});
