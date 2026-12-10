# 视觉素材来源与再分发状态

## Xiaox 本地构建新增素材（2026-11-19）

`assets/xiaox/icon-source.jpeg` 是用户本次提供并指定用作程序图标的原始图片，来源路径为 `D:/Downloads/IDM/20171014192606_trdES.jpeg`。`assets/xiaox/studio.ico` 由 `tools/build-windows-icon.py` 编码成 16／24／32／48／64／128／256 像素 Windows 图标，保留原图风格。使用授权范围为本次本地构建；未据此推断第三方图像的其他权利或公开发布许可。

`assets/windows-previews/*.png` 为原有 13 套 `themes/*/hero.webp` 的 Windows 图库缩略图，由 `tools/render-theme-previews.py` 按主题焦点转换为 480×300 PNG。`assets/windows-previews/index.json` 逐项记录源路径、源 SHA-256 和输出 SHA-256。它们继承下表对应原素材的来源记录，未新增主题图片。此小节是无 Git 元数据的本地二改补充；以下上游来源表及发布记录保持原样。

本表记录当前仓库能够证明的事实与项目所有者作出的发布决定。Git 历史能证明文件何时进入仓库，不能单独证明原始作者、生成工具、授权链或再分发许可。

`node scripts/check-asset-provenance.mjs --check` 校验清单完整性。公开发布前必须运行 `node scripts/check-asset-provenance.mjs --release`；它接受「已验证可公开再分发」或「项目所有者确认公开发布」两种状态。后者表示项目所有者在知悉来源记录边界后明确接受公开发布风险，不等同于第三方法律意见或商业授权证明。

2026-07-17，项目所有者确认当时清单中的视觉素材可以随 `v5.2.1` 公开发布。2026-07-18，项目所有者提供两张当前 Mac 的 Codex 真机截图，并明确要求更新到 GitHub 项目介绍区；同日提供两张悟空主题生成图，明确要求制作成内置预设并公开发布。2026-08-11，项目所有者提供一张当前 Mac 的 WorkBuddy 真机截图（Miku 488137 主题），并明确要求补充到 GitHub 项目介绍区开头。2026-08-23，项目所有者提供一张 HeiGe 皮肤启动器 5.5.15 真机截图，并明确要求放入 GitHub 介绍页面作为更新声明。后续新增素材仍须逐项登记，未经验证或所有者确认的状态继续阻断 Release。

