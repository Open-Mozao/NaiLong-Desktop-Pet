# 奶龙桌宠 1.2.3 构建说明（BUILD.md）

作者：dy 莫躁

## 1. 版本与目标

- 产品名：`奶龙桌宠`
- 版本：`1.2.3`
- 标识：`com.nailong.pet`
- 目标平台：Windows 10/11 x64
- Rust target：`x86_64-pc-windows-msvc`
- 打包目标：NSIS 安装包
- 安装包文件名：`奶龙桌宠_1.2.3_x64-setup.exe`

## 2. 工具链（本次实际使用）

| 工具 | 版本 |
|---|---|
| Node.js | v22.23.2 |
| npm | 10.9.8 |
| rustc | 1.96.0 (x86_64-pc-windows-msvc) |
| cargo | 1.96.0 |
| Tauri CLI | 2.13.0 |

需要安装 Visual Studio C++ Build Tools（MSVC）与 Windows SDK；不要使用 `windows-gnu`。

## 3. 依赖与构建

从零复现时，先确认 Rust 目标已安装：

```powershell
rustup target add x86_64-pc-windows-msvc
```

然后在工程根目录执行：

```powershell
cd <工程根>
npm ci
npm run build
cargo check --manifest-path src-tauri/Cargo.toml --target x86_64-pc-windows-msvc
npm run tauri build -- --target x86_64-pc-windows-msvc --bundles nsis
```

`npm run build` 会执行 `tsc` 与 `vite build`。`npm run tauri build` 会先执行 `beforeBuildCommand`，再编译 Rust 并调用 NSIS。

构建前应清理旧产物，避免旧 exe/安装包混入：

```powershell
Remove-Item -Recurse -Force src-tauri\target\release -ErrorAction SilentlyContinue
Remove-Item -Recurse -Force src-tauri\target\x86_64-pc-windows-msvc\release -ErrorAction SilentlyContinue
```

NSIS 工具由 Tauri CLI 使用；首次构建可能需要联网下载 NSIS 与 WebView2 引导程序。若网络受限，先准备对应缓存再重试。

## 4. 产物位置

显式指定 target 时：

- 主程序：`src-tauri/target/x86_64-pc-windows-msvc/release/nailong-pet.exe`
- 安装包：`src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/奶龙桌宠_1.2.3_x64-setup.exe`

未指定 `--target`、直接按宿主 MSVC 构建时，产物在 `src-tauri/target/release/` 下；两种路径不要混用。本次交付以显式 `x86_64-pc-windows-msvc` 的产物为准。

## 5. WebView2 模式

`src-tauri/tauri.conf.json` 中：

```json
"webviewInstallMode": {
  "type": "downloadBootstrapper",
  "silent": true
}
```

即下载引导程序模式，不是离线大包，也不是跳过安装。目标机首次安装/启动 WebView2 时可能需要联网。该配置位于 `bundle.windows`，对 NSIS 打包分支生效。

## 6. 图标

- 源文件：`src-tauri/icons/icon.ico`
- 内尺寸：16、24、32、48、64、128、256
- EXE/安装包图标：同一 `icons/icon.ico`
- 托盘：`src-tauri/icons/tray.png`（64×64，同一套奶龙图标来源）
- 替换图标时保持 `tauri.conf.json` 的 `bundle.icon` 与 `bundle.windows.nsis.installerIcon` 指向同一套资源。

## 7. 资源结构

构建后的 `dist` 是前端资源根，最终嵌入应用：

```text
dist/
  index.html                 主桌宠窗口
  settings.html              设置页
  advanced.html              高级选项
  texts.html                 文本自定义
  assets/                    编译后的 JS/CSS
  pets/nailong/
    manifest.json            帧列表、fps、loop、缩放、锚点、audioSrc 等
    frames/                  36 张序列帧（click/disappointed/drag/idle/sleep/think/walk）
    video/laugh.webm         透明大笑视频
    video/laugh.mp3          大笑音频
```

不在构建资源中的内容：`assets-source/`、`tools/`、旧构建日志、`archive/`、`node_modules/`、`src-tauri/target/`。调试预览页已从 `public/` 移到 `assets-source/diag/`，不会打进安装包。

