# 0.4.2 修复轮代码审查记录

日期：2026-11-20。对象：当前 Xiaox Codex Skin Studio 工作目录，承接 `0.4.1-local` 的背景不显示反馈。本记录不代表已发布的 0.4.2 安装包，也不以单元测试替代真实 Codex 的换肤验收。

## 结论与发布门槛

本次对更新接管、下载与版本目录、社区主题及 ZIP、图片输入、WorkBuddy 适配、安装恢复及打包缓存路径进行了源代码审查。已修复三个独立的 P2 缺陷，并用隔离测试确认。未在已审查的更新/社区输入路径中确认新的高危执行漏洞；这不是对全部依赖或所有运行环境的安全保证。

背景问题相关的核心结论是：仅验证图片头部尺寸并且执行注入成功，不能证明图片已经解码，也不能证明背景实际可见。背景验收必须包括真实 Codex 渲染器的解码结果、样式结果与屏幕视觉结果；本记录由剩余模块审查子任务维护，真实 Codex 的最终验收须由主任务补入下文。

发布前仍需：

1. 合并背景注入/可见性修复及其他审查子任务结果，运行完整适用测试。
2. 在用户反馈对应的真实 Codex 版本里应用主题，确认图片实际显示，并覆盖重复应用/切换/恢复。
3. 在最终源码上打包，再校验生成 EXE 的版本与哈希。不得把旧包的测试结论移用到新包。

## 已确认并修复

### P2：导入/暂存版本目录后未发布当前版本状态

涉及 `src/managed-updates.mjs`。`listVersions()` 原本同时发布目录以及 `currentVersion`、`latestVersion`、`channel`；`importInstaller()` 和 `stageVersion()` 只写入 `catalog`。在新建管理器后直接导入或暂存，目录里虽然有真实当前版本，顶层目标状态仍可能为 `null`，随后已确认的安装被错误拒绝为“无法确认当前版本，请先手动检查”。

修复：提取 `publishCatalog()`，三条目录入口统一执行既有的状态合并方式。导入/暂存本身仍不会启动安装，安装仍要求可信目录及显式确认。

回归：`test/managed-updates.test.mjs` 增加导入、暂存两种入口的测试，验证当前/最新版本与渠道发布、无隐式安装、随后确认安装成功。管理器测试共 32 项通过。

### P2：Windows 宠物安装在 fsync 阶段错误失败

涉及 `src/pet-installer.mjs`。在 Windows 临时目录内真实复现了两种 `EPERM`：目录句柄不支持所用 fsync 方式；普通文件以只读句柄执行 `FlushFileBuffers` 也会失败。原安装路径因此可能在文件已写入后仍回滚并报错。

修复：Windows 普通文件使用可写句柄执行同步；目录仍使用只读句柄，仅在句柄自身确认是目录且错误属于 Windows 不支持的同步错误时容忍该错误。普通文件同步及其他 I/O 错误仍会抛出，未把同步失败全部忽略。

回归：`test/pet-installer.test.mjs` 增加实际 Windows 临时目录安装及重复安装测试，确认配置选择、清单和 spritesheet 字节。POSIX mode 断言仅在非 Windows 执行，因为 Windows 的 `stat().mode` 不能证明 ACL；文件内容、备份和回滚断言仍在 Windows 执行。管理器与宠物安装合并测试共 47 项通过，0 失败、0 跳过。

### P2：漂移安装树在新版本准备成功之前被删除

涉及继承的 `src/install-transaction.mjs`。当当前用户规范安装位置的 owned tree 出现内容哈希漂移、但结构及所有文件仍通过严格安全扫描时，原恢复逻辑会先删除旧树，再创建 preparation intent 并暂存新树。在后续准备或发布失败时，旧安装无法恢复。

修复：不再删除旧树或重写其 marker。新增明确的 `drifted-owned` 事务旧态，以实际内容摘要和原 marker 摘要共同锁定旧态；仍限定为当前用户规范安装位置。准备期间保留旧树，发布时使用既有的备份重命名协议。回滚严格校验备份后恢复，只有持久化提交完成后才能清理备份。准备后内容或 marker 再变动则拒绝发布，不能覆盖无法确认的旧态。

