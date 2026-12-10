import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { constants as fsConstants, createReadStream, createWriteStream } from "node:fs";
import { copyFile, lstat, mkdir, open, readFile, readdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { nativeRuntimeDigest } from "./build-windows-native-runtime.mjs";
import { readWindowsNativeRuntimeManifest } from "../src/windows-native-runtime.mjs";
import yazl from "yazl";

const run = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
if (process.platform !== "win32" || process.arch !== "x64") throw new Error("此构建入口需要 Windows x64 和 Node.js 22+。");
const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const version = pkg.forkVersion.replace(/-local$/, "");
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("forkVersion 必须含有效版本号。");
const buildRoot = join(root, ".inspection", "windows-exe-build-" + randomUUID());
await mkdir(buildRoot, { recursive: true });
try {
const output = join(root, "output");
await mkdir(output, { recursive: true });
// Keep the delivery folder scoped to this version. Older artifacts remain
// recoverable as acceptance evidence instead of accumulating beside the EXE.
const supersededRoot = join(root, ".inspection", "superseded-" + new Date().toISOString().replace(/[:.]/g, "-"));
const superseded = [];
const generatedScreenshotNames = new Set([
  "heige-codex-skin-studio.skill",
  "README-FORK.txt",
  "xiaox-exe-ui-test.png",
  "xiaox-exe-ui-test-library.png",
  "xiaox-exe-ui-test-workbuddy.png",
  "xiaox-exe-ui-test-workbuddy-library.png",
  "xiaox-exe-ui-test-updates.png",
  "xiaox-exe-ui-test-about.png",
  "XIAOX-WORKBUDDY-KEEPER-LIVE.jpg",
  "xiaox-live-background-final-exe.jpg",
  "xiaox-workbuddy-live-final-exe.jpg",
]);
const compiler = join(process.env.SystemRoot || "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
const nativeLauncher = join(buildRoot, "XiaoxCodexLauncher.exe");
const nativeController = join(buildRoot, "XiaoxCodexController.exe");
const nativeWorkBuddyLauncher = join(buildRoot, "XiaoxWorkBuddyLauncher.exe");
const nativeManifest = await readWindowsNativeRuntimeManifest(root);
const digestFile = async (path) => {
  const hash = createHash("sha256");
  for await (const bytes of createReadStream(path)) hash.update(bytes);
  return hash.digest("hex");
};
try {
  await run(compiler, ["/nologo", "/langversion:5", "/codepage:65001", "/target:winexe", "/platform:x64", "/optimize+", "/utf8output", "/out:" + nativeLauncher,
    "/r:System.Windows.Forms.dll", "/win32icon:" + join(root, "assets", "xiaox", "studio.ico"),
    join(root, "native", "windows-manager", "CodexSkinLauncher.cs")], { cwd: root, maxBuffer: 1024 * 1024, timeout: 60_000 });
  await run(compiler, ["/nologo", "/langversion:5", "/codepage:65001", "/target:winexe", "/platform:x64", "/optimize+", "/utf8output", "/out:" + nativeController,
    "/win32icon:" + join(root, "assets", "xiaox", "studio.ico"),
    join(root, "native", "windows-manager", "XiaoxCodexController.cs")], { cwd: root, maxBuffer: 1024 * 1024, timeout: 60_000 });
  await run(compiler, ["/nologo", "/langversion:5", "/codepage:65001", "/target:winexe", "/platform:x64", "/optimize+", "/utf8output", "/out:" + nativeWorkBuddyLauncher,
    "/r:System.Windows.Forms.dll", "/win32icon:" + join(root, "assets", "xiaox", "studio.ico"),
    join(root, "native", "windows-manager", "WorkBuddySkinLauncher.cs")], { cwd: root, maxBuffer: 1024 * 1024, timeout: 60_000 });
  const packagedWorkBuddy = await readFile(join(root, "runtime", "XiaoxWorkBuddyLauncher.exe"));
  const compiledWorkBuddy = await readFile(nativeWorkBuddyLauncher);
  if (nativeRuntimeDigest(packagedWorkBuddy, "XiaoxWorkBuddyLauncher.exe") !== nativeRuntimeDigest(compiledWorkBuddy, "XiaoxWorkBuddyLauncher.exe")) {
    throw new Error("Windows 原生启动器与 C# 源码不一致：XiaoxWorkBuddyLauncher.exe。请先运行 node scripts/build-windows-native-runtime.mjs 重新生成并提交内置资产。");
  }
  await writeFile(nativeWorkBuddyLauncher, packagedWorkBuddy);
  for (const [name, candidate] of [["XiaoxCodexLauncher.exe", nativeLauncher], ["XiaoxCodexController.exe", nativeController]]) {
    const expected = nativeManifest.files.find((entry) => entry.name === name);
    const packaged = await readFile(join(root, "runtime", name));
    const compiledBytes = await readFile(candidate);
    if (
      packaged.length !== expected.size
      || await digestFile(join(root, "runtime", name)) !== expected.sha256
      || nativeRuntimeDigest(packaged, name) !== nativeRuntimeDigest(compiledBytes, name)
    ) {
      throw new Error(`Windows 原生启动器与 C# 源码不一致：${name}。请先运行 node scripts/build-windows-native-runtime.mjs 重新生成并提交内置资产。`);
    }
    await writeFile(candidate, packaged);
  }
} catch (error) { throw new Error((error.stdout || "") + (error.stderr || "") + error.message); }
const verificationPath = join(output, "WINDOWS-EXE-VERIFICATION.json");
const pendingVerificationPath = join(output, `.WINDOWS-EXE-VERIFICATION.${randomUUID()}.tmp`);
try {
  await writeFile(pendingVerificationPath, JSON.stringify({ schemaVersion: 1, checkedAt: new Date().toISOString(), ok: false,
    version, reason: "EXE build started; rerun package and runtime verification before treating it as released." }, null, 2) + "\n", { flag: "wx" });
  await rename(pendingVerificationPath, verificationPath);
} finally { await rm(pendingVerificationPath, { force: true }); }
const entries = [];
const names = new Set();
async function addFile(source, destination) {
  const info = await lstat(source);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error("打包源必须是普通文件：" + source);
  if (!/^[\x20-\x7e]+$/.test(destination) || destination.includes("\\") || destination.split("/").some((part) => !part || part === "." || part === "..")) throw new Error("无效包路径：" + destination);
  if (names.has(destination.toLowerCase())) throw new Error("包路径重复：" + destination);
  names.add(destination.toLowerCase());
  entries.push({ source, path: destination, size: info.size, sha256: await digestFile(source) });
}
async function addTree(source, destination) {
  const info = await lstat(source);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("打包目录不能是链接：" + source);
  for (const entry of (await readdir(source, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name, "en"))) {
    if (entry.isSymbolicLink()) throw new Error("打包目录包含链接：" + entry.name);
    const from = join(source, entry.name), to = destination + "/" + entry.name;
    if (entry.isDirectory()) await addTree(from, to);
    else await addFile(from, to);
  }
}

for (const path of ["package.json", "README.md", "LICENSE", "NOTICE.md", "ASSET_PROVENANCE.md", "docs/xiaox-studio.md", "docs/update-control.md"]) await addFile(join(root, path), path);
for (const path of ["src", "scripts/windows", "themes", "custom-pet", "assets/launcher", "assets/windows-previews", "assets/xiaox", "runtime/webp"]) await addTree(join(root, path), path);
const node = await realpath(process.execPath);
await addFile(node, "runtime/node.exe");
await addFile(nativeLauncher, "runtime/XiaoxCodexLauncher.exe");
await addFile(nativeController, "runtime/XiaoxCodexController.exe");
await addFile(nativeWorkBuddyLauncher, "runtime/XiaoxWorkBuddyLauncher.exe");
await addFile(join(root, "runtime", "windows-native.json"), "runtime/windows-native.json");
const webpSource = JSON.parse(await readFile(join(root, "runtime", "webp", "source.json"), "utf8"));
if (webpSource.version !== "1.6.0" || webpSource.platform !== "windows-x64"
  || await digestFile(join(root, "runtime", "webp", "dwebp.exe")) !== webpSource.binarySha256
  || await digestFile(join(root, "runtime", "webp", "COPYING.libwebp.txt")) !== webpSource.licenseSha256
  || await digestFile(join(root, "runtime", "webp", "PATENTS.libwebp.txt")) !== webpSource.patentsSha256) {
  throw new Error("WebP 预览运行时及许可证与官方来源记录不匹配。");
}
const nodeLicense = join(root, "native", "windows-manager", "runtime-licenses", "Node-LICENSE.txt");
const licenseSource = JSON.parse(await readFile(join(dirname(nodeLicense), "Node-LICENSE.source.json"), "utf8"));
if (process.version !== "v" + licenseSource.version || await digestFile(nodeLicense) !== licenseSource.licenseSha256) throw new Error("内嵌 Node 版本与已取得的完整许可证不匹配，请先更新许可证及来源记录。");
await addFile(nodeLicense, "runtime/LICENSE.node.txt");
await addFile(join(dirname(nodeLicense), "Node-LICENSE.source.json"), "runtime/LICENSE.node.source.json");
const npmRoot = join(dirname(node), "node_modules", "npm");
const npmPkg = JSON.parse(await readFile(join(npmRoot, "package.json"), "utf8"));
if (npmPkg.name !== "npm") throw new Error("无法定位完整 npm 运行目录。");
const npmrc = await readFile(join(npmRoot, "npmrc"), "utf8");
if (!/^prefix=\$\{APPDATA\}[\\/]npm\s*$/m.test(npmrc)) throw new Error("npmrc 未保留当前用户的 Windows 全局安装前缀。");
await addTree(npmRoot, "runtime/node_modules/npm");
entries.sort((a, b) => a.path.localeCompare(b.path, "en"));
const manifest = { schemaVersion: 1, version, files: entries.map(({ path, size, sha256 }) => ({ path, size, sha256 })) };
const manifestFile = join(buildRoot, "payload.manifest.json");
await writeFile(manifestFile, JSON.stringify(manifest));
const archiveFile = join(buildRoot, "payload.zip");
const archive = new yazl.ZipFile();
const writing = pipeline(archive.outputStream, createWriteStream(archiveFile, { flags: "wx" }));
for (const entry of entries) archive.addFile(entry.source, entry.path, { mtime: new Date("2000-01-01T00:00:00.000Z"), mode: 0o100644, compress: true });
archive.end();
await writing;
const payloadSha256 = await digestFile(archiveFile);
const infoFile = join(buildRoot, "BuildInfo.g.cs");
await writeFile(infoFile, "namespace HeiGe.WindowsManager { internal static class BuildInfo { internal const string Version = \"" + version + "\"; internal const string NodeVersion = \"" + process.version + "\"; internal const string PayloadSha256 = \"" + payloadSha256 + "\"; } }\n");
const name = "Xiaox-Codex-Skin-Studio-" + version + "-win-x64.exe";
const candidate = join(buildRoot, name);
const args = ["/nologo", "/langversion:5", "/codepage:65001", "/target:winexe", "/platform:x64", "/optimize+", "/utf8output", "/out:" + candidate,
  "/win32manifest:" + join(root, "native", "windows-manager", "app.manifest"),
  "/win32icon:" + join(root, "assets", "xiaox", "studio.ico"),
  "/r:System.Windows.Forms.dll", "/r:System.Drawing.dll", "/r:System.Web.Extensions.dll", "/r:System.IO.Compression.dll", "/r:System.IO.Compression.FileSystem.dll",
  "/resource:" + archiveFile + ",payload.zip", "/resource:" + manifestFile + ",payload.manifest.json",
  join(root, "native", "windows-manager", "Program.cs"), join(root, "native", "windows-manager", "ManagerForm.cs"), join(root, "native", "windows-manager", "StudioThemePanel.cs"), join(root, "native", "windows-manager", "CommunityThemePanel.cs"), infoFile];
try {
  const result = await run(compiler, args, { cwd: root, maxBuffer: 2 * 1024 * 1024, timeout: 60000 });
  if (result.stdout.trim()) console.log(result.stdout.trim());
} catch (error) { throw new Error((error.stdout || "") + (error.stderr || "") + error.message); }
const candidateInfo = await stat(candidate);
const header = Buffer.alloc(2);
const candidateHandle = await open(candidate, "r");
let headerBytes;
try { ({ bytesRead: headerBytes } = await candidateHandle.read(header, 0, header.length, 0)); }
finally { await candidateHandle.close(); }
if (candidateInfo.size < header.length || headerBytes !== header.length || header.toString("ascii") !== "MZ") throw new Error("编译结果不是有效 PE 文件。");
// Do not disturb the last usable delivery until its replacement has compiled
// and passed PE validation. Failed builds must leave existing output untouched.
for (const entry of await readdir(output, { withFileTypes: true })) {
  if (!entry.isFile() || entry.isSymbolicLink()) continue;
  const oldVersion = /^Xiaox-Codex-Skin-Studio-(\d+\.\d+\.\d+)-win-x64\.exe(?:\.sha256\.txt)?$/.exec(entry.name)?.[1];
  const oldScreenshot = generatedScreenshotNames.has(entry.name);
  if (!(oldVersion && oldVersion !== version) && !oldScreenshot) continue;
  await mkdir(supersededRoot, { recursive: true });
  await rename(join(output, entry.name), join(supersededRoot, entry.name));
  superseded.push(entry.name);
}
const destination = join(output, name);
const stagedExe = join(output, `.${name}.${randomUUID()}.tmp`);
const stagedHash = stagedExe + ".sha256.txt";
const stagedBuild = join(output, `.WINDOWS-EXE-BUILD.${randomUUID()}.tmp`);
try {
  await copyFile(candidate, stagedExe, fsConstants.COPYFILE_EXCL);
  const sha256 = await digestFile(stagedExe);
  const stagedInfo = await stat(stagedExe);
  if (stagedInfo.size !== candidateInfo.size) throw new Error("暂存 EXE 大小与编译结果不一致。");
  const build = { product: pkg.displayName, version, upstream: pkg.upstream, platform: "win-x64", exe: name, size: candidateInfo.size, sha256, payloadSha256, files: entries.length, nodeVersion: process.version, npmVersion: npmPkg.version, nodeLicenseSha256: licenseSource.licenseSha256, nodeLicenseSource: licenseSource.sourceUrl, iconSha256: await digestFile(join(root, "assets", "xiaox", "studio.ico")), webpDecoderVersion: webpSource.version, webpDecoderSha256: webpSource.binarySha256, skinProducts: ["codex", "workbuddy"], communityOrigin: "https://api.dreamskin.cc", productionDependencies: "embedded Node.js, npm and libwebp; Windows .NET Framework 4.8 and WIC", authenticodeSigned: false };
  await writeFile(stagedHash, sha256 + "  " + name + "\n", { flag: "wx" });
  await writeFile(stagedBuild, JSON.stringify(build, null, 2) + "\n", { flag: "wx" });
  // Each published file is replaced atomically; metadata is last so an interrupted
  // publish is detectable as a checksum mismatch instead of a partial executable.
  await rename(stagedExe, destination);
  await rename(stagedHash, destination + ".sha256.txt");
  await rename(stagedBuild, join(output, "WINDOWS-EXE-BUILD.json"));
  console.log(JSON.stringify({ ok: true, ...build, output: destination }, null, 2));
  if (superseded.length) console.log(JSON.stringify({ supersededArtifacts: superseded.length, archive: supersededRoot }));
} finally {
  await Promise.all([stagedExe, stagedHash, stagedBuild].map((path) => rm(path, { force: true })));
}
} finally {
  await rm(buildRoot, { recursive: true, force: true });
}
