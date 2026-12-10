# Xiaox 更新接管与版本管理

更新功能位于 **Xiaox Codex Skin Studio 0.5.1** 同一窗口的“更新与版本”页。本轮交付文件名为 `Xiaox-Codex-Skin-Studio-0.5.1-win-x64.exe`，默认页是支持 Codex／WorkBuddy 的皮肤工作室，另有直接接入 DreamSkin 的“主题库”页。皮肤与社区操作见 [工作室说明](xiaox-studio.md)；窗口顶部目标只作用于皮肤和主题库，更新操作仍在各产品页选择，最终 EXE 状态以本版本验收记录为准。

0.4.2 的背景修复将超大 data URL 图片从 CSS 变量参与的合并背景中分离到 `body`，根元素只负责遮罩，避免浏览器 token 解析限制丢弃背景；应用成功须取得实际解码与可见证据。所有主题的自适应配色同时覆盖中性面板、菜单、权限确认、子代理和代码块的成对前景／背景对比度；此前 Codex 内部后端进程识别修复继续保留。这些皮肤调整不改变下面的更新接管范围与确认要求。

本功能分为管理器策略和系统接管。暂停、忽略、固定控制检查、提醒和安装选择；只有产品卡片实际核实系统保护生效，才表示相应渠道的原生自动更新阻断已启用。启动不会自动启用保护或请求管理员权限。

## 在窗口中操作

1. 选择 Codex 桌面端、WorkBuddy 或 Codex CLI，手动检查版本；启动时只读取本机状态，不自动获取在线版本目录。
2. 按需要忽略某个版本、恢复提醒或固定已检测到的当前版本。需要安装其他版本时先解除固定。
3. 需要阻止原生自动更新时，查看产品支持范围，再确认“接管并阻止自动更新”；以随后的实际验证状态为准。
4. 加载版本目录，下载并校验官方当前版本，或导入已取得的官方签名安装包。归档与下载不会执行安装。
5. 安装前手动退出桌面客户端，选择归档／目录中的版本并确认。降级还须勾选单次允许；安装期间保持窗口打开。

| 功能 | 实际效果 |
| --- | --- |
| 暂停自动检查 | 持久化停止本管理器的自动检查，保留手动检查；不解除已启用的系统保护。首次使用默认暂停。 |
| 忽略某版本 | 本管理器不再提醒该产品的这个版本，直到恢复提醒；其他版本仍按策略显示。 |
| 固定当前版本 | 保存真实检测到的版本，拒绝通过管理器安装其他版本；外部升级后的偏离会显示。 |
| 系统接管 | 仅在支持渠道、范围确认和实际验证通过后阻止所识别的自动更新流程。 |
| 下载／导入 | 校验并存入私有归档，不启动安装器。 |
| 安装／降级 | 单次确认后执行版本切换；降级需要额外允许，不改变自动检查暂停状态。 |

自动检查间隔为 15 分钟到 24 小时，自动任务只检查、不安装、不重启。暂停会撤销定时检查并丢弃迟到结果，策略损坏或无法保存时保持暂停。已确认的手动安装不会因暂停而强制结束；退出时等待已接受事务完成。

忽略只控制本管理器提醒，Codex／WorkBuddy 的全部原生提醒尚未接管。已审查的 WorkBuddy 普通后台“重启更新”提醒在下载校验完成后触发，缓存下载阻断通常也会阻止此类提醒；主动检查仍可能报下载失败，服务端强制升级提示有独立流程。

## Windows 系统接管范围

### Codex 桌面端

针对已核实身份的 Codex Microsoft Store／MSIX 安装，使用 Windows Store 自动更新策略。**它影响全部 Microsoft Store 应用的自动更新，不能只限制 Codex，并需要管理员／UAC 确认。** 操作明确确认 `all-store-apps` 范围；不支持的 Windows 版本、策略定义、安装身份或渠道会被拒绝。

启用时保存原设置，解除时仅恢复本工具拥有、且仍与预期一致的设置。外部已有策略会显示实际状态，但不会被本工具认领或删除；之后出现外部修改时报告冲突。显示待恢复时保留状态记录，按提示完成恢复。

### WorkBuddy