回归：新增 7 个真实临时文件测试，覆盖 intent 创建后、stage 创建后、源文件读取时的准备故障，journal 创建前、备份重命名后、新树发布后的故障，以及准备后 marker 变更。故障回滚检查原目录 inode、漂移文件内容、原 marker 字节与事务残留清理；成功 heal 的原有测试继续通过。

同时修正该测试文件在 Windows 的两个夹具兼容问题：子进程 ESM import 使用 `file://` URL；POSIX mode 断言只在 POSIX 执行，Windows 仍运行真实互斥、内容与恢复断言。安装事务及外层 journal 测试共 46 项，44 通过、0 失败、2 跳过；跳过项是依赖当前工作目录未包含的历史 Git commit 的原有测试。本轮没有在真实 macOS 安装树执行故障注入。

### 构建路径：降低大文件内存峰值并保护旧产物

涉及 `scripts/build-windows-exe.mjs`。旧构建器将整个约 56 MB 的 EXE 读入 Buffer，只为检查 `MZ` 头和取得大小。现在仅读取两字节头，再通过 `stat` 取长度；交付文件摘要以流式哈希计算。新 EXE、SHA-256 和构建摘要先写到 `output` 同目录的唯一暂存文件，再逐个原子替换，校验记录在构建启动时先标记为未通过、构建摘要最后提交。候选打包目录和未提交的暂存文件在 `finally` 中清理。这样失败时不会把部分写入的 EXE 当成已验收产物，内存峰值也不再随 EXE 文件长度增长。

验证：`node --check scripts/build-windows-exe.mjs` 通过；完整 Windows x64 构建、EXE 自检和双产品 UI smoke test 通过。发布摘要由构建输出与单独的最终验收报告核对 SHA-256。

## 与背景反馈相关的输入/验收缺口

### 图片元数据通过不等于图片可解码

涉及 `src/image-metadata.mjs`、`src/windows-image-preview.mjs` 与背景注入完成条件。审查时 PNG 只需签名、IHDR 及合法尺寸即可通过元数据验证；JPEG/WebP 同样主要读取格式与尺寸信息。PNG/JPEG 预览路径直接返回原字节，只有 WebP 路径调用原生解码器。

隔离复现：内存中构造仅 24 字节的 PNG，包含 PNG 签名、声明长度为 13 的 IHDR 以及 800×600 尺寸，却没有实际像素流或 IEND；元数据验证仍接受为 PNG，预览转换保留原字节。这个结果确认的是“头部合法但像素不可用的输入可进入后续链路”，并不证明它就是本次真实背景故障的唯一原因。

修复验收要求：对实际准备注入的数据 URL 在目标渲染器解码，至少确认解码成功和非零 `naturalWidth`/`naturalHeight`；确认背景层及计算样式可见，失败时不能向用户报告应用成功或覆盖最后已知成功状态。主任务负责最终实现、测试与真实客户端证据。

## 审查覆盖与证据强度

以下“完整阅读”指读取第一方模块及相关路径，不包括反编译第三方二进制。涉及跨模块的结论同时检查了调用点与测试；表内注明的抽查范围不应被表述为逐行审完全部系统。

