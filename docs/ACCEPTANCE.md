# 奶龙桌宠 1.2.3 验收报告（S5.23 / Agent 代码自检版）

> 本报告只记录 Agent 的代码、配置、文件与构建级自检结果。本轮不运行应用、不点击、不截图、不做音频与安装/卸载验证；C 栏全部留空，由用户按 `TESTING.md` 执行。作者：dy 莫躁。

## A. Agent 代码自检（逐项：检查位置 + 结论）

| # | 检查项 | 检查位置 | 结论与说明 |
|---|---|---|---|
| A1 | 自我介绍完成标记只在完整播放或拖拽终止时写入 | `src/main.ts` `finishIntro()`；`showIntroLine()`；`beginDrag()`；卸载准备路径 | 静态通过。`finishIntro(reason)` 仅在 `reason === "complete" \|\| "drag"` 调用 `markIntroDone()`；`debug` 不写。第 3 条播完才发 `complete`；介绍中拖拽先 `finishIntro("drag")`。 |
| A2 | 首次启动只创建主奶龙，介绍完成后才创建其余 | `src/main.ts` `initMultiOnBoot()`；`syncMultiWindows()`；`finishIntro()` | 静态通过。`IS_PRIMARY && (introActive \|\| !introDone)` 时延迟创建普通奶龙；完成或拖拽终止后统一补建。 |
| A3 | 自我介绍独占、不走对话槽、不受安静模式影响 | `src/main.ts` `showIntroLine()` → `showDialogImmediate("intro", ...)`；`enter()` quiet 拦截 | 静态通过。介绍直接写气泡，不调用 `showDialog()`，不申请 flow/random 槽；`enter()` 的 quiet 拦截列表不含 `intro`。 |
| A4 | 首次启动无条件播放；不读取“启动时播放自我介绍”开关 | `src/main.ts` `maybeStartIntroOnBoot()`；`readIntroDone()`；`src/settings-store.ts` | 静态通过。`maybeStartIntroOnBoot()` 只判断 `introDone`，不存在时直接 `startIntro("boot")`；设置存储中已无该开关字段，页面也不再渲染。 |
| A5 | 日志覆盖首启判断、标记读写、介绍开始结束 | `src/main.ts` `readIntroDone()`、`markIntroDone()`、`maybeStartIntroOnBoot()`、`startIntro()`、`showIntroLine()`、`finishIntro()` | 静态通过。日志依次输出 `[S5.22] intro marker read`、`intro marker write`、`intro boot check`、`intro start`、`intro line n/3`、`intro finish`。 |
| A6 | 多奶龙数量默认 10 | `src/settings-store.ts` `DEFAULT_SETTINGS.petCount = 10`；`src/main.ts` `clampPetCount()`；`src/advanced.ts` `clampCount()`；`advanced.html` | 静态通过。默认值、非有限值回退、高级页初始值一致为 10；范围仍 1–10。 |
| A7 | 已有数量不覆盖、恢复默认回 10、开关默认关 | `src/settings-store.ts` `buildSettings()`；`src/settings.ts` `restoreAllDefaults()`；`DEFAULT_SETTINGS.multiPetEnabled=false` | 静态通过。合法 `petCount` 原样保留；缺失/非法才回退 10；恢复默认回 10 并关闭多奶龙。 |
| A8 | 数量 > 5 性能提示 | `src/advanced.ts` `syncControls()` | 静态通过。`perfRow.hidden = !(settings.multiPetEnabled && clampCount(settings.petCount) > 5)`。 |
| A9 | 真假奶龙仅右键触发、入口条件与置灰原因 | `src/main.ts` `contextmenu` 的 `ctx-game`；`getGameMenuState()`；`requestGameFromMenu()` | 静态通过。仅右键菜单构建；依次检查游戏进行/准备、多奶龙开关、数量 ≥2、安静模式、介绍、保护期、卸载、`multi_game_status`，不可用时返回原因文案。 |
| A10 | 真奶龙固定主奶龙 | `src/main.ts` `startGameOrchestrator()`；`applyGameSpeech()`/`applyGameSuccess()`；`game-start-request` | 静态通过。普通奶龙右键只发请求，主奶龙统一开局；真奶龙弹话与成功文案只在 `IS_PRIMARY` 显示。 |
| A11 | 开局停止与记录游戏原点 | `src/main.ts` `applyGameStart()`；`readStableGamePosition()`；`gameSession.origin` | 静态通过。开局释放指针，终止空闲/睡眠/保护计时、大笑链、同步标记、冷静期、点击与连击、烟花，`enter("game")` 切站立；每只保存自己的 `origin`。 |
| A12 | 排列规则 ≤5 单行、≥6 两行、10 上 5 下 5；格子与奶龙随机对应 | `src/main.ts` `shuffleGameLabels()`；`computeGameLayout()` | 静态通过。`rows = n <= 5 ? 1 : 2`，`topCount = ceil(n/2)`，每行水平居中；10→5/5，6→3/3，7→4/3。`computeGameLayout()` 先洗牌再放格子，主奶龙不再固定第一格。 |
| A13 | 主奶龙弹话固定 2 秒、不入文本池、不遮脸 | `src/main.ts` `GAME_SPEECH_TEXT`；`applyGameSpeech()`；`layoutBubble()` | 静态通过。固定文案走 `showDialogImmediate("game", ...)`，不查文本池；`GAME_SPEECH_MS=2000`；气泡沿用头顶锚点与避让。 |
| A14 | 飞速移动 5 秒、随机方向/速度、不出屏、点击无效 | `src/main.ts` `gameStartScatter()`；`GAME_SCATTER_MS=5000`；`mousedown`/`handleClick` 的 game 分支 | 静态通过。每 360–620ms 随机角度，速度 620–980 逻辑 px/s，按工作区反弹并 clamp；游戏非选择阶段点击忽略。 |
| A15 | 停止位置独立随机、与排列格子无关、不出工作区 | `src/main.ts` `computeGameStopPoints()`；`startGameStopPhase()` | 静态通过。停止点独立生成，不复用排列格子；避开排列格与已分配点，空间不足时用不同兜底点，允许轻微重叠但不完全重合。 |
| A16 | 15 秒选择：点击有效、空白/拖拽无效、超时失败 | `src/main.ts` `startGameSelectPhase()`；`GAME_SELECT_MS=15000`；`hitTest`；`handleClick()` | 静态通过。空白在 mousedown 被 `hitTest` 拦截；拖拽直接返回；点中任意奶龙立即判定；15 秒定时器走失败分支。 |
| A17 | 成功分支：主奶龙思考 2 秒、3 条固定文本、其他站立 | `src/main.ts` `finishGameSuccess()`；`applyGameSuccess()`；`GAME_SUCCESS_TEXTS` | 静态通过。仅点中 main 进入成功；主奶龙 `setThink(true)` 并随机播 3 条固定文案之一，2 秒后返程；其他奶龙保持站立。 |
| A18 | 失败分支：其他奶龙带时差大笑、主奶龙失望到结束、特殊大笑不进锁/冷静期 | `src/main.ts` `finishGameFailure()`；`applyGameFailure()`；`handleLaughEnd()` 的 `gameSpecialLaughActive` 分支 | 静态通过。其他奶龙按累计 150–250ms 随机延迟进入特殊大笑；结束直接回 game，不占普通大笑锁、不写冷静期、不改点击计数。 |
| A19 | 游戏结束返程回各自原点、无对话/烟花、计时归零 | `src/main.ts` `beginGameReturnAll()`；`startLocalGameReturn()`；`endGameLocal()` | 静态通过。返程目标为各自 `origin`；返程无对话与烟花；结束后重置空闲/对话计时、点击、连击与覆盖层。 |
| A20 | 游戏期间右键/托盘仅退出；设置、拖拽、卸载、其他行为锁定 | `src/main.ts` game 守卫；`src-tauri/src/lib.rs` `GAME_ACTIVE`/托盘 | 静态通过。右键只构建“退出”；托盘 settings/quiet/toggle 置灰，quit 可用；设置/拖拽/卸载/同步/空闲/大笑/追逐/唤醒路径均有 game 守卫。 |
| A21 | 游戏内文本不入文本自定义、恢复默认不影响 | `src/main.ts` `GAME_SPEECH_TEXT`/`GAME_SUCCESS_TEXTS`；`src/dialog-texts.ts` `DIALOG_TEXT_GROUPS` | 静态通过。游戏文案是 `main.ts` 常量，不是 `DialogTexts` 字段，文本编辑器不渲染游戏组。 |
| A22 | 游戏与既有状态/返程/保护期/连击的互斥 | `src/main.ts` `applyGameStart()`；`enter()`；`endGameLocal()`；`multi_game_status` | 静态通过。开局清指针、睡眠/保护计时、大笑链/同步标记、冷静期、点击/连击与烟花；结束重置连击与点击。 |
| A23 | 版本号 1.2.3 与构建配置一致 | `package.json`、`package-lock.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`、`src/settings.ts`、`settings.html` | 静态通过。包、Tauri 配置、Cargo 均为 `1.2.3`；关于页显示 `v1.2.3`；安装包文件名 `奶龙桌宠_1.2.3_x64-setup.exe`。1.2.2 已对外发布，故本轮保持 1.2.3，不再升版。 |
| A24 | 关于页更新日志：已删除两条、保留修复项、追加版权声明条目、默认折叠 | `settings.html` `details.changelog`；构建后 `dist/settings.html` | 静态通过。折叠区共 9 条：修复首次启动未播放自我介绍的问题、连击随机文本改为连击数 ≥1 即可触发、关于页新增版权与安全声明（折叠）、新增空闲行为概率自定义、新增睡觉时间档位、新增连击随机文本、新增头顶小烟花特效、优化设置布局、新增真假奶龙游戏。已无“真假奶龙的排列位置和停止位置改为真正随机”“移除‘启动时播放自我介绍’开关”；`details` 无 `open`，默认折叠。 |
| A25 | README/CHANGELOG/RELEASE_NOTES/测试清单/S6 同步 | 根目录文档 | 静态通过。CHANGELOG 1.2.3 段与 RELEASE_NOTES 均新增“关于页新增版权与安全声明（折叠）”且未恢复被移除两条；README 新增“版权与安全声明”章节并链接 `PRIVACY.md`、`ASSETS_NOTICE.md`；测试清单第 4、72 项改为“不含两条”，并新增连击与版权声明手测项。 |
| A26 | 用户可见与构建产物无旧版本残留（历史阶段条目除外） | 全仓源码/配置/HTML/文档/构建输出 | 静态通过（当前版本段）。构建配置、关于页、README/BUILD/验收/测试清单的当前版本段均为 1.2.3；历史版本章节保留 1.2.2 属预期；第三方锁文件自身版本字段除外。 |
| A27 | 右键菜单“偷鼠标”文案与行为不变 | `src/main.ts` `manualGrabText`、`ctx-manual-grab`；全仓文本扫描 | 静态通过。默认文案与占用提示均为“偷鼠标”；4 秒靠近超时仍直接返程，不设失望、不播文本。 |
| A28 | 设置说明一行、30 字内、只说效果、无技术名词 | `settings.html`、`advanced.html`、`src/settings.css` | 静态通过。34 条 `.hint` 均为单行，最长 24 字；未出现状态机、锁、槽位、池、DPI、manifest、锚点等词。 |
| A29 | 100% / 150% 下说明不溢出、不遮挡控件 | `src/settings.css` `.hint` | 静态通过。说明列可收缩，`white-space: nowrap`、`max-width: 100%`、`overflow: hidden`、`text-overflow: ellipsis` 均在；实际字体渲染由用户手测。 |
| A30 | 发布文档与模板齐全 | `README.md`、`BUILD.md`、`CHANGELOG.md`、`PRIVACY.md`、`ASSETS_NOTICE.md`、`LICENSE`、`.gitignore`、`.github/ISSUE_TEMPLATE/bug_report.md` | 静态通过。README 首行为作者、版本 1.2.3；LICENSE 与 ASSETS_NOTICE 仍为待作者定稿模板。 |
| A31 | 资源、链接、图标、自启、默认值核对 | `dist`、`public/pets/nailong/manifest.json`、`src-tauri/icons`、`capabilities/default.json`、`tauri.conf.json` | 静态通过。36 张帧、透明 WebM、MP3、manifest、多尺寸 ICO/PNG 均存在；opener 仅 `https://www.douyin.com`；NSIS 为 `downloadBootstrapper`；自启走当前 exe。 |
| A32 | 连击文本触发区间改为 ≥1，取消 100–500 上界 | `src/main.ts` 常量区（149 行）、`comboTextEligible()`（3800 行） | 静态通过。`COMBO_TEXT_MIN = 1`，`COMBO_TEXT_MAX` 已删除；`comboTextEligible()` 仅判断 `petState === "idle" && clickCount >= 1 && comboDeadline > Date.now()`，不再有上界比较；源码、README、关于页与发布说明中的规则描述均已改为 ≥1。 |
| A33 | 连击计时器：约 15 秒一轮、每条 2 秒、中断即停 | `src/main.ts` `scheduleNextComboText()`（3859）、`showNextComboText()`（3873）、`stopComboText()`（3840）、`syncComboText()`（3917）、tick（4433–4447） | 静态通过。`randomInt(12_000, 18_000)` 排下一轮，显示 `COMBO_TEXT_DURATION_MS=2000` 后重排；`syncComboText()` 每次点击与 idle tick 调用，不 eligible 时 `stopComboText("combo-interrupted")`；2 秒无点击走 `combo-timeout`，清 `clickCount`、`comboDeadline` 并隐藏文本。 |
| A34 | 连击文本池：最少 1、最多 20、空文本阻止保存、恢复默认覆盖 | `src/dialog-texts.ts` `TEXT_GROUP_MIN=1`/`TEXT_GROUP_MAX=20`、`DIALOG_TEXT_GROUPS.combo`；`src/text-editor.ts` 校验（303–326） | 静态通过。连击组沿用统一规则：可增删、每条最长 60 字、组内 1–20 条；空值标红并阻止保存；恢复本组默认会重建该组默认条目。组说明已改为“连击数 ≥1 时每约 15 秒随机显示一条，固定 2 秒”。 |
| A36 | 关于分组结构与顺序：版本号 → 作者 → 更新日志 → 版权与安全声明；无独立分组/弹窗/设置项/完整声明链接 | `settings.html` 关于 section（388–430 行）；`src/settings.css` `.legal-notice` | 静态通过。`dl.about-list` 两行后依次为 `details.changelog`（更新日志）与 `details.changelog.legal-notice`（版权与安全声明），均在 `#group-about` 内；未新增 `section`、弹窗、设置项或“查看完整声明”链接。 |
| A37 | 版权与安全声明默认收起、可展开收起、不持久化；文案开头与内容完整 | `settings.html` `details.legal-notice`；`src/settings.ts` `collapseAboutDetails()`；`src/settings.css` `.legal-notice` | 静态通过。`details` 无 `open`，原生点击展开/收起；关闭按钮、`onCloseRequested` 与 `visibilitychange` 三条路径都会把 `#group-about details` 的 `open` 复位，未写 localStorage 或设置字段，重开设置恢复收起。版权段以“© 2026 dy 莫躁。”开头；安全段以“2026 年版安全声明：”开头；含禁止商用、禁止盈利性二次分发、不收集数据、不联网（抖音链接除外）、鼠标控制与自启可关闭、风险自担。 |
| A38 | 折叠区样式：标题字号一致、正文浅色小字、自动换行、不溢出、不遮挡底部按钮 | `src/settings.css` `.changelog`/`.legal-notice`；`.settings-scroll`；`.app-footer` | 静态通过。`legal-notice` 复用 `changelog` 的 11.5px 标题与折叠样式；正文 `color: var(--muted)`、11.5px、行高 1.65、`overflow-wrap: anywhere`；滚动容器 `overflow-x: hidden`，底部按钮在滚动区外的 `flex: 0 0 auto` footer 中，正文只随内容区滚动。 |
| A39 | README 与 PRIVACY/ASSETS_NOTICE 内容一致，无矛盾 | `README.md`“版权与安全声明”章节；`PRIVACY.md`；`ASSETS_NOTICE.md` | 静态通过。README 两段与折叠区逐字一致，并链接 `PRIVACY.md`、`ASSETS_NOTICE.md`；PRIVACY 的不收集数据、除抖音外不联网、鼠标控制、自启说明与新声明一致；ASSETS_NOTICE 保持原有素材权利待确认说明，未删减；未恢复被移除的两条更新日志。 |


