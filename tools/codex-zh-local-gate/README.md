# Codex 中文界面本地开关

Codex 自带中文语言包，`~/.codex/config.toml` 里也有 `[desktop] localeOverride = "zh-CN"`，但界面中文由一个远程灰度开关（Statsig，键 `72216192`，参数 `enable_i18n`）控制。该开关从 `ab.chatgpt.com` 下发，这个域名在国内被 SNI 阻断（真实 IP `104.18.32.47` / `172.64.155.209` 直连也会被 reset），所以开关永远取不到值，界面退回英文。

这个小工具在本机冒充 `ab.chatgpt.com`，只返回一条 “开启中文” 的开关数据，其它开关一律保持无值。不碰 Codex 安装文件，不需要代理。

## 一次性安装

1. 右键“以管理员身份”运行 PowerShell，执行：

   ```
   cd D:\codex\heige-codex-skin-studio-fork\tools\codex-zh-local-gate
   .\setup.ps1
   ```

   它会做三件事：生成本地 CA 与 `ab.chatgpt.com` 证书；把根证书装进当前用户的“受信任的根证书颁发机构”；在 hosts 里加一行 `127.0.0.1 ab.chatgpt.com`。

2. 如果 setup 提示 hosts 写入失败，用管理员权限重跑一次 `setup.ps1` 即可。

## 日常使用

1. 双击 `start.cmd`（会开一个窗口，关掉窗口即停止服务）。
2. 正常打开 Codex，界面就是中文。

服务停掉后界面通常仍是中文，因为 Codex 会把开关值缓存到本地；只有缓存失效或切换账号后才需要重新启动 `start.cmd`。想永久稳，就养成“先开 start.cmd，再开 Codex”的习惯。

## 撤销

管理员 PowerShell 执行 `.\uninstall.ps1`：删 hosts 记录、卸载根证书、停止服务。Codex 会回到原来的英文界面。

## 注意

- 会修改系统 hosts 并安装一张根证书（仅当前用户、仅 `ab.chatgpt.com`），对全机程序生效，介意的话不要装。
- Codex 更新后如果换了开关域名或加了证书固定，这套会失效，需要重新适配。
- 只伪造 `enable_i18n`，不会开启别的灰度功能。
- 证书私钥在 `certs/ab.chatgpt.com.pfx`，口令在 `certs/pfx-password.txt`，别外传。