| 子系统 | 审查的主要文件 | 覆盖重点 |
| --- | --- | --- |
| 策略与管理状态 | `update-policy.mjs`、`managed-updates.mjs`、`update-operation-lock.mjs` | 完整阅读；默认暂停、忽略/固定版本、确认降级、并发队列、取消、租约与状态发布 |
| 目录/下载/安装制品 | `update-catalog.mjs`、`update-download.mjs`、`update-artifacts.mjs`、`update-adapters.mjs` | 完整阅读；固定来源、大小/摘要/签名、临时文件、流限制、导入与安装脚本 |
| 更新保护 | `update-protection.mjs`、`scripts/windows/update-protection.ps1` | 完整阅读主要保护路径；WorkBuddy 源码哈希白名单、缓存位置、ACL 记录与还原、Store 全应用作用域、UAC 同用户约束 |
| 社区主题 | `community-themes.mjs`、`community-zip.mjs`、`windows-studio-community.mjs` | 完整阅读；允许文件集、ID/摘要、解压预算、CRC、中央/本地头一致性、产品隔离；不执行社区 CSS/脚本 |
| 图片与资源限制 | `image-metadata.mjs`、`windows-image-preview.mjs`、`resource-limits.mjs`、`bounded-fetch.mjs` | 完整阅读；输入预算、元数据、WebP 解码器及私有临时作业、精确解码验收缺口 |
| WorkBuddy 换肤 | `windows-workbuddy-skins.mjs`、`skin-css-workbuddy.mjs`、`products.mjs` | 适配及主要 CSS 完整阅读；签名/安装识别、PID/开始时间/进程树、固定本地端口归属、renderer URL、同进程 keeper、修订清理 |
| 安装识别与私有文件 | `installed-app-version.mjs`、`windows-secure-fs.mjs` | 完整阅读；有界 ASAR 读取、产品元数据、Store 版本回退、当前用户 ACL、icacls 回退及 PowerShell 环境 |
| 宠物安装 | `pet-installer.mjs` 及测试 | 完整阅读；持久化、备份、回滚与本轮 Windows 同步修复 |
| 继承 macOS 安装 | `install-transaction.mjs`、`macos-state-root.mjs`、`macos-install-coordinator.mjs` | 安装事务关键验证/准备/发布/回滚路径及生产依赖；state root 完整阅读；修复漂移恢复失败窗口并增加故障测试 |
| 继承 macOS 恢复 | `macos-install-journal.mjs`、`macos-app-repair.mjs`、`macos-launcher-recovery.mjs` | 定向抽查校验与持久化阶段，未声称所有分支逐行覆盖 |
| 打包及原生缓存 | `scripts/build-windows-exe.mjs`、`scripts/skill-package-manifest.json`、`native/windows-manager/Program.cs` | 构建脚本及打包源清单；原生 manifest、缓存、解压和校验方法。原生 UI 全部行为由其他审查任务负责 |

本文件不覆盖主任务/其他子任务负责的全部 Codex 注入实现、原生窗口生命周期与最终视觉结果；最终总报告应合并这些结果后再给出完整状态。

## 已执行测试

本轮测试在 Windows 隔离夹具中执行，不修改真实 Codex/WorkBuddy 安装，不触发真实降级、UAC 保护或更新安装。

```powershell
node --test test/update-policy.test.mjs test/update-download.test.mjs test/update-catalog.test.mjs test/update-artifacts.test.mjs test/community-themes.test.mjs test/community-zip.test.mjs test/image-metadata.test.mjs test/skill-package-runtime-manifest.test.mjs
```

结果：43 通过，0 失败，0 跳过。原始日志：`.inspection/review-remaining-tests.log`。

```powershell
node --test test/managed-updates.test.mjs test/pet-installer.test.mjs
```

结果：47 通过，0 失败，0 跳过。包含 Windows 实际临时目录宠物安装。原始日志：`.inspection/review-managed-pet-tests.log`。不要将两个命令的计数与主任务的完整测试重复相加后声称独立总覆盖。

```powershell
node --test test/install-transaction.test.mjs test/macos-install-journal.test.mjs
```

结果：46 项，44 通过，0 失败，2 跳过（缺历史 Git commit 的原有测试）。原始日志：`.inspection/review-install-transaction-tests.log`。包含全部 7 个新增漂移准备/回滚回归。

## 必须保留的产品边界