通过缓存目录权限阻止已核实更新器写入或删除安装包，并保存原权限。当前白名单仅为 **5.11.3**，还须逐一核对 `main/update-service.win32.js`、`main/update-service.js`、`main/workbuddy-paths2.js` 的 SHA-256、官方程序签名、产品身份和实际缓存根目录。未知版本或源码变化不会被标为支持；已有恢复记录仍可用于恢复。

已识别缓存名为 `workbuddy-update-x64`、`workbuddy-update-x64-workbuddy`、`workbuddy-update-arm64`、`workbuddy-update-arm64-workbuddy`，只处理验证通过的本机固定磁盘路径。探测包含已适配的用户数据目录和环境变量配置。目录链接、网络路径、异常缓存、已有待安装包或未知更新器会导致拒绝／冲突；程序不会删除待安装内容来强行接管。

该保护针对已识别流程。未来更新器或缓存位置变化需要重新适配。解除时仅恢复本工具拥有且没有外部权限变更的目录，不覆盖新的外部权限。

### Codex CLI

没有已识别、可接管的独立 CLI 自动更新器，因此不提供系统保护。对已检测到的 npm 全局安装支持忽略、固定及精确版本安装；其他安装渠道可查看目录，但不会被擅自切换到 npm。外部终端或包管理器仍可改变全局安装。

## 可选版本与降级限制

| 产品 | 版本来源 | 安装与限制 |
| --- | --- | --- |
| Codex CLI | npm 官方稳定版本目录 | 校验选中主包官方地址与 SHA-512，使用已验证本地 `.tgz` 安装并禁用安装脚本。 |
| Codex 桌面端 | 本地官方签名包归档 | 导入 `.msix`／`.appx`，验证签名、发布者、产品身份和包内版本；没有经验证的完整在线历史版本库。 |
| WorkBuddy | 已验证 `win32-x64-user` NSIS 用户安装布局的官方当前版本，以及本地归档 | 当前版本可先下载校验；其他历史版本通过官方签名 `.exe` 导入。其他架构、便携版或未知布局不提供自动下载。 |

WorkBuddy 使用实际产品版本，如 `5.11.3`；Electron 文件版本不能作为其产品版本。导入、下载和安装前都会核对身份、签名、版本及相应摘要。目录未收录的桌面历史版本须先取得可信官方安装包，不能只填写版本号生成任意下载地址。

CLI 的平台可选依赖仍由 npm 从官方 registry 获取，因此安装可能继续联网。所有安装使用 `--ignore-scripts`；很旧的 CLI 如依赖 `postinstall` 获取运行文件，可能无法运行。列入目录不表示已完成该版本的实际运行验收。

Windows 部署规则、安装器和应用数据格式可能拒绝降级。需要保留的数据应先备份；本工具不承诺任意历史版本都能在当前机器成功运行。桌面安装发现目标仍运行时会拒绝，不自动结束进程。

## 状态、缓存与恢复

集中更新策略、安装归档和保护恢复记录继续兼容原项目，位于 `%APPDATA%\HeiGeCodexSkinStudio`；该目录也保留 Codex 皮肤状态及 Codex／WorkBuddy 共用的 `themes` 用户图库。WorkBuddy 皮肤状态与会话继续使用独立的 `%APPDATA%\HeiGeCodexSkinStudio-workbuddy`，旧版其中的 `themes` 仅作读取与删除兼容，不改变集中更新策略的位置。EXE 的私有运行缓存为 `%LOCALAPPDATA%\XiaoxCodexSkinStudio`。首次启动释放内嵌 Node.js／npm，每次启动验证摘要。窗口使用独占 stdio 与后端通信，不新增 HTTP 控制监听端口。

更新策略文件为 `managed-updates.json`，安装包在 `update-artifacts` 内，保护恢复记录为 `managed-update-protection-<target>.json`。请通过界面／命令修改策略，保留恢复记录。**删除 EXE 或运行缓存不会解除已启用保护**；应先点击“恢复接管前设置”。恢复保护不会清空忽略与固定策略，须分别调整。

保护状态反映最近一次探测。客户端版本、安装位置、用户数据目录或相关环境变量变化后，应刷新保护状态并重新检查版本与渠道。不要只凭 `takeoverRequested` 判断成功。相同产品的安装和接管使用跨进程事务锁。

