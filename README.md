# 奶龙桌宠 · nailong-pet

> 一只住在 Windows 桌面上的奶龙。透明无边框、可点击、可拖拽，也会睡觉、走路、说悄悄话。

![platform](https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-0078D4)
![tauri](https://img.shields.io/badge/Tauri-2-24C8DB)
[![version](https://img.shields.io/badge/version-1.2.3-blue)](docs/RELEASE_NOTES_1.2.3.md)
[![license](https://img.shields.io/badge/license-Custom%20Non--Commercial-lightgrey)](LICENSE)

<p align="center">
  <img src="public/pets/nailong/frames/idle-00.png" width="160" alt="奶龙桌宠">
</p>

## 简介

奶龙桌宠是一个面向 Windows 10/11 的桌面宠物项目，使用 **Tauri 2 + TypeScript + Vite** 构建，Rust 负责窗口、托盘、开机自启与鼠标指针控制。角色以透明 PNG 序列帧呈现，不占用任务栏，可随时隐藏或退出。

本项目是**非官方、非商业的奶龙二创作品**，与奶龙官方及原作者无隶属或授权关系。角色形象及相关权利归原作者所有，详见 [ASSETS_NOTICE.md](ASSETS_NOTICE.md)。

## 功能

- **桌面悬浮**：透明无边框窗口，支持拖拽、点击、气泡对话与多显示器工作区。
- **点击互动**：点击会触发大笑、连击计数、奶德 `+N`、头顶小烟花与连击随机文本。
- **连击文本**：连击数 ≥ 1 即启动计时，约每 15 秒（±3 秒）随机显示一条，每条 2 秒；停止点击 2 秒后立即停止并清除。
- **多奶龙**：最多 10 只，可分别拖拽；支持同步显示、统一隐藏与性能提示。
- **真假奶龙**：右键开局，格子与奶龙随机对应、停止位置独立随机；15 秒内点中真奶龙即成功。
- **首次启动自我介绍**：首次启动无条件播放 3 条介绍；完成或拖拽终止后写入完成标记。
- **右键互动**：偷鼠标、跟着鼠标跑、安静模式、设置、真假奶龙与退出。
- **设置与自定义**：鼠标控制、开机自启、对话间隔、字号、空闲行为概率、睡觉档位、文本池增删等。
- **托盘与卸载**：托盘菜单、开机自启开关，以及带确认与进度提示的一键卸载。
- **隐私友好**：不收集用户数据，不包含账号、统计或广告 SDK；除主动点击抖音链接外不联网。

## 下载与安装

安装包、校验文件和发布说明发布在本仓库的 **Releases** 页面；仓库本身只保留源码，不提交 `exe`、安装包、`node_modules`、`target` 或 `dist`。

系统要求：

- Windows 10/11 x64
- WebView2 Runtime（安装包使用 `downloadBootstrapper`，缺失时会联网下载）
- 安装包未做代码签名，SmartScreen 可能提示“未知发布者”；请确认来源后选择“更多信息 → 仍要运行”

## 开发与构建

准备环境：

- Node.js 20+（推荐 22）
- Rust stable 与 `x86_64-pc-windows-msvc` target
- Visual Studio C++ Build Tools、Windows SDK
- npm 10+

```powershell
npm ci
npm run build
cargo check --manifest-path src-tauri/Cargo.toml --target x86_64-pc-windows-msvc
npm run tauri build -- --target x86_64-pc-windows-msvc --bundles nsis
```

构建产物：

- 主程序：`src-tauri/target/x86_64-pc-windows-msvc/release/nailong-pet.exe`
- 安装包：`src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/奶龙桌宠_1.2.3_x64-setup.exe`

更完整的工具链、WebView2 模式、图标与打包说明见 [docs/BUILD.md](docs/BUILD.md)。

## 项目结构

```text
src/                        前端状态机、动画、设置、文本编辑
  main.ts                   桌宠主逻辑与交互
  settings.ts               设置页绑定与跨窗同步
  dialog-texts.ts           文本池默认值与持久化
  sprite-player.ts          PNG 序列帧播放
public/pets/nailong/        序列帧、manifest、透明视频与音频
src-tauri/                  Tauri 配置、Rust 后端、图标与 NSIS 钩子
  src/lib.rs                窗口、托盘、自启、指针控制
  src/multi.rs              多奶龙窗口管理
  src/uninstall.rs          一键卸载
docs/                       构建、验收、测试与发布说明
```

## 文档

- [完整开发与行为说明](docs/DEVELOPMENT.md)
- [构建说明](docs/BUILD.md)
- [验收报告](docs/ACCEPTANCE.md)
- [用户测试清单](docs/TESTING.md)
- [1.2.3 发布说明](docs/RELEASE_NOTES_1.2.3.md)
- [更新日志](CHANGELOG.md)
- [隐私说明](PRIVACY.md)
- [素材与二创声明](ASSETS_NOTICE.md)
- [贡献指南](CONTRIBUTING.md)
- [行为准则](CODE_OF_CONDUCT.md)

## 隐私与安全

- 不收集、不上传、不出售个人信息；设置与窗口位置只保存在本机。
- 除主动点击抖音固定链接外，应用不发起网络请求。
- “偷鼠标”只移动指针，不模拟点击、滚轮或键盘；`Esc` 可随时停止。
- 鼠标控制与开机自启均可在设置中关闭。

完整说明见 [PRIVACY.md](PRIVACY.md)。安全漏洞请按 [SECURITY.md](SECURITY.md) 私下报告。

## 版权与许可

代码与项目文档采用**自定义非商业许可**：允许个人、非商业地查看、编译、运行与修改；禁止商用、销售、付费分发或以盈利为目的的二次分发。具体条款以 [LICENSE](LICENSE) 为准。

“奶龙”角色形象、名称及相关原始设定版权归原作者/权利方所有。本项目不主张角色权利，也不代表官方；如权利方认为使用不当，请联系删除。

## 已知限制

- 安装包未签名，SmartScreen 提示属于预期行为。
- 设置页固定浅色主题，不跟随系统深色模式。
- 抢鼠标手部锚点为近似值，暂无独立 `carry-walk` 素材。
- 运行态验收（安装/卸载、多显示器、100%/150% 缩放）需在真实 Windows 环境完成。

## 致谢

感谢 Tauri、Vite、TypeScript、Rust 及所有开源依赖的作者。也感谢每一位愿意在桌面上给奶龙留一个位置的人。