- Codex Microsoft Store 更新保护作用于所有 Store 应用，并需要 UAC；不是针对 Codex 单包的精细开关。
- WorkBuddy 保护只接受已列入白名单的 5.11.3 及对应三个源哈希，未知版本应报告不支持，不能盲改。
- 忽略/固定版本控制本管理器策略，不能承诺屏蔽任何版本里所有原生更新提示。
- 桌面历史版本需要导入官方签名安装包；不代表可从网络任意取得所有历史版本。
- Codex CLI 接管仅针对识别到的 npm 全局安装，使用固定官方 registry 及已校验暂存制品。
- WorkBuddy 使用 `file://` 原生 renderer，不新增 `Origin: null` 的 HTTP 控制通道；keeper 只在 Studio 运行且同一个已校验进程仍存活时维护主题，不跨新进程自动接管。
- 本地生成 EXE 没有第三方代码签名。本轮未审计捆绑运行时/第三方二进制的全部源码。
- 本轮没有在真实系统执行保护策略切换、官方更新/降级或 macOS 安装修复。

## 真实 Codex 验收与最终打包

最终验收日期：2026-11-20。通过 0.4.2 EXE 自带的嵌入 Node runtime 与生产 injector，直接将用户当前选中的主题应用到已存在的 Codex 主 renderer。显式设置仅允许现有 CDP 的限制；工具前后核对同一已识别 Codex 进程，报告 PID 14012、`clientRestarted: false`。没有请求 Codex 生命周期动作，也没有写入客户端安装目录。

- Codex Store 版本：`OpenAI.Codex_26.1111.9664.0_x64__2p2nqsd0c76g0`。
- 图片解码：Chromium `Image.decode()` 成功，`naturalWidth × naturalHeight` 为 `1254 × 1254`，图片 SHA-256 为 `effd7fe6db2ea6d441a9943ced114c11a2f0b6157ac4e0c9830c2e10fbb3507b`。
- 渲染契约：`renderVersion: 1`、`rendered: true`、无 render error；`body` 计算背景包含图片，`#root` 保留可调遮罩渐变。
- 可见性证据：`.inspection/xiaox-live-background-final-exe.jpg`。真实侧栏只读断言覆盖 3 个项目行；各项目名可见文字计算色均等于主题 `--heige-text` (`#43382D`)，菜单按钮与图标保留各自颜色。脚本：`.inspection/verify-project-row-final.mjs`。
- 多主题实 Chromium 矩阵：19 个内置/用户/低对比度与透明样例全部通过，最低文字对比度 `4.5494:1`。记录：`.inspection/theme-readability-0-4-2.json`。
- 主题/渲染/菜单专项：111 通过，0 失败，0 跳过。fork 发布回归：以 `HEIGE_RUN_UPDATE_PROTECTION_FS_TEST=1 npm run test:fork` 运行，444 通过，0 失败，0 跳过，包含真实 Windows ACL 隔离测试。
- 生成 EXE 后运行隔离 `--self-test`：2083 个载荷文件摘要已验证；13 个 Codex 主题、13 个 WorkBuddy 主题、独立主题目录及 WebP 解码器检查通过。隔离 `--smoke-ui` 在两产品界面各显示 13 个主题，并解码样例图库预览；所有宿主操作禁用。

最终 Windows x64 EXE：`output/Xiaox-Codex-Skin-Studio-0.4.2-win-x64.exe`，大小 56,089,088 字节，SHA-256 `3bb70faea643ecd4959935fc24b492828b50a8c28787b5628eaa414b0268f59a`；载荷 SHA-256 `ceec1c667d54d40c9856eb65267038d266719e05b4f8c86059b4477f491db22c`。构建摘要与验收摘要分别为 `output/WINDOWS-EXE-BUILD.json` 和 `output/WINDOWS-EXE-VERIFICATION.json`。本地构建未经 Authenticode 签名。

边界：WorkBuddy 界面、分离主题库与既有控制路径通过隔离 EXE smoke test 和 fork 测试；本轮没有在真实 WorkBuddy renderer 应用主题。Codex 的真实 renderer 验收不代表每个其他版本、每个宿主主题都具备相同 DOM/CSS 结构。此前全量 `node --test` 有与当前 Windows/POSIX 环境假设、缺失上游 Git 历史及运行条件有关的失败；不能据此宣称所有继承测试均通过。此次发布结论以列出的 fork 发布套件、真实 Codex 验收及隔离 EXE smoke test 为准。
