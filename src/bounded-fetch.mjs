// Bound memory while reading, rather than after buffering the entire response.
export async function readResponseBytes(response, maxBytes) {
  const length = response.headers.get("content-length");
  if (length !== null && (!/^(0|[1-9]\d*)$/.test(length) || Number(length) > maxBytes)) {
    await response.body?.cancel().catch(() => {});
    throw new Error("响应大小超过限制或声明无效");
  }
  if (!response.body?.getReader) {
    // Compatibility with injected test transports that only expose text().
    const bytes = Buffer.from(await response.text(), "utf8");
    if (bytes.length > maxBytes) throw new Error("响应超过大小限制");
    return bytes;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error("响应超过大小限制");
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, total);
  } finally { reader.releaseLock(); }
}

export async function fetchBounded(url, { fetchImpl = globalThis.fetch, maxBytes, signal, timeoutMs = 15000 } = {}) {
  const response = await fetchImpl(url, {
    redirect: "error",
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
    headers: { "User-Agent": "HeiGe-Skin-Studio-Fork/1", Accept: "application/json, application/zip, application/octet-stream" },
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`服务返回 HTTP ${response.status}`);
  }
  return readResponseBytes(response, maxBytes);
}