## 8. 权限与外部链接

`src-tauri/capabilities/default.json` 的 `opener:allow-open-url` 仅放行：

```json
{ "url": "https://www.douyin.com" }
```

没有 `http://`、没有其他域名、没有通配符。开机自启权限只放行 `autostart:enable/disable/is-enabled`。

## 9. 开机自启与卸载

- 自启实现使用 Tauri autostart 插件，写入运行时 `current_exe()` 的绝对路径，不使用编译期常量或 `target` 开发路径。
- `src-tauri/nsis-hooks.nsh` 在卸载前清理 HKCU Run 自启项，并在卸载后清理 `%APPDATA%\com.nailong.pet` 与 `%LOCALAPPDATA%\com.nailong.pet`。
- 卸载会关闭进程、清理自启项和本地数据；README 已写明。

## 10. S5.18 一键卸载：构建、路径与恢复

### 10.1 组成文件

- `src-tauri/src/uninstall.rs`：Rust 命令 `uninstall_begin` / `uninstall_ready`，负责准备、隐藏/恢复窗口与托盘、调用辅助进程、退出主进程。
- `src-tauri/uninstall-helper.ps1`：编译期通过 `include_str!` 嵌入 exe；运行时释放到 `%TEMP%\nailong-uninstall-<pid>-<时间戳>`，由 Windows PowerShell 5.1 承载两个确认 WinForms 窗口和一个进度窗口。
- `src/uninstall-config.ts`：前端入口开关；Rust 侧 `UNINSTALL_ENABLED` 为第二道校验。两处默认 `true`，临时禁用时两处都改为 `false` 后重新构建。
- 三张图片通过 `include_bytes!` 嵌入并释放到同一临时目录：`idle-00.png`（站立）、`disappointed-00.png`（失望）、`sleep-00.png`（睡觉），均按 160×160、等比居中显示。

### 10.2 卸载器路径

- 运行时从 `std::env::current_exe()` 的父目录查找 `uninstall.exe`，例如 `%LOCALAPPDATA%\奶龙桌宠\uninstall.exe`。不读取、不硬编码 `src-tauri/target/release`。
- NSIS 构建脚本由 Tauri 生成，安装时执行 `WriteUninstaller "$INSTDIR\uninstall.exe"`；辅助进程调用 `uninstall.exe /S`，由 NSIS 删除安装目录、快捷方式、自启项与应用数据。
- 开发环境直接运行 `src-tauri/target/release/nailong-pet.exe` 时通常没有同目录 `uninstall.exe`；入口仍会走确认流程，但进度窗口会显示“未找到安装目录中的卸载程序；未删除任何用户数据”，不会执行真实卸载。**禁止在开发环境测试真实卸载**。

### 10.3 数据备份与失败恢复

- 进度进程在调用卸载器前，把 `%APPDATA%\com.nailong.pet` 与 `%LOCALAPPDATA%\com.nailong.pet` 复制到 `%TEMP%\nailong-uninstall-data-<GUID>`。
- 卸载器退出码非 0、或安装目录中的 `nailong-pet.exe` 仍存在时，辅助进程把备份恢复到原路径，并提示手动运行安装目录中的卸载程序；不会把半卸载状态当成成功。
- 卸载成功且主程序已移除时，清理应用数据与临时备份；用户自行导出的备份目录、安装包、桌面无关文件不在清理范围。
- 数据恢复失败时，临时备份目录会保留；路径写入 `%TEMP%` 下的辅助进程日志，便于手动恢复。

### 10.4 发布前检查

```powershell
cd <工程根>
npm run build
cargo check --manifest-path src-tauri/Cargo.toml
npm run tauri build -- --bundles nsis
```

- 构建后确认安装目录存在 `uninstall.exe`，主程序与辅助脚本均已嵌入。
- 真实卸载、三对话框、数据恢复、自启/快捷方式清理、Win10/Win11 与 100%/150% 缩放均由用户按《TESTING.md》在备份后手测；Agent 不执行。

## 11. 已知构建警告

