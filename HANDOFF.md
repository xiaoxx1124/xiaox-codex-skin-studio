# HeiGe 二改源码交接包

> 历史记录：本文描述更新接管开发前的源码归档。下文“暂停不能封锁自身更新”“桌面仅提供官方入口”以及 192 项测试等内容属于归档当时的状态，不是当前源码能力或本轮验证结果。当前更新接管、忽略版本、版本固定及升降级行为见 [docs/update-control.md](docs/update-control.md)。`SOURCE-BASELINE.json`、`SOURCE-PACKAGE-MANIFEST.json`、`handoff/TEST-RESULTS.json` 与 `dependency-audit.json` 保持原始证据，不随本轮开发重写。

打包日期：2026-11-19。上游版本 5.5.18，本地二改标识 0.1.0-local。

这是当前 HeiGe 二改源码快照，保留原页面、主题流程及本轮新增代码。不是 EXE 或已通过完整验收的发布版。用户准备更换项目地址；本包用于把当前进度移交到新目录，不含原 CodexCtl 的其他功能源码。

## 解压后入口

解压后将包含 package.json 的 heige-codex-skin-studio-fork 文件夹作为项目根目录。先阅读 FORK-README.md 和 SECURITY-AUDIT-FORK.md。原项目完整实施计划另存于 handoff/PLAN-V2.md。

使用 Node.js 22 或更新版本，在项目根目录执行：

```powershell
npm ci --ignore-scripts --registry=https://registry.npmjs.org
npm run preview:fork
```

浏览器打开 http://127.0.0.1:9788/ 。这是离线 UI 演示，不能把演示按钮的结果当作真实客户端更新/安装。源码生产服务与面板集成已写入 src/，但真实客户端的安装/注入验收尚未执行。按 Ctrl+C 停止。若端口已占用，先关闭旧预览终端。

相关回归：npm run test:fork。真实社区隔离冒烟：node tools/smoke-community.mjs --live（访问公开 API，只写项目隔离目录）。

## 已实现和实际边界

- 原主题中心内增加软件更新管理、社区库折叠区域；保留本地创作、主题存储及应用流程。
- 持久化默认暂停、定时检查、手动检查、竞态/取消处理；暂停只控制 HeiGe 发起的任务，不能封锁应用或商店自己的更新器。
- Codex CLI 的 npm 渠道检查和显式确认的精确版本单次更新已有实现与测试；没有执行真实全局 CLI 升级。
- Codex 桌面与 WorkBuddy 当前为本机版本探测和官方更新入口，没有宣称静默升级完成。WorkBuddy file:// 不放行 Origin:null，管理功能从 Codex 的 HeiGe 面板使用。
- Dream-Skin 搜索/排序/分页、摘要验证预览、原生转换、安装与安装并应用；社区 CSS 不执行，保留作者/许可。
- 面板进入动画、减少动态效果、基础对比度和显示锚点保护；不是原生启动器动画，也不是所有页面可用性的完整证明。
- 修复回环提权路径插值和响应无限缓冲，更新 happy-dom 测试依赖；没有新增生产 npm 依赖。

## 验证及待解决项

- 最近相关回归 192/192 通过；扩大回归 381 项中 373 通过、6 失败、2 跳过。失败为 5 项平台路径断言及 1 项 Windows ACL 验证；完整上游测试没有通过。
- 本次官方 npm audit 为 0 已知漏洞；真实社区列表到隔离安装、重新读取成功。摘要见 handoff/TEST-RESULTS.json。
- 当前没有 EXE。Windows 桌面启动器/打包、真实客户端验收、ACL 根因排查、macOS 实机验证仍待完成；当前用户只要求源码存档，不等于要求立即安装或升级软件。
- 上游 test/windows/resolver.test.ps1 在当前环境缺失。曾从原 ZIP 原样补回，读取被拒绝后又消失，原因未确认；未执行它、关闭防护或添加排除项。保留 missing 记录；不要把它当作测试已通过或直接断言恶意/误报。
- 附带 macOS 启动器二进制未逆向验证。CDP 调试端口本身没有得到控制 HTTP token 的认证保护。

## 打包内容和排除项

保留源码、测试、脚本、内置素材、主题、锁文件、许可、安全记录、原始源码差异报告。handoff/ 提供实施计划、两张离线界面截图和验证摘要。

排除 node_modules、Git 元数据、临时/隔离目录、测试日志、API 样本和旧 output/*.skill，避免把未含新功能的上游包当作二改成品。output/README-FORK.txt 是保留输出目录的说明文件，不是构建产物。

SOURCE-BASELINE.json 是打包前相对原 ZIP 的审查证据，其中提到的旧产物和日志不一定随本包交付。本包实际文件及逐文件 SHA-256 以 SOURCE-PACKAGE-MANIFEST.json 为准（清单不列自己的摘要）。上游打包器仍依赖 git ls-files 白名单；Git 元数据未随本包交付，建立新仓库并审核跟踪清单后才能按原打包器生成 Skill。

tools/inspect-fork.ps1 重建原始差异报告时需要用户原始 ZIP，本包没有重复收录它。原路径为 D:\Downloads\IDM\heige-codex-skin-studio-main.zip，SHA-256 为 3188139cc96992b52c90cdbc76a6288e6ede62d480434be4269c9420bb1a8d86；更换目录后应显式传入新的原 ZIP 路径。

本包未执行安装器、真实更新、提权或客户端重启。素材与社区主题的许可仍各自适用；保留 LICENSE、NOTICE.md、ASSET_PROVENANCE.md，不能因可下载而默认获得再分发权。