| 仓库路径 | 用途 | 已知创建或来源证据 | 已知许可 | 再分发状态 | 替换行动 |
| --- | --- | --- | --- | --- | --- |
| `assets/miku-character.png` | Miku 主题角色图层 | 来源证据缺失，授权未验证 | 未知 | 项目所有者确认公开发布 | 后续可替换为权利记录更完整的素材 |
| `assets/launcher/miku-launcher-icon.png` | macOS 启动器图标母版 | 2026-08-19 按项目所有者要求，以 `assets/miku-character.png` 为参考经图像生成工具编辑衍生 | 未知，继承角色源图未验证的授权状态 | 项目所有者确认公开发布 | 公开分发前补齐角色及源图授权，或替换为原创素材 |
| `assets/launcher/AppIcon.icns` | macOS 启动器 Bundle 图标 | 2026-08-19 由 `assets/launcher/miku-launcher-icon.png` 的标准尺寸 iconset 确定性衍生 | 未知，继承图标母版与角色源图未验证的授权状态 | 项目所有者确认公开发布 | 与图标母版同步替换或补齐权利记录 |
| `assets/launcher/LauncherLogo.png` | macOS 启动器窗口内置 Logo | 2026-08-21 按项目所有者要求，以 `assets/miku-character.png` 中的核心人物为参考，经图像生成工具重构为正方形上半身构图 | 未知，继承角色源图未验证的授权状态 | 项目所有者确认公开发布 | 公开分发前补齐角色及源图授权，或替换为原创素材 |
| `assets/miku-full-canvas.png` | Miku 主题完整画布 | 来源证据缺失，授权未验证 | 未知 | 项目所有者确认公开发布 | 后续可替换为权利记录更完整的素材 |
| `assets/miku-hero.png` | Miku 主题主视觉 | 来源证据缺失，授权未验证 | 未知 | 项目所有者确认公开发布 | 后续可替换为权利记录更完整的素材 |
| `assets/miku-polaroid.png` | Miku 主题拍立得装饰 | 来源证据缺失，授权未验证 | 未知 | 项目所有者确认公开发布 | 后续可替换为权利记录更完整的素材 |
| `assets/miku-portrait-reference.png` | Miku 主题肖像参考 | 来源证据缺失，授权未验证 | 未知 | 项目所有者确认公开发布 | 后续补齐可核验来源或替换 |
| `assets/miku-reference.png` | Miku 主题构图参考 | 来源证据缺失，授权未验证 | 未知 | 项目所有者确认公开发布 | 后续补齐可核验来源或替换 |
| `assets/miku-sidebar-wash.png` | Miku 主题侧栏纹理 | 来源证据缺失，授权未验证 | 未知 | 项目所有者确认公开发布 | 后续可替换为权利记录更完整的素材 |
| `assets/windows-previews/caishen-readable.png` | Windows 主题库缩略图 | 由 `themes/caishen-readable/hero.webp` 经 `tools/render-theme-previews.py` 确定性生成；`assets/windows-previews/index.json` 记录输入、输出与 SHA-256 | 继承对应主题素材许可；Caishen 源素材在上游标注 MIT，第三方视觉权利边界仍按源仓库记录 | 项目所有者确认公开发布 | 源主题更换时重新生成并同步索引 |
| `assets/windows-previews/dalao-dianyan.png` | Windows 主题库缩略图 | 由 `themes/dalao-dianyan/hero.webp` 经 `tools/render-theme-previews.py` 确定性生成；`assets/windows-previews/index.json` 记录输入、输出与 SHA-256 | 继承对应主题素材未验证的授权状态 | 项目所有者确认公开发布 | 源主题更换时重新生成并同步索引 |
| `assets/windows-previews/deepspace-dawn.png` | Windows 主题库缩略图 | 由 `themes/deepspace-dawn/hero.webp` 经 `tools/render-theme-previews.py` 确定性生成；`assets/windows-previews/index.json` 记录输入、输出与 SHA-256 | 继承对应主题素材未验证的授权状态 | 项目所有者确认公开发布 | 源主题更换时重新生成并同步索引 |
| `assets/windows-previews/deepspace-star.png` | Windows 主题库缩略图 | 由 `themes/deepspace-star/hero.webp` 经 `tools/render-theme-previews.py` 确定性生成；`assets/windows-previews/index.json` 记录输入、输出与 SHA-256 | 继承对应主题素材未验证的授权状态 | 项目所有者确认公开发布 | 源主题更换时重新生成并同步索引 |
| `assets/windows-previews/dragonball-nimbus.png` | Windows 主题库缩略图 | 由 `themes/dragonball-nimbus/hero.webp` 经 `tools/render-theme-previews.py` 确定性生成；`assets/windows-previews/index.json` 记录输入、输出与 SHA-256 | 继承对应主题素材未验证的第三方角色权利边界 | 项目所有者确认公开发布 | 源主题更换时重新生成并同步索引 |
| `assets/windows-previews/dragonball-super-saiyan.png` | Windows 主题库缩略图 | 由 `themes/dragonball-super-saiyan/hero.webp` 经 `tools/render-theme-previews.py` 确定性生成；`assets/windows-previews/index.json` 记录输入、输出与 SHA-256 | 继承对应主题素材未验证的第三方角色权利边界 | 项目所有者确认公开发布 | 源主题更换时重新生成并同步索引 |
| `assets/windows-previews/genshin-dawn.png` | Windows 主题库缩略图 | 由 `themes/genshin-dawn/hero.webp` 经 `tools/render-theme-previews.py` 确定性生成；`assets/windows-previews/index.json` 记录输入、输出与 SHA-256 | 继承对应主题素材未验证的授权状态 | 项目所有者确认公开发布 | 源主题更换时重新生成并同步索引 |
| `assets/windows-previews/genshin-night.png` | Windows 主题库缩略图 | 由 `themes/genshin-night/hero.webp` 经 `tools/render-theme-previews.py` 确定性生成；`assets/windows-previews/index.json` 记录输入、输出与 SHA-256 | 继承对应主题素材未验证的授权状态 | 项目所有者确认公开发布 | 源主题更换时重新生成并同步索引 |
| `assets/windows-previews/miku-488137.png` | Windows 主题库缩略图 | 由 `themes/miku-488137/hero.webp` 经 `tools/render-theme-previews.py` 确定性生成；`assets/windows-previews/index.json` 记录输入、输出与 SHA-256 | 继承对应主题素材未验证的授权状态 | 项目所有者确认公开发布 | 源主题更换时重新生成并同步索引 |
| `assets/windows-previews/naruto-hokage.png` | Windows 主题库缩略图 | 由 `themes/naruto-hokage/hero.webp` 经 `tools/render-theme-previews.py` 确定性生成；`assets/windows-previews/index.json` 记录输入、输出与 SHA-256 | 继承对应主题素材未验证的授权状态 | 项目所有者确认公开发布 | 源主题更换时重新生成并同步索引 |
| `assets/windows-previews/naruto-sasuke.png` | Windows 主题库缩略图 | 由 `themes/naruto-sasuke/hero.webp` 经 `tools/render-theme-previews.py` 确定性生成；`assets/windows-previews/index.json` 记录输入、输出与 SHA-256 | 继承对应主题素材未验证的授权状态 | 项目所有者确认公开发布 | 源主题更换时重新生成并同步索引 |
| `assets/windows-previews/wuthering-echo.png` | Windows 主题库缩略图 | 由 `themes/wuthering-echo/hero.webp` 经 `tools/render-theme-previews.py` 确定性生成；`assets/windows-previews/index.json` 记录输入、输出与 SHA-256 | 继承对应主题素材未验证的授权状态 | 项目所有者确认公开发布 | 源主题更换时重新生成并同步索引 |
| `assets/windows-previews/wuthering-tide.png` | Windows 主题库缩略图 | 由 `themes/wuthering-tide/hero.webp` 经 `tools/render-theme-previews.py` 确定性生成；`assets/windows-previews/index.json` 记录输入、输出与 SHA-256 | 继承对应主题素材未验证的授权状态 | 项目所有者确认公开发布 | 源主题更换时重新生成并同步索引 |
| `assets/xiaox/icon-source.jpeg` | Xiaox Studio 图标原始素材 | 用户于 2026-11-23 提供 `D:/Downloads/IDM/20171014192606_trdES.jpeg` 并指定用于 Studio 图标；仓库文件为保留的原始 JPEG | 用户提供素材；未取得可独立核验的第三方图像授权链 | 项目所有者确认本地构建使用 | 仅随本次本地构建使用；公开再分发前补齐授权或替换为原创图标 |
| `assets/previews/genshin-impact-codex-ui-1.webp` | Genshin 预设预览 | 来源证据缺失，授权未验证 | 未知 | 项目所有者确认公开发布 | 后续补齐来源记录或替换预览 |
| `assets/previews/genshin-impact-codex-ui-2.webp` | Genshin 预设预览 | 来源证据缺失，授权未验证 | 未知 | 项目所有者确认公开发布 | 后续补齐来源记录或替换预览 |
| `assets/previews/love-and-deepspace-codex-ui-1.webp` | Love and Deepspace 预设预览 | 来源证据缺失，授权未验证 | 未知 | 项目所有者确认公开发布 | 后续补齐来源记录或替换预览 |
| `assets/previews/love-and-deepspace-codex-ui-2.webp` | Love and Deepspace 预设预览 | 来源证据缺失，授权未验证 | 未知 | 项目所有者确认公开发布 | 后续补齐来源记录或替换预览 |
| `assets/previews/miku-studio.webp` | Miku Studio 预览 | 来源证据缺失，授权未验证 | 未知 | 项目所有者确认公开发布 | 后续补齐来源记录或替换预览 |
| `assets/previews/naruto-codex-ui-1.webp` | Naruto 预设预览 | 来源证据缺失，授权未验证 | 未知 | 项目所有者确认公开发布 | 后续补齐来源记录或替换预览 |
| `assets/previews/naruto-codex-ui-2.webp` | Naruto 预设预览 | 来源证据缺失，授权未验证 | 未知 | 项目所有者确认公开发布 | 后续补齐来源记录或替换预览 |
| `assets/previews/wuthering-waves-codex-ui-1.webp` | Wuthering Waves 预设预览 | 来源证据缺失，授权未验证 | 未知 | 项目所有者确认公开发布 | 后续补齐来源记录或替换预览 |
| `assets/previews/wuthering-waves-codex-ui-2.webp` | Wuthering Waves 预设预览 | 来源证据缺失，授权未验证 | 未知 | 项目所有者确认公开发布 | 后续补齐来源记录或替换预览 |
| `custom-pet/miku-future/spritesheet.webp` | Miku 宠物精灵图 | 来源证据缺失，授权未验证 | 未知 | 项目所有者确认公开发布 | 后续可替换为权利记录更完整的精灵图 |
| `themes/dalao-dianyan/hero.webp` | Dalao Dianyan 主题主视觉 | 来源证据缺失，授权未验证 | 未知 | 项目所有者确认公开发布 | 后续补充人物及图像权利记录 |
| `themes/deepspace-dawn/hero.webp` | Deepspace Dawn 主题主视觉 | 来源证据缺失，授权未验证 | 未知 | 项目所有者确认公开发布 | 后续可替换为权利记录更完整的素材 |
| `themes/deepspace-star/hero.webp` | Deepspace Star 主题主视觉 | 来源证据缺失，授权未验证 | 未知 | 项目所有者确认公开发布 | 后续可替换为权利记录更完整的素材 |
| `themes/dragonball-nimbus/hero.webp` | 龙珠筋斗云主题主视觉 | 项目所有者于 2026-07-18 提供生成 PNG，并明确要求制作预设后公开发布；仓库保存压缩 WebP | 画面含第三方角色形象，项目未取得可独立核验的第三方授权文件 | 项目所有者确认公开发布 | 后续可替换为权利记录更完整的原创角色素材 |
| `themes/dragonball-super-saiyan/hero.webp` | 龙珠超级赛亚人主题主视觉 | 项目所有者于 2026-07-18 提供生成 PNG，并明确要求制作预设后公开发布；仓库保存压缩 WebP | 画面含第三方角色形象，项目未取得可独立核验的第三方授权文件 | 项目所有者确认公开发布 | 后续可替换为权利记录更完整的原创角色素材 |
| `themes/genshin-dawn/hero.webp` | Genshin Dawn 主题主视觉 | 来源证据缺失，授权未验证 | 未知 | 项目所有者确认公开发布 | 后续可替换为权利记录更完整的素材 |
| `themes/genshin-night/hero.webp` | Genshin Night 主题主视觉 | 来源证据缺失，授权未验证 | 未知 | 项目所有者确认公开发布 | 后续可替换为权利记录更完整的素材 |
| `themes/miku-488137/hero.webp` | Miku 主题主视觉 | 来源证据缺失，授权未验证 | 未知 | 项目所有者确认公开发布 | 后续可替换为权利记录更完整的素材 |
| `themes/miku-488137/logo.webp` | Miku 主题 Logo | 来源证据缺失，授权未验证 | 未知 | 项目所有者确认公开发布 | 后续补充标识来源或替换 |
| `themes/miku-488137/polaroid.webp` | Miku 主题拍立得装饰 | 来源证据缺失，授权未验证 | 未知 | 项目所有者确认公开发布 | 后续可替换为权利记录更完整的素材 |
| `themes/naruto-hokage/hero.webp` | Naruto Hokage 主题主视觉 | 来源证据缺失，授权未验证 | 未知 | 项目所有者确认公开发布 | 后续可替换为权利记录更完整的素材 |
| `themes/naruto-sasuke/hero.webp` | Naruto Sasuke 主题主视觉 | 来源证据缺失，授权未验证 | 未知 | 项目所有者确认公开发布 | 后续可替换为权利记录更完整的素材 |
| `themes/wuthering-echo/hero.webp` | Wuthering Echo 主题主视觉 | 来源证据缺失，授权未验证 | 未知 | 项目所有者确认公开发布 | 后续可替换为权利记录更完整的素材 |
| `themes/wuthering-tide/hero.webp` | Wuthering Tide 主题主视觉 | 来源证据缺失，授权未验证 | 未知 | 项目所有者确认公开发布 | 后续可替换为权利记录更完整的素材 |
| `themes/caishen-readable/hero.webp` | 财神清爽可读主题主视觉 | 来源为 `ChannelerH/codex-skin-packs` 的 `packs/caishen-readable/background.png`；该源仓库标注为 public-safe 公开素材，本次使用 ffmpeg/cwebp 适配为 1600x900 WebP | MIT License in source repository; visual rights record follows the source package | 项目所有者确认公开发布 | 保留上游链接与转换记录；后续可替换为原始生成记录更完整的素材 |

MIT 许可证只适用于软件代码，不自动改变第三方可能拥有的素材权利。项目所有者确认发布表示接受当前发布决定及其风险。新增、替换或删除图片后，必须运行 `node scripts/check-asset-provenance.mjs --check`，并在同一变更中同步本表。
