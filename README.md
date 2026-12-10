# Xiaox Codex Skin Studio | Codex 换肤工作室

> **上游署名**：本仓库是 [HeiGe Codex Skin Studio 5.5.18](https://github.com/HeiGeAi) 的非官方二改版（Xiaox 分支），上游作者 HeiGeAi（Blake Xu）。软件代码沿用上游 **MIT License**，版权与许可全文见 [LICENSE](LICENSE)。
>
> **素材边界**：MIT 只覆盖代码，**不覆盖**仓库内的主题图、角色形象、截图、图标与商标。这些素材的逐项来源、许可状态与处置决定记录在 [ASSET_PROVENANCE.md](ASSET_PROVENANCE.md)，许可与商标声明见 [NOTICE.md](NOTICE.md)。本项目与 OpenAI、Crypton Future Media、miHoYo／HoYoverse、Kuro Games、Shueisha、Papergames 均无隶属或背书关系，**不提供任何商业授权**。
>
> **使用与再分发**：仅供学习与个人使用。再次分发或商用前，请自行取得图片、角色肖像与商标权利人的许可。素材清单校验：`node scripts/check-asset-provenance.mjs --check`。

0.5.6 修复 WorkBuddy 5.12.3 起的新版安装布局：归档改在 `versions\<版本>\resources\app.asar`，旧逻辑只认 `resources\app.asar`，应用皮肤会直接报“找不到路径”。现在按可执行文件版本解析归档目录，签名与重解析点检查不变。版本号统一为 0.5.6。

0.5.5 修复 Windows 主窗口大片空白和标签页挤压：隐藏状态行不再占满剩余高度，皮肤工作室、主题库与更新页面使用可伸缩主区域。同步修复跨平台路径、更新缓存并发隔离和构建产物保护，版本号统一为 0.5.5。

0.5.4 修复后台反复弹出 PowerShell 控制台：计划任务通过无窗口 `XiaoxCodexController.exe` 隐藏启动 Node，开始菜单和“保留皮肤”入口改用无窗口 `XiaoxCodexLauncher.exe`；Codex 运行态、进程身份、CDP 端口归属和 WorkBuddy 快照共用隐藏常驻探测进程。更新接管、忽略版本、固定、所选版本安装与降级继续包含在同一工作室中。

0.5.3 修复复检发现的提示与等待问题：普通日志不再覆盖错误状态，后台服务退出会显示可操作的窗口内提醒，主题部分成功与具体失败原因保留在原页面。界面请求和启动入口加入有界等待，超时后停止等待并允许重试；启动器只清理自身辅助进程，不触碰 Codex。证据门禁新增原主题恢复、截图时效与构建哈希校验，旧交付物自动归档。更新接管、忽略版本、固定、所选版本安装与降级继续包含在同一工作室中。

0.5.2 减少重复弹窗：皮肤、主题库、更新和管理服务错误统一显示在当前页面与操作记录中，应用成功和说明打不开不再打断操作；更新接管、安装和降级仍保留明确确认。重复打开工作室会激活已有窗口后安静退出，“保留皮肤”启动失败写日志并返回退出码，不再弹窗。首次安装后的辅助 PowerShell 使用隐藏窗口。

0.5.1 修复“保留皮肤”冷启动报错：主页面出现后继续等待真实可见布局，会话控制器对尚未挂载的主界面有界重试；图片解码、可读性和遮挡检查仍须通过。禁止自动退出模式下不再尝试关闭客户端作失败补偿，报错会保留真实原因并去掉重复进度行。启动恢复入口使用长期用户缓存，避免依赖 EXE 自检的临时目录。当前运行的 Codex 无需重启；真实退出重开与隔离冷启动回归分别记录。

0.5.1 重点降低后台常驻开销并收紧生命周期安全。Windows 私有 ACL 校验改为按需启动的隐藏常驻 PowerShell 工作进程，多次状态读写和守护轮询复用同一队列；状态与会话联合读取一次完成，WorkBuddy 守护只加载当前主题并用 PID 加启动时间复核停止目标。原生主题画廊按可视区域懒解码，旧版社区目录响应不能覆盖新结果，预览缓存清理会合并执行。管理器关闭和 EXE 自检也都有超时收尾，未完成的安装事务不会被强制终止。0.4.9 的在线预览／WorkBuddy 固定主题，0.4.8 的大型图片背景修复、0.4.7 完整壳层主题化及 0.4.6 遮挡检测继续保留。

本目录是基于 **HeiGe Codex Skin Studio 5.5.18** 的 Xiaox 二改版，版本 **0.5.6-local**。本轮 Windows 文件名为 [Xiaox-Codex-Skin-Studio-0.5.6-win-x64.exe](output/Xiaox-Codex-Skin-Studio-0.5.6-win-x64.exe)：同一窗口管理 **Codex／WorkBuddy 皮肤、共享主题库与独立运行状态**，直接接入真实 DreamSkin 搜索、排序、分页、在线图片预览、安装及安装后应用，同时保留更新接管、忽略版本、固定版本、所选版本安装与降级。主题库自动显示图片缩略图，选中即可预览，点击安装才下载并校验主题包。上传支持 PNG／JPEG／WebP；WebP 用随包 libwebp 转为小尺寸 PNG 预览，保留原始主题图。程序继续使用用户提供的粉色头像图标。

0.4.5 补上 Codex 关闭后的恢复入口：应用成功后创建桌面及开始菜单 **“Codex（保留皮肤）”**。下次从该入口打开，会读取最近保存的主题、带主题连接启动并核验注入，不必打开管理器；可将此入口固定到任务栏。原生 Codex 图标仍按原生方式启动，当前未带连接的进程不会被自动退出。Windows 后台也移除了自动重启能力。恢复原生界面会移除本程序创建的恢复入口。关闭旧版 Studio 后再打开新 EXE 才会载入新代码，不需要现在重启 Codex。包自检和 UI 样例不替代真实退出重开验收，报告必须匹配本次二进制及载荷哈希。

本轮还修复后台重试被过期握手请求阻塞的问题：只回收同一后台身份、已过期且不属于安装事务的请求；失败不关闭用户原有的皮肤常驻设置。EXE 后台固定使用同包校验过的 Node 运行时，避免误用系统 PATH 中的 Node。

0.4.2 修复已复现的大图片背景故障：data URL 经 CSS 变量参与合并背景会超过浏览器 token 解析限制，导致声明失效；现在图片由 `body` 单独承载，根元素绘制遮罩。应用成功必须有目标渲染器实际解码与背景可见证据。所有内置、本地和社区主题采用自适应配色，中性面板、菜单、权限确认、子代理区域和代码块均成对保证前景／背景对比度。此前 Codex 内部任务后端进程误判修复继续保留，桌面进程和调试端口归属仍严格核验。

窗口顶部明确选择皮肤目标。Windows WorkBuddy 应用主题后由独立隐藏守护进程维持，关闭 Studio 后仍会在同一已核实进程内监听页面重载和 CDP 重连；完整退出 WorkBuddy 后需在其关闭状态再次点击应用，工作室会正常启动客户端，不会强杀进程。其 `file://` 页面仍未开放 `Origin: null` 或新增内嵌 HTTP 控制面板，主题库全程从外部 EXE 操作。在线目录由用户点击加载，启动不会自动联网加载主题库。Codex Store 更新接管影响全部 Store 应用且需 UAC；历史版本安装、降级仍受签名、支持渠道、系统部署与数据兼容性限制。

最初在 Windows／当前解压源码快照的全源码运行是 **1401 项：1022 通过、326 失败、53 跳过**，不是最终全通过。历史定向回归见 [代码审查记录](docs/CODE-AUDIT-0.4.2.md)。0.5.1 的验收继续要求把 WorkBuddy 5.11.3 的 13 套内置主题和一份真实大型自定义主题逐一应用到主窗口，并额外核实关闭 Studio 后守护存活、页面重载后自动重注入、暂停与恢复。旧截图与旧报告不能证明新 EXE 成功。最终验收状态以 `output/WINDOWS-EXE-VERIFICATION.json` 为准；真实更新保护启停、UAC、版本安装或降级仍须独立验收。

优先阅读 [Xiaox 使用说明](docs/xiaox-studio.md)、[二改说明](FORK-README.md) 和 [更新功能说明](docs/update-control.md)。以下保留上游介绍、作者及使用资料；Windows 新入口以 Xiaox 说明为准。

<div align="center">

**写代码的地方，也该是你喜欢的样子。**

一张图片就是一套主题。装好之后，换肤只是顶部菜单里的一次点击，随时一键还原官方界面。

*Reskin OpenAI Codex Desktop with one image. Native controls stay fully interactive.*

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
![Platform](https://img.shields.io/badge/platform-macOS%20%7C%20Windows-black)
![Codex Desktop](https://img.shields.io/badge/Codex-Desktop-10a37f)

[快速开始](#快速开始macos) · [做你自己的主题](#用一张图做你自己的主题) · [晒图区](https://github.com/HeiGeAi/heige-codex-skin-studio/discussions) · [完整手册](docs/manual.md) · [English](README.en.md) · [官网](https://www.heigeai.com/codexskin/)

出品：公众号「问问黑哥」 · 短视频「问问黑哥」 · 更多开源见 [HeiGeAi 组织主页](https://github.com/HeiGeAi)

</div>

## 赞助与推荐

<table>
  <tr>
    <td width="190" align="center">
      <a href="https://heyroute.ai/vip" target="_blank" rel="noopener noreferrer">
        <img src="https://heyroute.ai/brand/heyroute-logo.png?v=rounded-rect" width="163" alt="HeyRoute">
      </a>
    </td>
    <td>
      <strong>HeyRoute｜AI 编程与多模态 API 入口</strong><br><br>
      💻&nbsp;<strong>AI 编程接入：</strong>一个 API Key 可接入 Codex、Claude Code、Cursor 及 OpenAI 兼容客户端，替换 Base URL 即可开始。<br>
      🎨&nbsp;<strong>多模态创作：</strong>支持语言模型、AI 生图、生视频和图像编辑，适合内容创作、应用开发与 Agent 工作流。<br>
      🧠&nbsp;<strong>多模型入口：</strong>覆盖 OpenAI、Claude、Gemini、Grok、DeepSeek、Kimi、Qwen、GLM 等模型系列，具体可用模型以平台实时页面为准。<br>
      📊&nbsp;<strong>调用记录可查：</strong>统一管理 API Key、用量与调用记录，方便测试不同模型并核对实际消耗。<br>
      🎁&nbsp;<strong>注册福利：</strong>通过 <a href="https://heyroute.ai/vip" target="_blank" rel="noopener noreferrer"><strong>专属注册链接</strong></a> 完成注册，即送 <strong>US$15 试用额度</strong>。先跑通真实任务，再决定是否充值。
    </td>
  </tr>
</table>

> ## 🆕 5.5.15 更新：Mac 专属双产品皮肤启动器
>
> macOS 安装后会得到独立的「HeiGe 皮肤启动器」。它能分别打开或关闭 Codex、WorkBuddy 的当前皮肤，并提供一键修复和诊断日志入口。电脑重启、客户端更新或皮肤意外丢失后，无需重新执行命令，点击启动器即可恢复最近使用的皮肤。
>
> 本版同时集中修复 WorkBuddy 的透明浮层问题。权限确认、任务归档、专家召唤等同源对话框恢复不透明主题底色，并补齐文件管理下拉菜单的实底保护。

> ## 🆕 重大升级：现已支持国产 AI 编程工具 WorkBuddy
>
> 同一套引擎，现在也能给腾讯 CodeBuddy 桌面端（WorkBuddy）换肤。Windows Studio 应用后由独立守护固定主题，关闭工作室、页面重载和 CDP 重连后继续维持；也可随时暂停或还原原生界面。用法见 [WorkBuddy 章节](#workbuddy腾讯-codebuddy-桌面端)。

## 它长这样

真机截图已从本仓库移除（原图含上游作者的账号信息）。界面效果请见上游仓库 [HeiGeAi/heige-codex-skin-studio](https://github.com/HeiGeAi/heige-codex-skin-studio)。

## Windows 版

Windows 11 版本现已发布：[查看最新 Release](https://github.com/HeiGeAi/heige-codex-skin-studio/releases/latest)。

- Windows 安装与恢复：使用 scripts\windows\install.bat / apply.bat，不修改 app.asar、应用二进制或签名资源。
- 随 Windows 登录启动：开启「皮肤常驻」后会为当前用户注册登录计划任务；后台只重连已具备主题连接的进程，不会重启原生 Codex。Xiaox EXE 应用成功后使用桌面或开始菜单“Codex（保留皮肤）”启动，即使关闭工作室也能恢复最近主题；原生入口仍按原生方式启动。
- 隐藏按钮：顶部主题入口可选择「隐藏此按钮」，收起为小圆点；点击即可恢复，状态会保存。
- 随机主题：提供持久化的随机主题开关，随机选择主题并尽量避免连续重复。

> Microsoft Store/MSIX 客户端仍需真机验证。商店版若报回环隔离，可先运行 `scripts\windows\enable-loopback.bat`（一次管理员权限）再重试 apply；自动接管在端口仍不可达时无法完成。

## WorkBuddy（腾讯 CodeBuddy 桌面端）

同一套引擎也能给 WorkBuddy 换肤，走本机回环 CDP（`127.0.0.1:9342`，与 Codex 的 9341 互不干扰），同样不修改 `app.asar`：

```bash
"<仓库路径>/scripts/workbuddy-apply.command" --restart
```

应用后 WorkBuddy 顶部出现 🎨 主题中心，内置主题即点即换；还原运行 `scripts/workbuddy-restore.command`。三点实话：

- **Windows Xiaox Studio** 应用 WorkBuddy 主题后启动同包 Node 的独立隐藏守护进程。关闭工作室不会清空状态或停止守护；页面重载、DOM 重挂载和 CDP 断线会触发重新发现与补注入。完整退出 WorkBuddy 后，在下一次需要皮肤时先保持客户端关闭并再次点击应用，Studio 会正常重启并重新建立调试连接，不会强制结束进程。
- **macOS 命令行与启动器** 仍保持一次性皮肤：WorkBuddy 的本地 `file://` renderer 回调控制服务时带 `Origin: null`，放行会削弱来源校验，因此没有开放这个控制通道。Windows 的固定主题由外部 Studio 守护维持，同样没有放宽 `Origin: null`。重启后没有调试端口时需重新 apply。
- 需要本机 Node.js 22 或更新版本（WorkBuddy 自身不带可执行的 Node）。
- macOS 在 WorkBuddy 5.3.11 真机验证；Windows 已完成 WorkBuddy 5.11.3 真实主窗口换肤与 13 套主题逐项渲染验收。

## 快速开始（macOS）

需要已装好的 Codex Desktop。下载本仓库后双击安装：

```bash
open "<仓库路径>/scripts/install.command"
```

装完默认应用 Miku 预设，并在 `$HOME/Applications` 创建或升级带 Miku 图标的「HeiGe 皮肤启动器」。电脑重启、Codex 或 WorkBuddy 更新、原生启动导致皮肤不在时，直接点击这个 APP。原生面板会显示 Codex 与 WorkBuddy 两张产品卡片，以及各自最近使用的皮肤；每张卡可以打开或关闭当前产品的皮肤。底部「一键修复」会对已安装产品执行干净重启并恢复各自最近皮肤，使用前先保存当前任务。启动器不重复提供主题选择，日常切换仍在目标 APP 顶部的 🎨 菜单里完成。

```bash
open "$HOME/Applications/HeiGe 皮肤启动器.app"
```

Codex 卡片只恢复当前会话，不会擅自打开「皮肤常驻」；macOS WorkBuddy 卡片保持一次性皮肤，不创建常驻服务。「关闭皮肤」只暂停当前会话，保留最近主题和常驻选择。「一键修复」会重启已安装的目标 APP，但不会修改 `app.asar`。启动器不会创建新的登录项、联网下载代码或请求管理员权限。运行失败会在卡片内显示并允许重试，「诊断与日志」可打开两个产品各自隔离的状态目录。

Windows 用 `scripts\windows\install.bat` 安装；日常入口是 `scripts/windows/apply.ps1`、兼容名 `scripts/windows/enable-skin.bat`（只恢复当前会话）、`scripts/windows/pause.ps1`、`scripts/windows/resume.ps1`、`scripts/windows/restore.ps1`、`scripts/windows/close-codex.bat`（只安全完整退出 Codex/GPT 桌面端并保持关闭，不改常驻、不自动重启）和 `scripts/windows/enable-loopback.bat`（商店版回环隔离时一次性提权豁免，不在每次 apply 时弹 UAC）。彻底移除时运行 `scripts\windows\uninstall.bat`：它会注销当前用户计划任务、移除开始菜单入口、清理 AppData 状态和稳定安装目录。即使稳定安装目录已被手动删除，也可从源码目录运行该卸载入口清理残留。Microsoft Store/MSIX 真机待验证，细节见[完整手册](docs/manual.md)。Windows 各功能的验证状态、已知问题和自助排查见 [Windows 兼容状态](docs/windows-compat.md)。

## 用一张图做你自己的主题

三条路，从省事到好玩：

1. **菜单直接传**：🎨 菜单里选「＋ 自定义图片」，上传成功后写入本机用户主题库，成为正式用户主题，并自动取色、自动配深浅外观。
2. **做成正式主题**：双击 `customize.command`，任意 PNG、JPG、JPEG、WebP 都能生成一套完整皮肤（配色 + 背景底图）。
3. **让 AI 全包**：把 `output/heige-codex-skin-studio.skill` 交给 Codex，直接说「先生成一张蓝紫色赛博城市主图，再做成皮肤」，从生成到应用全自动，不需要额外 API Key。

现成的生图提示词在[主题提示词库](docs/theme-prompts.md)：8 套风格，复制就能用。做出好看的主题，来[晒图区](https://github.com/HeiGeAi/heige-codex-skin-studio/discussions)贴一张，或者用[主题晒图模板](https://github.com/HeiGeAi/heige-codex-skin-studio/issues/new/choose)投稿，被选中会进 README 精选。

一个实话：菜单新上传会写入本机用户主题库并记入启动器，和内置主题一样可在「皮肤常驻」下跨重启复现（同名同图幂等覆盖）。只有旧版 `custom-upload` 是本地兼容槽，可由 renderer 本地存储继续显示；新上传不再以该快捷槽作为权威存储。也可用第 2 / 第 3 条路从文件或 AI 生成主题。

<!-- heige-bundled-theme-count -->
## 内置 13 套主题

高精度定制的 `Miku 488137` 打底，原神、鸣潮、火影忍者、恋与深空各两款轻量主题，再加入「龙珠 · 筋斗云」「龙珠 · 超级赛亚人」「财神 · 清爽可读」和彩蛋预设「大佬 · 点烟」。预设主题会同步切换 Codex 自身的浅色或深色外观。安装包里还带可选的 `Miku Future` 动画桌面宠物，装不装由你，不覆盖 Codex 内置宠物。

这些概念图展示「一张图就是一个皮肤方向」的设计效果，内置的轻量预设使用无文字干净壁纸版本：

| 财神 · 清爽可读 |
| --- |
| ![财神清爽可读主题主视觉](themes/caishen-readable/hero.webp) |

| 龙珠 · 筋斗云 | 龙珠 · 超级赛亚人 |
| --- | --- |
| ![龙珠筋斗云主题主视觉](themes/dragonball-nimbus/hero.webp) | ![龙珠超级赛亚人主题主视觉](themes/dragonball-super-saiyan/hero.webp) |

| 原神 | 原神 |
| --- | --- |
| ![原神 Codex UI 概念一](assets/previews/genshin-impact-codex-ui-1.webp) | ![原神 Codex UI 概念二](assets/previews/genshin-impact-codex-ui-2.webp) |

| 鸣潮 | 鸣潮 |
| --- | --- |
| ![鸣潮 Codex UI 概念一](assets/previews/wuthering-waves-codex-ui-1.webp) | ![鸣潮 Codex UI 概念二](assets/previews/wuthering-waves-codex-ui-2.webp) |

| 火影忍者 | 火影忍者 |
| --- | --- |
| ![火影忍者 Codex UI 概念一](assets/previews/naruto-codex-ui-1.webp) | ![火影忍者 Codex UI 概念二](assets/previews/naruto-codex-ui-2.webp) |

| 恋与深空 | 恋与深空 |
| --- | --- |
| ![恋与深空 Codex UI 概念一](assets/previews/love-and-deepspace-codex-ui-1.webp) | ![恋与深空 Codex UI 概念二](assets/previews/love-and-deepspace-codex-ui-2.webp) |

## 使用须知（都是实话）

- 注入走本机回环 CDP（`127.0.0.1:9341`），不修改 `app.asar`、应用二进制或签名资源；未来 Codex Desktop 改变启动参数或界面结构时，本项目仍可能需要适配。
- 常驻由你决定：顶部菜单「皮肤常驻」开关是唯一受支持的开启常驻入口，关闭时会先确认，并提示「关闭后本次继续使用；下次启动恢复原生界面」。
- 阅读增强默认开启：默认 50 档时，最终回复和过程回复都使用 90％ 主题自适应半透明底色，并保留对称留白保护文字可读性；可在主题中心随时关闭，不使用大面积实时模糊、阴影、观察器、滚动监听或后台请求。
- 界面通透度：主题中心滑杆支持 0 至 100 档，50 档保持原有观感，越大越通透且遮罩不透明度不低于 60％；关闭阅读增强时回答背景仍完全通透，偏好本地保存并跨窗口同步；对 Codex 全部主题生效，WorkBuddy 换肤不显示该滑杆。
- 想让皮肤重启后一直在：Windows Xiaox 使用“Codex（保留皮肤）”入口；它会在每次启动时读取最近主题，不必重新进入管理器。Windows 常驻任务只重连已带主题连接的进程，不自动重启原生客户端。macOS 先打开「HeiGe 皮肤启动器」恢复当前会话，再到顶部菜单打开开关进入常驻；Store 若屏蔽调试端口则无法注入。
- macOS 每次安装都会生成或升级 Schema 5 原生「HeiGe 皮肤启动器」。启动器使用独立的初音未来窗口 Logo，并自动读取 Codex 与 WorkBuddy 的本机真实 APP 图标；universal AppKit 二进制、Dock 图标、窗口 Logo 和入口均纳入本地 ad hoc 完整性签名，并注册到 LaunchServices。ad hoc 签名用于发现本地篡改，不等于 Apple Developer ID 签名或公证，也不承诺绕过未来系统安全策略。
- 「HeiGe 皮肤启动器」按产品走专用 `launch-skin.command`、`close-skin.command`、`repair-skin.command` 和版本绑定的内部路由。Codex 使用 9341，WorkBuddy 使用 9342，各自优先恢复最近一次非原生主题；关闭只暂停当前会话，一键修复会干净重启并恢复最近皮肤。没有历史选择时才使用 `miku-488137`。`enable-skin.command` 仍是 session-only 兼容入口；`enable-persist.command` 是弃用的非零退出入口。
- 整窗突然变卡（帧率骤降、输入滚动全局迟滞）：跑 `scripts/apply.command --restart` 先彻底退出 Codex 再拉起注入；健康会话下直接重跑 apply 是幂等的，不会重启进程。
- 支持范围：macOS 有日期化真机验证；Windows 走跨 PowerShell 自动化，Microsoft Store/MSIX 真机待验证；使用系统 Node 时要求 Node.js 22 或更新版本。
- 安全边界：CDP 即使只绑定本机回环也无认证，本机同权限进程在威胁边界内，完整说明见 [SECURITY.md](SECURITY.md)；素材来源逐文件登记在 [ASSET_PROVENANCE.md](ASSET_PROVENANCE.md)。
- 更新后背景消失或配色异常：运行 [DOM 兼容巡检](docs/compat-canary.md)，随 issue 附上巡检输出。
- 命令行、主题 JSON 格式、常驻细节、全部 FAQ 和设计边界，都在[完整手册](docs/manual.md)。

## 投稿与贡献

想提主题预设或改代码，先看[贡献指南](CONTRIBUTING.md)。一句话版本：基于最新 main 开发，主题预设必须登记素材来源，代码改动先开 issue 对齐范围，本地 `npm test` 全绿再提交。

## 上游社区

本仓库是 Xiaox 二改版，**不设交流群，也不提供入群服务**。「Codex 皮肤共创交流」群由上游作者黑哥（HeiGeAi）运营，加好友与入群都属于上游社区事务，与本仓库维护者无关。

需要进群请到上游仓库 [HeiGeAi/heige-codex-skin-studio](https://github.com/HeiGeAi/heige-codex-skin-studio) 查看最新入口。下方二维码转载自上游作者，**不是本仓库运营的群**，且群二维码可能已失效。

## English

**HeiGe Codex Skin Studio** reskins Codex Desktop through loopback CDP injection without modifying `app.asar`, binaries, or signature resources. One image becomes one theme; a top menu switches themes instantly and controls next-launch persistence. Full English documentation: [README.en.md](README.en.md).

## 作者与同系项目

由 [问问黑哥（HeiGeAi）](https://github.com/HeiGeAi) 打造。公众号「问问黑哥」写 AI 落地深度文章，短视频账号「问问黑哥」在抖音、B站、视频号、小红书讲人话 AI 科普。同系开源项目见 [HeiGeAi 组织主页](https://github.com/HeiGeAi)，内容被 AI 引用优化用的是自家的 [HeiGe-GEO-SEO](https://github.com/HeiGeAi/HeiGe-GEO-SEO)。

## 许可证与素材

代码使用 [MIT License](LICENSE)。该许可只覆盖软件代码，不授权角色、商标或第三方视觉素材。逐文件来源与授权状态见 [ASSET_PROVENANCE.md](ASSET_PROVENANCE.md)，发布边界见 [NOTICE.md](NOTICE.md)。

**素材风险提示**：免责声明与非商业用途声明不能替代转载、再分发或商标使用许可。来源或授权无法核实的素材在 provenance 表中标为未验证，分发者应自行取得许可或替换。若涉及安全问题，请按 [SECURITY.md](SECURITY.md) 私密报告；一般素材权利问题可提交 [Issue](https://github.com/HeiGeAi/heige-codex-skin-studio/issues)。

---

**觉得不错就点个 Star。换好了皮肤，来[晒图区](https://github.com/HeiGeAi/heige-codex-skin-studio/discussions)贴一张。**