## B. 构建产物核对（Agent 已执行构建，不运行）

| 项目 | 结果 |
|---|---|
| 前端构建 | `npm run build`（`tsc && vite build`）退出码 0；`36 modules transformed`；主 JS `dist/assets/main-Dfk-bOI-.js` 103.00 kB；仅 Vite `__dirname` 非阻断警告。 |
| Rust 检查 | `cargo check --manifest-path src-tauri/Cargo.toml --target x86_64-pc-windows-msvc` 退出码 0；`Compiling nailong-pet v1.2.3` 后 `Finished dev profile`，耗时 2.50s。 |
| NSIS 构建 | `npm run tauri build -- --target x86_64-pc-windows-msvc --bundles nsis` 退出码 0；release 编译 1m58s；生成 `奶龙桌宠_1.2.3_x64-setup.exe`（8.15 MiB，1 个 bundle）。 |
| 安装包 | `src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/奶龙桌宠_1.2.3_x64-setup.exe`；8,550,151 B；SHA-256 `E3B08D90530C17EB009D3C647175A51A7E34B07A6E5D6FE5AA889E8EFD031F58`。 |
| 主程序 | `src-tauri/target/x86_64-pc-windows-msvc/release/nailong-pet.exe`；12,039,680 B；SHA-256 `4665D09EF5B1809ACE4BF1F4D3D7EDECFA5C0845C40B0E7D2B80E0FF4F91E3F6`。 |
| 主程序元数据 | ProductName `奶龙桌宠`；FileDescription `奶龙桌宠`；FileVersion `1.2.3`；ProductVersion `1.2.3`；CompanyName `dy 莫躁`；LegalCopyright `作者：dy 莫躁`。 |
| 安装包元数据 | ProductName `奶龙桌宠`；FileVersion `1.2.3`；ProductVersion `1.2.3`；CompanyName 为空；LegalCopyright `作者：dy 莫躁`。 |
| dist | 53 个文件 / 7,701,731 B；主 JS 为 `main-Dfk-bOI-.js`（103,001 B）；设置页 JS 为 `settings-DVDEZXCG.js`（12,033 B），CSS 为 `settings-90wiQ3wL.css`（11,746 B）。 |
| 资源校验 | 36 张 512×512 RGBA 帧、透明 WebM（`alpha_mode=1`，4,156,684 B）、MP3（126,740 B）、manifest、多尺寸 ICO（16/24/32/48/64/128/256）与托盘 PNG 均存在。 |
| 源码快照 | `release-v1.2.3/nailong-pet-src-v1.2.3.zip`；105 个文件；工作树快照（本机无 git，未生成新 HEAD）；大小与 SHA-256 以 `release-v1.2.3/SHA256SUMS.txt` 为准。 |

