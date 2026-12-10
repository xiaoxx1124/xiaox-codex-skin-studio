import { randomUUID } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { link, open, rename, unlink } from "node:fs/promises";

export async function syncDirectory(path) {
  if (process.platform === "win32") return;
  const handle = await open(path, fsConstants.O_RDONLY);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export function createDurableWrite(ensurePrivateParent) {
  return async function durableWrite(path, value, { exclusive = false } = {}) {
    const parent = await ensurePrivateParent(path);
    const temporary = `${path}.next.${process.pid}.${randomUUID()}`;
    let handle;
    try {
      handle = await open(temporary, "wx", 0o600);
      await handle.writeFile(`${JSON.stringify(value)}\n`, "utf8");
      if (process.platform !== "win32") await handle.chmod(0o600);
      await handle.sync();
      await handle.close();
      handle = undefined;
      if (exclusive) {
        await link(temporary, path);
        await syncDirectory(parent);
        await unlink(temporary);
      } else {
        await rename(temporary, path);
      }
      await syncDirectory(parent);
    } catch (error) {
      await handle?.close().catch(() => {});
      await unlink(temporary).catch(() => {});
      throw error;
    }
  };
}
