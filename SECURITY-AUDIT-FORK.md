# HeiGe 本地二改安全审查记录

> 历史记录：本文及其中测试数量、文件摘要和审查结论对应更新接管开发前的源码归档，不构成当前新增系统保护与版本安装代码的完整审查。当前功能范围见 [docs/update-control.md](docs/update-control.md)。`SOURCE-BASELINE.json`、`SOURCE-PACKAGE-MANIFEST.json`、`handoff/TEST-RESULTS.json` 与 `dependency-audit.json` 保持原始证据；本轮源码验证结果应单独报告。

日期：2026-11-19。结论：可以继续开发和隔离预览；**当前不是已经通过完整平台验收的发布版**。本记录说明实际检查、修复和剩余风险，不构成无恶意代码或无漏洞认证。

## 源码基线与范围

- 输入：用户提供的 `heige-codex-skin-studio-main.zip`，上游 `package.json` 版本 `5.5.18`。
- 归档 SHA-256：`3188139CC96992B52C90CDBC76A6288E6EDE62D480434BE4269C9420BB1A8D86`。
- 归档包含 355 个条目、312 个文件。ZIP 没有 Git 历史，不能为此归档虚构精确上游 commit。
- 本地二改标识：`0.1.0-local`。原 CodexCtl 工作区内容和上游 `output/*.skill` 没有被本轮实现替换；旧 Skill 包不包含新功能。
- 审查采用文件清单、可执行入口/外部命令/网络/删除/提权等风险搜索、JS 与 PowerShell 语法检查、关键路径人工阅读和测试。没有声称逐行完成所有文件的形式化审计。
- 重点检查 `src/` 控制服务、CDP 注入、状态/锁、主题存储和新增服务，以及 Windows 安装、卸载、回环提权入口；抽查 macOS Swift 启动器和 zsh 入口。
- `SOURCE-BASELINE.json` 记录相对归档的源文件变化和摘要；排除依赖安装目录、隔离检查产物及测试日志。

## 已修复问题

### 1. Windows 回环助手中的 PowerShell 源码插值

**优先级：P1；影响：提权入口的路径/引号处理。**

原 `scripts/windows/enable-loopback.bat` 将自身目录拼入 PowerShell `-Command` 字符串。所在目录含单引号时会破坏字符串边界；精心构造的路径可能改变命令含义。该入口需要用户执行并同意 UAC，不是远程无交互提权漏洞。

修复：BAT 通过 `-File` 将路径交给 PowerShell；`enable-loopback.ps1:16–25` 用 `$PSCommandPath` 作为数据参数执行可信系统 PowerShell，等待子进程并检查退出码。只读 `-Status` 不发起提权。保留 PS1 的 UTF-8 BOM、CRLF 和 BAT 的 ASCII、CRLF。

验证：`test/loopback-elevation.test.mjs` 与现有 Windows 入口契约检查。未实际同意 UAC、未修改真实回环豁免，真实提权流程仍需专门验收。

### 2. GitHub 更新响应先完整缓冲再限额

**优先级：P2；影响：异常大响应可能占用不受限内存。**

`src/update-check.mjs:135` 改用 `src/bounded-fetch.mjs` 的流式读取；在读取期间计算字节数，越界取消。新社区和 npm 请求也复用该模块，设置响应限额、超时并拒绝重定向。仅为注入式测试 transport 保留无流时的 `text()` 兼容路径；生产 Node Fetch 使用流。

验证：原更新检查的异常响应、超时、缓存回归与新增社区下载限额测试。移除了原完整读取后的重复长度判断。

### 3. 测试依赖 happy-dom 的已知漏洞

**优先级：P1；影响：测试环境，非生产运行依赖。**

原依赖 `happy-dom@20.10.6` 的官方 npm audit 报告包含 GHSA-834v-8h66-3h79、GHSA-c8p4-j97h-3vg8、GHSA-5fpq-26gf-qwcr。已将 `package.json:26` 和 lockfile 固定到 `21.0.4`，安装使用 `--ignore-scripts`。

2026-11-19 本次 `npm audit --registry=https://registry.npmjs.org` 返回已知漏洞 **0**，报告保存于 `dependency-audit.json`。这只表示该依赖树在该次审计服务结果中未报告漏洞，不证明源码或供应链不存在风险。DOM 回归已在升级后重跑。

## 新功能的安全约束

| 入口 | 实际约束 | 验证位置 |
| --- | --- | --- |
| `/v1/studio` | 复用精确 Host、`Origin: app://-`、会话 token、请求体限额；动作和参数白名单 | `test/studio-control.test.mjs`、`test/control-server.test.mjs` |
| 社区目录/下载 | 固定 HTTPS 服务端地址；摘要由服务端记住，前端不能提交任意下载地址或替换摘要；响应大小和时间限额 | `test/community-themes.test.mjs`、`test/studio-control.test.mjs` |
| 社区 ZIP | 整包 SHA-256、文件清单摘要/大小、CRC、文件数、解压体积、路径、链接、中央与本地头校验 | `test/community-zip.test.mjs`、`test/community-themes.test.mjs` |
| 社区内容 | 只转换单背景与允许的颜色；不执行社区 CSS、脚本、布局或动画；拒绝未知格式；检查图片类型和尺寸 | `src/community-themes.mjs` |
| 主题发布 | 原有暂存、原子发布与回滚；生产状态 lease；保存作者/许可/来源摘要 | `test/theme-store.test.mjs`、真实社区隔离冒烟 |
| 更新暂停 | 默认暂停、持久化、读写失败保持暂停；取消定时器与自动检查，丢弃迟到结果；自动检查前重读磁盘策略 | `test/managed-updates.test.mjs` |
| CLI 安装 | 只接受已检查到的精确 npm 版本及显式确认；固定参数，`shell:false`、官方 registry、`--ignore-scripts` | `test/update-adapters.test.mjs`、`test/managed-updates.test.mjs` |
| 显示保护 | 比较应用前可见锚点；被主题隐藏时停用主题样式；基础实色对比度修正 | `test/theme-guard.test.mjs` |