- Vite 提示 `vite.config.ts` 使用 `__dirname`，未来 Vite 主版本建议改为 `import.meta.dirname`。这是非阻断警告，当前构建成功。
- 本次 Rust release 构建没有编译错误；最终构建命令输出中未发现 Rust 编译警告。
- 未做代码签名，SmartScreen 可能拦截；这是 S6 明确不做的范围。
## 12. S5.19 档位化、概率自定义、连击特效与新开关（历史）

### 12.1 版本与产物

- S5.19 为上一版；当前构建版本以本文第 1 节的 `1.2.3` 为准。
- S5.19 安装包文件名使用上一版号，不再用于当前交付。
- 发布者与版权不变：`publisher=dy 莫躁`、`copyright=作者：dy 莫躁`。

### 12.2 代码变更点

- `src/settings-store.ts`：新增 `multiGrab`、`chatEnabled`、`sleepTimeMin`、`idleWalkPct`/`idleSleepPct`/`idleGrabPct`、`dialogGapSec`；新增档位常量与吸附函数；`loadSettings` 升级时写回吸附后的新值。
- `settings.html` / `src/settings.ts` / `src/settings.css`：滑条改五/三档分段控件；新增睡觉时间、奶龙闲聊、空闲概率三滑条与全 0 回退提示；移除只读说明行；关于页增加默认折叠更新日志。
- `advanced.html` / `src/advanced.ts`：多奶龙区块增加「偷偷拖拽鼠标」，仅多奶龙开启时显示。
- `src/dialog-texts.ts` / `src/text-editor.ts` / `texts.html`：追上组第 3 条默认文案改为「你的胆子真是肥嘟嘟的。」；新增「连击」组，组数由 9 改为 10。
- `src/main.ts`：睡觉自然醒改读 `sleepTimeMin`；空闲概率按配置权重归一化并排除禁用项；站立闲聊开关暂停/恢复计时；连击文本独立覆盖层与计时器；轻量 DOM 烟花层。
- `index.html` / `src/styles.css`：新增 `#fx-layer` 与 `#combo-layer`，均不拦截指针、不新开窗口。

### 12.3 构建与自检

```powershell
cd <工程根>
npm run build
cargo check --manifest-path src-tauri/Cargo.toml
npm run tauri build -- --bundles nsis
```

- `npm run build` 执行 `tsc && vite build`，当前退出码 0。
- 旧滑条值升级：桌宠大小 80/100/120/150/200；奶德 0.8/0.9/1/1.25/1.5；对话文字 80/100/120/140/160；空闲触发 30/60/180/300/600 秒；对话间隔 15/30/60 秒；拖鼠标时长 ≤7.5→5、7.6–12.5→10、>12.5→15。
- Agent 不启动应用、不模拟输入、不截图、不听音频；运行态验收由用户按 `TESTING.md` 执行。

## 13. S5.20 自我介绍修复、默认 10 只与真假奶龙

### 13.1 版本与产物

- 对外版本号：`1.2.2`（`package.json`、`package-lock.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock` 同步）。
- 安装包文件名：`奶龙桌宠_1.2.3_x64-setup.exe`；免安装主程序：`奶龙桌宠_1.2.2.exe`；源码快照：`奶龙桌宠_1.2.2_源码仓库.zip`。
- 发布者与版权不变：`publisher=dy 莫躁`、`copyright=作者：dy 莫躁`。

### 13.2 代码变更点

- 自我介绍：`src/main.ts` 完成标记只在 `complete` / `drag` 写入；`initMultiOnBoot` 首次启动先只创建主奶龙；`showIntroLine` 使用 `showDialogImmediate("intro", ...)` 独占显示；设置先于标记读取；`finishIntro` 后再补建普通奶龙；新增 `[S5.20]` 日志。
- 默认数量：`src/settings-store.ts` 的 `DEFAULT_SETTINGS.petCount` 改为 10；`src/main.ts`、`src/advanced.ts`、`advanced.html` 的非有限值回退/初始值同步为 10；已有持久化值由 `buildSettings` 保留；恢复默认回到 10 且多奶龙开关关闭。
- 真假奶龙：`src/main.ts` 新增游戏状态机、排列/飞速移动/停止/选择/成功/失败/返程、游戏原点、右键菜单入口与锁定、输入拦截；`src-tauri/src/lib.rs` 新增 `GAME_ACTIVE`、`TrayMenuState`、`game_set_active` 与托盘锁定；`src-tauri/src/multi.rs` 新增 `GameStatus` / `multi_game_status`。
- 关于页：`settings.html` 标题改为「更新日志（v1.2.2）」并追加「新增真假奶龙游戏。」；`src/settings.ts` 版本回退改为 `v1.2.2`。

