// Explicit integration check; writes only an isolated directory in .inspection.
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createStudioServices } from "../src/studio-services.mjs";
import { loadTheme } from "../src/theme-schema.mjs";

if (!process.argv.includes("--live")) throw new Error("Use --live to opt in to the read-only community API smoke test");
const inspection = fileURLToPath(new URL("../.inspection/", import.meta.url));
await mkdir(inspection, { recursive: true });
const root = await realpath(await mkdtemp(join(inspection, "community-smoke-")));
const paths = { stateRoot: root, userThemesRoot: join(root, "themes") };
const services = await createStudioServices({ paths });
try {
  const list = await services.request({ action: "community-list", params: { q: "", sort: "popular", offset: 0 } });
  const item = list.items.find((candidate) => candidate.sha256);
  if (!item) throw new Error("No digest-verified package available");
  const preview = await services.request({ action: "community-preview", params: { id: item.id } });
  const installed = await services.request({ action: "community-install", params: { id: item.id } });
  const loaded = await loadTheme(join(paths.userThemesRoot, installed.id));
  const stored = JSON.parse(await readFile(join(loaded.root, "theme.json"), "utf8"));
  if (stored.provenance.sha256 !== item.sha256 || stored.provenance.license !== preview.license) throw new Error("Source attribution was not preserved");
  const result = { ok: true, total: list.total, sourcePackageId: item.id, nativeThemeId: installed.id, name: loaded.manifest.name, sourceSha256: item.sha256, author: stored.provenance.author, license: stored.provenance.license, writesConfinedTo: root, realClientModified: false };
  await writeFile(join(inspection, "community-smoke-result.json"), JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify(result, null, 2));
} finally { await services.close(); }