生产控制器启动自动检查时不创建计划任务、不自动安装，也不自动重启。手动 CLI 安装事务开始后不会被暂停开关强杀；关闭控制器会等待该事务结束。

## 未消除的边界与发布阻塞项

1. **客户端自己的更新器不受此开关控制。** “暂停”只约束 HeiGe 发起的自动任务。没有证据证明可通过官方统一开关阻止所有 Codex/WorkBuddy/商店更新，因此未承诺强制封锁，也未改 Hosts、防火墙或应用文件。
2. **Codex 桌面和 WorkBuddy 更新尚未闭环。** 目前探测本机版本并给出官方入口，没有经过确认的稳定官方版本 API 和自动下载安装适配器。npm CLI 手动安装逻辑有测试，但未在真实全局安装上执行升级。
3. **Windows 权限验收未通过，是发布阻塞项。** 扩大回归中的真实 Node CLI 隔离测试在私有文件 ACL 设置/验证阶段失败，错误为 `private path ACL is not exact current-user only`。状态存储测试也被该检查提前阻断。当前未确定是否仅由沙箱/夹具导致，不能当作已解决；未削弱 ACL 检查来让测试变绿。
4. **CDP 是上游固有高信任接口。** 即使控制 HTTP 接口有 token 和来源限制，也不代表 CDP 得到了认证；同用户本机进程可能连接回环调试端口。使用时应了解调试模式的权限，不能开放到局域网。
5. **WorkBuddy `file://` 继续拒绝控制请求。** 没有放开 `Origin: null`；新增管理功能从 Codex 的 HeiGe 面板进入。没有为方便使用而引入通用命令或任意路径接口。
6. **显示保护不等于全部可用性证明。** 未覆盖所有页面、透明图层、未来选择器、可点击性和真实输入；没有改宿主 DOM 或尺寸。当前动画仅为主题面板进入动画，未改原生启动器。
7. **macOS 未实机验收，二进制未逆向。** `native/macos-launcher/main.swift:108–154` 用参数数组启动进程，但 `waitUntilExit()` 无总超时，是待验证的可用性风险。未在 Windows 上盲改 Swift 并声称已同步修复附带二进制。
8. **来源摘要不是独立作者签名。** 目录和包摘要来自同一服务；能检查传输与包内容一致性，不能抵御服务端整体失陷，也不授予素材再分发权。
9. **发布包待重建。** 上游打包器依赖 Git 跟踪文件白名单；此 ZIP 无 Git 历史，尚未绕过该保护或重写旧 `.skill`。源代码可隔离预览，但发布前仍需建立可追溯版本、打包并验证运行时闭包。
10. **一个上游测试文件无法持久保留。** 归档对照发现 `test/windows/resolver.test.ps1` 在本地缺失。从 ZIP 原样补回后，读取报拒绝访问，随后路径再次不存在；沙箱外只读核验也确认其不存在。没有执行它、关闭防护、添加排除项或反复绕过。未取得防护日志，不能断言是恶意文件或误报；应核查本机防护/隔离记录。`SOURCE-BASELINE.json` 将它明确标为 missing，不把当前目录描述为原包的完整无缺副本。已只读查看 ZIP 中对应测试内容，没有发现直接联网下载或动态 PowerShell 执行证据，但这不构成安全证明。

## 测试证据

- `npm run test:fork`：**192 项通过，0 失败**。包括新增模块及原主题菜单、主题存储、控制服务、更新检查、打包清单闭包的相关回归。
- 扩大原有回归：**381 项，373 通过、6 失败、2 跳过**。其中 5 项将默认平台当成 macOS 的路径断言在 Windows 失败；另 1 项是上述真实 CLI ACL 阻塞。见 `broad-regression.log`。不是完整 `npm test` 成功。
- 完整上游测试尝试包含更多状态/锁平台失败，曾中止；`baseline-test.log`、`state-test.log` 留有记录。不能将未跑完的集合称为通过。
- 当前落盘 JS 122 个文件、PowerShell 27 个文件语法检查为 0 错误；详见 `SOURCE-BASELINE.json`。未将缺失的 `resolver.test.ps1` 算入落盘语法扫描；语法通过不等于平台行为已验收。
- `node tools/smoke-community.mjs --live`：真实列表、下载、摘要校验、转换、安装、重新读取成功。测试目录限定在 `.inspection/community-smoke-*`，没有应用到真实客户端。结果见 `.inspection/community-smoke-result.json`。
- 离线面板使用真实 UI 代码和固定演示数据；已检查桌面、390px 窄窗口、无横向溢出、减少动态效果和跳过动画焦点。截图是离线预览，不能作为真实客户端注入成功的证据。

## 冗余优化范围

这次将受限网络读取集中到共享模块，移除重复的响应长度检查；新面板复用原控件、主题模板、存储和控制器。新增生产 npm 依赖数量为 0。没有为减少行数删除 Windows/macOS 兼容分支、锁、权限检查或故障恢复路径；整体代码因新功能增加，未宣称包体积下降。

发布前需解决 Windows ACL 阻塞、核实缺失测试脚本的处理原因、完成真实客户端应用/清除/恢复验收和包构建验证；macOS 在没有实机证据前保持未验证标记。