### 13.3 构建与自检

```powershell
cd <工程根>
npm run build
cargo check --manifest-path src-tauri/Cargo.toml --target x86_64-pc-windows-msvc
npm run tauri build -- --target x86_64-pc-windows-msvc --bundles nsis
```

- 构建前清理旧 `src-tauri/target/release` 与显式 target 目录，避免旧版本 exe/安装包混入。
- Agent 只执行构建与静态检查；不启动应用、不模拟输入、不截图、不听音频、不双击安装包、不执行真实卸载。运行态验收由用户按 `TESTING.md` 执行。
- 游戏开始若正在大笑，本版选择“立即静音/停止当前大笑”，不等待播完；README 与用户测试清单按此口径说明。

## 14. S5.21 右键改名、设置说明人话与封包

### 14.1 代码与文案变更

- `src/main.ts`：右键菜单项文案改为“偷鼠标”；菜单 id `ctx-manual-grab`、启用条件、慢拖、可挣脱、4 秒未抓到直接返程等行为不变。右键失败仍不播失望、不播文本。
- `settings.html` / `advanced.html`：所有 `.hint` 改为一行、30 字内的人话；新增“偷鼠标”与“空闲/惩罚形态”的关系说明；不再出现状态机、锁、槽位、池、DPI、manifest、锚点等词。
- `src/settings.css`：说明文字单行显示，并加 `max-width`、`overflow` 与省略号保护，避免 100% / 150% 缩放下遮挡右侧控件。
- `src/settings.ts`：恢复默认设置弹窗改为普通话说明，去掉“完成标记”“窗口位置”等内部术语。
- `settings.html`：恢复默认按钮加 `title` 提示“把所有设置和自定义文字恢复默认，不可撤销”。

### 14.2 源码包清理口径

`nailong-pet-src-v1.2.2.zip` 只包含源码仓库跟踪的文件，明确排除：

- `node_modules/`、`dist/`、`src-tauri/target/`、`src-tauri/gen/schemas/`。
- `.tmp/`、`build-check/`、`tools/`、`scripts/`、`assets-source/`。
- `.vscode/`、`.idea/`、日志文件、原始视频/参考图、个人路径与临时脚本。
- `release-v1.2.2/` 与安装包/zip 等发布产物。

源码包以干净快照生成，不把本机绝对路径、用户目录或调试输出带进去。

### 14.3 构建与发布校验

```powershell
cd <工程根>
Remove-Item -Recurse -Force src-tauri\target\release -ErrorAction SilentlyContinue
Remove-Item -Recurse -Force src-tauri\target\x86_64-pc-windows-msvc\release -ErrorAction SilentlyContinue
npm ci
npm run build
cargo check --manifest-path src-tauri/Cargo.toml --target x86_64-pc-windows-msvc
npm run tauri build -- --target x86_64-pc-windows-msvc --bundles nsis
```

发布前核对：

- `dist` 内全部 36 张序列帧、`manifest.json`、`laugh.webm`、`laugh.mp3` 与多尺寸图标齐全。
- `opener:allow-open-url` 仅放行 `https://www.douyin.com`。
- NSIS 使用 `downloadBootstrapper`；自启写当前用户 Run 键；多奶龙默认关闭、数量默认 10。
- 安装包、发布说明与源码 zip 的 SHA-256 写入 `release-v1.2.2/SHA256SUMS.txt`。
- S5.21 阶段 Agent 不双击安装包、不运行应用、不截图、不登录 GitHub、不上传 Release；S5.22 修正只做代码与构建级自检，不运行应用。

## 15. S5.22 真假奶龙随机化、首次启动自我介绍与卸载误报

### 15.1 版本与产物

- 对外版本号：`1.2.3`（`package.json`、`package-lock.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock` 同步）。
- 安装包：`奶龙桌宠_1.2.3_x64-setup.exe`；源码快照：`nailong-pet-src-v1.2.3.zip`。
- 发布目录：工程根 `release-v1.2.3/`。