### 源码仓库核对

- 路径：`release-v1.2.3/nailong-pet-src-v1.2.3.zip`；105 个文件；工作树快照，本机未安装 git，无法生成新 commit。
- 排除：`.git`、`node_modules`、`dist`、`src-tauri/target`、`src-tauri/gen`、`.tmp`、`build-check`、`tools`、`scripts`、`assets-source`、`archive`、`.vscode`、日志、`.zip`/`.exe` 与 `release-v1.2.*` 发布产物。
- 校验：解压后 105 个文件；源码 zip 内文档为打包前快照，最终哈希以 `RELEASE_NOTES_1.2.3.md` 与发布目录中的 `SHA256SUMS.txt` 为准。

## C. 运行态测试

本轮不运行应用，以下项目全部留空，由用户按 `TESTING.md` 执行并回填。

| # | 测试项 | 结果 | 备注 |
|---|---|---|---|
| 1 | 安装、启动、关于页 v1.2.3 与折叠更新日志 |  |  |
| 2 | 关于页更新日志不含两条被移除描述、保留自我介绍修复 |  |  |
| 3 | 全新安装首启 3 条自我介绍、每条 4 秒 |  |  |
| 4 | 删除持久化后重播；拖拽终止写标记且重启不重播 |  |  |
| 5 | 多奶龙开关开 + 数量 10 + 无标记的首启流程 |  |  |
| 6 | 数量默认 10、已存值不覆盖、恢复默认、性能提示 |  |  |
| 7 | 真假奶龙入口条件、排列与停止随机化 |  |  |
| 8 | 真假奶龙成功/失败/返程与游戏期间锁定 |  |  |
| 9 | 连击数 ≥1 后约 12–18 秒出现第一条连击文本 |  |  |
| 10 | 连击文本每条 2 秒、约每 15 秒一条、循环抽取 |  |  |
| 11 | 停止点击超过 2 秒，文本立即消失且不再出现 |  |  |
| 12 | 连击文本与奶德 +N 同屏不重叠 |  |  |
| 13 | 连击组增删改生效、1–20 条、空文本阻止保存、恢复默认 |  |  |
| 14 | 连击文本不受“开启奶龙闲聊”影响、与流程内对话互斥 |  |  |
| 15 | 右键“偷鼠标”、设置说明、100%/150% 布局回归 |  |  |
| 16 | 卸载流程、残留清理与 `release-v1.2.3/` 哈希核对 |  |  |
| 17 | 设置 → 关于顺序：版本号 → 作者 → 更新日志 → 版权与安全声明 |  |  |
| 18 | 版权与安全声明默认收起，展开/收起正常，重开设置恢复收起 |  |  |
| 19 | 展开后版权以 © 2026 开头、安全以 2026 年版开头，内容完整可读 |  |  |
| 20 | 100% / 150% 缩放展开不溢出、不遮挡底部按钮；关于页更新日志含新条目 |  |  |

