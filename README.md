# Xiaox Codex Skin Studio

给 **Codex Desktop** 和 **WorkBuddy（腾讯 CodeBuddy 桌面端）** 换肤的本地工具。通过本机回环 CDP 注入样式，不修改 `app.asar`、应用二进制和签名资源，随时可一键还原原生界面。

本仓库是 [HeiGe Codex Skin Studio](https://github.com/HeiGeAi/heige-codex-skin-studio) `5.5.18` 的个人二改分支，当前版本 **0.5.6**，改动记录见 [FORK-README.md](FORK-README.md)。上游代码为 MIT，本分支改动同样以 MIT 发布，但**只覆盖代码**，不覆盖图片素材，见[署名与许可](#署名与许可)。

## 原理

两个客户端都是 Electron 应用，界面外观打包在 `app.asar` 里。改包会破坏签名，每次客户端更新还得重做，也可能触发完整性校验失败。

这里绕开改包：以调试模式在回环地址打开客户端，通过 Chrome DevTools Protocol 往渲染进程注入一段主题 CSS。客户端本体不动一个字节，关掉注入就回到原生界面。

代价是每次启动都要重新注入，所以配了常驻机制（Windows 计划任务 / 独立守护进程）维持会话，并在页面重载、DOM 重挂载、CDP 断线后重新发现同一窗口补注入。

## 功能

- **双目标**：窗口顶部选择 Codex 或 WorkBuddy，两边的主题库、会话状态与操作记录各自隔离，切换目标不会把主题误用到另一个客户端
- **13 个内置主题**：见下方清单，预览经源图与 PNG 摘要校验
- **自建主题**：上传 PNG／JPEG／WebP 生成配色 + 背景，保存为正式用户主题
- **主题中心**：应用后在客户端顶部点「主题」进入，可调透明度、可读性增强、背景布局，管理已有主题
- **在线主题库**：接入 DreamSkin 目录，支持搜索、排序、分页、在线预览与安装；目录由用户主动点击加载，启动不自动联网
- **更新管理**：版本接管、忽略指定版本、固定版本、安装历史版本与降级，均需二次确认
- **可逆**：随时暂停、恢复本次皮肤，或还原原生界面

<!-- heige-bundled-theme-count -->
## 内置 13 套主题

| 分类 | 主题 |
| --- | --- |
| 高精度 | `miku-488137` |
| 原神 | `genshin-dawn` · `genshin-night` |
| 鸣潮 | `wuthering-echo` · `wuthering-tide` |
| 火影 | `naruto-hokage` · `naruto-sasuke` |
| 恋与深空 | `deepspace-dawn` · `deepspace-star` |
| 龙珠 | `dragonball-nimbus` · `dragonball-super-saiyan` |
| 彩蛋 | `dalao-dianyan` |
| 浅色可读 | `caishen-readable` |

主题的来源与再分发状态逐项登记在 [ASSET_PROVENANCE.md](ASSET_PROVENANCE.md)，可用 `node scripts/check-asset-provenance.mjs --check` 校验清单完整性。

## 皮肤常驻的开关语义

这套语义容易被误解，单独写清楚：

- 顶部菜单「皮肤常驻」开关是唯一受支持的开启常驻入口，代码里没有隐藏的第二条路径
- 关闭开关后本次继续使用；下次启动恢复原生界面。也就是说关闭不等于立刻还原
- 想再次常驻时，先打开「HeiGe 皮肤启动器」恢复当前会话，再在顶部菜单重新打开常驻开关，恢复长期常驻
- 也可以直接对 Codex 说「启用 HeiGe 皮肤」，走的仍是同一条受支持路径
- `scripts/windows/enable-skin.bat` 只管当前会话，不会创建常驻任务
- `scripts/enable-persist.command` 已弃用，直接运行会以非零退出码失败，改用上面的开关

## 上传自己的主题

在界面上传 PNG／JPEG／WebP 即可生成主题。上传行为有两代存储：

- 新上传的图片会保存为正式用户主题，进入本机用户主题库，按产品隔离并跨会话保留
- 旧版的 `custom-upload` 只作为本地兼容槽读取，不再接收新内容
- 新上传不再写入快捷槽，本机用户主题库是权威存储

WebP 由随包 libwebp 的 `dwebp.exe` 转成最长边不超过 960px 的 PNG 供预览，原图字节与格式不变。

## 开始使用

### Windows

仓库不提供编译好的 EXE（构建产物不入库），自行构建：

```powershell
npm ci
npm run build:exe
```

产物在 `output/` 下，适用于 Windows 10／11 x64，内置 Node 运行时，无需另装 Node.js。本地产物未签名，请自行核对同目录的 SHA-256 与构建记录。

Windows 的受支持入口是 `scripts/windows/apply.ps1`、`scripts/windows/enable-skin.bat` 和 `scripts/windows/restore.ps1`。不要绕过这些包装直接运行 Node CLI 完成生命周期操作，会被安全拒绝。

### macOS

```bash
git clone <本仓库地址>
cd heige-codex-skin-studio
./scripts/install.command
```

安装后会得到独立的「HeiGe 皮肤启动器」，可分别开关 Codex 与 WorkBuddy 的皮肤，并提供一键修复与诊断日志入口。重启电脑、客户端更新或皮肤丢失后，点启动器即可恢复最近使用的主题。

### 命令行

需要 **Node.js 22 或更新版本**。

```bash
node src/cli.mjs doctor    # 环境自检
node src/cli.mjs status    # 当前注入状态
node src/cli.mjs list      # 列出可用主题
node src/cli.mjs apply     # 应用主题
```

`scripts/` 下另有一组 `.command` 脚本，覆盖暂停／恢复、关闭皮肤、修复、还原等操作，可直接双击运行。

## 项目结构

```
src/            核心逻辑：CDP 客户端、注入器、主题存储、工作室面板、更新流程
  cli.mjs       命令行入口
  injector.mjs  样式注入与渲染健康校验
  theme-*       主题格式、校验、存储、安全边界
  windows-*     Windows 后端、计划任务、原生运行时、管理器桥接
  macos-*       macOS 启动器、安装协调、恢复
  update-*      更新检查、下载、安装事务、版本策略
scripts/        用户脚本、构建与打包、测试入口、素材校验
themes/         13 套内置主题
assets/         图标、预览与 Studio 素材
native/         Windows 原生控制器与启动器的 C# 源码
test/           单元与集成测试（node:test）
docs/           完整手册、兼容巡检、更新控制说明
```

## 开发与测试

运行时没有第三方 npm 依赖，所有依赖都是开发依赖，用于测试与确定性打包。

```bash
npm ci
npm test                                  # 全量测试
npm run test:fork                         # 与二改相关的子集
npm run test:windows:hidden-controller    # Windows 原生控制器
node scripts/check-asset-provenance.mjs --check   # 素材清单校验
```

改动主题预设必须同步登记素材来源，`--release` 模式会做发布前校验。提交前保证 `npm test` 全绿，约定见 [CONTRIBUTING.md](CONTRIBUTING.md)。

```bash
node scripts/package-skill.mjs --output <绝对路径> --source-date-epoch 1704067200
npm run release:check
```

## 已知限制

- 客户端必须允许本机回环调试连接。调试端口 9341 用于 Codex、9342 用于 WorkBuddy；CDP 即使只绑定回环也没有认证，同权限的本机进程仍在威胁边界内，说明见 [SECURITY.md](SECURITY.md)
- Windows Store／MSIX 客户端存在回环隔离时，先运行 `scripts/windows/enable-loopback.bat`（一次管理员权限）；这类客户端的真机验证仍待补充，状态见 [docs/windows-compat.md](docs/windows-compat.md)
- WorkBuddy 关闭窗口只收进托盘，应用皮肤前请从托盘完全退出
- 客户端大版本升级后可能需要适配启动参数、目标识别或选择器，不保证免维护
- 在线主题库依赖第三方目录服务，可用性与内容不由本仓库控制

## 署名与许可

**上游**：[HeiGe Codex Skin Studio](https://github.com/HeiGeAi/heige-codex-skin-studio) `5.5.18`，作者 HeiGeAi（Blake Xu）。本仓库基于其代码二次修改，部分命名与设计沿自上游。

**代码许可**：[MIT](LICENSE)，Copyright (c) 2026 HeiGeAi (Blake Xu)。本分支新增改动同样以 MIT 提供。

**素材不在 MIT 范围内**。仓库内的角色形象、主题图、图标与截图，权利归各自权利人所有，多数无法提供可核验的授权链，逐项状态见 [ASSET_PROVENANCE.md](ASSET_PROVENANCE.md) 与 [NOTICE.md](NOTICE.md)。分发或商用前请自行取得许可，或替换为原创素材。

**非官方声明**：本项目与 OpenAI、Crypton Future Media、miHoYo／HoYoverse、Kuro Games、Shueisha、Papergames 均无隶属、认可或背书关系，不提供任何商业授权。

功能与使用问题请开 [Issue](https://github.com/xiaoxx1124/xiaox-codex-skin-studio/issues)；安全问题请按 [SECURITY.md](SECURITY.md) 的方式私密报告。