Codex 内的完整主题中心仍保留更新面板。WorkBuddy 的 `file://` 页面没有内嵌 HTTP 控制面板，未放行 `Origin: null`；外部 EXE 通过独占 stdio 完整管理其主题与更新，更新也可使用独立命令行。Windows WorkBuddy 皮肤由同包 Node 的独立隐藏守护进程维持，Studio 关闭后仍监听页面重载和 CDP 重连；它与系统更新保护是两套独立生命周期。完整退出 WorkBuddy 后需要保持客户端关闭并重新应用，守护不会强杀或自行绕过缺少调试端口的新进程。新增系统保护与桌面版本安装目前仅实现 Windows，macOS 尚未支持。

## 源码命令行

需要 Node.js 22+，在项目根目录执行。`help` 不创建状态目录或启动服务；其他命令使用同一私有状态。以下版本号为示例，实际操作应使用已检查、目录列出或官方包内的版本：

```powershell
node src/update-control-cli.mjs help
node src/update-control-cli.mjs status
node src/update-control-cli.mjs check workbuddy
node src/update-control-cli.mjs versions codex-cli
node src/update-control-cli.mjs versions workbuddy
node src/update-control-cli.mjs ignore workbuddy 5.11.4
node src/update-control-cli.mjs unignore workbuddy 5.11.4
node src/update-control-cli.mjs pin workbuddy --current
node src/update-control-cli.mjs unpin workbuddy
```

接管会真正修改系统设置，Codex 命令影响全部 Store 应用，仅在接受相应范围时执行：

```powershell
node src/update-control-cli.mjs takeover codex-desktop --enable --confirm --acknowledge-scope all-store-apps
node src/update-control-cli.mjs takeover codex-desktop --disable --confirm --acknowledge-scope all-store-apps
node src/update-control-cli.mjs takeover workbuddy --enable --confirm --acknowledge-scope workbuddy-cache
node src/update-control-cli.mjs takeover workbuddy --disable --confirm --acknowledge-scope workbuddy-cache
```

先下载或导入，再单独安装；桌面安装前手动退出目标客户端：

```powershell
node src/update-control-cli.mjs stage workbuddy --version 5.11.4
node src/update-control-cli.mjs import codex-desktop "C:\Downloads\Codex.msix" --version 26.1101.1000.0
node src/update-control-cli.mjs import workbuddy "C:\Downloads\WorkBuddy-setup.exe" --version 5.11.2
node src/update-control-cli.mjs install workbuddy --version 5.11.4 --confirm
node src/update-control-cli.mjs install workbuddy --version 5.11.2 --confirm --allow-downgrade
```

命令返回 JSON；参数错误退出码 `2`、执行失败 `1`、成功 `0`。安装会等待事务完成并核实最终状态，开始安装不等于安装成功。

## 验证记录

0.4.2 源码回归设置 `HEIGE_RUN_UPDATE_PROTECTION_FS_TEST=1` 后运行 `npm run test:fork`，本次 444 项通过、0 失败、0 跳过，并启用了真实 Windows ACL 隔离检查。最终 EXE 自检、双产品 UI smoke、构建 SHA-256 与截图索引见 `output/WINDOWS-EXE-VERIFICATION.json`，构建元信息见 `output/WINDOWS-EXE-BUILD.json`。UI 自检中的社区列表有明确离线演示标识，不是在线搜索结果证据。

最初在 Windows／当前解压源码快照上的全源码运行是 **1401 项：1022 通过、326 失败、53 跳过**，不是最终全通过结果。修正后的定向回归单独记录：更新／图片／社区等 43 项通过，管理器／宠物安装 47 项通过，安装事务及 journal 44 项通过、2 项缺历史 Git commit 跳过；命令与边界见 [代码审查记录](CODE-AUDIT-0.4.2.md)，不能以此替代完整回归。

0.4.2 最终 Codex 背景验收复用了当前 renderer，没有重启 Codex；图片解码、渲染健康检查、侧栏项目标题配色与多主题对比度矩阵均通过，截图为 `output/XIAOX-STUDIO-LIVE-CODEX.jpg`。早期背景排查期间曾有一次重启，属于历史步骤，不在最终验收内。WorkBuddy 真实主题应用仍未验证；也未执行本机真实更新保护切换、UAC、版本安装或降级。在线 DreamSkin 读取、包校验、预览及隔离导入不能替代实际更新操作验收。全量继承测试的早期结果仍作为历史记录保留；本次发布验收依据 `npm run test:fork` 与 0.4.2 EXE 隔离自检。