## D. 已知限制

- 本报告只有代码、文档与构建级结论，不代表安装/卸载、透明窗口、DPI、Win10/Win11、150% 缩放、真实鼠标抢占、音频等运行态项目已通过，均需用户手测。
- 设置说明的“不溢出、不遮挡控件”是本轮静态约束（34 条均不超过 30 字、CSS 单行与省略保护），实际字体渲染与 100%/150% 缩放仍由用户按清单确认。
- 游戏开始若正在大笑，仍采用“立即静音/停止”，不等待播完。
- 排列在 150%/200% 高缩放 + 10 只时，物理窗口宽度可能不足以让 5 只并排完全不重叠；布局保证中心点不同、不整块重合，但无法保证零重叠。
- 游戏返程 15 秒等待/16 秒兜底；超时路径会直接结束，个别奶龙可能未完全回到原点。
- `multi_game_status` 依赖 Rust `sync_states` 与主窗口计数；异常关闭后的窗口/状态自愈仅做一次补建重试，未由运行态验证。
- 源码包是本轮工作树快照，不证明逐版本提交历史；本机无 `git` CLI，不含新 HEAD。安装包未做代码签名、自动更新、多语言、多架构。
- 主程序 CompanyName 为 `dy 莫躁`、LegalCopyright 为 `作者：dy 莫躁`；NSIS 安装包 CompanyName 为空。这是 Tauri NSIS 模板既有行为。
- LICENSE 与 ASSETS_NOTICE 仅为模板，发布前必须由作者确认许可类型与素材版权。