### 15.2 代码变更点

- 真假奶龙：`src/main.ts` 新增 `shuffleGameLabels()`、`gameDistance()`、`gameMapLog()`、`computeGameStopPoints()`；`computeGameLayout()` 先洗牌再放格；停止阶段使用独立随机候选点；新增 `gameLayoutTargets`、`gameTraces` 与 `gameState()`/`gameTrace()`/`startGame()`/`selectGame()`/`endGame()` 调试入口。
- 自我介绍：删除 `introOnStart` 设置字段/默认值/读取、设置页开关、`src/settings.ts` 同步与监听；`maybeStartIntroOnBoot()` 只判断完成标记，不存在时无条件播放；`initMultiOnBoot()`/`syncMultiWindows()` 在介绍未完成时延迟普通奶龙。
- 卸载误报：`src-tauri/uninstall-helper.ps1` 仅在 `uninstaller.ExitCode -ne 0` 时恢复数据；恢复前补建目标父目录；退出码 0 直接走成功清理。

### 15.3 构建与自检

```powershell
cd <工程根>
npm run build
cargo check --manifest-path src-tauri/Cargo.toml --target x86_64-pc-windows-msvc
npm run tauri build -- --target x86_64-pc-windows-msvc --bundles nsis
```

- `npm run build` 退出码 0；`cargo check` 退出码 0；`npm run tauri build` 退出码 0，release 编译 1 分 48 秒，NSIS 生成 1.2.3 安装包。
- 本轮不运行应用、不点击、不截图、不做音频与安装/卸载验证；运行态项目由用户按 `TESTING.md` 执行。

### 15.4 S5.22 修正（连击文本区间与更新日志）

- 连击文本：`src/main.ts` 的 `COMBO_TEXT_MIN` 改为 `1`，删除 `COMBO_TEXT_MAX`，`comboTextEligible()` 去掉上界判断；其余计时、2 秒时长、循环抽取、中断停止规则不变。
- 文案提示：`src/dialog-texts.ts` 连击组说明改为“连击数 ≥1 时每约 15 秒随机显示一条，固定 2 秒”。
- 更新日志：`settings.html` 关于页折叠区、`RELEASE_NOTES_1.2.3.md`、`CHANGELOG.md` 三处移除“真假奶龙的排列位置和停止位置改为真正随机”“移除启动时播放自我介绍开关”，保留“修复首次启动未播放自我介绍的问题”，并补充连击触发区间。
- 重新构建：安装包、主程序、`SHA256SUMS.txt`、`RELEASE_NOTES_1.2.3.md`、源码 zip 全部重出；版本号保持 `1.2.3`（1.2.2 已对外发布）。

### 15.5 S5.23 关于页版权与安全声明

- 关于页：`settings.html` 在更新日志 `details.changelog` 之后新增 `details.changelog.legal-notice`，标题“版权与安全声明”，默认不写 `open`，展开状态不持久化。
- 文案：版权段以 `© 2026 dy 莫躁。` 开头；安全段以 `2026 年版安全声明：` 开头；两段位于 `.legal-body`，段间用标签与间距分隔。
- 样式：`src/settings.css` 新增 `.legal-notice` 规则，复用 `.changelog` 标题字号；正文 `var(--muted)`、11.5px、行高 1.65、`overflow-wrap: anywhere`；内容区 `overflow-x: hidden`，底部按钮在滚动区外。
- 文档：README 新增“版权与安全声明”章节并链接 `PRIVACY.md`、`ASSETS_NOTICE.md`；两文件保持原有完整内容未删减。
- 更新日志：关于页、`RELEASE_NOTES_1.2.3.md`、`CHANGELOG.md` 均追加“关于页新增版权与安全声明（折叠）。”，未恢复被移除的两条。
- 构建：`npm run build` 退出码 0；`cargo check` 退出码 0（2.50s）；`npm run tauri build` 退出码 0，release 编译 1 分 58 秒；安装包 8,550,151 B，SHA-256 `E3B08D90530C17EB009D3C647175A51A7E34B07A6E5D6FE5AA889E8EFD031F58`。




