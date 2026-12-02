import { LogicalSize, PhysicalPosition } from "@tauri-apps/api/dpi";
import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import { Menu } from "@tauri-apps/api/menu";
import { currentMonitor, cursorPosition, getCurrentWindow, monitorFromPoint } from "@tauri-apps/api/window";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  CALM_PERIOD_MS,
  COMBO_WINDOW_MS,
  DEFAULT_SETTINGS,
  DIALOG_GAP_JITTER_SEC,
  INTRO_DONE_KEY,
  loadSettings,
  MULTI_PET_MAX,
  MULTI_PET_MIN,
  normalizeSettings,
  saveSettings,
  type PetSettings,
  type WalkRangeMode,
} from "./settings-store";
import {
  INTRO_TEXTS,
  lockedStandingDisplayIndex,
  loadDialogTexts,
  normalizeEditableTexts,
  SPECIAL_STANDING_INDEX,
  specialStandingDisplayIndex,
  standingDisplayLines,
  type DialogTexts,
} from "./dialog-texts";
import { SpritePlayer } from "./sprite-player";

declare global {
  interface Window {
    __ready?: boolean;
  }
}

const appWindow = getCurrentWindow();
const WINDOW_LABEL = appWindow.label;
const IS_PRIMARY = WINDOW_LABEL === "main";
const IS_SECONDARY = WINDOW_LABEL.startsWith("pet-");
const frameEl = document.querySelector<HTMLImageElement>("#frame");
if (!frameEl) throw new Error("#frame 不存在");
const frame = frameEl;

const player = new SpritePlayer(frame);

const laughVideo = document.querySelector<HTMLVideoElement>("#laugh-video");
if (laughVideo) player.attachVideo(laughVideo);

const zzzEl = document.querySelector<HTMLDivElement>("#zzz");
const deLayer = document.querySelector<HTMLDivElement>("#de-layer");
const comboLayer = document.querySelector<HTMLDivElement>("#combo-layer");
const fxLayer = document.querySelector<HTMLDivElement>("#fx-layer");
const dialogLayer = document.querySelector<HTMLDivElement>("#dialog-layer");

function showZzz(): void {
  zzzEl?.classList.add("on");
}
function hideZzz(): void {
  zzzEl?.classList.remove("on");
}

// ---------------- alpha 命中测试 ----------------
const hitCanvas = document.createElement("canvas");
const hitCtx = hitCanvas.getContext("2d", { willReadFrequently: true });

function syncHitMask(img: HTMLImageElement, width: number, height: number): void {
  if (!hitCtx) return;
  if (hitCanvas.width !== width || hitCanvas.height !== height) {
    hitCanvas.width = width;
    hitCanvas.height = height;
  }
  hitCtx.clearRect(0, 0, width, height);
  hitCtx.drawImage(img, 0, 0, width, height);
}

player.onRender = syncHitMask;

function hitTest(clientX: number, clientY: number): boolean {
  if (!hitCtx) return true;
  const rect = frame.getBoundingClientRect();
  // 图片不可见时不该命中（视频播放期间由状态机另行拦截）
  if (rect.width <= 0 || rect.height <= 0) return false;
  if (hitCanvas.width <= 0 || hitCanvas.height <= 0) return true;
  const x = Math.round(((clientX - rect.left) / rect.width) * hitCanvas.width);
  const y = Math.round(((clientY - rect.top) / rect.height) * hitCanvas.height);
  // 任何 NaN / Infinity 都放行，宁可多响应一次，也不要"点不动"
  if (!Number.isFinite(x) || !Number.isFinite(y)) return true;
  if (x < 0 || y < 0 || x >= hitCanvas.width || y >= hitCanvas.height) return false;
  try {
    return hitCtx.getImageData(x, y, 1, 1).data[3] > 10;
  } catch (err) {
    console.warn("[S5.9] hitTest 读取像素失败，按命中处理", err);
    return true;
  }
}

// ---------------- 常量 ----------------
const BASE_SIZE = 256;
const DRAG_THRESHOLD_PX = 5;
// S5.9 P0：原来 150ms 会把手慢一点的正常点击判成"没点"，实测 60ms 触发都有偶发丢失，
// 提到 500ms（远大于人手单击上限，又远小于拖拽的持续时间）
const CLICK_MAX_MS = 500;

const WALK_DURATION_MS = 5000;
/** S5.12：散步改为逐帧平滑，保留时长与范围语义，不再按 250ms 跳步 */
const WALK_KEEP_DIR = 0.7;
const WALK_LOGICAL_SPEED = 220; // 逻辑 px/s，乘 DPI 后逐帧插值
const WALK_ARRIVE_PX = 10;
const WALK_TARGET_MAX_LOGICAL = 420;

const TASKBAR_LOGICAL = 48;
const WAKE_PAUSE_MS = 2000;
const PROXIMITY_POLL_MS = 90;

// —— S5.8 chase（走路姿态追鼠标）
const CHASE_LERP = 0.1; // 普通跟随每帧插值，明显滞后
const CHASE_SNAP_LERP = 0.38; // 吸附阶段
const CHASE_STILL_MS = 300; // 鼠标静止多久开始吸附
const CHASE_CATCH_PX = 26; // 贴合判定距离
const CHASE_CURSOR_EPS = 2; // 鼠标移动判定

// —— return-walk（返程走回入睡位置）
const RETURN_STEP_PX = 6; // 每帧位移（物理 px × 缩放）；S5.9 由 9 降到 6，返程用时约 1.5 倍
const RETURN_MAX_MS = 9000;
const RETURN_ARRIVE_PX = 8;
const MANUAL_CHASE_LIMIT_SEC = 3;

const DISAPPOINTED_MS = 2000;
const DISAPPOINTED_DIALOG_MS = DISAPPOINTED_MS - 250; // 0.25s 淡入 + 1.5s 保持 + 0.25s 淡出

const LAUGH_MIN_CLICKS = 10;
const LAUGH_MAX_CLICKS = 20;
const DE_WINDOW_RATIO = 0.057; // 约 1/3 头高

const DIALOG_MS = 3000;
const RETURN_FAIL_DIALOG_MS = 3000;
const SPECIAL_DIALOG_MS = 5000;
const WAKE_DIALOG_MS = WAKE_PAUSE_MS - 250; // 0.25s 淡入 + 1.5s 保持 + 0.25s 淡出，同步到 2s
const SLEEP_DIALOG_GAP_MS = 60_000;
const LAUGH_CHAIN_COUNT = 5;

// S5.19：连击文本与烟花
// S5.22 修正：触发区间改为 1 到正无限，连击数 ≥1 即启动计时器。
const COMBO_TEXT_MIN = 1;
const COMBO_TEXT_INTERVAL_MIN_MS = 12_000;
const COMBO_TEXT_INTERVAL_MAX_MS = 18_000;
const COMBO_TEXT_DURATION_MS = 2_000;
const COMBO_FIREWORK_STAGGER_MIN_MS = 150;
const COMBO_FIREWORK_STAGGER_MAX_MS = 250;
const COMBO_FIREWORK_PARTICLES = 8;

// S5.12：自我介绍 / 抢鼠标
const INTRO_LINE_MS = 4000;
const GRAB_TEXT_MS = 2000;
const PUNISH_STEP_MS = 25;
const IDLE_GRAB_STEP_MS = 40;
const PUNISH_CURSOR_SPEED = 1500; // 物理 px/s
const IDLE_GRAB_CURSOR_SPEED = 110; // S5.12R：原先 55，按需求翻倍
const IDLE_GRAB_ESCAPE_PX = 6;
const IDLE_GRAB_APPROACH_SPEED = 900; // 物理 px/s
const IDLE_GRAB_APPROACH_MS = 4000;
const IDLE_GRAB_APPROACH_ARRIVE_PX = 34;
const IDLE_GRAB_DIR_MS = 3000; // S5.12R：空闲拖动每 3 秒换一次上下左右
const GRAB_FACE_EPS = 1.5;
const DIALOG_TWO_LINE_LIFT_BASE = 30; // 512 基准下的目标上移量

// ---------------- 对话文案 ----------------
// S5.16：10 组文案（含新增失望/连击）放在 dialog-texts.ts，支持独立持久化与增删；
// 自我介绍固定 3 条，不再进入可编辑文本与持久化。
let dialogTexts: DialogTexts = loadDialogTexts();
const SPECIAL_LINE_INDEX = SPECIAL_STANDING_INDEX;
const DOUYIN_URL = "https://www.douyin.com/user/self?from_tab_name=main";

async function openDouyin(): Promise<void> {
  try {
    await openUrl(DOUYIN_URL);
    log("external url opened (douyin)");
  } catch (err) {
    console.error("[S5.9] 打开抖音主页失败", err);
    log(`open external url failed: ${String(err)}`);
  }
}

// ---------------- S5.17：多奶龙窗口 / 调度器生命周期 ----------------
function clampPetCount(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_SETTINGS.petCount;
  return Math.min(MULTI_PET_MAX, Math.max(MULTI_PET_MIN, Math.round(n)));
}

function petLabelForIndex(index: number): string {
  return `pet-${index}`;
}

function petIndexFromLabel(label: string): number | null {
  const match = /^pet-(\d+)$/.exec(label);
  if (!match) return null;
  const n = Number(match[1]);
  return Number.isInteger(n) && n >= 2 ? n : null;
}

function readPetPositions(): Record<string, PetPosition> {
  try {
    const out: Record<string, PetPosition> = {};
    const raw = localStorage.getItem(MULTI_POS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object") {
        for (const [label, value] of Object.entries(parsed as Record<string, unknown>)) {
          const pos = value as Partial<PetPosition>;
          if (Number.isFinite(pos?.x) && Number.isFinite(pos?.y)) {
            out[label] = { x: Number(pos.x), y: Number(pos.y) };
          }
        }
      }
    }
    // 每个 label 另有独立键，避免多窗口同时保存时整张 map 互相覆盖。
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (!key?.startsWith(MULTI_POS_ITEM_PREFIX)) continue;
      const label = key.slice(MULTI_POS_ITEM_PREFIX.length);
      try {
        const pos = JSON.parse(localStorage.getItem(key) || "") as Partial<PetPosition>;
        if (Number.isFinite(pos?.x) && Number.isFinite(pos?.y)) {
          out[label] = { x: Number(pos.x), y: Number(pos.y) };
        }
      } catch {
        /* 单个位置损坏时忽略 */
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writePetPosition(label: string, pos: PetPosition): void {
  try {
    const rounded = { x: Math.round(pos.x), y: Math.round(pos.y) };
    localStorage.setItem(MULTI_POS_ITEM_PREFIX + label, JSON.stringify(rounded));
    const all = readPetPositions();
    all[label] = rounded;
    localStorage.setItem(MULTI_POS_KEY, JSON.stringify(all));
  } catch (err) {
    console.warn("[S5.17] 保存奶龙位置失败", err);
  }
}

function clearPetPosition(label: string): void {
  try {
    localStorage.removeItem(MULTI_POS_ITEM_PREFIX + label);
    const all = readPetPositions();
    if (!(label in all)) return;
    delete all[label];
    localStorage.setItem(MULTI_POS_KEY, JSON.stringify(all));
  } catch (err) {
    console.warn("[S5.17] 清理奶龙位置失败", err);
  }
}

async function saveOwnPetPosition(): Promise<void> {
  if (!settingsRef.multiPetEnabled || (!IS_PRIMARY && !IS_SECONDARY)) return;
  try {
    const pos = await appWindow.outerPosition();
    // outerPosition() 在窗口刚创建/刚恢复时可能瞬时返回 (0,0)；若渲染层已经
    // 知道自己不在原点，不要把这次瞬态结果写成持久位置。
    const dpr = window.devicePixelRatio || 1;
    if (pos.x === 0 && pos.y === 0 && (window.screenX * dpr !== 0 || window.screenY * dpr !== 0)) {
      return;
    }
    writePetPosition(WINDOW_LABEL, { x: pos.x, y: pos.y });
  } catch {
    /* 关闭中的窗口忽略 */
  }
}

function scheduleSavePetPosition(): void {
  if (!settingsRef.multiPetEnabled) return;
  window.clearTimeout(multiMoveSaveTimer);
  multiMoveSaveTimer = window.setTimeout(() => {
    void saveOwnPetPosition();
  }, 350) as unknown as number;
}

async function restoreOwnPetPosition(): Promise<void> {
  const saved = readPetPositions()[WINDOW_LABEL];
  if (!saved) return;
  try {
    await appWindow.setPosition(new PhysicalPosition(Math.round(saved.x), Math.round(saved.y)));
    log(`pet position restored (${saved.x},${saved.y})`);
  } catch (err) {
    log(`pet position restore failed: ${String(err)}`);
  }
}

function hasFatalSyncReentry(): boolean {
  return multiSyncBusy;
}

async function createPetWindow(index: number, position: PetPosition, side: number): Promise<void> {
  const label = petLabelForIndex(index);
  if (await WebviewWindow.getByLabel(label)) return;
  const scale = await appWindow.scaleFactor();
  const logicalX = Math.round(position.x / scale);
  const logicalY = Math.round(position.y / scale);
  const win = new WebviewWindow(label, {
    url: "index.html",
    title: `奶龙桌宠 ${index}`,
    width: side,
    height: side,
    x: logicalX,
    y: logicalY,
    center: false,
    focus: false,
    transparent: true,
    backgroundColor: "#00000000",
    decorations: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    shadow: false,
    dragDropEnabled: false,
  });
  await new Promise<void>((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    void win.once("tauri://created", done).catch(done);
    window.setTimeout(done, 1200);
  });
  log(`pet window created: ${label} at ${logicalX},${logicalY} side=${side}`);
}

async function removePetWindow(label: string, reason: string): Promise<void> {
  try {
    await invoke("multi_unregister_pet", { petId: label }).catch(() => {
      /* 窗口可能已经不存在 */
    });
    const win = await WebviewWindow.getByLabel(label);
    if (win) {
      await win.close().catch(async () => {
        await win.destroy().catch(() => {});
      });
    }
    clearPetPosition(label);
    log(`pet window removed: ${label} (${reason})`);
  } catch (err) {
    console.warn("[S5.17] 移除奶龙窗口失败", label, err);
  }
}

/** 在工作区内找尽量不重叠的落点；找不到空位时选离现有奶龙最远的候选。 */
function choosePetPosition(
  existing: Array<{ x: number; y: number }>,
  side: number,
  work: { left: number; top: number; right: number; bottom: number },
  totalPets: number
): PetPosition {
  // 10 只时 5×2 会差一个位置；按窗口数选择 3 行网格，行间距只允许轻微重叠
  // （1368 高的工作区放 3 行 461 高窗口至少重叠 7px），优先保证每只都有独立落点。
  const rows = totalPets >= 5 ? 3 : 2;
  const cols = Math.max(2, Math.min(5, Math.ceil(totalPets / rows) + 1));
  const width = Math.max(1, work.right - work.left);
  const height = Math.max(1, work.bottom - work.top);
  const stepX = cols > 1 ? (width - side) / (cols - 1) : 0;
  const stepY = rows > 1 ? (height - side) / (rows - 1) : 0;
  // 3 行时允许极小的纵向重叠；横向仍按 0 间距判定。
  const gapX = 0;
  const gapY = -Math.max(0, Math.ceil((rows * side - height) / Math.max(1, rows - 1)));
  const candidates: PetPosition[] = [];
  for (let row = 0; row < rows; row += 1) {
    const y = Math.round(work.top + row * stepY);
    for (let col = 0; col < cols; col += 1) {
      const x = Math.round(work.left + col * stepX);
      candidates.push({
        x: Math.min(Math.max(work.left, x), Math.max(work.left, work.right - side)),
        y: Math.min(Math.max(work.top, y), Math.max(work.top, work.bottom - side)),
      });
      if (candidates.length > 400) break;
    }
    if (candidates.length > 400) break;
  }
  if (!candidates.length) {
    return {
      x: Math.max(work.left, work.right - side),
      y: Math.max(work.top, work.bottom - side),
    };
  }
  const overlaps = (p: PetPosition, e: { x: number; y: number }) =>
    p.x < e.x + side + gapX &&
    p.x + side + gapX > e.x &&
    p.y < e.y + side + gapY &&
    p.y + side + gapY > e.y;
  const score = (p: PetPosition) => {
    let min = Number.POSITIVE_INFINITY;
    for (const e of existing) {
      min = Math.min(min, Math.hypot(p.x - e.x, p.y - e.y));
    }
    return Number.isFinite(min) ? min : 1e9;
  };
  const free = candidates.filter((p) => !existing.some((e) => overlaps(p, e)));
  const chosen = (free.length ? free : candidates).sort((a, b) => score(b) - score(a))[0];
  log(
    `choose pet position: existing=${JSON.stringify(existing)} side=${side} ` +
      `work=${work.left},${work.top}-${work.right},${work.bottom} candidates=${candidates.length} ` +
      `free=${free.length} chosen=${chosen?.x},${chosen?.y}`
  );
  return chosen;
}

/** 工作区变化/缩放变化后，已保存的物理坐标必须钳回可见区域。 */
function clampPetPosition(
  pos: PetPosition,
  work: { left: number; top: number; right: number; bottom: number },
  side: number
): PetPosition {
  const minX = work.left;
  const minY = work.top;
  const maxX = Math.max(minX, work.right - side);
  const maxY = Math.max(minY, work.bottom - side);
  return {
    x: Math.round(Math.min(maxX, Math.max(minX, pos.x))),
    y: Math.round(Math.min(maxY, Math.max(minY, pos.y))),
  };
}

async function setSecondaryPetVisibility(visible: boolean): Promise<void> {
  if (!IS_PRIMARY) return;
  // 不用 WebviewWindow.getAll() 的快照：主窗在窗口创建/销毁的瞬间可能读不到全部，
  // 固定枚举 pet-2..pet-N，保证隐藏/显示不漏。
  for (let index = MULTI_PET_MIN + 1; index <= MULTI_PET_MAX; index += 1) {
    const win = await WebviewWindow.getByLabel(petLabelForIndex(index)).catch(() => null);
    if (!win) continue;
    try {
      if (visible) await win.show();
      else await win.hide();
    } catch {
      /* 窗口可能正在关闭 */
    }
  }
}

async function syncMultiWindows(reason: string): Promise<void> {
  if (!IS_PRIMARY) return;
  if ((gameActive || gameStarting) && reason !== "game-start") {
    log(`multi windows sync blocked during game (${reason})`);
    return;
  }
  if (hasFatalSyncReentry()) {
    multiSyncQueued = true;
    return;
  }
  multiSyncBusy = true;
  try {
    const enabled = settingsRef.multiPetEnabled;
    if (!enabled) {
      // 固定枚举，避免窗口创建/销毁瞬间 WebviewWindow.getAll() 快照漏掉某些 pet。
      for (let index = MULTI_PET_MIN + 1; index <= MULTI_PET_MAX; index += 1) {
        const label = petLabelForIndex(index);
        const win = await WebviewWindow.getByLabel(label).catch(() => null);
        if (win) await removePetWindow(label, "multi-off");
      }
      deactivateMultiScheduler("settings-off");
      // 主奶龙正在拖鼠标时关闭多奶龙：必须让本轮指针驱动继续到结束，
      // 不能调用 multi_shutdown（它会 stop_cursor_driver）。普通奶龙已在上面被移除。
      if (IS_PRIMARY && multiMouseHeld) {
        log("multi shutdown deferred: primary is dragging; release lock at grab end");
      } else {
        await invoke("multi_shutdown").catch(() => {});
      }
      log(`multi windows synced: single mode (${reason})`);
      return;
    }

    // 自我介绍期间不创建普通奶龙；完成标记写入后再补建。
    if (introActive || !introDone) {
      await setSecondaryPetVisibility(false);
      log(`multi windows deferred until intro done (${reason})`);
      return;
    }
    activateMultiScheduler("sync");
    const savedBeforeSync = readPetPositions();
    const count = clampPetCount(settingsRef.petCount);
    const all = await WebviewWindow.getAll();
    const existingPetLabels = new Set(
      all
        .map((w) => w.label)
        .filter((label) => petIndexFromLabel(label) !== null)
    );
    // 数量减少时从最后创建的普通奶龙开始移除（pet-MAX -> pet-(count+1)），
    // 不用 Set 遍历顺序，也不依赖可能瞬时不完整的 getAll 快照。
    for (let index = MULTI_PET_MAX; index > count; index -= 1) {
      const label = petLabelForIndex(index);
      const win = await WebviewWindow.getByLabel(label).catch(() => null);
      if (!win) continue;
      await removePetWindow(label, `count->${count}`);
      existingPetLabels.delete(label);
    }

    const monitor = await currentMonitor();
    if (!monitor) return;
    const workArea = monitor.workArea;
    const scale = monitor.scaleFactor;
    const side = computeLayout().side;
    const sidePhysical = Math.round(side * scale);
    const work = {
      left: workArea.position.x,
      top: workArea.position.y,
      right: workArea.position.x + workArea.size.width,
      bottom: workArea.position.y + workArea.size.height,
    };
    const occupied: Array<{ x: number; y: number }> = [];
    try {
      // outerPosition() 在窗口刚移动/刚布局后可能瞬时返回 (0,0)；渲染层的
      // screenX/screenY 是当前实际窗口位置，用它保护主奶龙占位更可靠。
      const dpr = window.devicePixelRatio || 1;
      const screenX = Math.round(window.screenX * dpr);
      const screenY = Math.round(window.screenY * dpr);
      if (screenX !== 0 || screenY !== 0) {
        occupied.push({ x: screenX, y: screenY });
      } else {
        const mainPos = await appWindow.outerPosition().catch(() => ({ x: 0, y: 0 }));
        const savedMain = savedBeforeSync.main;
        if (mainPos.x !== 0 || mainPos.y !== 0) {
          occupied.push({ x: mainPos.x, y: mainPos.y });
        } else if (savedMain) {
          occupied.push({ x: savedMain.x, y: savedMain.y });
        } else {
          occupied.push({ x: 0, y: 0 });
        }
      }
    } catch {
      /* 主窗位置读取失败时仍尝试用 getAll 的结果 */
    }
    for (const win of await WebviewWindow.getAll()) {
      if (win.label === "main") continue;
      if (petIndexFromLabel(win.label) === null) continue;
      if (!existingPetLabels.has(win.label)) continue;
      try {
        const pos = await win.outerPosition();
        if (!occupied.some((p) => p.x === pos.x && p.y === pos.y)) {
          occupied.push({ x: pos.x, y: pos.y });
        }
      } catch {
        /* 忽略瞬态窗口 */
      }
    }
    const saved = readPetPositions();
    for (let i = 2; i <= count; i += 1) {
      const label = petLabelForIndex(i);
      if (existingPetLabels.has(label)) continue;
      const savedPos = saved[label];
      const position = savedPos
        ? clampPetPosition(savedPos, work, sidePhysical)
        : choosePetPosition(occupied, sidePhysical, work, count);
      await createPetWindow(i, position, side);
      occupied.push(position);
      existingPetLabels.add(label);
    }
    log(`multi windows synced: ${count} pets (${reason})`);
  } catch (err) {
    console.error("[S5.17] 同步多奶龙窗口失败", err);
    log(`multi windows sync failed: ${String(err)}`);
  } finally {
    multiSyncBusy = false;
    if (multiSyncQueued) {
      multiSyncQueued = false;
      void syncMultiWindows("queued");
    }
  }
}

function activateMultiScheduler(reason: string): void {
  if (multiSchedulerActive) return;
  multiSchedulerActive = true;
  // 关闭多奶龙时若主奶龙正在拖鼠标，会保留 multiMouseHeld；重新打开时不能丢锁。
  if (!(IS_PRIMARY && multiMouseHeld)) multiMouseHeld = false;
  multiDialogHeld = false;
  log(`multi scheduler ACTIVE (${reason}, role=${WINDOW_LABEL})`);
  const register = <T,>(event: string, handler: (payload: T) => void) => {
    void listen<T>(event, (e) => {
      // 前端 listen 默认按 Any 目标注册；后端即使只发给某只，也会广播到所有
      // WebView 的 Any 监听器。因此所有多奶龙事件都带 petId，由前端二次过滤。
      const target = (e.payload as { petId?: string } | null)?.petId;
      if (typeof target === "string" && target !== WINDOW_LABEL) return;
      handler(e.payload);
    }).then((un) => unlistenMulti.push(un));
  };
  register("multi-mouse-preempted", () => handleMultiMousePreempted());
  register<{ petId: string; kind: string }>("multi-laugh-granted", (p) => handleMultiLaughGranted(p.kind));
  register<{ petId: string }>("multi-dialog-evicted", () => handleMultiDialogEvicted());
  register<{ petId: string }>("multi-proximity-winner", () => handleProximityWinner());
  register<{ petId: string }>("multi-proximity-denied", () => handleProximityDenied());
  register<MultiSyncActionPayload>("multi-sync-action", (p) => {
    if (!multiSchedulerActive || !settingsRef.multiSyncActions) return;
    // 同步安静模式走全局设置广播，不通过动作事件重复切换。
    if (p.action === "quiet") return;
    const delay = Math.max(0, Number(p.delayMs) || 0);
    const run = () => applySyncAction(p.action, "sync-menu");
    if (delay > 0) window.setTimeout(run, delay);
    else run();
  });
  if (IS_PRIMARY) {
    register<{ quiet: boolean }>("multi-quiet-sync", (p) => {
      setQuietMode(Boolean(p.quiet), "peer");
    });
  }
  reportMultiState();
}

function deactivateMultiScheduler(reason: string): void {
  if (!multiSchedulerActive) return;
  multiSchedulerActive = false;
  for (const un of unlistenMulti.splice(0)) un();
  if (IS_PRIMARY) {
    // 主奶龙正在拖鼠标时不能 shutdown；否则会立即停掉正在进行的指针驱动，
    // 与“关闭多奶龙后主奶龙允许把本轮拖完”冲突。锁在 grab 结束时再释放。
    if (multiMouseHeld) {
      log(`multi shutdown deferred: ${WINDOW_LABEL} still holds the mouse lock`);
    } else {
      void invoke("multi_shutdown").catch(() => {});
    }
  }
  log(`multi scheduler INACTIVE (${reason})`);
}

// ---------------- S5.17：同步按钮 / Beta 运行态 ----------------
function isQuietActive(): boolean {
  // 单奶龙和同步开都读全局设置；只有“多奶龙 + 同步关”才读每只独立状态。
  return !multiSchedulerActive || settingsRef.multiSyncActions
    ? settingsRef.quietMode
    : localQuietMode;
}

/** S5.19：空闲偷鼠标三态 —— 全局关 / 单奶龙 / 多奶龙普通奶龙排除。 */
function idleGrabAllowed(): boolean {
  if (!settingsRef.idleGrab) return false;
  if (multiSchedulerActive && IS_SECONDARY && !settingsRef.multiGrab) return false;
  return true;
}

/** S5.19：空闲概率权重；禁用项权重归零，剩余项按相对比例归一化。 */
function idleProbabilityWeights(): { walk: number; sleep: number; grab: number } {
  return {
    walk: Math.max(0, settingsRef.idleWalkPct),
    sleep: Math.max(0, settingsRef.idleSleepPct),
    grab: idleGrabAllowed() ? Math.max(0, settingsRef.idleGrabPct) : 0,
  };
}

function pickWalkSleepFallback(): "walk" | "sleep" {
  const weights = idleProbabilityWeights();
  const total = weights.walk + weights.sleep;
  if (total <= 0) {
    const fallbackWalk = DEFAULT_SETTINGS.idleWalkPct;
    const fallbackSleep = DEFAULT_SETTINGS.idleSleepPct;
    return Math.random() * (fallbackWalk + fallbackSleep) < fallbackWalk ? "walk" : "sleep";
  }
  return Math.random() * total < weights.walk ? "walk" : "sleep";
}

/** 返回 null 表示当前可用权重全为 0；调用方保持 idle 并稍后重试。 */
function pickIdleAction(): "walk" | "sleep" | "grab" | null {
  const action = settingsRef.idleAction;
  if (action === "sleep") return "sleep";
  if (action === "walk") return "walk";
  if (action === "drag") return idleGrabAllowed() ? "grab" : pickWalkSleepFallback();

  const weights = idleProbabilityWeights();
  const total = weights.walk + weights.sleep + weights.grab;
  if (total <= 0) return null;
  const roll = Math.random() * total;
  if (roll < weights.walk) return "walk";
  if (roll < weights.walk + weights.sleep) return "sleep";
  return "grab";
}

function reportMultiState(nextState: PetState = petState): void {
  if (!multiSchedulerActive) return;
  void invoke("multi_report_state", {
    petId: WINDOW_LABEL,
    petState: nextState,
    quiet: isQuietActive(),
    intro: introActive,
    protect: wakeProtect,
  }).catch((err) => {
    log(`multi state report failed: ${String(err)}`);
  });
}

function toggleLocalQuiet(reason: string): void {
  if (gameActive) return;
  if (!multiSchedulerActive || settingsRef.multiSyncActions) return;
  localQuietMode = !localQuietMode;
  applyQuietBehavior(localQuietMode, reason);
  reportMultiState();
  log(`local quiet ${localQuietMode ? "ON" : "OFF"} (${reason}, ${WINDOW_LABEL})`);
}

function startSyncLaugh(reason: string): void {
  if (gameActive) return;
  if (!multiSchedulerActive || !settingsRef.multiSyncActions) return;
  if (isQuietActive() || introActive || wakeProtect || petState === "sleep") {
    log(`sync laugh skipped (state=${petState}, quiet=${isQuietActive()}, intro=${introActive}, protect=${wakeProtect})`);
    return;
  }
  // 同步大笑是菜单触发的独立路径：不占普通大笑锁/队列，也不写冷静期。
  clickCount = 0;
  comboDeadline = 0;
  calmUntil = 0;
  syncLaughInProgress = true;
  enter("laugh", reason);
  if (petState !== "laugh") syncLaughInProgress = false;
}

function startSyncWalk(reason: string): void {
  if (!multiSchedulerActive || !settingsRef.multiSyncActions) return;
  if (isQuietActive() || introActive || wakeProtect || petState === "sleep") {
    log(`sync walk skipped (state=${petState}, quiet=${isQuietActive()}, intro=${introActive}, protect=${wakeProtect})`);
    return;
  }
  enter("walk", reason);
}

function applySyncAction(action: MultiSyncAction, reason: string): void {
  if (gameActive) return;
  if (!multiSchedulerActive || !settingsRef.multiSyncActions) return;
  if (action === "laugh") startSyncLaugh(reason);
  else if (action === "walk") startSyncWalk(reason);
  // quiet 由 setQuietMode 的全局设置广播处理，避免每只各切一次。
}

async function broadcastSyncAction(action: "laugh" | "walk"): Promise<void> {
  if (gameActive) return;
  if (!multiSchedulerActive || !settingsRef.multiSyncActions) return;
  const targets = await invoke<string[]>("multi_sync_targets", { action }).catch((err) => {
    log(`sync targets failed (${action}): ${String(err)}`);
    return [] as string[];
  });
  if (targets.length === 0) {
    log(`sync ${action}: no eligible pets`);
    return;
  }
  const ordered = [...targets].sort();
  const delays: Record<string, number> = {};
  let elapsed = 0;
  for (let i = 0; i < ordered.length; i += 1) {
    if (i === 0) {
      delays[ordered[i]] = 0;
      continue;
    }
    // 启动时差：大笑 0.15–0.25s，散步 0.2–0.5s；延迟只决定开始时刻，
    // 不改变每只动画/音频的完整时长，也不占用主线程。
    elapsed +=
      action === "laugh" ? randomInt(150, 250) : randomInt(200, 500);
    delays[ordered[i]] = elapsed;
  }
  await invoke("multi_sync_broadcast", {
    action,
    targets: ordered,
    delays,
  }).catch((err) => {
    log(`sync broadcast failed (${action}): ${String(err)}`);
  });
  log(`sync ${action} broadcast: ${ordered.length} pets, delays=${JSON.stringify(delays)}`);
}

function requestSyncMenuAction(action: "laugh" | "walk"): boolean {
  if (!multiSchedulerActive || !settingsRef.multiSyncActions) return false;
  void broadcastSyncAction(action);
  return true;
}

async function initMultiOnBoot(): Promise<void> {
  if (!settingsRef.multiPetEnabled) return;
  // S5.20：首次自我介绍必须独占启动窗口。介绍完成前不激活调度器、不创建普通奶龙，
  // 避免 multiSchedulerActive 先变为 true 后把自我介绍的第 2/3 条送进对话槽竞争。
  if (IS_PRIMARY && (introActive || !introDone)) {
    log(`multi boot deferred until intro done: active=${introActive}, done=${introDone}`);
    return;
  }
  activateMultiScheduler("boot");
  if (IS_SECONDARY) {
    await restoreOwnPetPosition();
    // setPosition 后 outerPosition 可能仍是旧值，(0,0) 瞬态也会污染持久化；
    // 延迟到窗口位置稳定后再保存，boot 阶段不要立刻覆盖上次位置。
    window.setTimeout(() => void saveOwnPetPosition(), 700);
    log(`secondary pet boot: ${WINDOW_LABEL}`);
    return;
  }
  if (IS_PRIMARY) {
    await restoreOwnPetPosition();
    window.setTimeout(() => void saveOwnPetPosition(), 700);
    void syncMultiWindows("boot");
  }
}

// ---------------- 状态机（S5.8：9 个主状态 + 叠加层） ----------------
// 叠加层：zzz / dialog / naide / think —— 都不进主状态
type PetState =
  | "idle"
  | "walk"
  | "chase"
  | "return-walk"
  | "sleep"
  | "laugh"
  | "drag"
  | "disappointed"
  | "wake-pause"
  | "intro"
  | "game"
  | "grab-punish"
  | "punish-text"
  | "grab-idle-approach"
  | "grab-idle"
  | "grab-idle-text";

let settingsRef: PetSettings = loadSettings();
/** S5.17：同步关闭时，每只奶龙自己的安静模式；同步开启/单奶龙时忽略此值。 */
let localQuietMode = settingsRef.quietMode;
/** S5.17：同步大笑独立于普通大笑链，结束时不能写入冷静期。 */
let syncLaughInProgress = false;

// ---------------- S5.17：多奶龙运行态 ----------------
// 单奶龙模式不激活调度器；这些变量在单奶龙路径上不会触发任何 IPC。
let multiSchedulerActive = false;
// Tauri 的 emitTo/emit 会广播回本窗口的 Any 监听器；主窗转发设置/文本给
// 普通奶龙时必须加回声保护，否则主窗会收到自己的转发并再次转发，形成死循环。
let settingsEchoGuardUntil = 0;
let textsEchoGuardUntil = 0;
let multiMouseHeld = false;
let pointerPreempted = false;
let multiDialogHeld = false;
let multiDialogSeq = 0;
let multiSyncBusy = false;
let multiSyncQueued = false;
let idleActionPending = false;
let multiMoveSaveTimer = 0;
const MULTI_POS_KEY = "nailong.petPositions.v1";
const MULTI_POS_ITEM_PREFIX = "nailong.petPosition.v1.";
type PetPosition = { x: number; y: number };
type MultiMouseResult = {
  granted: boolean;
  owner: string | null;
  preempted: string | null;
  priority: number;
};
type MultiMouseStatus = { owner: string | null; priority: number };
type MultiLaughResult = { status: "granted" | "queued" | "skipped"; queueLen: number };
type MultiDialogResult = { granted: boolean; evicted: string | null };
type MultiSyncAction = "laugh" | "walk" | "quiet";
type MultiSyncActionPayload = {
  petId: string;
  action: MultiSyncAction;
  delayMs: number;
};
const unlistenMulti: Array<() => void> = [];

// ---------------- S5.20：真假奶龙游戏运行态 ----------------
type GamePhase =
  | "idle"
  | "layout"
  | "speech"
  | "scatter"
  | "stop"
  | "select"
  | "success"
  | "fail"
  | "return"
  | "returned";
type GameEventPhase =
  | "start"
  | "speech"
  | "scatter"
  | "stop"
  | "select"
  | "success"
  | "fail"
  | "return"
  | "end"
  | "abort";
type GameWorkArea = { x: number; y: number; width: number; height: number };
type GamePoint = { x: number; y: number };
type GameEventPayload = {
  gameId: number;
  phase: GameEventPhase;
  target?: string;
  layout?: GamePoint;
  work?: GameWorkArea;
  side?: number;
  delayMs?: number;
};
type GamePetEventKind = "ready" | "stopped" | "returned" | "laughDone" | "selected";
type GamePetEvent = { gameId: number; petId: string; kind: GamePetEventKind };
type GameStatus = { ready: boolean; reason: string };
type GameSession = {
  id: number;
  role: "main" | "secondary";
  origin: GamePoint;
  target: GamePoint;
  work: GameWorkArea;
  side: number;
};
let gameActive = false;
let gameStarting = false;
let gamePhase: GamePhase = "idle";
let gameId = 0;
let gameSession: GameSession | null = null;
let gameSpecialDisappointed = false;
let gameSpecialLaughActive = false;
let gameMotionRaf = 0;
let gameMotionGen = 0;
let gameScatterTimer = 0;
let gameScatterPhaseTimer = 0;
let gameSpeechTimer = 0;
let gameSuccessTimer = 0;
let gameSelectionTimer = 0;
let gameFailFallbackTimer = 0;
let gameReturnFallbackTimer = 0;
let gameLabels: string[] = [];
let gameLayoutTargets = new Map<string, GamePoint>();
let gameReady = new Set<string>();
let gameStopped = new Set<string>();
let gameReturned = new Set<string>();
let gameLaughDone = new Set<string>();
let gameSuccessPool: number[] = [];
type GameTrace = {
  id: number;
  labels: string[];
  layout: Record<string, GamePoint>;
  stop: Record<string, GamePoint>;
};
let gameTraces: GameTrace[] = [];
const GAME_SPEECH_TEXT = "我是真的奶龙，你能找到我吗？";
const GAME_SUCCESS_TEXTS = ["你眼神怪好的。", "这你都能看见？", "不愧是奶家人，一眼看中我。"] as const;
const GAME_SPEECH_MS = 2000;
const GAME_SCATTER_MS = 5000;
const GAME_SELECT_MS = 15000;
const GAME_LAYOUT_SPEED = 480;
const GAME_STOP_MS = 650;
const GAME_RETURN_SPEED = 360; // 与普通 return-walk 的 6px/帧（约 360 逻辑 px/s）一致
const GAME_FAIL_WAIT_MS = 9000;
const GAME_READY_WAIT_MS = 15000;

// S5.10：桌宠大小（百分比）。窗口/元素尺寸一律由 computeLayout() 从基准算，绝不读当前尺寸推导。
let sizePct = settingsRef.scale;
let layoutBusy = false;
let layoutPending: LayoutReason | null = null;
let lastZoomResetAt = 0;

// S5.10：唤醒保护期（sleep 被唤醒 → 追上对话结束 / 返程结束）
let wakeProtect = false;
let wakeProtectEndAfterDialog = false;
let statProtectClick = 0;
let pressSuppressClick = false;

let petState: PetState = "idle";
let idleDeadline = 0;

let pressed = false;
let moved = false;
let pressX = 0;
let pressY = 0;
// S5.9：同时记屏幕坐标。窗口自己移动（走路/跟随）时，光标没动，
// 但页面会收到 clientX 变化的 mousemove，用它判定会把手稳的一次点击误判成拖拽。
let pressScreenX = 0;
let pressScreenY = 0;
let pressAt = 0;

let watchdogTimer = 0;

// S5.9：走路也有「幽灵位移」——setPosition 是异步落地，期间被点击打断后，
// 挂起的那一帧仍会 setPosition 把窗口推走。用代数号作废过期帧。
let walkGen = 0;
let walkDeadline = 0;
// S5.9：散步活动盒（逻辑上一律物理坐标）
let walkBoxL = 0;
let walkBoxT = 0;
let walkBoxR = 0;
let walkBoxB = 0;
let walkBoxReady = false;
let walkDirX = 1;
let walkDirY = 0;
// S5.12：逐帧平滑散步
let walkRaf = 0;
let walkPosX = 0;
let walkPosY = 0;
let walkTargetX = 0;
let walkTargetY = 0;
let walkScale = 1;
let walkLastTs = 0;
let walkTargetReady = false;
let walkBoundaryHits = 0;
let walkRangeMode: WalkRangeMode = settingsRef.walkRangeMode;

let wakePauseTimer = 0;

let proximityTimer = 0;
let sleepArmed = false;
let proximityClaimPending = false;
let proximityClaimSeq = 0;

let sleepWakeTimer = 0;
let sleepWakeAt = 0;
let sleepDialogTimer = 0;
let sleepHomeX = 0;
let sleepHomeY = 0;
let sleepHomeReady = false;
let sleepHomeGen = 0;

// S5.12：首次自我介绍
let introActive = false;
let introIndex = 0;
let introTimer = 0;
let introDone = readIntroDone();

// S5.12：追上后返程（不影响“没追上”的失望返程）
let catchThenReturn = false;
// S5.12R：追上对话结束后先进入惩罚；只在 sleep 唤醒链路里置位
let catchThenPunish = false;
// S5.12R：唤醒时的返程快照。只认“进入 sleep 时的位置”，由 beginWakeProtect 固定，
// 后续 chase / punish / walk / drag 都不许改写。
let wakeReturnX = 0;
let wakeReturnY = 0;
let wakeReturnReady = false;

// S5.12：返程目标
type ReturnTargetKind = "sleep-home" | "idle-grab-home" | "chase-home" | "manual-grab-home" | "none";
type ChaseSource = "wake" | "menu";
type GrabSource = "idle" | "menu";
let returnTargetKind: ReturnTargetKind = "none";
let returnTargetReady = false;
// S5.15：仅睡眠链路“没追上 → 返程到达睡眠原位”挂起失败返程对话
let returnFailDialogPending = false;

// S5.12：抢鼠标状态
type CursorWorkArea = { left: number; top: number; right: number; bottom: number };
type GrabStepResult = {
  actualX: number;
  actualY: number;
  userMoved: boolean;
  esc: boolean;
};
let grabTimer = 0;
let grabRaf = 0;
let grabStepTimer = 0;
let grabGen = 0;
let grabWork: CursorWorkArea | null = null;
let grabWinW = 0;
let grabWinH = 0;
let grabScale = 1;
let grabTargetX = 0;
let grabTargetY = 0;
let grabExpectedX = 0;
let grabExpectedY = 0;
let grabCursorX = 0;
let grabCursorY = 0;
let grabPosX = 0;
let grabPosY = 0;
let grabNextTargetAt = 0;
let grabApproachStartAt = 0;
let idleGrabHomeX = 0;
let idleGrabHomeY = 0;
let idleGrabHomeReady = false;
// S5.15：右键“偷鼠标”独立原点，不覆盖 sleepHome / chaseOrigin
let manualGrabHomeX = 0;
let manualGrabHomeY = 0;
let manualGrabHomeReady = false;
let grabSource: GrabSource = "idle";
let manualGrabStarting = false;
let grabFallback = false;
let grabIdleDirX = 1;
let grabIdleDirY = 0;
let grabIdleNextDirAt = 0;
// 指针拖动时只在水平分量方向真正改变时翻面，避免随机目标导致左右高频乱切
let grabFaceDirX = 0;
let punishTextTimer = 0;
let grabTextTimer = 0;

// S5.12R：空闲对话显示期间暂停空闲动作计时，淡出后按剩余时间恢复
let idleActionRemainingMs = -1;
// S5.12R：空闲动作执行期间暂停下一轮对话计时，动作结束按剩余时间恢复
let idleDialogRemainingMs = -1;


let disappointedTimer = 0;
let disappointedThenReturn = false;
// S5.15：失望结束后返程目标，右键手动追逐与睡眠链路分开
let disappointedReturnKind: "sleep-home" | "chase-home" | "idle-grab-home" | null = null;

// chase
let chaseRaf = 0;
// S5.15：右键手动追逐的独立原点与来源
let chaseSource: ChaseSource = "wake";
let chaseOriginX = 0;
let chaseOriginY = 0;
let chaseOriginReady = false;
let chaseLimitSec = MANUAL_CHASE_LIMIT_SEC;
// S5.15：右键追上对话固定满 3 秒，不因鼠标继续移动提前淡出
let catchDialogHold = false;
// S5.9：代数号。stopChase 后正在 await 的帧会凭它作废，避免"幽灵 setPosition"把窗口挪走
let chaseGen = 0;
// S5.9：追击期间缓存的显示器边界（物理坐标），避免每帧一次 IPC
let chaseMonReady = false;
let chaseMonMinX = 0;
let chaseMonMinY = 0;
let chaseMonMaxX = 0;
let chaseMonMaxY = 0;
// S5.9：压测计数器（不依赖日志环形缓冲，避免被挤掉导致统计失真）
let statWake = 0;
let statLate = 0;
let statClick = 0;
let chaseStartAt = 0;
let chasePosX = 0;
let chasePosY = 0;
let chaseWinW = 0;
let chaseWinH = 0;
let chaseScale = 1;
let chaseReady = false;
let chaseSnap = false;
let chasePhase = 0;
let chaseStillSince = 0;
let chaseLastCx = -99999;
let chaseLastCy = -99999;

// return-walk
let returnRaf = 0;
let returnStartAt = 0;
let returnPosX = 0;
let returnPosY = 0;
let returnScale = 1;
let returnReady = false;
let returnTargetX = 0;
let returnTargetY = 0;

// 编译期占位（returnWinW 未用到，保留语义清晰度时用 _ 前缀）
let clickCount = 0;
let laughThreshold = randomInt(LAUGH_MIN_CLICKS, LAUGH_MAX_CLICKS);
// S5.9：压测用——一旦通过 __pet.setThreshold 指定阈值就固定住，
// 否则每次回到 idle 又会随机成 10–20，压测里必然撞上大笑把后续点击吞掉。
let thresholdLocked: number | null = null;
let comboDeadline = 0; // 0 = 无进行中的连击
let calmUntil = 0; // 冷静期截止时间戳
let laughChain = 0; // 第 11 条触发的剩余连续大笑次数

// S5.19：连击文本是独立覆盖层，不进入普通对话状态机，避免吞掉连击点击。
let comboTextTimer = 0;
let comboTextHideTimer = 0;
let comboTextDeadline = 0;
let comboTextSeq = 0;
let comboDialogHeld = false;
let comboTextVisible = false;
let comboBubbleEl: HTMLDivElement | null = null;

// 镜像 + S5.11 状态级缩放（sleep 收紧），合并成一个完整 transform，每次覆盖赋值
let faceRight = false;
let stateScale = 1;
let sleepHeadAnchor = { x: 115, y: 345 };
let sleepDialogAnchor = { x: 430, y: 365 };
let sleepStateScale = 0.87;

let deHead = { x: 259, y: 200 };
let frameSide = 512;

// dialog
type DialogKind =
  | "standing"
  | "special"
  | "sleep"
  | "walk"
  | "catch"
  | "wake"
  | "intro"
  | "game"
  | "punish"
  | "idle-grab"
  | "return-fail"
  | "disappointed";
let dialogActive = false;
let dialogKind: DialogKind | null = null;
// S5.16：记录站立池索引，文本可改后仍能识别第 7 条的特殊点击行为。
let dialogStandingIndex: number | null = null;
// S5.9：压测开关，true 时 showDialog 直接返回
let dialogSuppressed = false;
// S5.9：压测用——暂停「空闲自动入睡/散步」，让窗口在压测期间保持原地站立
let autoIdleOff = false;
let dialogTimer = 0;
let dialogFadeTimer = 0;
let bubbleEl: HTMLDivElement | null = null;
let idleDialogDeadline = 0;
let thinkActive = false;

const LOG_RING: string[] = [];
const ERR_RING: string[] = [];
(window as unknown as Record<string, unknown>).__logs = LOG_RING;
(window as unknown as Record<string, unknown>).__errs = ERR_RING;

window.addEventListener("error", (e) => {
  const line = `${new Date().toISOString().slice(11, 23)} ${e.message} @${e.filename}:${e.lineno}`;
  ERR_RING.push(line);
  if (ERR_RING.length > 100) ERR_RING.shift();
  console.error("[S5.8 未捕获]", line);
});

window.addEventListener("unhandledrejection", (e) => {
  const line = `${new Date().toISOString().slice(11, 23)} unhandledrejection: ${String(e.reason)}`;
  ERR_RING.push(line);
  if (ERR_RING.length > 100) ERR_RING.shift();
  console.error("[S5.8 未处理拒绝]", line);
});

function log(msg: string): void {
  const t = new Date().toISOString().slice(11, 23);
  const line = `[S5.8 ${t}] ${msg}`;
  LOG_RING.push(line);
  if (LOG_RING.length > 1500) LOG_RING.shift();
  console.log(line);
}

function randomInt(min: number, max: number): number {
  return min + Math.floor(Math.random() * (max - min + 1));
}

function resetIdleTimer(): void {
  idleActionRemainingMs = -1;
  idleDeadline = Date.now() + settingsRef.idleTimeoutSec * 1000;
}

function pauseIdleDialogForAction(prev: PetState): void {
  if (prev !== "idle" || idleDialogRemainingMs >= 0) return;
  idleDialogRemainingMs = Math.max(0, idleDialogDeadline - Date.now());
  idleDialogDeadline = Number.MAX_SAFE_INTEGER;
}

function resumeIdleDialogAfterAction(): void {
  if (idleDialogRemainingMs < 0) return;
  idleDialogDeadline = Date.now() + idleDialogRemainingMs;
  idleDialogRemainingMs = -1;
}

function cancelPausedIdleDialog(): void {
  idleDialogRemainingMs = -1;
}

function pauseIdleActionForDialog(): void {
  if (petState !== "idle" || idleActionRemainingMs >= 0) return;
  idleActionRemainingMs = Math.max(0, idleDeadline - Date.now());
  idleDeadline = Number.MAX_SAFE_INTEGER;
}

function resumeIdleActionAfterDialog(): void {
  if (idleActionRemainingMs < 0) return;
  idleDeadline = Date.now() + idleActionRemainingMs;
  idleActionRemainingMs = -1;
}

function cancelPausedIdleAction(): void {
  idleActionRemainingMs = -1;
}

function armWatchdog(state: PetState, ms: number): void {
  window.clearTimeout(watchdogTimer);
  watchdogTimer = window.setTimeout(() => {
    if (petState !== state) return;
    log(`watchdog: ${state} 超时未结束，强制回 idle`);
    laughChain = 0;
    enter("idle", "watchdog");
  }, ms);
}

// ---------------- 镜像 / 状态缩放 ----------------
function applyFrameTransform(): void {
  const parts: string[] = [];
  if (stateScale !== 1) parts.push(`scale(${stateScale})`);
  if (faceRight) parts.push("scaleX(-1)");
  frame.style.transformOrigin = "bottom center";
  frame.style.transform = parts.join(" ");
}

function setFaceRight(on: boolean): void {
  if (on === faceRight) return;
  faceRight = on;
  applyFrameTransform();
}

/** S5.11：状态级显示缩放，只改画面，不改窗口；每次从 manifest 系数绝对取值 */
function setStateScale(next: PetState): void {
  const k = next === "sleep" ? player.getClipScale("sleep") : 1;
  stateScale = k;
  applyFrameTransform();
  if (next === "sleep") updateZzzAnchor();
}

/** S5.11：zzz 锚点 = 512 基准 headAnchor 经 sleep 状态系数缩放到“底边中心”坐标系 */
function updateZzzAnchor(): void {
  if (!zzzEl) return;
  const k = sleepStateScale;
  const hx = 256 + (sleepHeadAnchor.x - 256) * k;
  const hy = 512 - (512 - sleepHeadAnchor.y) * k;
  const left = ((hx + 66 * k) / 512) * 100;
  const top = ((hy - 104 * k) / 512) * 100;
  zzzEl.style.left = `${left.toFixed(2)}%`;
  zzzEl.style.top = `${top.toFixed(2)}%`;
  zzzEl.style.setProperty("--sleep-k", k.toFixed(3));
}

// ---------------- 对话系统（叠加层） ----------------
function ensureBubble(): HTMLDivElement | null {
  if (!dialogLayer) return null;
  if (!bubbleEl) {
    bubbleEl = document.createElement("div");
    bubbleEl.className = "bubble";
    dialogLayer.appendChild(bubbleEl);
  }
  return bubbleEl;
}

/** S5.12：按实际换行数决定是否把两行对话框上移；单行保持原位。 */
function bubbleIsTwoLine(b: HTMLDivElement): boolean {
  // 不能只看 scrollHeight：padding / line-clamp / 行高都会造成单行误判。
  // Range 的 client rect 一行一个，能稳定区分「实际渲染成几行」。
  try {
    const range = document.createRange();
    range.selectNodeContents(b);
    const tops = new Set<number>();
    for (const r of Array.from(range.getClientRects())) {
      if (r.width > 1 && r.height > 1) tops.add(Math.round(r.top));
    }
    if (tops.size > 0) return tops.size > 1;
  } catch {
    /* 回退到高度估算 */
  }
  const lh = Number.parseFloat(getComputedStyle(b).lineHeight) || 18;
  return b.scrollHeight > lh * 1.45;
}

/** 睡觉对话锚点：manifest 的 512 基准坐标 → 乘 sleep 状态系数 → 窗口 CSS 坐标 */
function positionSleepBubble(): void {
  const b = bubbleEl;
  if (!b || !dialogLayer) return;
  const k = sleepStateScale;
  const ax = 256 + (sleepDialogAnchor.x - 256) * k;
  const ay = 512 - (512 - sleepDialogAnchor.y) * k;
  const center = (ax / 512) * innerWidth;
  b.classList.add("sleep-anchor");
  // S5.12R：放在奶龙头顶上方，宽度随全局大小和“对话框最大宽度”缩放；
  // 不再使用右侧锚点，避免压住趴睡身体、脸和 zzz。
  const widthScale = settingsRef.dialogWidthPct / 100;
  b.style.width = `${Math.min(innerWidth - 8, 120 * (sizePct / 100) * widthScale)}px`;
  b.style.transform = "none";
  b.style.left = "0px";
  // 先量真实宽高，再按“锚点中心 - 半宽”换算成左边缘，避免 translateX 百分比参与边界钳制
  const w = b.getBoundingClientRect().width;
  let left = center - w / 2;
  left = Math.max(4, Math.min(innerWidth - 4 - w, left));
  let top = Math.max(4, Math.min(innerHeight - 4, (ay / 512) * innerHeight));
  b.style.left = `${left}px`;
  b.style.top = `${top}px`;
  b.style.removeProperty("--bubble-lift");

  // 如果文字放大/宽度收窄后仍与 zzz 重叠，继续向上避让；宁可贴顶也不盖住 zzz。
  const h0 = b.getBoundingClientRect().height;
  const zr = zzzEl?.getBoundingClientRect();
  if (zr && zr.width > 0 && zr.height > 0) {
    const bottom = top + h0;
    const overlapsX = left < zr.right + 4 && left + w > zr.left - 4;
    if (overlapsX && bottom > zr.top - 4) {
      top = Math.max(4, zr.top - 4 - h0);
      b.style.top = `${top}px`;
    }
  }
  // 顶部始终不越出窗口；底部若越界再向上收
  const h = b.getBoundingClientRect().height;
  if (top + h > innerHeight - 4) {
    top = Math.max(4, innerHeight - 4 - h);
    b.style.top = `${top}px`;
  }
}

/** 普通（站立/走路/返程/追上/唤醒/自我介绍）气泡的两行上移 */
function layoutBubble(): void {
  const b = bubbleEl;
  if (!b || !b.classList.contains("on")) return;
  if (dialogKind === "sleep") {
    positionSleepBubble();
    return;
  }
  b.classList.remove("sleep-anchor");
  b.style.removeProperty("width");
  b.style.removeProperty("left");
  b.style.removeProperty("top");
  b.style.removeProperty("transform");
  b.style.removeProperty("--bubble-lift");
  if (!bubbleIsTwoLine(b)) return;
  const layerTop = b.offsetTop;
  const desired = DIALOG_TWO_LINE_LIFT_BASE * (sizePct / 100);
  // 允许到窗口顶部 0；若本来已贴近顶部，只能减小偏移，不能越界
  const lift = Math.max(0, Math.min(desired, layerTop));
  if (lift > 0) b.style.setProperty("--bubble-lift", `-${lift.toFixed(1)}px`);
}

function setThink(on: boolean): void {
  if (on === thinkActive) return;
  thinkActive = on;
  if (petState === "idle") player.play(on ? "think" : "idle");
}

/** S5.12R：对话文字/宽度设置只落到 CSS 变量，不参与窗口与睡觉状态缩放 */
function applyDialogStyle(): void {
  const root = document.documentElement;
  root.style.setProperty("--dialog-text-scale", (settingsRef.dialogTextPct / 100).toFixed(3));
  root.style.setProperty("--dialog-width-scale", (settingsRef.dialogWidthPct / 100).toFixed(3));
}

/** S5.12R：安静模式只停止行为，不改当前位置；关闭后空闲计时从 0 开始 */
function applyQuietBehavior(next: boolean, reason: string): void {
  if (gameActive) return;
  if (next) {
    laughChain = 0;
    if (!(multiSchedulerActive && petState === "laugh")) cancelMultiLaugh();
    if (
      petState === "wake-pause" ||
      petState === "sleep" ||
      petState === "walk" ||
      petState === "chase" ||
      petState === "return-walk" ||
      petState === "laugh" ||
      petState === "drag" ||
      petState === "grab-punish" ||
      petState === "punish-text" ||
      petState === "grab-idle-approach" ||
      petState === "grab-idle" ||
      petState === "grab-idle-text"
    ) {
      if (petState === "laugh" && multiSchedulerActive) {
        // 多奶龙：正在播放的大笑允许播完；结束后由 handleLaughEnd 回 idle。
        log("quiet mode ON: current laugh allowed to finish (multi)");
        reportMultiState();
        return;
      }
      if (
        petState === "grab-punish" ||
        petState === "punish-text" ||
        petState === "grab-idle-approach" ||
        petState === "grab-idle" ||
        petState === "grab-idle-text"
      ) {
        stopPointerSession("quiet-on");
        if (wakeProtect) endWakeProtect("quiet-on");
      }
      enter("idle", `quiet-on-${reason}`);
    } else {
      // 已经是 idle：停止旧动作计时，保留站立对话。
      resetIdleTimer();
      resetIdleDialogTimer();
    }
    log(`quiet mode ON (${reason})`);
  } else {
    if (petState === "idle") {
      resetIdleTimer();
      resetIdleDialogTimer();
    }
    log(`quiet mode OFF (${reason})`);
  }
  reportMultiState();
}

function cancelMultiLaugh(): void {
  if (!multiSchedulerActive) return;
  void invoke("multi_laugh_cancel", { petId: WINDOW_LABEL }).catch(() => {});
}

function setQuietMode(next: boolean, reason: string): void {
  if (gameActive) {
    log(`quiet change ignored: game active (${reason})`);
    return;
  }
  if (settingsRef.quietMode === next) {
    // 同步关闭时，某只可能已在本地独立切换；托盘/设置页的“总控”即使全局值
    // 已经是目标值，也要把当前窗口的独立状态收敛到总控值。
    if (localQuietMode !== next) {
      localQuietMode = next;
      applyQuietBehavior(next, reason);
      reportMultiState();
    }
    return;
  }
  settingsRef.quietMode = next;
  localQuietMode = next;
  applyQuietBehavior(next, reason);
  saveSettings(settingsRef);
  syncTrayQuiet(next);
  void emitTo("settings", "settings-changed", { ...settingsRef }).catch(() => {
    /* 设置页未打开时忽略 */
  });
  if (multiSchedulerActive) {
    if (IS_PRIMARY) {
      settingsEchoGuardUntil = Date.now() + 800;
      void broadcastSettingsToPets();
    } else {
      void emitTo("main", "multi-quiet-sync", { quiet: next }).catch(() => {});
    }
  }
  reportMultiState();
}

async function broadcastSettingsToPets(): Promise<void> {
  if (!IS_PRIMARY) return;
  const snapshot = { ...settingsRef };
  const sends: Promise<unknown>[] = [];
  for (let index = MULTI_PET_MIN + 1; index <= MULTI_PET_MAX; index += 1) {
    const label = petLabelForIndex(index);
    const win = await WebviewWindow.getByLabel(label).catch(() => null);
    if (!win) continue;
    sends.push(emitTo(label, "settings-changed", snapshot));
  }
  await Promise.allSettled(sends);
}

/** S5.14：安静模式的勾选状态同步到托盘菜单，三处入口保持一致。 */
function syncTrayQuiet(quiet: boolean): void {
  void invoke("sync_quiet_menu", { quiet }).catch((err) => {
    console.warn("[S5.14] 同步托盘安静模式失败", err);
  });
}

function showDialog(
  kind: DialogKind,
  text: string,
  ms: number,
  meta?: { standingIndex?: number }
): void {
  // S5.9：压测/回归时可通过 __pet.dialogOff(true) 完全屏蔽对话框干扰
  if (dialogSuppressed) {
    if (kind === "catch") catchDialogHold = false;
    return;
  }
  if (!multiSchedulerActive) {
    showDialogImmediate(kind, text, ms, meta);
    return;
  }
  const seq = ++multiDialogSeq;
  const category = isRandomDialogKind(kind) ? "random" : "flow";
  void claimMultiDialog(category).then((granted) => {
    if (!granted) {
      log(`dialog [${kind}] skipped: no free slot`);
      if (isRandomDialogKind(kind)) resetIdleDialogTimer();
      return;
    }
    multiDialogHeld = true;
    if (seq !== multiDialogSeq || dialogSuppressed) {
      releaseMultiDialog();
      return;
    }
    showDialogImmediate(kind, text, ms, meta);
  }).catch((err) => {
    log(`dialog slot claim failed, fallback: ${String(err)}`);
    if (seq === multiDialogSeq) showDialogImmediate(kind, text, ms, meta);
  });
}

function isRandomDialogKind(kind: DialogKind): boolean {
  return kind === "standing" || kind === "special" || kind === "sleep" || kind === "walk";
}

function showDialogImmediate(
  kind: DialogKind,
  text: string,
  ms: number,
  meta?: { standingIndex?: number }
): void {
  const b = ensureBubble();
  if (!b) return;
  window.clearTimeout(dialogTimer);
  window.clearTimeout(dialogFadeTimer);
  dialogActive = true;
  dialogKind = kind;
  dialogStandingIndex = meta?.standingIndex ?? null;
  pauseIdleActionForDialog();
  b.textContent = text;
  b.classList.remove("wake", "sleep-anchor", "disappointed");
  b.classList.toggle("wake", kind === "wake");
  b.classList.toggle("sleep-anchor", kind === "sleep");
  b.classList.toggle("disappointed", kind === "disappointed");
  if (kind !== "intro") b.classList.remove("intro-line");
  void b.offsetWidth;
  b.classList.add("on");
  layoutBubble();
  requestAnimationFrame(layoutBubble);
  log(`dialog [${kind}] "${text}" ${ms}ms`);
  if (kind === "standing" || kind === "special") setThink(true);
  if (kind === "catch") {
    if (catchDialogHold) {
      log("catch dialog held for full 3s (manual chase)");
      catchDialogHold = false;
    } else {
      armCatchDismiss();
    }
  }
  dialogTimer = window.setTimeout(() => fadeDialog(), ms) as unknown as number;
}

async function claimMultiDialog(kind: "flow" | "random"): Promise<boolean> {
  if (!multiSchedulerActive) return true;
  const result = await invoke<MultiDialogResult>("multi_dialog_claim", {
    petId: WINDOW_LABEL,
    kind,
  });
  return result.granted;
}

function releaseMultiDialog(): void {
  if (!multiSchedulerActive || !multiDialogHeld) return;
  multiDialogHeld = false;
  void invoke("multi_dialog_release", { petId: WINDOW_LABEL }).catch(() => {});
}

async function showRandomDialog(
  kind: DialogKind,
  pickText: () => string,
  ms: number,
  meta?: { standingIndex?: number }
): Promise<void> {
  if (!multiSchedulerActive) {
    showDialogImmediate(kind, pickText(), ms, meta);
    return;
  }
  const seq = ++multiDialogSeq;
  const granted = await claimMultiDialog("random").catch(() => false);
  if (!granted) {
    resetIdleDialogTimer();
    log(`random dialog [${kind}] skipped: slots full`);
    return;
  }
  multiDialogHeld = true;
  if (seq !== multiDialogSeq || dialogSuppressed) {
    releaseMultiDialog();
    return;
  }
  if ((kind === "sleep" && petState !== "sleep") || (kind === "walk" && petState !== "walk")) {
    releaseMultiDialog();
    return;
  }
  showDialogImmediate(kind, pickText(), ms, meta);
}

function fadeDialog(): void {
  multiDialogSeq += 1;
  if (!dialogActive) return;
  releaseMultiDialog();
  stopCatchDismiss();
  dialogActive = false;
  const kind = dialogKind;
  dialogKind = null;
  dialogStandingIndex = null;
  window.clearTimeout(dialogTimer);
  dialogTimer = 0;
  if (bubbleEl) {
    bubbleEl.classList.remove("on");
    bubbleEl.classList.remove("wake");
    bubbleEl.classList.remove("sleep-anchor");
    bubbleEl.classList.remove("disappointed");
    bubbleEl.classList.remove("intro-line");
    bubbleEl.style.removeProperty("--bubble-lift");
    bubbleEl.style.removeProperty("width");
    bubbleEl.style.removeProperty("left");
    bubbleEl.style.removeProperty("top");
    bubbleEl.style.removeProperty("transform");
  }
  window.clearTimeout(dialogFadeTimer);
  dialogFadeTimer = window.setTimeout(() => {
    if (bubbleEl && !bubbleEl.classList.contains("on")) bubbleEl.textContent = "";
  }, 220) as unknown as number;
  setThink(false);
  log(`dialog faded (${kind})`);
  // S5.10：追上对话满 3 秒淡出 = 保护期终点
  // S5.12：如果开了“追上后走回睡觉处”，先返程，返程到达才结束保护期
  if (kind === "catch" && wakeProtect) afterCatchDialog();
  if (kind === "return-fail") {
    // S5.15：失败返程对话结束（自动淡出或点击淡出）后，空闲动作与
    // 站立对话计时都从 0 开始，不恢复返程前的剩余时间。
    cancelPausedIdleAction();
    cancelPausedIdleDialog();
    resetIdleTimer();
    resetIdleDialogTimer();
  } else if (petState === "idle") {
    // S5.12R：对话期间只是暂停空闲动作计时，淡出后按剩余时间继续；
    // 这样站立对话不会每 12–18 秒把 30 秒的空闲动作无限顺延。
    resumeIdleActionAfterDialog();
    resetIdleDialogTimer();
  }
}

function afterCatchDialog(): void {
  if (!wakeProtect) return;
  // S5.12R：惩罚必须挂在“追上成功 → 追上对话 → 惩罚”之后，而不是 wake-pause 直接抢鼠标。
  if (catchThenPunish && settingsRef.punishGrab) {
    catchThenPunish = false;
    log("catch dialog done -> punish grab");
    enter("grab-punish", "catch-punish");
    return;
  }
  catchThenPunish = false;
  if (catchThenReturn && wakeReturnTargetReady()) {
    catchThenReturn = false;
    wakeProtectEndAfterDialog = false;
    enter("return-walk", "catch-return");
    return;
  }
  catchThenReturn = false;
  endWakeProtect("catch-dialog-done");
}

/** S5.12R：唤醒返程快照是否可用；优先使用进入 sleep 时记录的位置。 */
function wakeReturnTargetReady(): boolean {
  return sleepHomeReady || wakeReturnReady;
}

function wakeReturnTarget(): { x: number; y: number } {
  // 用户约束：睡眠返程只认“进入 sleep 时的位置”；wakeReturn 仅是 sleepHome
  // 读取失败时的兜底快照，不参与正常链路。
  if (sleepHomeReady) return { x: sleepHomeX, y: sleepHomeY };
  return { x: wakeReturnX, y: wakeReturnY };
}

// S5.15：三种原点（睡眠原位 / 追逐原点 / 抢鼠标原点）独立存储，互不覆盖。
function clearChaseOrigin(): void {
  chaseOriginX = 0;
  chaseOriginY = 0;
  chaseOriginReady = false;
}

function clearManualGrabOrigin(): void {
  manualGrabHomeX = 0;
  manualGrabHomeY = 0;
  manualGrabHomeReady = false;
}

function canStartManualGrab(): boolean {
  return (
    petState === "idle" &&
    !dialogActive &&
    !wakeProtect &&
    !introActive &&
    laughChain === 0 &&
    !isQuietActive() &&
    (comboDeadline === 0 || comboDeadline <= Date.now())
  );
}

function clearDialog(): void {
  multiDialogSeq += 1;
  releaseMultiDialog();
  window.clearTimeout(dialogTimer);
  window.clearTimeout(dialogFadeTimer);
  stopCatchDismiss();
  dialogTimer = 0;
  const kind = dialogKind;
  dialogActive = false;
  dialogKind = null;
  dialogStandingIndex = null;
  // 主动清掉对话（状态切换/设置关闭）时，不再恢复旧的空闲动作剩余时间；
  // 回到 idle 时会由 enter("idle") 重新起一轮计时。
  cancelPausedIdleAction();
  cancelPausedIdleDialog();
  if (bubbleEl) {
    bubbleEl.classList.remove("on");
    bubbleEl.classList.remove("wake");
    bubbleEl.classList.remove("sleep-anchor");
    bubbleEl.classList.remove("disappointed");
    bubbleEl.classList.remove("intro-line");
    bubbleEl.style.removeProperty("--bubble-lift");
    bubbleEl.style.removeProperty("width");
    bubbleEl.style.removeProperty("left");
    bubbleEl.style.removeProperty("top");
    bubbleEl.style.removeProperty("transform");
    bubbleEl.textContent = "";
  }
  setThink(false);
  if (kind) log(`dialog cleared (${kind})`);
  if (kind === "catch" && wakeProtect) {
    catchThenReturn = false;
    endWakeProtect("catch-dialog-cleared");
  }
}

// ---------------- 追上对话：鼠标一动就散场 ----------------
let catchPollTimer = 0;
let catchCursorX = 0;
let catchCursorY = 0;

function stopCatchDismiss(): void {
  if (catchPollTimer) {
    window.clearInterval(catchPollTimer);
    catchPollTimer = 0;
  }
}

function armCatchDismiss(): void {
  stopCatchDismiss();
  void (async () => {
    try {
      const c = await cursorPosition();
      catchCursorX = c.x;
      catchCursorY = c.y;
    } catch (err) {
      log(`catch watch init failed: ${String(err)}`);
      return;
    }
    log(`catch watch armed at (${catchCursorX},${catchCursorY})`);
    catchPollTimer = window.setInterval(() => {
      if (petState !== "idle" || dialogKind !== "catch") {
        stopCatchDismiss();
        return;
      }
      // S5.10：保护期内追上对话必须满 3 秒，鼠标移动不提前散场
      if (wakeProtect) return;
      void (async () => {
        try {
          const c = await cursorPosition();
          if (Math.hypot(c.x - catchCursorX, c.y - catchCursorY) > 6) {
            log(`catch dialog dismissed by cursor move (${catchCursorX},${catchCursorY})->(${c.x},${c.y})`);
            stopCatchDismiss();
            fadeDialog();
            resetIdleTimer();
          }
        } catch {
          /* 忽略单次读取失败 */
        }
      })();
    }, 120) as unknown as number;
  })();
}

// ---------------- S5.9 调试层：点不到时打开截图定位 ----------------
const debugLayer = document.querySelector<HTMLDivElement>("#debug-layer");
let debugOn = false;
type ClickInfo = { win: string; screen: string; hit: string; held: string; result: string };
const clickInfo: ClickInfo = { win: "-", screen: "-", hit: "-", held: "-", result: "-" };
let lastPosCheck = "-";

function setDebug(on: boolean): void {
  debugOn = on;
  debugLayer?.classList.toggle("on", on);
  if (on) {
    renderDebug();
    log("debug layer on");
  } else {
    log("debug layer off");
  }
}

function renderDebug(): void {
  if (!debugOn || !debugLayer) return;
  const lockTag =
    laughChain > 0
      ? `CHAIN(${laughChain})`
      : petState === "laugh"
        ? "LAUGH"
        : petState === "drag"
          ? "DRAG"
          : petState === "wake-pause"
            ? "WAKE-PAUSE"
            : "free";
  debugLayer.innerHTML = [
    `<b>state</b> ${petState}`,
    `<b>lock</b> ${lockTag}`,
    `<b>pressed</b> ${pressed ? "1" : "0"} <b>moved</b> ${moved ? "1" : "0"}`,
    `<b>dialog</b> ${dialogActive ? dialogKind : "-"}`,
    `<b>click</b> ${clickInfo.result}`,
    `<b>win</b> ${clickInfo.win}`,
    `<b>scr</b> ${clickInfo.screen}`,
    `<b>hit</b> ${clickInfo.hit} <b>held</b> ${clickInfo.held}`,
    `<b>count</b> ${clickCount} <b>calm</b> ${calmUntil > 0 ? `${Math.ceil((calmUntil - Date.now()) / 1000)}s` : "-"}`,
    `<b>pos</b> ${lastPosCheck}`,
  ].join("\n");
}

window.setInterval(() => {
  if (debugOn) renderDebug();
}, 400);

// ---------------- 窗口位置校验：任何状态切换后都必须完整落在工作区 ----------------
async function ensureVisible(tag: string): Promise<void> {
  try {
    const [pos, size, monitor, sf] = await Promise.all([
      appWindow.outerPosition(),
      appWindow.outerSize(),
      currentMonitor(),
      appWindow.scaleFactor(),
    ]);
    if (!monitor) return;
    const monL = monitor.position.x;
    const monT = monitor.position.y;
    const monR = monL + monitor.size.width;
    // S5.10：底部按「工作区」算（扣掉任务栏），放大到 200% 时也不会压住任务栏
    const monB = monT + monitor.size.height - Math.round(TASKBAR_LOGICAL * sf);
    let x = pos.x;
    let y = pos.y;
    if (x < monL) x = monL;
    if (y < monT) y = monT;
    if (x + size.width > monR) x = monR - size.width;
    if (y + size.height > monB) y = monB - size.height;
    if (x !== pos.x || y !== pos.y) {
      await appWindow.setPosition(new PhysicalPosition(Math.round(x), Math.round(y)));
      lastPosCheck = `clamp ${pos.x},${pos.y}->${Math.round(x)},${Math.round(y)}`;
      log(`pos clamped (${tag}): (${pos.x},${pos.y}) -> (${Math.round(x)},${Math.round(y)})`);
    } else {
      lastPosCheck = `ok ${pos.x},${pos.y}`;
    }
  } catch (err) {
    console.warn("[S5.9] 位置校验失败", err);
    lastPosCheck = `err ${String(err)}`;
  }
}

function resetIdleDialogTimer(): void {
  idleDialogRemainingMs = -1;
  if (!settingsRef.chatEnabled) {
    idleDialogDeadline = Number.MAX_SAFE_INTEGER;
    log("idle dialog timer paused (chat disabled)");
    return;
  }
  const base = settingsRef.dialogGapSec;
  const gap = Math.max(
    1,
    base + randomInt(-DIALOG_GAP_JITTER_SEC, DIALOG_GAP_JITTER_SEC)
  );
  idleDialogDeadline = Date.now() + gap * 1000;
  log(`next idle dialog in ${gap}s (tier ${base}s ±${DIALOG_GAP_JITTER_SEC}s)`);
}

// ---------------- S5.9：对话未播放池（替代纯随机） ----------------
type PoolKey = keyof DialogTexts;
const POOL_KEYS: PoolKey[] = [
  "standing",
  "sleep",
  "walk",
  "catch",
  "wake",
  "punish",
  "idleGrab",
  "returnFail",
  "disappointed",
  "combo",
];
const poolSets: Record<PoolKey, number[]> = {
  standing: [],
  sleep: [],
  walk: [],
  catch: [],
  wake: [],
  punish: [],
  idleGrab: [],
  returnFail: [],
  disappointed: [],
  combo: [],
};

function poolLines(key: PoolKey): readonly string[] {
  return key === "standing" ? standingDisplayLines(dialogTexts.standing) : dialogTexts[key];
}

function refillPool(key: PoolKey): number[] {
  return poolLines(key).map((_, i) => i);
}

function ensurePool(key: PoolKey): number[] {
  if (poolSets[key].length === 0) {
    poolSets[key] = refillPool(key);
    log(`dialog pool refilled (${key})`);
  }
  return poolSets[key];
}

// 普通场景：抽中即从池中移除，抽空自动重装开新一轮
function pickFromPool(key: PoolKey): string {
  const pool = ensurePool(key);
  const at = Math.floor(Math.random() * pool.length);
  const idx = pool.splice(at, 1)[0];
  return poolLines(key)[idx];
}

// 站立：第 11 条单独做 30% 前置判定，其余走正常抽取
const SPECIAL_PRE_ROLL = 0.3;
type StandingPick = { text: string; index: number };
function pickStanding(): StandingPick {
  const pool = ensurePool("standing");
  const lines = standingDisplayLines(dialogTexts.standing);
  const specialExists = specialStandingDisplayIndex(dialogTexts.standing) !== null && lines.length > SPECIAL_LINE_INDEX;
  // 只剩第 11 条 → 直接出，不再判定
  if (specialExists && pool.length === 1 && pool[0] === SPECIAL_LINE_INDEX) {
    poolSets.standing = [];
    log("dialog [special] forced (last in pool)");
    return { text: lines[SPECIAL_LINE_INDEX], index: SPECIAL_LINE_INDEX };
  }
  // 第 11 条仍在池内且命中前置概率 → 直接出，本轮移除
  if (specialExists && pool.includes(SPECIAL_LINE_INDEX) && Math.random() < SPECIAL_PRE_ROLL) {
    poolSets.standing = pool.filter((i) => i !== SPECIAL_LINE_INDEX);
    log("dialog [special] pre-roll hit (30%)");
    return { text: lines[SPECIAL_LINE_INDEX], index: SPECIAL_LINE_INDEX };
  }
  // 正常抽，第 11 条只能由上面的前置判定产出，保证体感偏前
  const rest = specialExists ? pool.filter((i) => i !== SPECIAL_LINE_INDEX) : pool;
  const idx = rest[Math.floor(Math.random() * rest.length)];
  poolSets.standing = pool.filter((i) => i !== idx);
  return { text: lines[idx], index: idx };
}

function fireStandingDialog(): void {
  if (!settingsRef.chatEnabled) {
    idleDialogDeadline = Number.MAX_SAFE_INTEGER;
    log("standing dialog suppressed: chat disabled");
    return;
  }
  if (!multiSchedulerActive) {
    const pick = pickStanding();
    const isSpecial = pick.index === SPECIAL_LINE_INDEX;
    showDialogImmediate(
      isSpecial ? "special" : "standing",
      pick.text,
      isSpecial ? SPECIAL_DIALOG_MS : DIALOG_MS,
      { standingIndex: pick.index }
    );
    return;
  }
  void (async () => {
    const seq = ++multiDialogSeq;
    const granted = await claimMultiDialog("random").catch(() => false);
    if (!granted) {
      resetIdleDialogTimer();
      log("standing dialog skipped: slots full");
      return;
    }
    multiDialogHeld = true;
    if (seq !== multiDialogSeq || dialogSuppressed || petState !== "idle" || !settingsRef.chatEnabled) {
      releaseMultiDialog();
      return;
    }
    const pick = pickStanding();
    const isSpecial = pick.index === SPECIAL_LINE_INDEX;
    showDialogImmediate(
      isSpecial ? "special" : "standing",
      pick.text,
      isSpecial ? SPECIAL_DIALOG_MS : DIALOG_MS,
      { standingIndex: pick.index }
    );
  })();
}

function startSleepDialogLoop(): void {
  window.clearInterval(sleepDialogTimer);
  sleepDialogTimer = window.setInterval(() => {
    if (petState !== "sleep") return;
    void showRandomDialog("sleep", () => pickFromPool("sleep"), DIALOG_MS);
  }, SLEEP_DIALOG_GAP_MS) as unknown as number;
}

// ---------------- 大笑链 / 冷静期 ----------------
function startLaughChain(reason: string): void {
  if (gameActive) return;
  if (isQuietActive()) {
    log(`laugh chain blocked by quiet mode (${reason})`);
    return;
  }
  if (!multiSchedulerActive) {
    beginLaughChain(reason);
    return;
  }
  void (async () => {
    const result = await invoke<MultiLaughResult>("multi_laugh_request", {
      petId: WINDOW_LABEL,
      kind: "chain",
    }).catch(() => null);
    if (!result) {
      log(`laugh chain lock request failed (${reason})`);
      return;
    }
    if (result.status === "granted") {
      beginLaughChain(reason);
    } else {
      log(`laugh chain queued/waited (${result.status}, ${reason})`);
    }
  })();
}

function beginLaughChain(reason: string): void {
  laughChain = LAUGH_CHAIN_COUNT;
  log(`laugh chain start x${LAUGH_CHAIN_COUNT} (${reason})`);
  enter("laugh", `chain-${reason}`);
}

async function requestNormalLaugh(reason: string): Promise<void> {
  if (gameActive) return;
  if (!multiSchedulerActive) {
    enter("laugh", reason);
    return;
  }
  const result = await invoke<MultiLaughResult>("multi_laugh_request", {
    petId: WINDOW_LABEL,
    kind: "normal",
  }).catch(() => null);
  if (!result) {
    log("normal laugh lock request failed");
    return;
  }
  if (result.status === "granted") {
    enter("laugh", reason);
    return;
  }
  clickCount = 0;
  comboDeadline = 0;
  if (result.status === "queued") log(`normal laugh queued (${reason})`);
  else log(`normal laugh skipped: queue full (${reason})`);
}

function handleLaughEnd(): void {
  if (gameSpecialLaughActive) {
    // S5.20：真假奶龙失败分支的“假奶龙一起笑”是游戏特殊行为，
    // 不占用普通大笑锁、不写冷静期、不改变点击计数。
    gameSpecialLaughActive = false;
    log("game special laugh finished (no calm period)");
    enter("game", "game-special-laugh-done");
    reportGamePet("laughDone");
    return;
  }
  if (gameActive) {
    log("normal laugh end ignored during game");
    return;
  }
  if (syncLaughInProgress) {
    // 同步菜单大笑是独立路径：播完直接回 idle，不写冷静期、不补发、不占普通大笑队列。
    syncLaughInProgress = false;
    clickCount = 0;
    comboDeadline = 0;
    calmUntil = 0;
    log("sync laugh finished (no calm period)");
    enter("idle", "sync-laugh-done");
    return;
  }
  if (laughChain > 0) {
    laughChain -= 1;
    if (laughChain > 0) {
      log(`laugh chain replay (remaining=${laughChain})`);
      player.play("laugh");
      armWatchdog("laugh", 16000);
      return;
    }
    laughChain = 0;
    log("laugh chain finished (no calm period)");
    void releaseMultiLaugh("chain-done");
    enter("idle", "chain-done");
    return;
  }
  calmUntil = Date.now() + CALM_PERIOD_MS;
  log(`calm period started (${CALM_PERIOD_MS / 1000}s)`);
  void releaseMultiLaugh("laugh-done");
  enter("idle", "laugh-done");
}

async function releaseMultiLaugh(reason: string): Promise<void> {
  if (!multiSchedulerActive) return;
  await invoke("multi_laugh_release", { petId: WINDOW_LABEL }).catch((err) => {
    log(`multi laugh release failed (${reason}): ${String(err)}`);
  });
}

function handleMultiDialogEvicted(): void {
  if (!multiSchedulerActive) return;
  multiDialogHeld = false;
  if (comboTextVisible || comboDialogHeld) {
    // 槽位已经被更高优先级对话拿走，不能再按本宠释放（否则可能误释放新占用者）。
    comboDialogHeld = false;
    stopComboText("evicted-by-flow", false);
  }
  if (dialogActive) {
    log("multi dialog evicted by higher-priority flow dialog");
    fadeDialog();
    return;
  }
  void invoke("multi_dialog_release", { petId: WINDOW_LABEL }).catch(() => {});
}

function handleMultiLaughGranted(kind: string): void {
  if (!multiSchedulerActive) return;
  if (petState !== "idle" || isQuietActive() || introActive) {
    log(`multi laugh grant ignored (state=${petState}, kind=${kind})`);
    void releaseMultiLaugh("grant-ignored");
    return;
  }
  if (kind === "chain") {
    beginLaughChain("multi-grant");
  } else {
    enter("laugh", "multi-grant");
  }
}

// ---------------- 睡眠自然醒 ----------------
function scheduleSleepWake(): void {
  window.clearTimeout(sleepWakeTimer);
  sleepWakeTimer = 0;
  const minutes = settingsRef.sleepTimeMin;
  if (minutes <= 0) {
    // S5.19：“永远无法醒来”只允许点击/靠近唤醒，不建立自然醒计时器。
    sleepWakeAt = 0;
    log("sleep natural wake disabled (forever)");
    return;
  }
  const ms = minutes * 60_000;
  sleepWakeAt = Date.now() + ms;
  sleepWakeTimer = window.setTimeout(() => {
    if (petState !== "sleep") return;
    log(`sleep natural wake (after ${Math.round((Date.now() - (sleepWakeAt - ms)) / 1000)}s)`);
    enter("idle", "sleep-natural");
  }, ms) as unknown as number;
  log(`sleep will wake naturally in ~${minutes}min`);
}

async function captureSleepHome(): Promise<void> {
  const gen = sleepHomeGen;
  try {
    const pos = await appWindow.outerPosition();
    // 竞态保护：如果读取还没回来就已经被唤醒/开始追逐，不能把追逐后的位置
    // 当成“进入 sleep 时的位置”；留给 beginWakeProtect 的快照兜底。
    if (petState !== "sleep" || gen !== sleepHomeGen) {
      log(`sleep home ignored (state=${petState}, gen=${gen}/${sleepHomeGen})`);
      return;
    }
    sleepHomeX = pos.x;
    sleepHomeY = pos.y;
    sleepHomeReady = true;
    log(`sleep home recorded (${sleepHomeX},${sleepHomeY})`);
  } catch (err) {
    console.error("[S5.8] 记录睡眠位置失败", err);
  }
}

// ---------------- S5.10 唤醒保护期 ----------------
// 起点：sleep 被点击唤醒 / 靠近唤醒的那一刻
// 终点：追上成功 → 追上对话满 3 秒回 idle；没追上 → return-walk 到达回 idle
// 期内：点击完全忽略（不累计连击、不出奶德、不改状态），拖拽是唯一逃生通道，
// 空闲计时与对话调度暂停；自然醒（sleep-natural）不进入保护期。
function beginWakeProtect(reason: string): void {
  if (wakeProtect) return;
  wakeProtect = true;
  wakeProtectEndAfterDialog = false;
  catchThenPunish = false;
  clickCount = 0;
  comboDeadline = 0;
  // S5.12R：睡眠返程以 enter("sleep") 的 sleepHome 为准；这里只记录一个
  // 兜底快照，万一 sleepHome 读取失败仍能回到“点击唤醒时所在位置”，绝不回屏幕中心。
  // chase / punish / walk / drag 都不许改写返程目标。
  wakeReturnReady = false;
  void (async () => {
    try {
      const pos = await appWindow.outerPosition();
      if (!wakeProtect || petState !== "wake-pause") return;
      wakeReturnX = pos.x;
      wakeReturnY = pos.y;
      wakeReturnReady = true;
      log(`wake return snapshot (${wakeReturnX},${wakeReturnY})`);
    } catch (err) {
      if (wakeProtect && sleepHomeReady) {
        wakeReturnX = sleepHomeX;
        wakeReturnY = sleepHomeY;
        wakeReturnReady = true;
        log(`wake return snapshot from sleepHome (${wakeReturnX},${wakeReturnY})`);
      } else {
        log(`wake return snapshot failed: ${String(err)}`);
      }
    }
  })();
  log(`wake protection ON (${reason})`);
  reportMultiState();
}

function endWakeProtect(reason: string): void {
  if (!wakeProtect) return;
  wakeProtect = false;
  wakeProtectEndAfterDialog = false;
  catchThenPunish = false;
  catchThenReturn = false;
  clickCount = 0;
  comboDeadline = 0;
  resetIdleTimer();
  resetIdleDialogTimer();
  log(`wake protection OFF (${reason})`);
  reportMultiState();
}

// ---------------- S5.12：首次自我介绍 ----------------
function readIntroDone(): boolean {
  try {
    const done = localStorage.getItem(INTRO_DONE_KEY) === "1";
    console.info(`[S5.22] intro marker read: ${done ? "done" : "not-done"}`);
    return done;
  } catch (err) {
    console.warn("[S5.22] 读取自我介绍完成标记失败，按未完成处理", err);
    return false;
  }
}

function markIntroDone(): void {
  try {
    localStorage.setItem(INTRO_DONE_KEY, "1");
    introDone = true;
    log("intro completed marker saved");
    console.info("[S5.22] intro marker write: done");
  } catch (err) {
    console.warn("[S5.12] 写入自我介绍完成标记失败", err);
    log("intro completed marker save failed");
  }
}

function startIntro(reason: string): void {
  if (!IS_PRIMARY) return;
  if (gameActive || gameStarting) {
    log(`intro skipped: game active/starting (${reason})`);
    return;
  }
  if (multiSchedulerActive) void setSecondaryPetVisibility(false);
  window.clearTimeout(introTimer);
  introTimer = 0;
  introIndex = 0;
  console.info(`[S5.22] intro start: reason=${reason}, multiEnabled=${settingsRef.multiPetEnabled}, petCount=${settingsRef.petCount}`);
  log(`intro start (${reason})`);
  if (petState === "intro") {
    introActive = true;
    clearDialog();
    showIntroLine();
    log(`intro restarted (${reason})`);
    return;
  }
  enter("intro", reason);
}

function showIntroLine(): void {
  if (!introActive || petState !== "intro") return;
  if (introIndex >= INTRO_TEXTS.length) {
    finishIntro("complete");
    return;
  }
  const text = INTRO_TEXTS[introIndex];
  introIndex += 1;
  console.info(`[S5.22] intro line ${introIndex}/${INTRO_TEXTS.length}: ${text}`);
  // S5.20：自我介绍必须独占显示，绕开多奶龙对话槽，避免 flow 槽被普通奶龙占用后静默跳过。
  showDialogImmediate("intro", text, INTRO_LINE_MS);
  // 自我介绍由 introTimer 逐条推进；清掉通用 3/4 秒淡出定时器，避免它在 4 秒边界把新一条淡掉
  window.clearTimeout(dialogTimer);
  dialogTimer = 0;
  // 每条独立淡入淡出；整段连续显示，不在两条之间插入空白
  const b = ensureBubble();
  if (b) {
    b.classList.remove("intro-line");
    void b.offsetWidth;
    b.classList.add("intro-line");
    layoutBubble();
  }
  introTimer = window.setTimeout(showIntroLine, INTRO_LINE_MS) as unknown as number;
}

function finishIntro(reason: string): void {
  window.clearTimeout(introTimer);
  introTimer = 0;
  introActive = false;
  introIndex = 0;
  console.info(`[S5.22] intro finish: reason=${reason}, mark=${reason === "complete" || reason === "drag"}`);
  reportMultiState();
  if (reason === "complete" || reason === "drag") markIntroDone();
  clearDialog();
  if (petState === "intro") {
    enter("idle", `intro-${reason}`);
  }
  if (IS_PRIMARY && settingsRef.multiPetEnabled) {
    // 可能是在自我介绍期间才打开多奶龙：此时调度器尚未激活、普通奶龙被 defer，
    // 完成标记写入后必须重新 sync 一次，才会激活调度器并按数量补建普通奶龙。
    void syncMultiWindows("intro-finished");
  } else if (IS_PRIMARY && multiSchedulerActive) {
    void setSecondaryPetVisibility(true);
    void syncMultiWindows("intro-finished");
  }
}

function maybeStartIntroOnBoot(): void {
  if (!IS_PRIMARY) return;
  console.info(`[S5.22] intro boot check: done=${introDone}`);
  if (introDone) {
    log("intro skipped: completed marker present");
    return;
  }
  // S5.22：首次启动无条件播放，不再读取“启动时播放自我介绍”开关。
  startIntro("boot");
}

// ---------------- S5.12：系统级指针 / 抢鼠标 ----------------
let carryAnchorWarned = false;

function stopPointerSession(reason: string): void {
  grabGen += 1;
  window.clearTimeout(grabTimer);
  grabTimer = 0;
  window.clearInterval(grabStepTimer);
  grabStepTimer = 0;
  if (grabRaf) cancelAnimationFrame(grabRaf);
  grabRaf = 0;
  grabWork = null;
  grabFallback = false;
  releaseMultiMouse(reason);
  if (!pointerPreempted) {
    void invoke("grab_stop").catch(() => {
      /* driver 可能尚未 arm，忽略 */
    });
  } else {
    // Rust 抢占时已经停掉旧驱动；旧窗口若再发 grab_stop 会误杀新占用者的驱动。
    log("pointer global stop skipped (preempted)");
  }
  log(`pointer session stopped (${reason})`);
}

async function claimMultiMouse(priority: 1 | 2 | 3): Promise<boolean> {
  if (!multiSchedulerActive) return true;
  if (multiMouseHeld) return true;
  try {
    const result = await invoke<MultiMouseResult>("multi_mouse_acquire", {
      petId: WINDOW_LABEL,
      priority,
    });
    if (result.granted) {
      multiMouseHeld = true;
      log(`multi mouse lock acquired (priority=${priority})`);
      return true;
    }
    log(
      `multi mouse lock denied (priority=${priority}, owner=${result.owner ?? "?"}, ownerPriority=${result.priority})`
    );
    return false;
  } catch (err) {
    log(`multi mouse lock request failed: ${String(err)}`);
    return false;
  }
}

function releaseMultiMouse(reason: string): void {
  if (!multiMouseHeld) return;
  // 允许在主奶龙“关闭多奶龙但继续拖完本轮”的路径里，调度器已停用后仍把锁还给 Rust。
  if (!multiSchedulerActive && !IS_PRIMARY) return;
  multiMouseHeld = false;
  void invoke("multi_mouse_release", { petId: WINDOW_LABEL }).catch(() => {});
  log(`multi mouse lock released (${reason})`);
}

function handleMultiMousePreempted(): void {
  if (!multiSchedulerActive) return;
  void (async () => {
    // 防御性检查：极少数情况下抢占事件可能在窗口刚成为新 owner 后才到达，
    // 若进程级锁已经属于自己，不能把自己当成被抢占者，否则会卡住一把死锁。
    const status = await invoke<{ owner: string | null; priority: number }>(
      "multi_mouse_status"
    ).catch(() => null);
    if (status?.owner === WINDOW_LABEL) {
      log("multi mouse preempted ignored: this window is already the owner");
      return;
    }
    if (!multiMouseHeld) {
      log("multi mouse preempted ignored: this window did not hold the lock");
      return;
    }
    multiMouseHeld = false;
    pointerPreempted = true;
    window.setTimeout(() => {
      pointerPreempted = false;
    }, 900);
    log(`multi mouse preempted (state=${petState})`);
    if (petState === "grab-idle" || petState === "grab-idle-approach") {
      stopPointerSession("multi-preempt");
      if (petState === "grab-idle-approach") {
        // 接近阶段被抢占：直接进入思考 + 空闲拖鼠标文本 2 秒，再返程。
        enter("grab-idle-text", "multi-preempt");
      } else {
        escapeIdleGrab("multi-preempt");
      }
      return;
    }
    if (petState === "grab-punish") {
      stopPointerSession("multi-preempt-punish");
      enter("punish-text", "multi-preempt");
    }
  })();
}

function clampWindowPos(x: number, y: number): { x: number; y: number } {
  if (!grabWork) return { x: Math.round(x), y: Math.round(y) };
  const minX = grabWork.left;
  const minY = grabWork.top;
  const maxX = Math.max(minX, grabWork.right - grabWinW);
  const maxY = Math.max(minY, grabWork.bottom - grabWinH);
  return {
    x: Math.round(Math.min(maxX, Math.max(minX, x))),
    y: Math.round(Math.min(maxY, Math.max(minY, y))),
  };
}

function windowForCursor(cx: number, cy: number): { x: number; y: number } {
  // 没有 carry-walk / gripAnchor 时使用近似锚点：指针落在身体中心偏上 38% 处
  return clampWindowPos(cx - grabWinW * 0.5, cy - grabWinH * 0.38);
}

async function initGrabMetrics(): Promise<boolean> {
  try {
    const [size, sf, work] = await Promise.all([
      appWindow.outerSize(),
      appWindow.scaleFactor(),
      invoke<CursorWorkArea>("cursor_work_area"),
    ]);
    if (!work || work.right <= work.left || work.bottom <= work.top) {
      throw new Error("invalid work area");
    }
    grabWinW = size.width;
    grabWinH = size.height;
    grabScale = sf;
    grabWork = work;
    if (!carryAnchorWarned) {
      carryAnchorWarned = true;
      log(
        `grab visuals: carry-walk/gripAnchor unavailable; use walk + center offset (window ${grabWinW}x${grabWinH}, work ${work.left},${work.top}-${work.right},${work.bottom})`
      );
    }
    return true;
  } catch (err) {
    console.error("[S5.12] 指针工作区初始化失败", err);
    log(`grab init failed: ${String(err)}`);
    return false;
  }
}

function pickPunishTarget(): void {
  if (!grabWork) return;
  const margin = 60;
  const l = grabWork.left + margin;
  const r = Math.max(l, grabWork.right - margin);
  const t = grabWork.top + margin;
  const b = Math.max(t, grabWork.bottom - margin);
  // 尽量选择离当前位置足够远的点，形成“快速随机抓动”
  for (let i = 0; i < 8; i += 1) {
    const x = l + Math.random() * (r - l);
    const y = t + Math.random() * (b - t);
    if (Math.hypot(x - grabCursorX, y - grabCursorY) > 220 || i === 7) {
      grabTargetX = x;
      grabTargetY = y;
      return;
    }
  }
}

function pickIdleGrabTarget(): void {
  if (!grabWork) return;
  const margin = 40;
  const l = grabWork.left + margin;
  const r = Math.max(l, grabWork.right - margin);
  const t = grabWork.top + margin;
  const b = Math.max(t, grabWork.bottom - margin);
  // S5.12R：只走上下左右四向，每 3 秒随机换向；目标点放在该方向足够远处，
  // 由 110px/s 的慢速插值靠近，避免旧实现每 0.9–1.4 秒随机换点造成抖动。
  const dirs: Array<[number, number]> = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  const far = 1400;
  for (let i = 0; i < 8; i += 1) {
    const [dx, dy] = dirs[Math.floor(Math.random() * dirs.length)];
    const tx = grabCursorX + dx * far;
    const ty = grabCursorY + dy * far;
    if ((dx > 0 && tx <= r) || (dx < 0 && tx >= l) || (dy > 0 && ty <= b) || (dy < 0 && ty >= t)) {
      grabIdleDirX = dx;
      grabIdleDirY = dy;
      grabTargetX = Math.min(r, Math.max(l, tx));
      grabTargetY = Math.min(b, Math.max(t, ty));
      return;
    }
  }
  // 贴边时反向走，绝不原地抖动
  grabIdleDirX = grabIdleDirX === 0 ? (grabCursorX < (l + r) / 2 ? 1 : -1) : -grabIdleDirX;
  grabIdleDirY = 0;
  grabTargetX = grabIdleDirX > 0 ? r : l;
  grabTargetY = grabCursorY;
}

function updateGrabFacing(dx: number): void {
  if (Math.abs(dx) < GRAB_FACE_EPS) return;
  const dir = dx > 0 ? 1 : -1;
  if (dir === grabFaceDirX) return;
  grabFaceDirX = dir;
  setFaceRight(dir > 0);
}

function moveTowardCursor(targetX: number, targetY: number, speed: number, dtMs: number): void {
  const dx = targetX - grabCursorX;
  const dy = targetY - grabCursorY;
  const dist = Math.hypot(dx, dy);
  if (dist <= 2) {
    grabCursorX = targetX;
    grabCursorY = targetY;
    return;
  }
  const step = Math.min(dist, (speed * dtMs) / 1000);
  grabCursorX += (dx / dist) * step;
  grabCursorY += (dy / dist) * step;
}

async function beginPunishGrab(): Promise<void> {
  if (!(await claimMultiMouse(3))) {
    if (petState === "grab-punish") enter("punish-text", "punish-lock-busy");
    return;
  }
  const gen = ++grabGen;
  grabFallback = false;
  const ok = await initGrabMetrics();
  if (!ok || gen !== grabGen || petState !== "grab-punish") {
    if (petState === "grab-punish") {
      log("punish grab aborted: pointer work area unavailable");
      finishPunishGrab("init-failed");
    }
    return;
  }
  try {
    const c = await cursorPosition();
    grabCursorX = c.x;
    grabCursorY = c.y;
    grabTargetX = 0;
    grabTargetY = 0;
    grabExpectedX = c.x;
    grabExpectedY = c.y;
    grabNextTargetAt = 0;
    grabIdleDirX = 1;
    grabIdleDirY = 0;
    grabIdleNextDirAt = 0;
    grabFaceDirX = 0;
    if (gen !== grabGen || petState !== "grab-punish") return;
    await invoke("grab_arm");
    // 期间可能被 Esc / 设置开关 / 拖拽结束；stop 之后绝不能再残留 arm 状态
    if (gen !== grabGen || petState !== "grab-punish") {
      void invoke("grab_stop").catch(() => {
        /* 忽略 */
      });
      return;
    }
    grabStepTimer = window.setInterval(() => void punishGrabStep(), PUNISH_STEP_MS) as unknown as number;
    const durationMs = Math.max(3000, settingsRef.punishGrabSec * 1000);
    grabTimer = window.setTimeout(() => finishPunishGrab("timeout"), durationMs) as unknown as number;
    log(
      `punish grab started: ${Math.round(durationMs / 1000)}s, work=${grabWork?.left},${grabWork?.top}-${grabWork?.right},${grabWork?.bottom}`
    );
  } catch (err) {
    log(`punish grab arm failed: ${String(err)}`);
    startPunishFallback("arm-failed");
  }
}

async function punishGrabStep(): Promise<void> {
  if (petState !== "grab-punish" || grabFallback || !grabWork) return;
  const gen = grabGen;
  const now = Date.now();
  if (now >= grabNextTargetAt) {
    pickPunishTarget();
    grabNextTargetAt = now + 380 + Math.random() * 260;
  }
  const prevX = grabCursorX;
  moveTowardCursor(grabTargetX, grabTargetY, PUNISH_CURSOR_SPEED, PUNISH_STEP_MS);
  updateGrabFacing(grabCursorX - prevX);
  const wp = windowForCursor(grabCursorX, grabCursorY);
  try {
    const r = await invoke<GrabStepResult>("grab_step", {
      windowLabel: WINDOW_LABEL,
      x: Math.round(grabCursorX),
      y: Math.round(grabCursorY),
      wx: wp.x,
      wy: wp.y,
      expectedX: Math.round(grabExpectedX),
      expectedY: Math.round(grabExpectedY),
      detectUserMove: false,
      threshold: 0,
    });
    if (gen !== grabGen || petState !== "grab-punish") return;
    if (r.esc) {
      handlePunishEsc();
      return;
    }
    grabExpectedX = r.actualX;
    grabExpectedY = r.actualY;
  } catch (err) {
    log(`punish grab step failed: ${String(err)}`);
    startPunishFallback("step-failed");
  }
}

function startPunishFallback(reason: string): void {
  if (petState !== "grab-punish") return;
  grabFallback = true;
  window.clearInterval(grabStepTimer);
  grabStepTimer = 0;
  log(`punish grab DEGRADED: pointer not driven; window follows current cursor (${reason})`);
  grabStepTimer = window.setInterval(() => void punishFallbackStep(), 40) as unknown as number;
  if (!grabTimer) {
    const durationMs = Math.max(3000, settingsRef.punishGrabSec * 1000);
    grabTimer = window.setTimeout(() => finishPunishGrab("fallback-timeout"), durationMs) as unknown as number;
  }
}

async function punishFallbackStep(): Promise<void> {
  if (petState !== "grab-punish" || !grabFallback) return;
  try {
    if (await invoke<boolean>("grab_esc")) {
      handlePunishEsc();
      return;
    }
    const c = await cursorPosition();
    const wp = windowForCursor(c.x, c.y);
    await appWindow.setPosition(new PhysicalPosition(wp.x, wp.y));
    updateGrabFacing(c.x - grabCursorX);
    grabCursorX = c.x;
    grabCursorY = c.y;
  } catch (err) {
    console.warn("[S5.12] 降级跟随失败", err);
  }
}

function finishPunishGrab(reason: string): void {
  if (petState !== "grab-punish") return;
  stopPointerSession(`punish-${reason}`);
  enter("punish-text", `punish-${reason}`);
}

function handlePunishEsc(): void {
  if (petState !== "grab-punish") return;
  log("punish grab emergency stop by Esc");
  stopPointerSession("punish-esc");
  if (wakeReturnTargetReady()) {
    wakeProtectEndAfterDialog = false;
    enter("return-walk", "punish-esc");
  } else {
    endWakeProtect("punish-esc-no-home");
    enter("idle", "punish-esc-no-home");
  }
}

async function beginIdleGrabApproach(): Promise<void> {
  if (!(await claimMultiMouse(1))) {
    if (petState === "grab-idle-approach") enter("idle", "grab-lock-busy");
    return;
  }
  const gen = ++grabGen;
  const ok = await initGrabMetrics();
  if (!ok || gen !== grabGen || petState !== "grab-idle-approach") {
    if (petState === "grab-idle-approach") enter("idle", "grab-approach-init-failed");
    return;
  }
  try {
    const pos = await appWindow.outerPosition();
    grabPosX = pos.x;
    grabPosY = pos.y;
    if (grabSource === "menu") {
      if (!manualGrabHomeReady) {
        manualGrabHomeX = pos.x;
        manualGrabHomeY = pos.y;
        manualGrabHomeReady = true;
      }
      log(`manual grab approach start origin=(${manualGrabHomeX},${manualGrabHomeY})`);
    } else {
      idleGrabHomeX = pos.x;
      idleGrabHomeY = pos.y;
      idleGrabHomeReady = true;
      log(`idle grab approach start home=(${idleGrabHomeX},${idleGrabHomeY})`);
    }
    grabApproachStartAt = Date.now();
    walkLastTs = 0;
    grabRaf = requestAnimationFrame(idleApproachFrame);
  } catch (err) {
    log(`idle grab approach init failed: ${String(err)}`);
    enter("idle", "grab-approach-init-failed");
  }
}

async function idleApproachFrame(ts: number): Promise<void> {
  if (petState !== "grab-idle-approach" || !grabWork) return;
  const gen = grabGen;
  if (!walkLastTs) walkLastTs = ts;
  const dt = Math.min(50, ts - walkLastTs);
  walkLastTs = ts;
  try {
    const c = await cursorPosition();
    if (gen !== grabGen || petState !== "grab-idle-approach") return;
    const target = windowForCursor(c.x, c.y);
    const dx = target.x - grabPosX;
    const dy = target.y - grabPosY;
    const dist = Math.hypot(dx, dy);
    const step = Math.min(dist, (IDLE_GRAB_APPROACH_SPEED * dt) / 1000);
    if (dist > 0) {
      grabPosX += (dx / dist) * step;
      grabPosY += (dy / dist) * step;
      await appWindow.setPosition(new PhysicalPosition(Math.round(grabPosX), Math.round(grabPosY)));
      setFaceRight(dx > 0);
    }
    if (dist <= IDLE_GRAB_APPROACH_ARRIVE_PX * grabScale) {
      log(`idle grab approach arrived dist=${dist.toFixed(0)}`);
      enter("grab-idle", "approach-arrived");
      return;
    }
    if (Date.now() - grabApproachStartAt >= IDLE_GRAB_APPROACH_MS) {
      if (grabSource === "menu") {
        log("manual grab approach timeout -> return, no disappointed/text");
        stopPointerSession("menu-approach-timeout");
        if (manualGrabHomeReady) {
          enter("return-walk", "manual-grab-return");
        } else {
          enter("idle", "menu-approach-timeout-no-home");
        }
      } else {
        log("idle grab approach timeout -> disappointed + idle-grab text");
        stopPointerSession("idle-approach-timeout");
        disappointedReturnKind = "idle-grab-home";
        enter("disappointed", "idle-grab-timeout");
      }
      return;
    }
  } catch (err) {
    console.warn("[S5.12] 空闲靠近帧失败", err);
  } finally {
    if (petState === "grab-idle-approach") grabRaf = requestAnimationFrame(idleApproachFrame);
  }
}

async function beginIdleGrab(): Promise<void> {
  const gen = ++grabGen;
  grabFallback = false;
  const ok = await initGrabMetrics();
  if (!ok || gen !== grabGen || petState !== "grab-idle") {
    if (petState === "grab-idle") escapeIdleGrab("init-failed");
    return;
  }
  try {
    const c = await cursorPosition();
    grabCursorX = c.x;
    grabCursorY = c.y;
    grabExpectedX = c.x;
    grabExpectedY = c.y;
    grabNextTargetAt = 0;
    if (gen !== grabGen || petState !== "grab-idle") return;
    await invoke("grab_arm");
    if (gen !== grabGen || petState !== "grab-idle") {
      void invoke("grab_stop").catch(() => {
        /* 忽略 */
      });
      return;
    }
    grabStepTimer = window.setInterval(() => void idleGrabStep(), IDLE_GRAB_STEP_MS) as unknown as number;
    const durationMs = Math.max(3000, settingsRef.idleGrabSec * 1000);
    grabTimer = window.setTimeout(() => escapeIdleGrab("timeout"), durationMs) as unknown as number;
    log(
      `idle grab started: slow drag ${Math.round(durationMs / 1000)}s, light push/click/Esc escapes`
    );
  } catch (err) {
    log(`idle grab arm failed: ${String(err)}`);
    escapeIdleGrab("arm-failed");
  }
}

async function idleGrabStep(): Promise<void> {
  if (petState !== "grab-idle" || grabFallback || !grabWork) return;
  const gen = grabGen;
  const now = Date.now();
  if (now >= grabIdleNextDirAt) {
    pickIdleGrabTarget();
    grabIdleNextDirAt = now + IDLE_GRAB_DIR_MS;
  }
  const prevX = grabCursorX;
  moveTowardCursor(grabTargetX, grabTargetY, IDLE_GRAB_CURSOR_SPEED, IDLE_GRAB_STEP_MS);
  updateGrabFacing(grabCursorX - prevX);
  const wp = windowForCursor(grabCursorX, grabCursorY);
  try {
    const r = await invoke<GrabStepResult>("grab_step", {
      windowLabel: WINDOW_LABEL,
      x: Math.round(grabCursorX),
      y: Math.round(grabCursorY),
      wx: wp.x,
      wy: wp.y,
      expectedX: Math.round(grabExpectedX),
      expectedY: Math.round(grabExpectedY),
      detectUserMove: true,
      threshold: IDLE_GRAB_ESCAPE_PX,
    });
    if (gen !== grabGen || petState !== "grab-idle") return;
    if (r.esc) {
      escapeIdleGrab("esc");
      return;
    }
    if (r.userMoved) {
      escapeIdleGrab("user-push");
      return;
    }
    grabExpectedX = r.actualX;
    grabExpectedY = r.actualY;
  } catch (err) {
    log(`idle grab step failed: ${String(err)}`);
    startIdleGrabFallback("step-failed");
  }
}

function startIdleGrabFallback(reason: string): void {
  if (petState !== "grab-idle") return;
  grabFallback = true;
  window.clearInterval(grabStepTimer);
  grabStepTimer = 0;
  log(`idle grab DEGRADED: pointer not driven; window follows current cursor (${reason})`);
  grabStepTimer = window.setInterval(() => void idleGrabFallbackStep(), 40) as unknown as number;
}

async function idleGrabFallbackStep(): Promise<void> {
  if (petState !== "grab-idle" || !grabFallback) return;
  try {
    if (await invoke<boolean>("grab_esc")) {
      escapeIdleGrab("esc");
      return;
    }
    const c = await cursorPosition();
    const wp = windowForCursor(c.x, c.y);
    await appWindow.setPosition(new PhysicalPosition(wp.x, wp.y));
    updateGrabFacing(c.x - grabCursorX);
    grabCursorX = c.x;
    grabCursorY = c.y;
  } catch (err) {
    console.warn("[S5.12] 空闲降级跟随失败", err);
  }
}

function escapeIdleGrab(reason: string): void {
  if (petState !== "grab-idle") return;
  log(`idle grab escaped (${reason})`);
  stopPointerSession(`idle-${reason}`);
  enter("grab-idle-text", `idle-grab-${reason}`);
}

function cancelIdleGrabApproach(reason: string): void {
  if (petState !== "grab-idle-approach") return;
  log(`idle grab approach cancelled (${reason})`);
  stopPointerSession(`approach-${reason}`);
  if (grabSource === "menu" && manualGrabHomeReady) {
    enter("return-walk", "manual-grab-return");
    return;
  }
  if (grabSource === "menu") clearManualGrabOrigin();
  grabSource = "idle";
  enter("idle", `approach-${reason}`);
}

function enter(next: PetState, reason: string): void {
  if (petState === next) {
    if (next === "laugh") {
      player.play("laugh");
      armWatchdog("laugh", 16000);
      log(`replay laugh (${reason})`);
    }
    return;
  }

  // S5.12R：安静模式停止一切“乱跑/大笑/捣乱”行为；对话和点击奶德不受影响。
  if (
    isQuietActive() &&
    !(gameActive && reason === "game-fail") &&
    (next === "sleep" ||
      next === "walk" ||
      next === "chase" ||
      next === "laugh" ||
      next === "grab-punish" ||
      next === "grab-idle-approach" ||
      next === "grab-idle")
  ) {
    log(`enter blocked by quiet mode: ${next} (${reason})`);
    // 挡住进入 grab 状态时，已申请的鼠标锁必须立即归还，避免安静模式后锁悬空。
    if (multiMouseHeld) releaseMultiMouse("enter-blocked-quiet");
    return;
  }

  const prev = petState;
  // 空闲动作开始时暂停下一轮站立对话计时；动作结束回到 idle 后恢复剩余时间。
  if (next === "walk" || next === "sleep" || next === "grab-idle-approach" || next === "grab-idle") {
    pauseIdleDialogForAction(prev);
  }
  // 动作被唤醒/切换打断时不再恢复这份旧剩余时间；正常完成（回到 idle）才恢复。
  if ((prev === "sleep" || prev === "walk") && next !== "idle") {
    cancelPausedIdleDialog();
  }
  petState = next;
  if (next !== "idle") stopComboText(`state-${next}`);
  if (next !== "laugh" && syncLaughInProgress) syncLaughInProgress = false;
  window.clearTimeout(watchdogTimer);
  // S5.11：sleep 状态级缩放（manifest 实测系数），非 sleep 一律 1.0；不设窗口尺寸
  setStateScale(next);
  log(`${prev} -> ${next}  (${reason})`);

  // ---- 离开旧状态 ----
  switch (prev) {
    case "sleep":
      stopProximityWatch();
      hideZzz();
      window.clearTimeout(sleepWakeTimer);
      sleepWakeTimer = 0;
      window.clearInterval(sleepDialogTimer);
      sleepDialogTimer = 0;
      if (dialogActive && dialogKind === "sleep") clearDialog();
      break;
    case "walk":
      stopWalkMove();
      walkBoxReady = false;
      break;
    case "chase":
      stopChase();
      if (next !== "disappointed" && next !== "return-walk") {
        if (chaseSource === "menu") log("右键追逐结束（不回程）");
        clearChaseOrigin();
      }
      break;
    case "return-walk":
      stopReturnWalk();
      if (next !== "idle") {
        returnFailDialogPending = false;
        if (returnTargetKind === "chase-home") {
          log("右键追逐返程结束（中断）");
          clearChaseOrigin();
        }
        if (returnTargetKind === "manual-grab-home") {
          clearManualGrabOrigin();
          grabSource = "idle";
        }
        returnTargetKind = "none";
        returnTargetReady = false;
      }
      break;
    case "wake-pause":
      window.clearTimeout(wakePauseTimer);
      player.setFrozen(false);
      break;
    case "intro":
      window.clearTimeout(introTimer);
      introTimer = 0;
      introActive = false;
      break;
    case "game":
      // 游戏内转场（失败大笑/主奶龙失望/返程）时先停掉游戏运动；
      // gameActive 由游戏状态机单独维护，不能在这里结束整局。
      gameStopMotion();
      break;
    case "grab-punish":
      stopPointerSession("leave-grab-punish");
      break;
    case "punish-text":
      window.clearTimeout(punishTextTimer);
      punishTextTimer = 0;
      break;
    case "grab-idle-approach":
      // 进入 grab-idle 时同一轮抢鼠标流程尚未结束，必须保留鼠标锁；
      // 其余离开路径（返程/收尾/失败）才释放。
      if (next !== "grab-idle") stopPointerSession("leave-grab-approach");
      if (next !== "grab-idle" && next !== "grab-idle-text" && next !== "return-walk") {
        if (grabSource === "menu") clearManualGrabOrigin();
        grabSource = "idle";
      }
      break;
    case "grab-idle":
      stopPointerSession("leave-grab-idle");
      if (next !== "grab-idle-text" && next !== "return-walk") {
        if (grabSource === "menu") clearManualGrabOrigin();
        grabSource = "idle";
      }
      break;
    case "grab-idle-text":
      window.clearTimeout(grabTextTimer);
      grabTextTimer = 0;
      if (next !== "return-walk") {
        if (grabSource === "menu") clearManualGrabOrigin();
        grabSource = "idle";
      }
      break;
    case "laugh":
      // 多奶龙：被拖拽/安静模式/外部状态打断时释放大笑锁，避免队列永久卡住。
      void releaseMultiLaugh("leave-laugh");
      break;
    case "disappointed":
      window.clearTimeout(disappointedTimer);
      break;
    case "idle":
      if (next !== "idle") clickCount = 0;
      break;
  }

  // 对话：进入非 idle 状态时清掉（catch 只在 idle 上，不会被动到）
  if (next !== "idle" && dialogActive) clearDialog();

  // ---- 进入新状态 ----
  switch (next) {
    case "idle":
      player.setFrozen(false);
      player.play(thinkActive ? "think" : "idle");
      setFaceRight(false);
      cancelPausedIdleAction();
      resetIdleTimer();
      if (prev === "return-walk") {
        // S5.14：返程期间不累计站立对话计时；回到 idle 后从 0 重新起算，
        // 避免“刚走回来就弹对话”。空闲抢鼠标留下的旧剩余时间也一并丢弃。
        if (reason !== "return-arrived") returnFailDialogPending = false;
        if (returnTargetKind === "chase-home") {
          log(reason === "return-arrived" ? "右键追逐返程结束" : "右键追逐返程结束（中断）");
          clearChaseOrigin();
        }
        if (returnTargetKind === "manual-grab-home") {
          log(reason === "return-arrived" ? "右键偷鼠标返程结束" : "右键偷鼠标返程结束（中断）");
          clearManualGrabOrigin();
          grabSource = "idle";
        }
        // 返程结束后清空路径标记，避免调试快照残留上一轮的 returnKind。
        returnTargetKind = "none";
        returnTargetReady = false;
        cancelPausedIdleDialog();
        resetIdleDialogTimer();
      } else {
        returnFailDialogPending = false;
        if (idleDialogRemainingMs >= 0) {
          // S5.12R：从空闲动作回到 idle，继续动作开始前剩余的对话间隔。
          resumeIdleDialogAfterAction();
        } else {
          resetIdleDialogTimer();
        }
      }
      clickCount = 0;
      comboDeadline = 0;
      stopComboText("idle-reset");
      laughThreshold = thresholdLocked ?? randomInt(LAUGH_MIN_CLICKS, LAUGH_MAX_CLICKS);
      log(`new click streak, threshold=${laughThreshold}`);
      // S5.10：保护期内回到 idle，除「追上对话还没结束」外一律结束保护期
      if (wakeProtect && !wakeProtectEndAfterDialog) endWakeProtect(`idle:${reason}`);
      break;

    case "sleep":
      if (wakeProtect) endWakeProtect("enter-sleep");
      // 每次入睡重新记录；读取失败时不沿用上一次睡眠的旧位置。
      sleepHomeReady = false;
      sleepHomeGen += 1;
      void captureSleepHome();
      player.play("sleep");
      setFaceRight(false);
      showZzz();
      startProximityWatch();
      scheduleSleepWake();
      void showRandomDialog("sleep", () => pickFromPool("sleep"), DIALOG_MS);
      startSleepDialogLoop();
      break;

    case "intro":
      player.setFrozen(false);
      introActive = true;
      introIndex = 0;
      player.play("think");
      setFaceRight(false);
      showIntroLine();
      break;

    case "game":
      // 游戏期间所有普通空闲行为暂停；失败大笑/失望是 game 的子流程，
      // 不会调用 resetIdleTimer，也不会触发站立对话。
      player.setFrozen(false);
      setThink(false);
      player.play("idle");
      setFaceRight(false);
      idleDeadline = Number.MAX_SAFE_INTEGER;
      idleDialogDeadline = Number.MAX_SAFE_INTEGER;
      idleActionRemainingMs = -1;
      break;

    case "grab-punish":
      player.play("walk");
      setFaceRight(false);
      void beginPunishGrab();
      break;

    case "punish-text":
      player.play("idle");
      setFaceRight(false);
      showDialog("punish", pickFromPool("punish"), GRAB_TEXT_MS);
      punishTextTimer = window.setTimeout(() => {
        if (petState !== "punish-text") return;
        if (wakeReturnTargetReady()) {
          wakeProtectEndAfterDialog = false;
          enter("return-walk", "punish-return");
        } else {
          endWakeProtect("punish-no-home");
          enter("idle", "punish-no-home");
        }
      }, GRAB_TEXT_MS) as unknown as number;
      break;

    case "grab-idle-approach":
      player.play("walk");
      setFaceRight(false);
      void beginIdleGrabApproach();
      break;

    case "grab-idle":
      player.play("walk");
      setFaceRight(false);
      void beginIdleGrab();
      break;

    case "grab-idle-text":
      player.play("think");
      setFaceRight(false);
      showDialog("idle-grab", pickFromPool("idleGrab"), GRAB_TEXT_MS);
      grabTextTimer = window.setTimeout(() => {
        if (petState !== "grab-idle-text") return;
        if (grabSource === "menu" && manualGrabHomeReady) {
          enter("return-walk", "manual-grab-return");
        } else if (idleGrabHomeReady) {
          enter("return-walk", "idle-grab-return");
        } else {
          enter("idle", "idle-grab-no-home");
        }
      }, GRAB_TEXT_MS) as unknown as number;
      break;

    case "walk":
      walkDirX = Math.random() < 0.5 ? -1 : 1;
      player.play("walk");
      setFaceRight(walkDirX > 0);
      startWalkMove();
      void showRandomDialog("walk", () => pickFromPool("walk"), DIALOG_MS);
      break;

    case "chase":
      player.play("walk");
      setFaceRight(false);
      startChase(reason === "menu-chase" ? "menu" : "wake");
      break;

    case "return-walk":
      returnFailDialogPending = reason === "sleep-chase-fail-return";
      if (reason === "idle-grab-return") returnTargetKind = "idle-grab-home";
      else if (reason === "manual-chase-return") returnTargetKind = "chase-home";
      else if (reason === "manual-grab-return") returnTargetKind = "manual-grab-home";
      else returnTargetKind = "sleep-home";
      player.play("walk");
      setFaceRight(false);
      startReturnWalk();
      break;

    case "laugh":
      player.play("laugh");
      setFaceRight(false);
      armWatchdog("laugh", 16000);
      break;

    case "drag":
      player.play("drag");
      break;

    case "wake-pause":
      player.setFrozen(false);
      player.play("idle");
      player.setFrozen(true);
      setFaceRight(false);
      // S5.10：点击唤醒 / 靠近唤醒进入保护期；S5.11：右键唤醒不再走这里
      if (reason === "wake-mousedown" || reason === "wake-proximity") {
        beginWakeProtect(reason);
        showDialog("wake", pickFromPool("wake"), WAKE_DIALOG_MS);
      }
      wakePauseTimer = window.setTimeout(() => {
        if (petState !== "wake-pause") return;
        // S5.16b：唤醒框与 2 秒站立同步淡出，不带到 chase
        if (dialogKind === "wake") fadeDialog();
        // S5.12R：先追逐；只有追上并放完追上对话，才在 afterCatchDialog 里进入惩罚。
        // 没追上或 followOnWake 关闭，都不会触发惩罚。
        if (settingsRef.followOnWake) enter("chase", "wake-pause-done");
        else enter("idle", "wake-pause-done");
      }, WAKE_PAUSE_MS) as unknown as number;
      break;

    case "disappointed":
      player.play("disappointed");
      setFaceRight(false);
      // S5.16b：只有“睡觉被点击/靠近唤醒 -> wake-pause -> chase 3 秒没追上”
      // 这一条路径显示失望文本框；右键手动追逐、连击超时、空闲挣脱都不显示。
      if (reason === "chase-timeout" && wakeProtect) {
        showDialog("disappointed", pickFromPool("disappointed"), DISAPPOINTED_DIALOG_MS);
      } else if (reason === "idle-grab-timeout") {
        // S5.17：空闲拖鼠标 4 秒未抓到，动作仍是失望 2 秒，但文本读空闲拖鼠标组。
        showDialog("idle-grab", pickFromPool("idleGrab"), DISAPPOINTED_DIALOG_MS);
      }
      if (reason === "game-fail") {
        // S5.20：真假奶龙失败时，主奶龙要失望到其他奶龙全部笑完，
        // 不能沿用普通失望的 2 秒自动计时；由游戏流程切回站立。
        gameSpecialDisappointed = true;
        break;
      }
      disappointedTimer = window.setTimeout(() => {
        if (petState !== "disappointed") return;
        const returnKind = disappointedReturnKind;
        disappointedThenReturn = false;
        disappointedReturnKind = null;
        if (returnKind === "sleep-home" && wakeReturnTargetReady()) {
          enter("return-walk", "sleep-chase-fail-return");
        } else if (returnKind === "chase-home" && chaseOriginReady) {
          enter("return-walk", "manual-chase-return");
        } else if (returnKind === "idle-grab-home" && idleGrabHomeReady) {
          enter("return-walk", "idle-grab-return");
        } else {
          enter("idle", "disappointed-done");
        }
      }, DISAPPOINTED_MS) as unknown as number;
      break;
  }

  reportMultiState(next);

  // S5.9：每次状态切换后校验一次，保证窗口完整落在工作区内、还能被点到。
  // walk / chase / return-walk 三类运动自己每帧都做工作区钳制，这里跳过，
  // 免得和它们的位移抢位置、把起点算错。
  if (
    next !== "walk" &&
    next !== "chase" &&
    next !== "return-walk" &&
    next !== "grab-punish" &&
    next !== "grab-idle"
  ) {
    void ensureVisible(`enter:${next}`);
  }
}

// 播放器内部回 idle（laugh 播完 / 失败 / 兜底）时同步状态机
player.onPlay = (state) => {
  if (state !== "idle") return;
  if (petState === "laugh") {
    handleLaughEnd();
    return;
  }
  if (petState === "idle" || petState === "wake-pause") return;
  if (
    petState === "drag" ||
    petState === "walk" ||
    petState === "chase" ||
    petState === "return-walk" ||
    petState === "disappointed" ||
    petState === "sleep" ||
    petState === "intro" ||
    petState === "game" ||
    petState === "grab-punish" ||
    petState === "punish-text" ||
    petState === "grab-idle-approach" ||
    petState === "grab-idle" ||
    petState === "grab-idle-text"
  ) {
    return;
  }
  enter("idle", "player");
};

// ---------------- 鼠标：按下 / 拖拽 / 点击 ----------------
window.addEventListener("mousedown", (e) => {
  if (e.button !== 0) return;
  pressSuppressClick = false;

  const wx = Math.round(e.clientX);
  const wy = Math.round(e.clientY);
  clickInfo.win = `${wx},${wy} (${innerWidth}x${innerHeight})`;
  void (async () => {
    try {
      const [c, p] = await Promise.all([cursorPosition(), appWindow.outerPosition()]);
      clickInfo.screen = `${c.x},${c.y} win@${p.x},${p.y}`;
    } catch {
      clickInfo.screen = "n/a";
    }
    if (debugOn) renderDebug();
  })();

  // 1) 连续大笑锁死：只有右键菜单/托盘「退出」可用
  if (gameActive) {
    if (gamePhase === "select" && petState === "game") {
      if (!hitTest(e.clientX, e.clientY)) {
        clickInfo.result = "game select: blank";
        if (debugOn) renderDebug();
        return;
      }
      clickInfo.result = "game select: candidate pressed";
      e.preventDefault();
      pressed = true;
      moved = false;
      pressX = e.clientX;
      pressY = e.clientY;
      pressScreenX = e.screenX;
      pressScreenY = e.screenY;
      pressAt = performance.now();
      pressSuppressClick = false;
      if (debugOn) renderDebug();
      return;
    }
    clickInfo.result = `ignored: game ${gamePhase}`;
    log(`mousedown ignored: game ${gamePhase}`);
    if (debugOn) renderDebug();
    return;
  }

  if (laughChain > 0) {
    clickInfo.result = `ignored: chain ${laughChain}`;
    log("mousedown ignored: laugh chain lock");
    if (debugOn) renderDebug();
    return;
  }

  // 2) 普通大笑不可打断（点击 / 拖拽 / 对话都无效）
  if (petState === "laugh") {
    clickInfo.result = "ignored: laughing";
    log("mousedown ignored: laughing");
    if (debugOn) renderDebug();
    return;
  }

  // 3) S5.10：唤醒保护期内点击完全忽略。
  // 仍记录按下态，后续 mousemove 超过阈值可以进入拖拽——拖拽是唯一逃生通道。
  if (petState === "grab-punish") {
    clickInfo.result = "ignored: punish grab (Esc only)";
    log("mousedown ignored: punish grab");
    if (debugOn) renderDebug();
    return;
  }

  if (petState === "grab-idle") {
    clickInfo.result = "idle grab escape by click";
    log("mousedown -> idle grab escape");
    e.preventDefault();
    escapeIdleGrab("click");
    if (debugOn) renderDebug();
    return;
  }

  if (petState === "grab-idle-approach") {
    clickInfo.result = "idle grab approach cancelled by click";
    e.preventDefault();
    cancelIdleGrabApproach("click");
    if (debugOn) renderDebug();
    return;
  }

  if (petState === "punish-text" || petState === "grab-idle-text") {
    clickInfo.result = "ignored: grab text";
    if (debugOn) renderDebug();
    return;
  }

  if (petState === "intro") {
    // 自我介绍期间点击无效；记录按下态是为了让拖拽可以终止并标记完成
    clickInfo.result = "ignored: intro (drag can exit)";
    e.preventDefault();
    pressed = true;
    moved = false;
    pressX = e.clientX;
    pressY = e.clientY;
    pressScreenX = e.screenX;
    pressScreenY = e.screenY;
    pressAt = performance.now();
    pressSuppressClick = true;
    if (debugOn) renderDebug();
    return;
  }

  if (wakeProtect) {
    statProtectClick += 1;
    clickInfo.result = "ignored: wake-protection";
    log(`click ignored during wake protection (state=${petState})`);
    e.preventDefault();
    pressed = true;
    moved = false;
    pressX = e.clientX;
    pressY = e.clientY;
    pressScreenX = e.screenX;
    pressScreenY = e.screenY;
    pressAt = performance.now();
    pressSuppressClick = true;
    if (debugOn) renderDebug();
    return;
  }

  // 4) 唤醒后的 3 秒静止期；保护期内点击已在上方拦截，这里只做无保护期兜底
  if (petState === "wake-pause") {
    window.clearTimeout(wakePauseTimer);
    statLate += 1;
    log("mousedown during wake-pause without protection -> end pause");
    enter("idle", "wake-pause-click");
    clickInfo.result = "accepted (wake-pause -> idle)";
    e.preventDefault();
    pressed = true;
    moved = false;
    pressX = e.clientX;
    pressY = e.clientY;
    pressScreenX = e.screenX;
    pressScreenY = e.screenY;
    pressAt = performance.now();
    resetIdleTimer();
    if (debugOn) renderDebug();
    return;
  }

  // 4) 睡觉：按下即唤醒，不看命中、不等释放（「仅靠近」模式下点击无效）
  if (petState === "sleep") {
    if (settingsRef.wakeMode !== "proximity") {
      clickInfo.result = "wake (mousedown)";
      clickInfo.hit = "n/a (sleep)";
      statWake += 1;
      log(`wake by mousedown (${settingsRef.wakeMode})`);
      enter("wake-pause", "wake-mousedown");
    } else {
      clickInfo.result = "ignored: wakeMode=proximity";
      log("mousedown ignored: wakeMode=proximity");
    }
    if (debugOn) renderDebug();
    return;
  }

  // 5) alpha 命中（透明区域放行）
  const hit = hitTest(e.clientX, e.clientY);
  clickInfo.hit = hit ? "1" : "0";
  if (!hit) {
    clickInfo.result = "blocked: hitTest";
    log(`mousedown blocked by hitTest @${wx},${wy} state=${petState}`);
    if (debugOn) renderDebug();
    return;
  }

  // 6) 走路类被打断（拖拽优先级高于对话框，这里只处理状态）
  if (petState === "walk") enter("idle", "walk-interrupt");
  else if (petState === "chase") enter("idle", "chase-interrupt");
  else if (petState === "return-walk") enter("idle", "return-interrupt");

  // S5.9：借第一次用户手势预热音频输出，避免大笑第一声卡住
  player.warmAudio();

  clickInfo.result = `accepted (${petState})`;
  log(`mousedown accepted state=${petState} @${wx},${wy}`);
  e.preventDefault();
  pressed = true;
  moved = false;
  pressX = e.clientX;
  pressY = e.clientY;
  pressScreenX = e.screenX;
  pressScreenY = e.screenY;
  pressAt = performance.now();
  resetIdleTimer();
  if (debugOn) renderDebug();
});

window.addEventListener("mousemove", (e) => {
  if (!pressed || moved) return;
  if (gameActive) return;
  // S5.9：先用屏幕坐标判定「人是不是真的动了鼠标」。
  // 走路/跟随中窗口自己移动时，clientX 会变，但 screenX 不变，
  // 这种由窗口位移造成的 mousemove 不能算拖拽，否则点击会变成拖窗口。
  const screenDist = Math.hypot(e.screenX - pressScreenX, e.screenY - pressScreenY);
  if (screenDist <= DRAG_THRESHOLD_PX) return;
  if (Math.hypot(e.clientX - pressX, e.clientY - pressY) > DRAG_THRESHOLD_PX) {
    moved = true;
    pressed = false;
    clickInfo.result = "drag";
    log("mousemove exceeded threshold -> drag");
    void beginDrag();
  }
});

window.addEventListener("mouseup", (e) => {
  if (!pressed) {
    log(`mouseup ignored: not pressed (button=${e.button})`);
    if (debugOn) renderDebug();
    return;
  }
  pressed = false;
  const held = performance.now() - pressAt;
  // S5.9：以屏幕坐标位移判定是不是「点了没动」，窗口自己移动不算用户拖拽
  const dist = Math.hypot(e.screenX - pressScreenX, e.screenY - pressScreenY);
  const isClick = held <= CLICK_MAX_MS && dist <= DRAG_THRESHOLD_PX;
  clickInfo.held = `${held.toFixed(0)}ms`;
  clickInfo.result = isClick ? "click" : `discard held=${held.toFixed(0)} dist=${dist.toFixed(1)}`;
  log(
    `mouseup held=${held.toFixed(0)}ms dist=${dist.toFixed(1)}px -> ${isClick ? "click" : `discard(held>${CLICK_MAX_MS} || dist>${DRAG_THRESHOLD_PX})`}`
  );
  if (isClick && !pressSuppressClick) handleClick();
  pressSuppressClick = false;
  if (debugOn) renderDebug();
});

// 指针离开窗口 / 窗口失焦时复位按下态，避免 pressed 卡住导致后续点击被当成拖拽
window.addEventListener("mouseleave", () => {
  if (pressed) {
    pressed = false;
    clickInfo.result = "reset: mouseleave";
    log("pressed reset by mouseleave");
    if (debugOn) renderDebug();
  }
});

window.addEventListener("blur", () => {
  if (pressed) {
    pressed = false;
    clickInfo.result = "reset: blur";
    log("pressed reset by blur");
    if (debugOn) renderDebug();
  }
});

function handleClick(): void {
  if (gameActive) {
    if (gamePhase === "select" && petState === "game") {
      gameLog(`${WINDOW_LABEL} selected by click`);
      if (IS_PRIMARY) handleGameSelected("main");
      else {
        void emitTo("main", "game-pet-event", {
          gameId,
          petId: WINDOW_LABEL,
          kind: "selected",
        } satisfies GamePetEvent).catch((err) => {
          gameLog(`select send failed: ${String(err)}`);
        });
      }
    }
    return;
  }
  // S5.12：自我介绍 / 抢鼠标流程中的点击不走普通计数
  if (introActive || petState === "intro") {
    log("handleClick ignored: intro");
    return;
  }
  if (petState === "grab-idle") {
    escapeIdleGrab("click");
    return;
  }
  if (
    petState === "grab-punish" ||
    petState === "punish-text" ||
    petState === "grab-idle-approach" ||
    petState === "grab-idle-text"
  ) {
    log(`handleClick ignored: ${petState}`);
    return;
  }
  // S5.10：唤醒保护期内点击一律忽略（mousedown 已拦，这里是二次兜底）
  if (wakeProtect) {
    log("handleClick ignored: wake protection");
    return;
  }
  resetIdleTimer();

  // 大笑任何情况都不响应点击
  if (petState === "laugh" || laughChain > 0) return;

  // 对话框优先：点击只淡出，不计数
  if (dialogActive) {
    if (dialogKind === "special") {
      fadeDialog();
      if (isQuietActive()) {
        log("special line clicked in quiet mode -> no laugh");
        return;
      }
      log("special line clicked -> laugh chain");
      startLaughChain("special-line");
      return;
    }
    // S5.9：第 7 条（"你知道莫躁吗…"）点击改为打开抖音主页，不计奶德、不累计连击
    // S5.16：文本可被用户修改，按站立池索引识别，不能再用文本内容比较
    if (
      dialogKind === "standing" &&
      dialogStandingIndex === lockedStandingDisplayIndex(dialogTexts.standing)
    ) {
      log("douyin line clicked -> open external url");
      fadeDialog();
      clickCount = 0;
      comboDeadline = 0;
      void openDouyin();
      return;
    }
    log(`dialog click -> fade only (${dialogKind})`);
    fadeDialog();
    return;
  }

  if (petState === "sleep" || petState === "wake-pause" || petState === "drag") return;

  if (petState === "disappointed") {
    log("disappointed interrupted by click");
    enter("idle", "disappointed-click");
    player.play("click");
    onIdleClick();
    return;
  }

  if (petState === "idle") {
    player.play("click");
    onIdleClick();
  }
}

function onIdleClick(): void {
  const now = Date.now();
  clickCount += 1;
  statClick += 1;
  comboDeadline = now + COMBO_WINDOW_MS;
  spawnDeFloat(clickCount);
  spawnComboFireworks(clickCount);
  bobComboBubble();
  syncComboText();
  const inCalm = calmUntil > now;
  log(`idle click ${clickCount}/${laughThreshold}${inCalm ? " (calm)" : ""}`);
  if (inCalm) return;
  if (!isQuietActive() && settingsRef.laughOnClick && clickCount >= laughThreshold) {
    comboDeadline = 0;
    void requestNormalLaugh("click-threshold");
  }
}

async function beginDrag(): Promise<void> {
  if (gameActive || gameStarting) {
    log("drag ignored: game active");
    return;
  }
  if (petState === "grab-punish" || petState === "punish-text" || petState === "grab-idle" || petState === "grab-idle-text") {
    log(`drag ignored in ${petState}`);
    return;
  }
  // S5.12：自我介绍期间拖拽是唯一逃生通道，且视为已看完（不重播）
  if (introActive) {
    log("drag exits intro -> mark completed");
    finishIntro("drag");
  }
  // S5.10：拖拽是唤醒保护期内的唯一逃生通道——立即终止保护期流程
  if (wakeProtect) endWakeProtect("drag-escape");
  // 拖拽优先于对话框
  if (dialogActive) {
    log("drag interrupts dialog");
    clearDialog();
  }
  enter("drag", "drag-start");
  try {
    await appWindow.startDragging();
  } catch (err) {
    console.error("[S5.8] 拖拽失败", err);
  } finally {
    if (petState === "drag") enter("idle", "drag-end");
  }
}

// ---------------- 奶德+N 浮字 ----------------
function spawnDeFloat(n: number): void {
  if (!deLayer) return;
  const winW = window.innerWidth;
  const winH = window.innerHeight;
  const fontSize = Math.max(9, DE_WINDOW_RATIO * winW * settingsRef.deScale);

  const node = document.createElement("span");
  node.className = "de-float";
  node.textContent = `奶德+${n}`;
  node.style.fontSize = `${fontSize.toFixed(1)}px`;

  const textLen = `奶德+${n}`.length;
  const estWidth = fontSize * (textLen - String(n).length + String(n).length * 0.6);
  const anchorX = (deHead.x / frameSide) * winW;
  const anchorY = (deHead.y / frameSide) * winH;

  let left = anchorX + fontSize * 0.2 + (Math.random() - 0.5) * fontSize * 0.45;
  if (left + estWidth > winW - 3) {
    left = Math.max(3, Math.min(anchorX + fontSize * 0.2, winW - 3 - estWidth));
  }
  if (left < 3) left = 3;
  // 字号缩小后，"头部中心上方 0.9 倍字号"会落进额头，改成 2.6 倍确保浮在头顶之上
  let top = anchorY - fontSize * 2.6 + (Math.random() - 0.5) * fontSize * 0.3;
  if (top < 3) top = 3;

  node.style.left = `${left.toFixed(1)}px`;
  node.style.top = `${top.toFixed(1)}px`;

  deLayer.appendChild(node);
  node.addEventListener("animationend", () => node.remove(), { once: true });
  window.setTimeout(() => node.remove(), 1800);
}

// ---------------- S5.19：连击文本（独立覆盖层，不吞点击） ----------------
function comboTextEligible(): boolean {
  return (
    petState === "idle" &&
    clickCount >= COMBO_TEXT_MIN &&
    comboDeadline > Date.now()
  );
}

function comboBubble(): HTMLDivElement | null {
  if (!comboLayer) return null;
  if (comboBubbleEl && comboBubbleEl.isConnected) return comboBubbleEl;
  const node = document.createElement("div");
  node.className = "combo-bubble";
  node.setAttribute("role", "status");
  node.setAttribute("aria-live", "polite");
  comboLayer.appendChild(node);
  comboBubbleEl = node;
  return node;
}

function hideComboBubble(): void {
  if (!comboBubbleEl) return;
  comboBubbleEl.classList.remove("on", "bob");
  comboBubbleEl.textContent = "";
}

function bobComboBubble(): void {
  if (!comboBubbleEl || !comboBubbleEl.classList.contains("on")) return;
  comboBubbleEl.classList.remove("bob");
  // 强制重排，让连续点击也能重新触发同一条颠簸动画。
  void comboBubbleEl.offsetWidth;
  comboBubbleEl.classList.add("bob");
}

function releaseComboDialog(): void {
  if (!multiSchedulerActive || !comboDialogHeld) return;
  comboDialogHeld = false;
  void invoke("multi_dialog_release", { petId: WINDOW_LABEL }).catch(() => {});
}

function stopComboText(reason: string, releaseSlot = true): void {
  const wasActive = Boolean(comboTextTimer || comboTextHideTimer || comboTextDeadline || comboTextVisible);
  comboTextSeq += 1;
  window.clearTimeout(comboTextTimer);
  window.clearTimeout(comboTextHideTimer);
  comboTextTimer = 0;
  comboTextHideTimer = 0;
  comboTextDeadline = 0;
  comboTextVisible = false;
  hideComboBubble();
  if (releaseSlot) {
    releaseComboDialog();
  } else {
    // 槽位已被流程对话接管：只清本地持有标记，绝不能释放别人的槽位。
    comboDialogHeld = false;
  }
  if (wasActive) log(`combo text stopped (${reason})`);
}

function scheduleNextComboText(): void {
  window.clearTimeout(comboTextTimer);
  comboTextTimer = 0;
  comboTextDeadline = 0;
  if (!comboTextEligible()) return;
  const wait = randomInt(COMBO_TEXT_INTERVAL_MIN_MS, COMBO_TEXT_INTERVAL_MAX_MS);
  comboTextDeadline = Date.now() + wait;
  comboTextTimer = window.setTimeout(() => {
    comboTextTimer = 0;
    comboTextDeadline = 0;
    void showNextComboText();
  }, wait) as unknown as number;
}

async function showNextComboText(): Promise<void> {
  if (!comboTextEligible()) {
    stopComboText("out-of-range");
    return;
  }
  if (dialogActive) {
    // 流程内对话有自己的状态机；连击文本不抢占、不阻塞，等下一轮。
    scheduleNextComboText();
    return;
  }
  const seq = ++comboTextSeq;
  if (multiSchedulerActive) {
    const granted = await claimMultiDialog("random").catch(() => false);
    if (!granted) {
      log("combo text skipped: dialog slots full");
      scheduleNextComboText();
      return;
    }
    comboDialogHeld = true;
    if (seq !== comboTextSeq || !comboTextEligible()) {
      releaseComboDialog();
      return;
    }
  }

  const text = pickFromPool("combo");
  const bubble = comboBubble();
  if (!bubble) {
    releaseComboDialog();
    return;
  }
  bubble.textContent = text;
  bubble.classList.add("on");
  comboTextVisible = true;
  log(`combo text shown: ${text} (${clickCount})`);
  comboTextHideTimer = window.setTimeout(() => {
    comboTextHideTimer = 0;
    comboTextVisible = false;
    hideComboBubble();
    releaseComboDialog();
    scheduleNextComboText();
  }, COMBO_TEXT_DURATION_MS) as unknown as number;
}

function syncComboText(): void {
  if (!comboTextEligible()) {
    if (comboTextTimer || comboTextHideTimer || comboTextDeadline || comboTextVisible || comboDialogHeld) {
      stopComboText("combo-interrupted");
    }
    return;
  }
  if (!comboTextTimer && !comboTextDeadline && !comboTextVisible) {
    scheduleNextComboText();
  }
}

// ---------------- S5.19：连击烟花（轻量 DOM 粒子，无第三方库） ----------------
function spawnComboFireworks(count: number): void {
  if (!fxLayer) return;
  const phase = count % 100;
  if (phase === 0) {
    // 100/200/...：3 个，依次错开 0.15–0.25s，不叠在同一瞬间。
    let delay = 0;
    for (let index = 0; index < 3; index += 1) {
      if (index > 0) {
        delay += randomInt(COMBO_FIREWORK_STAGGER_MIN_MS, COMBO_FIREWORK_STAGGER_MAX_MS);
      }
      if (delay === 0) spawnFireworkBurst();
      else window.setTimeout(spawnFireworkBurst, delay);
    }
    return;
  }
  if (phase === 50) {
    // 50/150/...：1 个；和 %100==0 互斥，100 不会再补 1 个。
    spawnFireworkBurst();
  }
}

function spawnFireworkBurst(): void {
  if (!fxLayer) return;
  const winW = window.innerWidth;
  const winH = window.innerHeight;
  if (winW <= 0 || winH <= 0) return;
  const anchorX = Math.max(12, Math.min(winW - 12, (deHead.x / frameSide) * winW));
  const anchorY = Math.max(12, Math.min(winH - 12, (deHead.y / frameSide) * winH - winH * 0.22));
  const unit = Math.max(0.75, Math.min(1.6, settingsRef.scale / 120));

  for (let index = 0; index < COMBO_FIREWORK_PARTICLES; index += 1) {
    const particle = document.createElement("span");
    particle.className = "firework-particle";
    const angle = -Math.PI / 2 + (Math.random() - 0.5) * 1.8;
    const distance = (winW * (0.08 + Math.random() * 0.07)) * unit;
    const size = 3.2 + Math.random() * 2.2;
    particle.style.left = `${anchorX.toFixed(1)}px`;
    particle.style.top = `${anchorY.toFixed(1)}px`;
    particle.style.marginLeft = `${(-size / 2).toFixed(2)}px`;
    particle.style.marginTop = `${(-size / 2).toFixed(2)}px`;
    particle.style.setProperty("--fx", `${(Math.cos(angle) * distance).toFixed(1)}px`);
    particle.style.setProperty("--fy", `${(Math.sin(angle) * distance).toFixed(1)}px`);
    particle.style.setProperty("--fw-size", `${size.toFixed(1)}px`);
    particle.style.setProperty("--fw-delay", `${Math.round(Math.random() * 40)}ms`);
    fxLayer.appendChild(particle);
    particle.addEventListener("animationend", () => particle.remove(), { once: true });
    window.setTimeout(() => particle.remove(), 900);
  }
}

// ---------------- 靠近唤醒（先离开再武装） ----------------
function startProximityWatch(): void {
  stopProximityWatch();
  sleepArmed = false;
  if (settingsRef.wakeMode === "click") {
    log("proximity watch skipped: wakeMode=click");
    return;
  }
  proximityTimer = window.setInterval(() => {
    void checkProximity();
  }, PROXIMITY_POLL_MS) as unknown as number;
  log("proximity watch started (disarmed)");
}

function stopProximityWatch(): void {
  if (proximityTimer) {
    window.clearInterval(proximityTimer);
    proximityTimer = 0;
  }
  sleepArmed = false;
  proximityClaimPending = false;
}

async function checkProximity(): Promise<void> {
  if (petState !== "sleep") return;
  try {
    const [cursor, pos, size, scale] = await Promise.all([
      cursorPosition(),
      appWindow.outerPosition(),
      appWindow.outerSize(),
      appWindow.scaleFactor(),
    ]);
    const margin = settingsRef.wakeDistance * scale;
    const inside =
      cursor.x >= pos.x - margin &&
      cursor.x <= pos.x + size.width + margin &&
      cursor.y >= pos.y - margin &&
      cursor.y <= pos.y + size.height + margin;

    if (!inside) {
      if (!sleepArmed) {
        sleepArmed = true;
        log("proximity armed (cursor left the zone)");
      }
      return;
    }
    if (sleepArmed) {
      if (!multiSchedulerActive) {
        log(`proximity wake (cursor inside ${settingsRef.wakeDistance}px ring)`);
        enter("wake-pause", "wake-proximity");
        return;
      }
      if (proximityClaimPending) return;
      proximityClaimPending = true;
      const seq = ++proximityClaimSeq;
      const centerX = pos.x + size.width / 2;
      const centerY = pos.y + size.height / 2;
      const distance = Math.hypot(cursor.x - centerX, cursor.y - centerY);
      void invoke("multi_proximity_claim", {
        petId: WINDOW_LABEL,
        distance,
      }).catch(() => {
        if (seq === proximityClaimSeq) proximityClaimPending = false;
      });
      window.setTimeout(() => {
        if (seq === proximityClaimSeq) proximityClaimPending = false;
      }, 1500);
    }
  } catch (err) {
    console.warn("[S5.8] 靠近检测失败", err);
  }
}

function handleProximityWinner(): void {
  proximityClaimPending = false;
  if (!multiSchedulerActive || petState !== "sleep") return;
  log("multi proximity winner -> wake this pet");
  enter("wake-pause", "wake-proximity");
}

function handleProximityDenied(): void {
  proximityClaimPending = false;
  // 让出后必须先把鼠标移出唤醒区域，再重新武装，避免同一次靠近连续抢唤醒。
  sleepArmed = false;
  log("multi proximity denied: another pet is closer; re-arm after cursor leaves");
}

// ---------------- chase：走路姿态追鼠标 ----------------
function startChase(source: ChaseSource): void {
  stopChase();
  chaseSource = source;
  chaseLimitSec = source === "menu" ? MANUAL_CHASE_LIMIT_SEC : settingsRef.followSeconds;
  chaseStartAt = Date.now();
  chaseSnap = false;
  chaseStillSince = 0;
  chaseLastCx = -99999;
  chaseLastCy = -99999;
  chasePhase = Math.random() * Math.PI * 2;
  chaseReady = false;
  if (source === "wake") clearChaseOrigin();

  void (async () => {
    try {
      const [pos, size, scale, monitor] = await Promise.all([
        appWindow.outerPosition(),
        appWindow.outerSize(),
        appWindow.scaleFactor(),
        currentMonitor(),
      ]);
      chasePosX = pos.x;
      chasePosY = pos.y;
      chaseWinW = size.width;
      chaseWinH = size.height;
      chaseScale = scale;
      if (source === "menu" && !chaseOriginReady) {
        // 预记录失败时用 startChase 首次读到的位置兜底；仍只写“追逐原点”。
        chaseOriginX = pos.x;
        chaseOriginY = pos.y;
        chaseOriginReady = true;
        log(`右键追逐原点兜底记录 (${chaseOriginX},${chaseOriginY})`);
      }
      // S5.9：显示器范围在追击期间不会变，缓存下来，省掉每帧一次 IPC
      if (monitor) {
        chaseMonMinX = monitor.position.x;
        chaseMonMinY = monitor.position.y;
        chaseMonMaxX = monitor.position.x + monitor.size.width - size.width;
        chaseMonMaxY = Math.max(
          monitor.position.y,
          monitor.position.y + monitor.size.height - size.height - Math.round(TASKBAR_LOGICAL * scale)
        );
        chaseMonReady = true;
      }
      chaseReady = true;
      if (source === "menu") {
        log(
          `右键追逐开始 origin=(${chaseOriginX},${chaseOriginY}) limit=${chaseLimitSec}s`
        );
      } else {
        log(`chase origin (${chasePosX},${chasePosY}) limit=${chaseLimitSec}s`);
      }
    } catch (err) {
      console.error("[S5.8] 追击初始化失败", err);
      if (petState === "chase") {
        log("右键追逐初始化失败 -> idle，避免卡在 chase");
        enter("idle", "chase-init-failed");
      }
    }
    if (petState === "chase") chaseRaf = requestAnimationFrame(chaseFrame);
  })();
}

function stopChase(): void {
  chaseGen += 1;
  if (chaseRaf) cancelAnimationFrame(chaseRaf);
  chaseRaf = 0;
  chaseReady = false;
  chaseSnap = false;
}

async function chaseFrame(): Promise<void> {
  if (petState !== "chase" || !chaseReady) return;
  chaseRaf = 0;
  const gen = chaseGen;
  try {
    const cursor = await cursorPosition();

    // 鼠标静止检测 → 吸附
    const movedNow = Math.hypot(cursor.x - chaseLastCx, cursor.y - chaseLastCy) > CHASE_CURSOR_EPS;
    if (movedNow) {
      chaseLastCx = cursor.x;
      chaseLastCy = cursor.y;
      chaseStillSince = Date.now();
    } else if (chaseStillSince === 0) {
      chaseStillSince = Date.now();
    }
    const stillMs = Date.now() - chaseStillSince;
    if (!chaseSnap && stillMs >= CHASE_STILL_MS) {
      chaseSnap = true;
      log(`chase snap engaged (cursor still ${stillMs}ms)`);
    }

    // 目标：身体中心略向下贴鼠标
    const targetX = cursor.x - chaseWinW * 0.5;
    const targetY = cursor.y - chaseWinH * 0.62;

    // S5.9：跟随速度只作用在普通插值上，吸附段仍用固定快速度，保证最后一段贴合
    const lerp = chaseSnap
      ? CHASE_SNAP_LERP
      : Math.min(0.9, CHASE_LERP * settingsRef.followSpeed);
    let nx = chasePosX + (targetX - chasePosX) * lerp;
    let ny = chasePosY + (targetY - chasePosY) * lerp;

    // 轻微周期摆动：像在"追"，吸附时减弱
    chasePhase += 0.35;
    const wob = chaseSnap ? 0.55 : 1;
    nx += Math.sin(chasePhase) * 3.2 * chaseScale * wob;
    ny += Math.sin(chasePhase * 0.63 + 1.1) * 1.6 * chaseScale * wob;

    if (chaseMonReady) {
      nx = Math.min(chaseMonMaxX, Math.max(chaseMonMinX, nx));
      ny = Math.min(chaseMonMaxY, Math.max(chaseMonMinY, ny));
    }

    chasePosX = nx;
    chasePosY = ny;
    await appWindow.setPosition(new PhysicalPosition(Math.round(nx), Math.round(ny)));
    // S5.9：setPosition 是异步落地，回来时状态可能已经变了，此帧作废
    if (gen !== chaseGen || petState !== "chase") return;

    // 朝向：鼠标在右就镜像
    setFaceRight(cursor.x > nx + chaseWinW * 0.5);

    // 追上判定：必须用「钳制后的可达目标」算距离，
    // 否则鼠标贴屏幕边缘时目标点在工作区外，距离永远大于阈值，奶龙会一直追不上。
    const reachX = chaseMonReady ? Math.min(chaseMonMaxX, Math.max(chaseMonMinX, targetX)) : targetX;
    const reachY = chaseMonReady ? Math.min(chaseMonMaxY, Math.max(chaseMonMinY, targetY)) : targetY;
    const dist = Math.hypot(nx - reachX, ny - reachY);
    // S5.10：贴合阈值随桌宠大小等比缩放，200% 时不会因为窗口大而更难判定追上
    const catchPx = CHASE_CATCH_PX * (sizePct / 100);
    if (chaseSnap && dist <= catchPx) {
      log(`chase caught (dist=${dist.toFixed(0)}px, ${Date.now() - chaseStartAt}ms)`);
      const manualChase = chaseSource === "menu";
      if (manualChase) {
        log(`右键追逐追上 (dist=${dist.toFixed(0)}px, ${Date.now() - chaseStartAt}ms)`);
        catchDialogHold = true;
      }
      // 保护期要延长到追上对话满 3 秒结束（对话在 enter 之后才显示，故用标记延迟结束）
      if (wakeProtect) {
        wakeProtectEndAfterDialog = true;
        // S5.12R：惩罚只在这里挂号——追上成功且放完追上对话后才进入；
        // 开启惩罚时强制返程，忽略“追上后走回睡觉处”的开关值。
        catchThenPunish = settingsRef.punishGrab;
        catchThenReturn =
          !settingsRef.punishGrab && settingsRef.returnAfterCatch && wakeReturnTargetReady();
      } else {
        catchThenPunish = false;
        catchThenReturn = false;
      }
      enter("idle", "chase-caught");
      showDialog("catch", pickFromPool("catch"), DIALOG_MS);
      if (wakeProtect && wakeProtectEndAfterDialog && !dialogActive) {
        afterCatchDialog();
      }
      return;
    }

    // 没追上判定
    if (Date.now() - chaseStartAt >= chaseLimitSec * 1000) {
      log(`chase failed (limit=${chaseLimitSec}s)`);
      if (chaseSource === "menu" && chaseOriginReady) {
        // 右键手动追逐：独立失败分支，返程回“追逐原点”，不读取睡眠返程池。
        disappointedThenReturn = true;
        disappointedReturnKind = "chase-home";
        log(`右键追逐未追上 (limit=${chaseLimitSec}s)`);
      } else {
        // 只有从 sleep 唤醒的保护期才有睡眠返程目标；右键手动追逐绝不
        // 拿上一次 sleep 的旧位置返程，更不会跑回屏幕中心。
        disappointedThenReturn = wakeProtect && wakeReturnTargetReady();
        disappointedReturnKind = disappointedThenReturn ? "sleep-home" : null;
      }
      enter("disappointed", "chase-timeout");
      return;
    }
  } catch (err) {
    console.warn("[S5.8] 追击帧失败", err);
  } finally {
    if (petState === "chase") chaseRaf = requestAnimationFrame(chaseFrame);
  }
}

// ---------------- return-walk：走回入睡位置 ----------------
function startReturnWalk(): void {
  stopReturnWalk();
  returnStartAt = Date.now();
  returnReady = false;
  if (returnTargetKind === "idle-grab-home") {
    returnTargetReady = idleGrabHomeReady;
    returnTargetX = idleGrabHomeX;
    returnTargetY = idleGrabHomeY;
  } else if (returnTargetKind === "manual-grab-home") {
    returnTargetReady = manualGrabHomeReady;
    returnTargetX = manualGrabHomeX;
    returnTargetY = manualGrabHomeY;
  } else if (returnTargetKind === "chase-home") {
    returnTargetReady = chaseOriginReady;
    returnTargetX = chaseOriginX;
    returnTargetY = chaseOriginY;
  } else if (returnTargetKind === "sleep-home") {
    // S5.12R：只使用唤醒时固定的 sleep 位置快照；chase / punish / walk / drag
    // 都不能把目标改成当前位置或屏幕中心。
    const target = wakeReturnTarget();
    returnTargetReady = wakeReturnTargetReady();
    returnTargetX = target.x;
    returnTargetY = target.y;
  } else {
    returnTargetReady = false;
    returnTargetX = 0;
    returnTargetY = 0;
  }
  if (!returnTargetReady) returnFailDialogPending = false;
  if (returnTargetKind === "chase-home") {
    log(`右键追逐返程开始 target=(${returnTargetX},${returnTargetY})`);
  } else if (returnTargetKind === "manual-grab-home") {
    log(`右键偷鼠标返程开始 target=(${returnTargetX},${returnTargetY})`);
  }

  void (async () => {
    try {
      // S5.9：起点优先取「真实当前位置」。outerPosition() 在刚 setPosition 之后会短暂返回 (0,0)，
      // 只有真的读到 (0,0) 时才回落到 chase 缓存；否则用户手动拖过窗口后，
      // chase 缓存还是旧位置，返程会从错误起点起步（表现为瞬移）。
      const pos = await appWindow.outerPosition();
      if (pos.x === 0 && pos.y === 0 && (chasePosX !== 0 || chasePosY !== 0)) {
        returnPosX = chasePosX;
        returnPosY = chasePosY;
        log(`return-walk origin from chase cache (${returnPosX},${returnPosY})`);
      } else {
        returnPosX = pos.x;
        returnPosY = pos.y;
        log(`return-walk origin from outerPosition (${returnPosX},${returnPosY})`);
      }
      const [size, sf] = await Promise.all([appWindow.outerSize(), appWindow.scaleFactor()]);
      returnScale = sf;
      if (returnTargetReady) {
        // S5.15：返程目标必须完整落在工作区内；按目标中心找所属显示器，
        // 负坐标副屏也按该显示器的物理边界处理。目标被钳制到边界仍视为到达。
        let monitor = await monitorFromPoint(
          returnTargetX + size.width / 2,
          returnTargetY + size.height / 2
        ).catch(() => null);
        if (!monitor) monitor = await currentMonitor();
        if (monitor) {
          const monL = monitor.position.x;
          const monT = monitor.position.y;
          const monR = monL + monitor.size.width;
          const monB = monT + monitor.size.height - Math.round(TASKBAR_LOGICAL * sf);
          const maxX = Math.max(monL, monR - size.width);
          const maxY = Math.max(monT, monB - size.height);
          const tx = Math.min(maxX, Math.max(monL, returnTargetX));
          const ty = Math.min(maxY, Math.max(monT, returnTargetY));
          if (tx !== returnTargetX || ty !== returnTargetY) {
            log(
              `返程目标钳制到工作区: (${returnTargetX},${returnTargetY}) -> (${Math.round(tx)},${Math.round(ty)})`
            );
            returnTargetX = tx;
            returnTargetY = ty;
          }
        }
      }
      returnReady = true;
      log(`return-walk start -> target (${returnTargetX},${returnTargetY})`);
    } catch (err) {
      console.error("[S5.8] 返程初始化失败", err);
      if (petState === "return-walk") {
        returnFailDialogPending = false;
        enter("idle", "return-init-failed");
      }
    }
    if (petState === "return-walk") returnRaf = requestAnimationFrame(returnFrame);
  })();
}

function stopReturnWalk(): void {
  if (returnRaf) cancelAnimationFrame(returnRaf);
  returnRaf = 0;
  returnReady = false;
}

async function returnFrame(): Promise<void> {
  if (petState !== "return-walk" || !returnReady) return;
  returnRaf = 0;
  try {
    // 起点无效（读到了 0,0）时直接放弃，避免「瞬间到达」
    if (returnPosX === 0 && returnPosY === 0 && (returnTargetX !== 0 || returnTargetY !== 0)) {
      log("return-walk aborted: invalid origin (0,0)");
      returnFailDialogPending = false;
      enter("idle", "return-invalid");
      return;
    }

    const dx = returnTargetX - returnPosX;
    const dy = returnTargetY - returnPosY;
    const dist = Math.hypot(dx, dy);

    // S5.10：到达阈值也随大小缩放（物理像素 = 逻辑阈值 × 缩放 × DPI）
    const arrivePx = RETURN_ARRIVE_PX * returnScale * (sizePct / 100);
    if (!returnTargetReady || dist <= arrivePx) {
      const arrived = returnTargetReady && dist <= arrivePx;
      const showReturnFail = arrived && returnFailDialogPending;
      if (!arrived) returnFailDialogPending = false;
      log(`return-walk arrived (dist=${dist.toFixed(0)}, ready=${returnTargetReady})`);
      enter("idle", "return-arrived");
      if (showReturnFail) {
        // S5.15：仅睡眠链路失败返程，到达睡眠原位之后才弹出，3 秒淡出。
        returnFailDialogPending = false;
        showDialog("return-fail", pickFromPool("returnFail"), RETURN_FAIL_DIALOG_MS);
      }
      return;
    }

    const step = Math.min(dist, RETURN_STEP_PX * returnScale);
    const nx = returnPosX + (dx / dist) * step;
    const ny = returnPosY + (dy / dist) * step;
    returnPosX = nx;
    returnPosY = ny;
    await appWindow.setPosition(new PhysicalPosition(Math.round(nx), Math.round(ny)));
    setFaceRight(dx > 0);

    if (Date.now() - returnStartAt >= RETURN_MAX_MS) {
      log("return-walk timeout");
      returnFailDialogPending = false;
      enter("idle", "return-timeout");
      return;
    }
  } catch (err) {
    console.warn("[S5.8] 返程帧失败", err);
  } finally {
    if (petState === "return-walk") returnRaf = requestAnimationFrame(returnFrame);
  }
}

// ---------------- 轮询：空闲切换 / 对话 / 连击 / 冷静期 ----------------
resetIdleTimer();
resetIdleDialogTimer();

window.setInterval(() => {
  const now = Date.now();

  // S5.20：真假奶龙期间所有空闲行为、对话、连击、冷静期调度全部暂停。
  if (gameActive) {
    idleDeadline = Number.MAX_SAFE_INTEGER;
    idleDialogDeadline = Number.MAX_SAFE_INTEGER;
    idleActionRemainingMs = -1;
    return;
  }

  // S5.10：唤醒保护期内空闲计时与对话调度全部暂停（追上对话属于流程本身，不在此列）
  if (wakeProtect) {
    idleDeadline = now + 1000;
    idleDialogDeadline = Math.max(idleDialogDeadline, now + 1000);
    return;
  }

  // 冷静期结束
  if (calmUntil > 0 && now >= calmUntil) {
    calmUntil = 0;
    clickCount = 0;
    comboDeadline = 0;
    laughThreshold = randomInt(LAUGH_MIN_CLICKS, LAUGH_MAX_CLICKS);
    log(`calm period ended, streak reset (threshold=${laughThreshold})`);
  }

  // 连击超时 → 失望（冷静期清零后不应再触发）
  if (petState === "idle") syncComboText();
  if (
    petState === "idle" &&
    !dialogActive &&
    comboDeadline > 0 &&
    clickCount > 0 &&
    now > comboDeadline
  ) {
    comboDeadline = 0;
    clickCount = 0;
    stopComboText("combo-timeout");
    log("combo timeout -> disappointed");
    disappointedThenReturn = false;
    disappointedReturnKind = null;
    enter("disappointed", "combo-timeout");
    return;
  }

  if (petState !== "idle") return;

  // S5.9：连击周期内不触发任何对话（不累计、不补偿），并把下次到点时间顺延
  if (clickCount > 0 && comboDeadline > 0) {
    idleDialogDeadline = Math.max(idleDialogDeadline, now + 1000);
    return;
  }

  // 站立对话（对话框显示期间不计时）
  if (!dialogActive && now >= idleDialogDeadline) {
    fireStandingDialog();
    return;
  }

  // 空闲切换（对话显示期间禁止）
  if (dialogActive) return;
  if (now < idleDeadline) return;
  // S5.9：压测用开关——固定站立状态下点 50 次，避免测试期间自己走开
  if (autoIdleOff) {
    idleDeadline = now + 1000;
    return;
  }
  // S5.12R：安静模式只保留站立对话；空闲动作不触发，计时器原地等待。
  if (isQuietActive()) {
    idleDeadline = now + 1000;
    return;
  }

  const action = settingsRef.idleAction;
  const next = pickIdleAction();
  if (next === null) {
    // S5.19：极端配置（例如走路/睡觉 0%，偷鼠标又被禁用）不做动作，也不崩溃。
    log("idle skipped: no enabled idle probability > 0");
    idleDeadline = now + 1000;
    return;
  }
  const weights = idleProbabilityWeights();
  if (next === "grab") {
    log(
      `idle timeout after ${settingsRef.idleTimeoutSec}s -> idle-grab (${
        action === "drag"
          ? "only-drag 100%"
          : `weight ${weights.grab} of ${weights.walk + weights.sleep + weights.grab}`
      })`
    );
    if (!multiSchedulerActive) {
      grabSource = "idle";
      enter("grab-idle-approach", "idle-grab");
      return;
    }
    if (idleActionPending) return;
    idleActionPending = true;
    grabSource = "idle";
    idleDeadline = now + 1000;
    void (async () => {
      const granted = await claimMultiMouse(1);
      idleActionPending = false;
      if (!granted) {
        if (action === "drag") {
          log("idle-grab skipped: mouse lock busy (only-drag mode)");
          resetIdleTimer();
          return;
        }
        const fallback = pickWalkSleepFallback();
        log(`idle-grab lock busy -> fallback ${fallback} (configured walk/sleep ratio)`);
        if (petState === "idle" && !isQuietActive()) enter(fallback, "idle-grab-lock-busy");
        return;
      }
      if (petState !== "idle" || isQuietActive()) {
        releaseMultiMouse("idle-lock-abort");
        return;
      }
      grabSource = "idle";
      enter("grab-idle-approach", "idle-grab");
    })();
    return;
  }
  log(`idle timeout after ${settingsRef.idleTimeoutSec}s -> ${next} (${action}, weight)`);
  enter(next, "idle-timeout");
}, 1000);

// ---------------- 散步：逐帧平滑插值（S5.12） ----------------
async function prepareWalkBox(): Promise<void> {
  walkBoxReady = false;
  walkRangeMode = settingsRef.walkRangeMode;
  try {
    const [monitor, pos, size, scale] = await Promise.all([
      currentMonitor(),
      appWindow.outerPosition(),
      appWindow.outerSize(),
      appWindow.scaleFactor(),
    ]);
    if (!monitor) return;

    const monL = monitor.position.x;
    const monT = monitor.position.y;
    const monR = monL + monitor.size.width;
    const monB = monT + monitor.size.height - Math.round(TASKBAR_LOGICAL * scale);
    const workH = Math.max(1, monB - monT);

    walkScale = scale;

    if (walkRangeMode === "full") {
      // 全屏档：整个工作区都是目标点范围，仍完整扣掉任务栏
      walkBoxL = monL;
      walkBoxT = monT;
      walkBoxR = monR - size.width;
      walkBoxB = monB - size.height;
    } else {
      const span = walkRangeMode === "third" ? 1 / 3 : 1 / 2;
      const halfW = (monitor.size.width * span) / 2;
      const halfH = (workH * span) / 2;
      walkBoxL = Math.max(monL, pos.x - halfW);
      walkBoxT = Math.max(monT, pos.y - halfH);
      walkBoxR = Math.min(monR - size.width, pos.x + halfW);
      walkBoxB = Math.min(monB - size.height, pos.y + halfH);
    }
    walkBoxR = Math.max(walkBoxL, walkBoxR);
    walkBoxB = Math.max(walkBoxT, walkBoxB);
    walkBoxReady = true;
    log(
      `walk box ${walkRangeMode} => ${Math.round(walkBoxL)},${Math.round(walkBoxT)} - ${Math.round(walkBoxR)},${Math.round(walkBoxB)}`
    );
  } catch (err) {
    console.warn("[S5.12] 散步范围准备失败", err);
  }
}

function chooseWalkTarget(initial = false): void {
  if (!walkBoxReady) return;
  const cx = initial ? walkBoxL + Math.random() * (walkBoxR - walkBoxL) : walkPosX;
  const cy = initial ? walkBoxT + Math.random() * (walkBoxB - walkBoxT) : walkPosY;
  const maxDist = Math.min(
    WALK_TARGET_MAX_LOGICAL * walkScale,
    Math.max(100, Math.hypot(walkBoxR - walkBoxL, walkBoxB - walkBoxT) * 0.55)
  );
  for (let i = 0; i < 12; i += 1) {
    let tx = walkBoxL + Math.random() * (walkBoxR - walkBoxL);
    let ty = walkBoxT + Math.random() * (walkBoxB - walkBoxT);
    // 多数目标点沿着当前朝向选，避免刚起步就瞬间折返
    if (!initial && Math.random() < WALK_KEEP_DIR) {
      if (walkDirX > 0) tx = cx + Math.random() * Math.max(0, walkBoxR - cx);
      else tx = cx - Math.random() * Math.max(0, cx - walkBoxL);
    }
    if (walkDirY !== 0 && !initial && Math.random() < WALK_KEEP_DIR) {
      ty = walkDirY > 0 ? cy + Math.random() * Math.max(0, walkBoxB - cy) : cy - Math.random() * Math.max(0, cy - walkBoxT);
    }
    const d = Math.hypot(tx - cx, ty - cy);
    // S5.12：不要选中正后方的点，避免逐帧插值时出现“瞬间折返”；边界反弹时会先改 walkDir
    if (!initial && walkDirX * (tx - cx) + walkDirY * (ty - cy) < -0.15 * d) continue;
    if (d >= 50 * walkScale && d <= maxDist) {
      walkTargetX = tx;
      walkTargetY = ty;
      walkTargetReady = true;
      if (!initial && Math.abs(tx - cx) > 8) walkDirX = tx > cx ? 1 : -1;
      if (!initial && Math.abs(ty - cy) > 8) walkDirY = ty > cy ? 1 : -1;
      return;
    }
  }
  // 兜底也限制在单段最大距离内，避免全屏档一次抽出过远目标导致“缓慢拉长”
  const angle = Math.random() * Math.PI * 2;
  const fallbackDist = Math.min(maxDist, Math.max(80 * walkScale, maxDist * 0.7));
  walkTargetX = Math.max(walkBoxL, Math.min(walkBoxR, cx + Math.cos(angle) * fallbackDist));
  walkTargetY = Math.max(walkBoxT, Math.min(walkBoxB, cy + Math.sin(angle) * fallbackDist));
  walkTargetReady = true;
}

function startWalkMove(): void {
  stopWalkMove();
  walkDeadline = Date.now() + WALK_DURATION_MS;
  walkLastTs = 0;
  void (async () => {
    await prepareWalkBox();
    if (petState !== "walk") return;
    try {
      const pos = await appWindow.outerPosition();
      walkPosX = pos.x;
      walkPosY = pos.y;
    } catch {
      walkPosX = walkBoxL;
      walkPosY = walkBoxT;
    }
    chooseWalkTarget(true);
    walkRaf = requestAnimationFrame(walkFrame);
    log(`walk smooth start: mode=${walkRangeMode}, origin=${Math.round(walkPosX)},${Math.round(walkPosY)}`);
  })();
}

function stopWalkMove(): void {
  walkGen += 1;
  if (walkRaf) cancelAnimationFrame(walkRaf);
  walkRaf = 0;
  walkTargetReady = false;
  walkLastTs = 0;
}

async function walkFrame(ts: number): Promise<void> {
  if (petState !== "walk" || !walkBoxReady) return;
  const gen = walkGen;
  if (!walkLastTs) walkLastTs = ts;
  const dt = Math.min(50, ts - walkLastTs);
  walkLastTs = ts;

  if (Date.now() >= walkDeadline) {
    enter("idle", "walk-finished");
    return;
  }
  if (!walkTargetReady) chooseWalkTarget();

  const dx = walkTargetX - walkPosX;
  const dy = walkTargetY - walkPosY;
  const dist = Math.hypot(dx, dy);
  if (dist <= WALK_ARRIVE_PX * walkScale) {
    chooseWalkTarget();
    if (petState === "walk") walkRaf = requestAnimationFrame(walkFrame);
    return;
  }

  const step = Math.min(dist, (WALK_LOGICAL_SPEED * walkScale * dt) / 1000);
  let nx = walkPosX + (dx / dist) * step;
  let ny = walkPosY + (dy / dist) * step;
  let hitBoundary = false;
  if (nx < walkBoxL) {
    nx = walkBoxL;
    hitBoundary = true;
  } else if (nx > walkBoxR) {
    nx = walkBoxR;
    hitBoundary = true;
  }
  if (ny < walkBoxT) {
    ny = walkBoxT;
    hitBoundary = true;
  } else if (ny > walkBoxB) {
    ny = walkBoxB;
    hitBoundary = true;
  }

  walkPosX = nx;
  walkPosY = ny;
  try {
    await appWindow.setPosition(new PhysicalPosition(Math.round(nx), Math.round(ny)));
    if (gen !== walkGen || petState !== "walk") return;
    if (Math.abs(dx) > 4) setFaceRight(dx > 0);
    if (hitBoundary) {
      walkBoundaryHits += 1;
      // 先按撞到的边改朝向，再选下一个目标，避免连续撞同一边
      if (nx <= walkBoxL + 1) walkDirX = 1;
      else if (nx >= walkBoxR - 1) walkDirX = -1;
      if (ny <= walkBoxT + 1) walkDirY = 1;
      else if (ny >= walkBoxB - 1) walkDirY = -1;
      chooseWalkTarget();
    }
  } catch (err) {
    console.warn("[S5.12] 散步帧失败", err);
  } finally {
    if (gen === walkGen && petState === "walk") walkRaf = requestAnimationFrame(walkFrame);
  }
}

// ---------------- S5.10 尺寸系统（唯一入口） ----------------
// 设计约束（S5.10 第 1 条）：
// 1. 只有 computeLayout() 能算尺寸，只有 applyLayout() 能设置尺寸；
// 2. 每次都用「基准 256 × 全局百分比」绝对计算，绝不读当前窗口/元素尺寸再乘系数；
// 3. 同输入重复调用结果相同（尺寸已正确时直接跳过），不会累积；
// 4. 状态切换不调用尺寸接口；只在启动、设置变更、DPI/显示器变化、漂移自愈时重算。
type LayoutReason = "boot" | "settings" | "dpi" | "monitor" | "watchdog";

function computeLayout(): { u: number; side: number } {
  const pct = Math.min(200, Math.max(50, sizePct));
  const u = pct / 100;
  return { u, side: Math.round(BASE_SIZE * u) };
}

async function applyLayout(reason: LayoutReason, force = false): Promise<void> {
  if (layoutBusy) {
    layoutPending = reason;
    return;
  }
  layoutBusy = true;
  try {
    const { u, side } = computeLayout();
    const [size, sf] = await Promise.all([appWindow.outerSize(), appWindow.scaleFactor()]);
    const oldLogical = Math.round(size.width / sf);

    // 内容侧尺寸先落（纯值，不读旧值），再改窗口，避免布局回流
    document.documentElement.style.setProperty("--u", u.toFixed(4));
    frame.style.width = `${side}px`;
    frame.style.height = `${side}px`;
    player.setDisplaySize(side);
    requestAnimationFrame(layoutBubble);

    if (!force && oldLogical === side) {
      if (reason === "boot" || reason === "settings") {
        log(`layout ${reason}: keep ${side}px (u=${(u * 100).toFixed(0)}% dpi=${Math.round(sf * 100)}%)`);
      }
      return;
    }

    // 左上角锚点：Windows 的 SetWindowPos 默认保持左上角，setSize 不移动窗口；随后立即钳制工作区
    await appWindow.setSize(new LogicalSize(side, side));
    // 追击中改大小：刷新缓存的窗口尺寸，目标点不会偏心（不打断动作）
    if (chaseReady) {
      chaseWinW = Math.round(side * sf);
      chaseWinH = chaseWinW;
    }
    log(
      `layout ${reason}: ${oldLogical} -> ${side} logical (u=${(u * 100).toFixed(0)}% dpi=${Math.round(sf * 100)}%)`
    );
    await ensureVisible(`layout:${reason}`);
    // 尺寸变化后可能发生工作区钳制；追击/返程用缓存位置推进，必须同步一次，否则下一帧会跳回旧位置
    if (petState === "chase" || petState === "return-walk") {
      try {
        const np = await appWindow.outerPosition();
        if (petState === "chase") {
          chasePosX = np.x;
          chasePosY = np.y;
        } else {
          returnPosX = np.x;
          returnPosY = np.y;
        }
      } catch {
        /* 单次读取失败忽略 */
      }
    }
  } catch (err) {
    console.error("[S5.10] 应用尺寸失败", err);
  } finally {
    layoutBusy = false;
    if (layoutPending) {
      const pending = layoutPending;
      layoutPending = null;
      void applyLayout(pending, true);
    }
  }
}

/** S5.10：页面缩放守卫。Ctrl+滚轮 / Ctrl+± 会把整个 WebView 放大（且 WebView2 会把缩放持久化），
 * 表现就是“奶龙整体越来越大”，但窗口尺寸没变。这里一律拦掉，并在启动/重算时把 zoom 归 1。 */
async function resetPageZoom(reason: string): Promise<void> {
  try {
    await getCurrentWebview().setZoom(1);
    log(`page zoom reset to 1 (${reason})`);
  } catch (err) {
    console.warn("[S5.10] 重置页面缩放失败", err);
  }
}

window.addEventListener(
  "wheel",
  (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    log("ctrl+wheel blocked (page zoom guard)");
  },
  { passive: false }
);

window.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && ["+", "-", "=", "0"].includes(e.key)) {
    e.preventDefault();
    log(`ctrl+${e.key} blocked (page zoom guard)`);
    return;
  }
  if (e.key !== "Escape") return;
  // Esc 是抢鼠标的安全阀：驱动循环里的 Rust 命令也会全局轮询 Esc，
  // 这里覆盖窗口有焦点时的即时响应；两个入口都只会结束一次。
  if (petState === "grab-punish") {
    e.preventDefault();
    handlePunishEsc();
  } else if (petState === "grab-idle") {
    e.preventDefault();
    escapeIdleGrab("esc");
  } else if (petState === "grab-idle-approach") {
    e.preventDefault();
    cancelIdleGrabApproach("esc");
  }
});

/** S5.10：尺寸漂移看门狗。正常情况下每 2 秒读到的逻辑尺寸都应等于 computeLayout()；
 * 一旦不等（DPI 切换、系统缩放、外部 resize），记一条日志并按绝对值重算一次。
 * 这条日志就是“哪个入口在反复设置尺寸”的证据：有 drift 记录说明有外部入口在改，没有则说明尺寸稳定。 */
window.setInterval(() => {
  if (layoutBusy) return;
  void (async () => {
    try {
      const { side } = computeLayout();
      const [size, sf] = await Promise.all([appWindow.outerSize(), appWindow.scaleFactor()]);
      const logical = Math.round(size.width / sf);
      if (Math.abs(logical - side) > 1) {
        log(`size drift: actual ${logical}px != expected ${side}px (dpi=${Math.round(sf * 100)}%) -> reapply`);
        await applyLayout("watchdog", true);
      }
      // 页面缩放会按比例缩小 CSS 视口：窗口没变但 innerWidth 变小，正是“整体变大”的观感来源
      if (Math.abs(innerWidth - side) > 1 && Date.now() - lastZoomResetAt > 10000) {
        lastZoomResetAt = Date.now();
        log(
          `page zoom drift: innerWidth=${innerWidth} expected=${side} dpr=${devicePixelRatio.toFixed(2)} -> reset zoom`
        );
        await resetPageZoom("watchdog");
      }
    } catch {
      /* 单次读数失败忽略 */
    }
  })();
}, 2000);

void listen("restore-defaults-force-multi-off", () => {
  // S5.17：主设置“恢复默认设置”要求立即释放指针、不播收尾动画；
  // 普通关闭多奶龙开关则允许主奶龙把本轮拖完，两者不能共用同一条延后释放路径。
  if (!IS_PRIMARY) return;
  if (petState === "grab-idle" || petState === "grab-punish" || petState === "grab-idle-approach") {
    log("restore defaults: force release pointer without outro");
    stopPointerSession("restore-defaults");
    enter("idle", "restore-defaults");
  }
});

void listen<PetSettings>("settings-changed", (event) => {
  const prevQuiet = settingsRef.quietMode;
  const prevMultiEnabled = settingsRef.multiPetEnabled;
  const prevPetCount = settingsRef.petCount;
  const prevSyncActions = settingsRef.multiSyncActions;
  const prevSleepTime = settingsRef.sleepTimeMin;
  const prevChatEnabled = settingsRef.chatEnabled;
  settingsRef = normalizeSettings(event.payload);
  sizePct = settingsRef.scale;
  applyDialogStyle();
  void applyLayout("settings");
  if (prevQuiet !== settingsRef.quietMode || prevSyncActions !== settingsRef.multiSyncActions) {
    // 全局安静模式或同步开关变化时，当前窗口的独立状态收敛到全局总控；
    // 同步关闭期间的单只右键切换不会走这里，因此不会覆盖其他奶龙。
    localQuietMode = settingsRef.quietMode;
    applyQuietBehavior(isQuietActive(), "settings");
    syncTrayQuiet(settingsRef.quietMode);
  }
  if (IS_PRIMARY && (prevMultiEnabled !== settingsRef.multiPetEnabled || prevPetCount !== settingsRef.petCount)) {
    if (settingsRef.multiPetEnabled) activateMultiScheduler("settings-change");
    void syncMultiWindows("settings-change");
  } else if (IS_SECONDARY && !settingsRef.multiPetEnabled) {
    deactivateMultiScheduler("settings-off");
  }
  // 设置页可能因窗口快照漏发某只 pet；主窗再补发一层，保证全局设置立即同步。
  // 加回声保护：主窗自己的 emitTo 会广播回自身，否则会无限转发。
  if (IS_PRIMARY && settingsRef.multiPetEnabled && Date.now() >= settingsEchoGuardUntil) {
    settingsEchoGuardUntil = Date.now() + 800;
    void broadcastSettingsToPets();
  }
  resetIdleTimer();
  if (petState === "idle" && !dialogActive) resetIdleDialogTimer();

  if (prevChatEnabled !== settingsRef.chatEnabled) {
    if (!settingsRef.chatEnabled) {
      idleDialogDeadline = Number.MAX_SAFE_INTEGER;
      if (dialogActive && (dialogKind === "standing" || dialogKind === "special")) {
        log("chat disabled -> clear standing dialog");
        clearDialog();
      }
      log("chat disabled: standing random dialog paused");
    } else {
      resetIdleDialogTimer();
      log("chat enabled: standing dialog timer starts from 0");
    }
  }

  if (petState === "sleep" && prevSleepTime !== settingsRef.sleepTimeMin) {
    log(`sleep time changed ${prevSleepTime}min -> ${settingsRef.sleepTimeMin}min, reschedule`);
    scheduleSleepWake();
  }

  if (petState === "sleep") {
    if (settingsRef.wakeMode === "click") stopProximityWatch();
    else if (!proximityTimer) startProximityWatch();
  }
  // 开关关闭立即释放指针，不等到本轮 10 秒结束
  if (!settingsRef.punishGrab && petState === "grab-punish") {
    log("punishGrab turned off -> emergency stop");
    handlePunishEsc();
  }
  if (!idleGrabAllowed() && petState === "grab-idle") {
    log("idle grab disabled -> release pointer");
    escapeIdleGrab("settings-off");
  }
  if (!idleGrabAllowed() && petState === "grab-idle-approach") {
    cancelIdleGrabApproach("settings-off");
  }
  log(
    `settings applied: size=${settingsRef.scale}% de=${settingsRef.deScale} text=${settingsRef.dialogTextPct}% ` +
      `idle=${settingsRef.idleTimeoutSec}s/${settingsRef.idleAction} prob=${settingsRef.idleWalkPct}/${settingsRef.idleSleepPct}/${settingsRef.idleGrabPct} ` +
      `wake=${settingsRef.wakeMode}/${settingsRef.wakeDistance}px sleep=${settingsRef.sleepTimeMin}min chase=${settingsRef.followOnWake}/${settingsRef.followSeconds}s ` +
      `dialogGap=${settingsRef.dialogGapSec}s±${DIALOG_GAP_JITTER_SEC}s chat=${settingsRef.chatEnabled} laughOnClick=${settingsRef.laughOnClick} ` +
      `walk=${settingsRef.walkRangeMode} catchReturn=${settingsRef.returnAfterCatch} ` +
      `grabP=${settingsRef.punishGrab}/${settingsRef.punishGrabSec}s grabI=${settingsRef.idleGrab}/${settingsRef.idleGrabSec}s ` +
      `multi=${settingsRef.multiPetEnabled}/${settingsRef.petCount} multiGrab=${settingsRef.multiGrab}`
  );
});

void listen("start-intro", () => {
  if (!IS_PRIMARY) return;
  log("manual intro requested by settings");
  startIntro("manual");
});

// S5.16：自定义文本保存/主设置恢复默认后，主窗更新当前文案并重装所有池。
void listen<DialogTexts>("texts-changed", (event) => {
  dialogTexts = normalizeEditableTexts(event.payload);
  for (const key of POOL_KEYS) poolSets[key] = [];
  log("dialog texts updated; pools refilled");
  if (IS_PRIMARY && multiSchedulerActive && Date.now() >= textsEchoGuardUntil) {
    textsEchoGuardUntil = Date.now() + 800;
    const snapshot = dialogTexts;
    void (async () => {
      const sends: Promise<unknown>[] = [];
      for (let index = MULTI_PET_MIN + 1; index <= MULTI_PET_MAX; index += 1) {
        const label = petLabelForIndex(index);
        const win = await WebviewWindow.getByLabel(label).catch(() => null);
        if (!win) continue;
        sends.push(emitTo(label, "texts-changed", snapshot));
      }
      await Promise.allSettled(sends);
    })();
  }
});

// 托盘「安静模式」：主窗是唯一状态源，切换后回写托盘勾选与设置页。
void listen("tray-toggle-quiet", () => {
  if (!IS_PRIMARY) return;
  setQuietMode(!settingsRef.quietMode, "tray");
});

async function openSettings(): Promise<void> {
  if (gameActive || gameStarting) {
    log("openSettings blocked: game active");
    return;
  }
  try {
    const win = await WebviewWindow.getByLabel("settings");
    if (!win) {
      log("openSettings: settings window not found");
      return;
    }
    await win.show();
    // S5.14：show() 不会把已最小化的窗口恢复出来；先还原再判断位置，
    // 避免设置窗被系统/用户最小化后再次打开仍停在任务栏。
    await win.unminimize();
    // S5.14：首次打开（位置无效）居中；关闭再打开保留上次位置。窗口固定尺寸，
    // 因此不再每次打开都强制回到屏幕中央。
    const [monitor, size, position] = await Promise.all([
      currentMonitor(),
      win.outerSize(),
      win.outerPosition(),
    ]);
    if (monitor) {
      const margin = 8;
      const inside =
        position.x + size.width > monitor.position.x + margin &&
        position.x < monitor.position.x + monitor.size.width - margin &&
        position.y + size.height > monitor.position.y + margin &&
        position.y < monitor.position.y + monitor.size.height - margin;
      if (!inside) {
        const x = monitor.position.x + Math.round((monitor.size.width - size.width) / 2);
        const y = monitor.position.y + Math.round((monitor.size.height - size.height) / 2);
        await win.setPosition(new PhysicalPosition(x, y));
        log("openSettings: centered (previous position out of work area)");
      }
    }
    await win.setFocus();
    log("openSettings: shown");
  } catch (err) {
    console.error("[S5.8] 打开设置窗口失败", err);
  }
}

// ---------------- S5.20：真假奶龙 ----------------
function gameLog(message: string): void {
  log(`[game] ${message}`);
  console.info(`[S5.22][game] ${message}`);
}

function gameClamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (max < min) return min;
  return Math.min(max, Math.max(min, value));
}

/** 窗口刚显示/刚移动时 outerPosition 可能出现 (0,0) 瞬态；用 screenX/screenY 兜底。 */
async function readStableGamePosition(): Promise<GamePoint> {
  try {
    const pos = await appWindow.outerPosition();
    const dpr = window.devicePixelRatio || 1;
    const sx = Math.round(window.screenX * dpr);
    const sy = Math.round(window.screenY * dpr);
    if (pos.x === 0 && pos.y === 0 && (sx !== 0 || sy !== 0)) {
      return { x: sx, y: sy };
    }
    return { x: pos.x, y: pos.y };
  } catch {
    const dpr = window.devicePixelRatio || 1;
    return { x: Math.round(window.screenX * dpr), y: Math.round(window.screenY * dpr) };
  }
}

async function getGameWorkArea(): Promise<GameWorkArea | null> {
  try {
    const monitor = await currentMonitor();
    if (!monitor) return null;
    return {
      x: monitor.workArea.position.x,
      y: monitor.workArea.position.y,
      width: monitor.workArea.size.width,
      height: monitor.workArea.size.height,
    };
  } catch (err) {
    gameLog(`work area read failed: ${String(err)}`);
    return null;
  }
}

async function getGameLabels(): Promise<string[]> {
  const count = clampPetCount(settingsRef.petCount);
  const all = await WebviewWindow.getAll();
  const labels = new Set(all.map((w) => w.label));
  const result: string[] = [];
  if (labels.has("main")) result.push("main");
  for (let index = 2; index <= count; index += 1) {
    const label = petLabelForIndex(index);
    if (labels.has(label)) result.push(label);
  }
  return result;
}

function shuffleGameLabels<T>(items: readonly T[]): T[] {
  const result = items.slice();
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function gameDistance(a: GamePoint, b: GamePoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function gameMapLog(tag: string, map: Map<string, GamePoint>): void {
  gameLog(
    `${tag}: ` +
      Array.from(map.entries())
        .map(([label, point]) => `${label}@${point.x},${point.y}`)
        .join(" | ")
  );
}

/** 排列：≤5 单行居中；≥6 分两行，上行 ceil(n/2)，下行剩余，两行水平居中。
 *  S5.22：先打乱奶龙与格子的对应关系，主奶龙不再固定第一格。 */
function computeGameLayout(labels: string[], work: GameWorkArea, side: number): Map<string, GamePoint> {
  const result = new Map<string, GamePoint>();
  const n = labels.length;
  if (n <= 0) return result;
  const arranged = shuffleGameLabels(labels);
  gameLog(`layout order: ${arranged.map((label, index) => `${index + 1}:${label}`).join(" ")}`);
  const sidePx = Math.max(1, Math.round(side));
  const rows = n <= 5 ? 1 : 2;
  const topCount = rows === 1 ? n : Math.ceil(n / 2);
  const bottomCount = n - topCount;
  const maxRow = Math.max(topCount, bottomCount);
  const rowGapRaw = Math.floor((work.width - maxRow * sidePx) / (maxRow + 1));
  // 空间不足时允许边缘轻微接触，但避免整块叠在一起；小屏/高缩放下仍会打日志提醒。
  const rowGapBase = Math.min(24, Math.max(-Math.floor(sidePx * 0.12), rowGapRaw));
  const rowVGapRaw = rows === 1 ? 0 : Math.floor((work.height - rows * sidePx) / (rows + 1));
  const rowVGapBase = rows === 1 ? 0 : Math.min(18, Math.max(-Math.floor(sidePx * 0.08), rowVGapRaw));
  // 若一整行物理宽度超过工作区，不能把每个点都钳到同一个边缘；改为均匀压缩中心间距，
  // 保证每只仍有不同的 x（高缩放 + 10 只时允许更深重叠，但不出现“完全重合”）。
  const maxRowStep = maxRow > 1 ? (work.width - sidePx) / (maxRow - 1) : sidePx;
  const rowStep = Math.min(sidePx + rowGapBase, Math.max(1, maxRowStep));
  const maxColStep = rows === 2 ? (work.height - sidePx) : sidePx;
  const colStep = rows === 2 ? Math.min(sidePx + rowVGapBase, Math.max(1, maxColStep)) : 0;
  const totalHeight = sidePx + (rows - 1) * colStep;
  const startY = work.y + Math.round((work.height - totalHeight) / 2);

  const placeRow = (rowLabels: string[], rowY: number): void => {
    if (rowLabels.length === 0) return;
    const rowWidth = sidePx + Math.max(0, rowLabels.length - 1) * rowStep;
    const startX = work.x + Math.round((work.width - rowWidth) / 2);
    const maxX = work.x + Math.max(0, work.width - sidePx);
    rowLabels.forEach((label, index) => {
      const x = Math.max(work.x, Math.min(maxX, startX + index * rowStep));
      const y = Math.max(work.y, Math.min(work.y + work.height - sidePx, rowY));
      result.set(label, { x: Math.round(x), y: Math.round(y) });
    });
  };

  placeRow(arranged.slice(0, topCount), startY);
  if (rows === 2) placeRow(arranged.slice(topCount), startY + colStep);
  if (rowGapBase < 0 || colStep < sidePx - 1) {
    gameLog(`layout tight: side=${sidePx}, rowStep=${rowStep}, colStep=${colStep}, work=${work.width}x${work.height}`);
  }
  gameMapLog("layout cells", result);
  return result;
}

/** S5.22：停止位置独立随机生成，与上面的整齐格子无关。
 *  先洗牌奶龙顺序，再为每只挑一个离已有停止点尽量远、且避开所有排列格子的随机点；
 *  小屏放不下时接受最佳候选（允许小重叠），但每只仍有不同点。 */
function computeGameStopPoints(
  labels: string[],
  layout: Map<string, GamePoint>,
  work: GameWorkArea,
  side: number
): Map<string, GamePoint> {
  const result = new Map<string, GamePoint>();
  const n = labels.length;
  if (n <= 0) return result;
  const sidePx = Math.max(1, Math.round(side));
  const minX = work.x;
  const minY = work.y;
  const maxX = work.x + Math.max(0, work.width - sidePx);
  const maxY = work.y + Math.max(0, work.height - sidePx);
  const layoutPoints = Array.from(layout.values());
  const minGap = Math.max(1, Math.round(sidePx * 0.55));
  const avoidGap = Math.max(1, Math.round(sidePx * 0.35));
  const arranged = shuffleGameLabels(labels);
  const attempts = Math.max(260, n * 36);

  for (const label of arranged) {
    let best: GamePoint | null = null;
    let bestNearest = -1;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const point: GamePoint = {
        x: Math.round(minX + Math.random() * Math.max(0, maxX - minX)),
        y: Math.round(minY + Math.random() * Math.max(0, maxY - minY)),
      };
      // 停止阶段不能回到整齐排列的任一格子附近。
      if (layoutPoints.some((slot) => gameDistance(point, slot) < avoidGap)) continue;
      let nearest = Number.POSITIVE_INFINITY;
      for (const existing of result.values()) {
        nearest = Math.min(nearest, gameDistance(point, existing));
      }
      if (nearest >= minGap) {
        best = point;
        break;
      }
      if (nearest > bestNearest) {
        best = point;
        bestNearest = nearest;
      }
    }
    if (!best) {
      // 极端小屏兜底：仍给不同点，不钳成同一点。
      const index = result.size;
      best = {
        x: gameClamp(minX + Math.round(((index + 0.5) / n) * Math.max(0, maxX - minX)), minX, maxX),
        y: gameClamp(minY + Math.round(((index + 0.5) / n) * Math.max(0, maxY - minY)), minY, maxY),
      };
    }
    result.set(label, best);
  }
  gameMapLog("stop points", result);
  return result;
}

function gameStopMotion(): void {
  gameMotionGen += 1;
  if (gameMotionRaf) {
    cancelAnimationFrame(gameMotionRaf);
    gameMotionRaf = 0;
  }
  if (gameScatterTimer) {
    window.clearTimeout(gameScatterTimer);
    gameScatterTimer = 0;
  }
}

function gameStand(): void {
  player.play("idle");
  setFaceRight(false);
  setThink(false);
  clearDialog();
}

function gameMoveTo(target: GamePoint, speed: number, durationMs: number, done: () => void): void {
  gameStopMotion();
  const session = gameSession;
  if (!session) {
    done();
    return;
  }
  const work = session.work;
  const side = session.side;
  const maxX = work.x + Math.max(0, work.width - side);
  const maxY = work.y + Math.max(0, work.height - side);
  const tx = gameClamp(target.x, work.x, maxX);
  const ty = gameClamp(target.y, work.y, maxY);
  const gen = gameMotionGen;
  let finished = false;
  const finish = (): void => {
    if (finished || gen !== gameMotionGen) return;
    finished = true;
    void appWindow.setPosition(new PhysicalPosition(Math.round(tx), Math.round(ty))).catch(() => {});
    done();
  };
  void (async () => {
    try {
      const [pos, sf] = await Promise.all([readStableGamePosition(), appWindow.scaleFactor()]);
      if (gen !== gameMotionGen) return;
      const sx = pos.x;
      const sy = pos.y;
      const distance = Math.hypot(tx - sx, ty - sy);
      if (distance < 1) {
        finish();
        return;
      }
      const totalMs = durationMs > 0
        ? durationMs
        : Math.max(120, (distance / Math.max(1, speed * sf)) * 1000);
      const startedAt = performance.now();
      const tick = (now: number): void => {
        if (gen !== gameMotionGen) return;
        const t = Math.min(1, Math.max(0, (now - startedAt) / totalMs));
        const eased = 1 - Math.pow(1 - t, 3);
        const nx = Math.round(sx + (tx - sx) * eased);
        const ny = Math.round(sy + (ty - sy) * eased);
        setFaceRight(tx > sx);
        void appWindow.setPosition(new PhysicalPosition(nx, ny)).then(() => {
          if (gen !== gameMotionGen) return;
          if (t >= 1) finish();
          else gameMotionRaf = requestAnimationFrame(tick);
        }).catch(() => {
          if (gen === gameMotionGen) finish();
        });
      };
      gameMotionRaf = requestAnimationFrame(tick);
    } catch (err) {
      gameLog(`move failed: ${String(err)}`);
      if (gen === gameMotionGen) finish();
    }
  })();
}

function gameStartScatter(): void {
  gameStopMotion();
  const session = gameSession;
  if (!session) return;
  gamePhase = "scatter";
  clearDialog();
  player.play("walk");
  const work = session.work;
  const side = session.side;
  const maxX = work.x + Math.max(0, work.width - side);
  const maxY = work.y + Math.max(0, work.height - side);
  const gen = gameMotionGen;
  gameScatterTimer = window.setTimeout(() => {
    if (!gameActive || gamePhase !== "scatter" || gen !== gameMotionGen) return;
    gameStopMotion();
    gameStand();
  }, GAME_SCATTER_MS + 600);
  void (async () => {
    try {
      const [pos, sf] = await Promise.all([readStableGamePosition(), appWindow.scaleFactor()]);
      if (gen !== gameMotionGen) return;
      let cx = gameClamp(pos.x, work.x, maxX);
      let cy = gameClamp(pos.y, work.y, maxY);
      let dx = 0;
      let dy = 0;
      let speed = 0;
      let nextTurn = 0;
      let last = performance.now();
      const choose = (now: number): void => {
        const angle = Math.random() * Math.PI * 2;
        dx = Math.cos(angle);
        dy = Math.sin(angle);
        speed = (620 + Math.random() * 360) * sf;
        nextTurn = now + 360 + Math.random() * 260;
        setFaceRight(dx >= 0);
      };
      choose(last);
      const tick = (now: number): void => {
        if (gen !== gameMotionGen) return;
        const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
        last = now;
        if (now >= nextTurn) choose(now);
        let nx = cx + dx * speed * dt;
        let ny = cy + dy * speed * dt;
        if (nx < work.x || nx > maxX) {
          dx = nx < work.x ? Math.abs(dx) : -Math.abs(dx);
          nx = gameClamp(nx, work.x, maxX);
        }
        if (ny < work.y || ny > maxY) {
          dy = ny < work.y ? Math.abs(dy) : -Math.abs(dy);
          ny = gameClamp(ny, work.y, maxY);
        }
        cx = Math.round(nx);
        cy = Math.round(ny);
        void appWindow.setPosition(new PhysicalPosition(cx, cy)).then(() => {
          if (gen === gameMotionGen) gameMotionRaf = requestAnimationFrame(tick);
        }).catch(() => {});
      };
      gameMotionRaf = requestAnimationFrame(tick);
    } catch (err) {
      gameLog(`scatter failed: ${String(err)}`);
    }
  })();
}

function gameStartLayout(): void {
  if (!gameSession) return;
  gamePhase = "layout";
  player.play("walk");
  gameMoveTo(gameSession.target, GAME_LAYOUT_SPEED, 0, () => {
    if (!gameActive) return;
    gameStand();
    reportGamePet("ready");
    gameLog(`${WINDOW_LABEL} layout ready`);
  });
}

function gameStartStop(target: GamePoint): void {
  if (!gameSession) return;
  gamePhase = "stop";
  gameStand();
  player.play("walk");
  gameMoveTo(target, 0, GAME_STOP_MS, () => {
    if (!gameActive) return;
    gameStand();
    reportGamePet("stopped");
    gameLog(`${WINDOW_LABEL} stopped`);
  });
}

function startLocalGameReturn(): void {
  if (!gameActive || !gameSession) return;
  gamePhase = "return";
  if (petState !== "game") enter("game", "game-return");
  gameStand();
  player.play("walk");
  const origin = gameSession.origin;
  gameMoveTo(origin, GAME_RETURN_SPEED, 0, () => {
    if (!gameActive) return;
    gameStand();
    reportGamePet("returned");
    if (!IS_PRIMARY) gamePhase = "returned";
    gameLog(`${WINDOW_LABEL} returned`);
  });
}


function reportGamePet(kind: GamePetEventKind): void {
  if (!gameActive || gameId <= 0) return;
  const payload: GamePetEvent = { gameId, petId: WINDOW_LABEL, kind };
  if (IS_PRIMARY) {
    handleGamePetEvent(payload);
    return;
  }
  void emitTo("main", "game-pet-event", payload).catch((err) => {
    gameLog(`pet event send failed ${kind}: ${String(err)}`);
  });
}

function handleGamePetEvent(payload: GamePetEvent): void {
  if (!IS_PRIMARY || !gameActive || payload.gameId !== gameId) return;
  if (payload.kind === "ready") gameReady.add(payload.petId);
  else if (payload.kind === "stopped") gameStopped.add(payload.petId);
  else if (payload.kind === "returned") gameReturned.add(payload.petId);
  else if (payload.kind === "laughDone") gameLaughDone.add(payload.petId);
  else if (payload.kind === "selected") handleGameSelected(payload.petId);
}

async function sendGameEvent(label: string, payload: GameEventPayload): Promise<void> {
  try {
    await emitTo(label, "game-event", { ...payload, target: label });
  } catch (err) {
    gameLog(`event ${payload.phase} -> ${label} failed: ${String(err)}`);
  }
}

async function broadcastGameEvent(payload: GameEventPayload): Promise<void> {
  if (!IS_PRIMARY) return;
  const sends: Promise<void>[] = [];
  for (const label of gameLabels) {
    if (label === "main") continue;
    sends.push(sendGameEvent(label, payload));
  }
  await Promise.allSettled(sends);
}

function waitForGameSet(set: Set<string>, labels: string[], timeoutMs: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const startedAt = Date.now();
    const check = (): void => {
      if (!gameActive) {
        resolve(false);
        return;
      }
      if (labels.every((label) => set.has(label))) {
        resolve(true);
        return;
      }
      if (Date.now() - startedAt >= timeoutMs) {
        resolve(false);
        return;
      }
      window.setTimeout(check, 60);
    };
    check();
  });
}

/** S5.20：窗口刚创建时页面监听器可能还没挂上，开局 start 事件会丢；按 ready 缺口重发。 */
function waitForGameReady(
  labels: string[],
  targets: Map<string, GamePoint>,
  work: GameWorkArea,
  side: number,
  id: number,
  timeoutMs: number
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const startedAt = Date.now();
    const check = (): void => {
      if (!gameActive) {
        resolve(false);
        return;
      }
      if (labels.every((label) => gameReady.has(label))) {
        resolve(true);
        return;
      }
      if (Date.now() - startedAt >= timeoutMs) {
        resolve(false);
        return;
      }
      for (const label of labels) {
        if (label === "main" || gameReady.has(label)) continue;
        const target = targets.get(label);
        if (target) {
          void sendGameEvent(label, { gameId: id, phase: "start", layout: target, work, side });
        }
      }
      window.setTimeout(check, 800);
    };
    check();
  });
}

/** S5.20：最多等窗口注册齐全，避免 10 只刚打开时因注册时序错过开局。 */
async function waitForGameRoster(expected: number, timeoutMs: number): Promise<string[]> {
  const startedAt = Date.now();
  let labels = await getGameLabels();
  while (labels.length < expected && Date.now() - startedAt < timeoutMs) {
    await new Promise<void>((resolve) => window.setTimeout(resolve, 100));
    labels = await getGameLabels();
  }
  return labels;
}

function pickGameSuccessText(): string {
  if (gameSuccessPool.length === 0) {
    gameSuccessPool = GAME_SUCCESS_TEXTS.map((_, index) => index);
  }
  const at = Math.floor(Math.random() * gameSuccessPool.length);
  const [index] = gameSuccessPool.splice(at, 1);
  return GAME_SUCCESS_TEXTS[index] ?? GAME_SUCCESS_TEXTS[0];
}

function applyGameStart(payload: GameEventPayload, role: "main" | "secondary"): void {
  if (!payload.layout || !payload.work || !payload.side) {
    gameLog(`start ignored: incomplete payload (${WINDOW_LABEL})`);
    return;
  }
  gameId = payload.gameId;
  gameActive = true;
  gamePhase = "layout";
  gameSpecialDisappointed = false;
  gameSpecialLaughActive = false;
  gameStopMotion();
  window.clearTimeout(gameSpeechTimer);
  window.clearTimeout(gameScatterPhaseTimer);
  window.clearTimeout(gameSuccessTimer);
  window.clearTimeout(gameSelectionTimer);
  window.clearTimeout(gameFailFallbackTimer);
  window.clearTimeout(gameReturnFallbackTimer);
  gameSpeechTimer = 0;
  gameScatterPhaseTimer = 0;
  gameSuccessTimer = 0;
  gameSelectionTimer = 0;
  gameFailFallbackTimer = 0;
  gameReturnFallbackTimer = 0;
  gameSession = {
    id: payload.gameId,
    role,
    origin: { x: 0, y: 0 },
    target: payload.layout,
    work: payload.work,
    side: payload.side,
  };
  // 主奶龙由 orchestrator 在广播 start 前清空集合；这里不能再次清空，
  // 否则极快返回的 ready 事件会在 main applyGameStart 时被抹掉，导致误判超时。
  if (role === "secondary") {
    gameReady.clear();
    gameStopped.clear();
    gameReturned.clear();
    gameLaughDone.clear();
  }
  // 游戏开始：释放指针、停止大笑/走路/追逐/返程/对话/计时器/连击/烟花。
  stopPointerSession("game-start");
  stopProximityWatch();
  cancelPausedIdleAction();
  stopCatchDismiss();
  window.clearTimeout(sleepWakeTimer);
  sleepWakeTimer = 0;
  window.clearInterval(sleepDialogTimer);
  sleepDialogTimer = 0;
  window.clearTimeout(wakePauseTimer);
  wakePauseTimer = 0;
  laughChain = 0;
  syncLaughInProgress = false;
  if (wakeProtect) endWakeProtect("game-start");
  calmUntil = 0;
  clickCount = 0;
  comboDeadline = 0;
  stopComboText("game-start");
  hideComboBubble();
  if (deLayer) deLayer.replaceChildren();
  if (fxLayer) fxLayer.replaceChildren();
  if (laughVideo) {
    try {
      laughVideo.pause();
    } catch {
      /* ignore */
    }
  }
  enter("game", "game-start");
  clearDialog();
  gameLog(`${WINDOW_LABEL} start role=${role} target=(${payload.layout.x},${payload.layout.y})`);
  void (async () => {
    try {
      const pos = await readStableGamePosition();
      if (gameSession) gameSession.origin = pos;
      gameLog(`${WINDOW_LABEL} origin=(${pos.x},${pos.y})`);
    } catch (err) {
      gameLog(`${WINDOW_LABEL} origin read failed: ${String(err)}`);
    }
    gameStartLayout();
  })();
}

function applyGameSpeech(): void {
  gamePhase = "speech";
  gameStand();
  if (IS_PRIMARY) {
    setThink(false);
    showDialogImmediate("game", GAME_SPEECH_TEXT, GAME_SPEECH_MS);
    gameLog("speech shown");
  }
}

function applyGameSuccess(): void {
  gamePhase = "success";
  gameStand();
  if (IS_PRIMARY) {
    const text = pickGameSuccessText();
    setThink(true);
    player.play("think");
    showDialogImmediate("game", text, GAME_SPEECH_MS);
    gameLog(`success text: ${text}`);
  }
}

function applyGameFailure(delayMs: number, expectedGameId: number = gameId): void {
  gamePhase = "fail";
  clearDialog();
  if (IS_PRIMARY) {
    gameSpecialDisappointed = true;
    enter("disappointed", "game-fail");
    gameLog("main disappointed (game-fail)");
    return;
  }
  window.setTimeout(() => {
    if (!gameActive || gamePhase !== "fail" || gameId !== expectedGameId) return;
    gameSpecialLaughActive = true;
    enter("laugh", "game-fail");
    gameLog(`${WINDOW_LABEL} special laugh start`);
  }, Math.max(0, delayMs));
}

function handleGameEvent(payload: GameEventPayload): void {
  if (payload.target && payload.target !== WINDOW_LABEL) return;
  if (payload.phase === "start") {
    if (gameActive) {
      if (payload.gameId === gameId) return;
      gameLog(`${WINDOW_LABEL} stale game reset before new game`);
      endGameLocal();
    }
    applyGameStart(payload, "secondary");
    return;
  }
  if (!gameActive || payload.gameId !== gameId) return;
  if (payload.phase === "end" || payload.phase === "abort") {
    endGameLocal();
    return;
  }
  if (payload.phase === "speech") {
    applyGameSpeech();
    return;
  }
  if (payload.phase === "scatter") {
    clearDialog();
    gameStartScatter();
    return;
  }
  if (payload.phase === "stop" && payload.layout) {
    gameStartStop(payload.layout);
    return;
  }
  if (payload.phase === "select") {
    gamePhase = "select";
    gameStand();
    gameLog(`${WINDOW_LABEL} select phase`);
    return;
  }
  if (payload.phase === "success") {
    applyGameSuccess();
    return;
  }
  if (payload.phase === "fail") {
    applyGameFailure(payload.delayMs ?? 0, payload.gameId);
    return;
  }
  if (payload.phase === "return") {
    startLocalGameReturn();
  }
}

function gameEndPayload(): GameEventPayload {
  return { gameId, phase: "end" };
}

function endGameLocal(): void {
  if (!gameActive) return;
  gameLog(`${WINDOW_LABEL} end`);
  gameActive = false;
  gamePhase = "idle";
  gameStopMotion();
  window.clearTimeout(gameSpeechTimer);
  window.clearTimeout(gameScatterPhaseTimer);
  window.clearTimeout(gameSuccessTimer);
  window.clearTimeout(gameSelectionTimer);
  window.clearTimeout(gameFailFallbackTimer);
  window.clearTimeout(gameReturnFallbackTimer);
  gameSpeechTimer = 0;
  gameScatterPhaseTimer = 0;
  gameSuccessTimer = 0;
  gameSelectionTimer = 0;
  gameFailFallbackTimer = 0;
  gameReturnFallbackTimer = 0;
  if (gameSpecialDisappointed) gameLog("main disappointment cleared at game end");
  gameSpecialDisappointed = false;
  gameSpecialLaughActive = false;
  gameSession = null;
  clearDialog();
  setThink(false);
  if (petState !== "idle") enter("idle", "game-end");
  resetIdleTimer();
  resetIdleDialogTimer();
  clickCount = 0;
  comboDeadline = 0;
  stopComboText("game-end");
  hideComboBubble();
  if (IS_PRIMARY) {
    void invoke("game_set_active", { active: false }).catch((err) => {
      gameLog(`game_set_active(false) failed: ${String(err)}`);
    });
  }
  gameLabels = [];
  gameLayoutTargets = new Map();
  gameReady.clear();
  gameStopped.clear();
  gameReturned.clear();
  gameLaughDone.clear();
  reportMultiState();
}

function finishGame(reason: string): void {
  if (!gameActive) return;
  gameLog(`finish: ${reason}`);
  const payload = gameEndPayload();
  void broadcastGameEvent(payload);
  endGameLocal();
}

async function getGameMenuState(): Promise<{ enabled: boolean; text: string }> {
  if (gameActive) return { enabled: false, text: "真假奶龙 · 游戏进行中" };
  if (gameStarting) return { enabled: false, text: "真假奶龙 · 游戏准备中" };
  if (!settingsRef.multiPetEnabled) return { enabled: false, text: "真假奶龙 · 需要开启多奶龙" };
  if (clampPetCount(settingsRef.petCount) < 2) return { enabled: false, text: "真假奶龙 · 需要至少 2 只奶龙" };
  if (isQuietActive()) return { enabled: false, text: "真假奶龙 · 安静模式已开启" };
  if (introActive || petState === "intro") return { enabled: false, text: "真假奶龙 · 自我介绍进行中" };
  if (wakeProtect) return { enabled: false, text: "真假奶龙 · 唤醒保护期中" };
  if (uninstallPreparing) return { enabled: false, text: "真假奶龙 · 卸载流程中" };
  try {
    const status = await invoke<GameStatus>("multi_game_status", {
      expected: clampPetCount(settingsRef.petCount),
    });
    if (status.ready) return { enabled: true, text: "真假奶龙" };
    return { enabled: false, text: `真假奶龙 · ${status.reason || "奶龙尚未就绪"}` };
  } catch (err) {
    gameLog(`status failed: ${String(err)}`);
    return { enabled: false, text: "真假奶龙 · 状态检查失败" };
  }
}

async function requestGameFromMenu(): Promise<void> {
  if (gameActive) return;
  if (IS_PRIMARY) {
    await startGameOrchestrator();
    return;
  }
  void emitTo("main", "game-start-request", { petId: WINDOW_LABEL }).catch((err) => {
    gameLog(`game request failed: ${String(err)}`);
  });
}

async function startGameOrchestrator(): Promise<void> {
  if (!IS_PRIMARY || gameActive || gameStarting) return;
  if (!settingsRef.multiPetEnabled || clampPetCount(settingsRef.petCount) < 2) {
    gameLog("start rejected: multi disabled or count < 2");
    return;
  }
  if (isQuietActive() || introActive || petState === "intro" || wakeProtect || uninstallPreparing) {
    gameLog("start rejected: quiet/intro/protect/uninstall");
    return;
  }
  gameStarting = true;
  let uiLocked = false;
  try {
  let status: GameStatus;
  try {
    status = await invoke<GameStatus>("multi_game_status", {
      expected: clampPetCount(settingsRef.petCount),
    });
  } catch (err) {
    gameLog(`start status failed: ${String(err)}`);
    return;
  }
  if (!status.ready) {
    // 菜单打开后窗口可能刚好被关闭/回收；先补建一次，再复查状态。
    if (status.reason.includes("尚未全部就绪")) {
      await syncMultiWindows("game-start");
      await new Promise<void>((resolve) => window.setTimeout(resolve, 260));
      try {
        status = await invoke<GameStatus>("multi_game_status", {
          expected: clampPetCount(settingsRef.petCount),
        });
      } catch (err) {
        gameLog(`start status retry failed: ${String(err)}`);
        return;
      }
    }
    if (!status.ready) {
      gameLog(`start rejected: ${status.reason}`);
      return;
    }
  }
  // 触发即锁定：此时已确认前置条件满足，准备阶段也不再允许托盘/右键打开设置、安静或隐藏。
  try {
    await invoke("game_set_active", { active: true });
    uiLocked = true;
  } catch (err) {
    gameLog(`game_set_active(true) early failed: ${String(err)}`);
    return;
  }
  await syncMultiWindows("game-start");
  const expected = clampPetCount(settingsRef.petCount);
  const labels = await waitForGameRoster(expected, 4000);
  if (labels.length < expected || labels.length < 2) {
    gameLog(`start rejected: labels=${labels.join(",")} expected=${expected}`);
    return;
  }
  const work = await getGameWorkArea();
  if (!work) {
    gameLog("start rejected: no work area");
    return;
  }
  const size = await appWindow.outerSize();
  const side = Math.round(size.width);
  if (side <= 0) {
    gameLog("start rejected: invalid side");
    return;
  }
  const targets = computeGameLayout(labels, work, side);
  if (labels.some((label) => !targets.has(label))) {
    gameLog("start rejected: incomplete layout");
    return;
  }
  const id = Date.now();
  gameId = id;
  gameActive = true;
  uiLocked = false; // 锁定所有权交给游戏状态机，结束由 endGameLocal 解锁
  gamePhase = "layout";
  gameLabels = labels;
  gameLayoutTargets = new Map(targets);
  gameTraces.push({
    id,
    labels: labels.slice(),
    layout: Object.fromEntries(targets),
    stop: {},
  });
  if (gameTraces.length > 10) gameTraces = gameTraces.slice(-10);
  gameReady.clear();
  gameStopped.clear();
  gameReturned.clear();
  gameLaughDone.clear();
  gameSpecialDisappointed = false;
  gameSpecialLaughActive = false;
  for (const label of ["settings", "advanced", "texts"]) {
    const win = await WebviewWindow.getByLabel(label).catch(() => null);
    if (win) void win.hide().catch(() => {});
  }
  gameLog(`orchestrator start id=${id} labels=${labels.join(",")} work=${work.width}x${work.height} side=${side}`);
  for (const label of labels) {
    if (label === "main") continue;
    const target = targets.get(label);
    if (!target) continue;
    void sendGameEvent(label, {
      gameId: id,
      phase: "start",
      layout: target,
      work,
      side,
    });
  }
  const mainTarget = targets.get("main");
  if (!mainTarget) {
    finishGame("missing-main-layout");
    return;
  }
  applyGameStart({ gameId: id, phase: "start", layout: mainTarget, work, side }, "main");
  const ready = await waitForGameReady(labels, targets, work, side, id, GAME_READY_WAIT_MS);
  if (!ready) {
    finishGame("layout-timeout");
    return;
  }
  if (!gameActive) return;
  gamePhase = "speech";
  await broadcastGameEvent({ gameId, phase: "speech" });
  handleGameEvent({ gameId, phase: "speech", target: "main" });
  gameSpeechTimer = window.setTimeout(() => {
    if (!gameActive || gamePhase !== "speech") return;
    gamePhase = "scatter";
    void broadcastGameEvent({ gameId, phase: "scatter" });
    handleGameEvent({ gameId, phase: "scatter", target: "main" });
    window.clearTimeout(gameScatterPhaseTimer);
    gameScatterPhaseTimer = window.setTimeout(() => {
      if (!gameActive || gamePhase !== "scatter") return;
      void startGameStopPhase();
    }, GAME_SCATTER_MS) as unknown as number;
  }, GAME_SPEECH_MS) as unknown as number;
  } finally {
    gameStarting = false;
    if (uiLocked && !gameActive) {
      void invoke("game_set_active", { active: false }).catch((err) => {
        gameLog(`game_set_active(false) rollback failed: ${String(err)}`);
      });
    }
  }
}

async function startGameStopPhase(): Promise<void> {
  if (!gameActive || !gameSession) return;
  const targets = computeGameStopPoints(gameLabels, gameLayoutTargets, gameSession.work, gameSession.side);
  const trace = gameTraces.find((item) => item.id === gameId);
  if (trace) trace.stop = Object.fromEntries(targets);
  gamePhase = "stop";
  gameLog("stop phase");
  for (const label of gameLabels) {
    if (label === "main") continue;
    const target = targets.get(label);
    if (target) {
      void sendGameEvent(label, { gameId, phase: "stop", layout: target });
    }
  }
  const mainTarget = targets.get("main");
  if (mainTarget) handleGameEvent({ gameId, phase: "stop", layout: mainTarget, target: "main" });
  const stopped = await waitForGameSet(gameStopped, gameLabels, 6000);
  if (!gameActive) return;
  if (!stopped) gameLog("stop wait timeout, continue select");
  startGameSelectPhase();
}

function startGameSelectPhase(): void {
  if (!gameActive) return;
  gamePhase = "select";
  gameLog("select phase 15s");
  void broadcastGameEvent({ gameId, phase: "select" });
  handleGameEvent({ gameId, phase: "select", target: "main" });
  window.clearTimeout(gameSelectionTimer);
  gameSelectionTimer = window.setTimeout(() => {
    if (gameActive && gamePhase === "select") {
      gameLog("select timeout");
      finishGameFailure("timeout");
    }
  }, GAME_SELECT_MS) as unknown as number;
}

function handleGameSelected(petId: string): void {
  if (!IS_PRIMARY || !gameActive || gamePhase !== "select") return;
  window.clearTimeout(gameSelectionTimer);
  gameSelectionTimer = 0;
  gameLog(`selected ${petId}`);
  if (petId === "main") finishGameSuccess();
  else finishGameFailure("wrong");
}

function finishGameSuccess(): void {
  if (!gameActive) return;
  gamePhase = "success";
  void broadcastGameEvent({ gameId, phase: "success" });
  applyGameSuccess();
  window.clearTimeout(gameSuccessTimer);
  gameSuccessTimer = window.setTimeout(() => {
    beginGameReturnAll("success");
  }, GAME_SPEECH_MS) as unknown as number;
}

function finishGameFailure(reason: string): void {
  if (!gameActive) return;
  gamePhase = "fail";
  gameLaughDone.clear();
  gameSpecialDisappointed = true;
  gameLog(`failure: ${reason}`);
  const others = gameLabels.filter((label) => label !== "main");
  let delay = 0;
  for (const label of others) {
    delay += 150 + Math.floor(Math.random() * 100);
    void sendGameEvent(label, { gameId, phase: "fail", delayMs: delay });
  }
  applyGameFailure(0);
  window.clearTimeout(gameFailFallbackTimer);
  gameFailFallbackTimer = window.setTimeout(() => {
    if (gameActive && gamePhase === "fail") {
      gameLog("laugh wait timeout, return");
      beginGameReturnAll("laugh-timeout");
    }
  }, GAME_FAIL_WAIT_MS) as unknown as number;
  if (others.length === 0) {
    beginGameReturnAll("no-others");
    return;
  }
  void waitForGameSet(gameLaughDone, others, GAME_FAIL_WAIT_MS).then((done) => {
    if (done && gameActive && gamePhase === "fail") {
      window.clearTimeout(gameFailFallbackTimer);
      gameFailFallbackTimer = 0;
      beginGameReturnAll("laugh-done");
    }
  });
}

function beginGameReturnAll(reason: string): void {
  if (!gameActive) return;
  if (gamePhase === "return") return;
  gameLog(`return all: ${reason}`);
  window.clearTimeout(gameSuccessTimer);
  window.clearTimeout(gameFailFallbackTimer);
  window.clearTimeout(gameScatterPhaseTimer);
  gameSuccessTimer = 0;
  gameFailFallbackTimer = 0;
  gameScatterPhaseTimer = 0;
  gamePhase = "return";
  clearDialog();
  setThink(false);
  void broadcastGameEvent({ gameId, phase: "return" });
  startLocalGameReturn();
  window.clearTimeout(gameReturnFallbackTimer);
  gameReturnFallbackTimer = window.setTimeout(() => {
    if (gameActive && gamePhase === "return") finishGame("return-timeout");
  }, 16000) as unknown as number;
  void waitForGameSet(gameReturned, gameLabels, 15000).then((ok) => {
    if (!gameActive) return;
    window.clearTimeout(gameReturnFallbackTimer);
    gameReturnFallbackTimer = 0;
    finishGame(ok ? "return-complete" : "return-timeout");
  });
}

// S5.11：菜单里的睡眠/唤醒切换。唤醒直达 idle，不经过 wake-pause / 保护期 / 追寻。
function toggleSleepFromMenu(): void {
  if (petState === "sleep") enter("idle", "menu-wake");
  else enter("sleep", "menu-sleep");
}

function isGrabBusyState(): boolean {
  return (
    petState === "grab-punish" ||
    petState === "punish-text" ||
    petState === "grab-idle-approach" ||
    petState === "grab-idle" ||
    petState === "grab-idle-text"
  );
}

// S5.15：右键“跟着鼠标跑”。触发时先记录独立追逐原点，失败只回该原点。
function beginManualChase(): void {
  if (gameActive) return;
  if (
    petState === "chase" ||
    petState === "return-walk" ||
    petState === "drag" ||
    isQuietActive() ||
    introActive ||
    wakeProtect ||
    laughChain > 0 ||
    isGrabBusyState()
  ) {
    log(`右键追逐被拒绝 (state=${petState}, quiet=${isQuietActive()})`);
    return;
  }
  const expectedState = petState;
  void (async () => {
    let ox = 0;
    let oy = 0;
    let captured = false;
    try {
      const pos = await appWindow.outerPosition();
      ox = pos.x;
      oy = pos.y;
      captured = true;
    } catch (err) {
      log(`右键追逐原点读取失败: ${String(err)}`);
    }
    if (
      petState !== expectedState ||
      isQuietActive() ||
      introActive ||
      wakeProtect ||
      isGrabBusyState()
    ) {
      log("右键追逐取消：触发前状态已变化");
      return;
    }
    if (captured) {
      chaseOriginX = ox;
      chaseOriginY = oy;
      chaseOriginReady = true;
      log(`右键追逐开始 origin=(${chaseOriginX},${chaseOriginY})`);
    }
    enter("chase", "menu-chase");
  })();
}

// S5.15：右键“偷鼠标”。采用空闲形态，原点独立于 sleepHome / chaseOrigin。
function beginManualGrab(): void {
  if (gameActive) return;
  if (manualGrabStarting || !canStartManualGrab()) {
    log(
      `右键偷鼠标不可用 (state=${petState}, dialog=${dialogActive}, combo=${comboDeadline > Date.now()}, quiet=${isQuietActive()})`
    );
    return;
  }
  manualGrabStarting = true;
  const expectedState = petState;
  grabSource = "menu";
  clearManualGrabOrigin();
  void (async () => {
    try {
      const pos = await appWindow.outerPosition();
      if (!canStartManualGrab() || petState !== expectedState) {
        manualGrabStarting = false;
        grabSource = "idle";
        clearManualGrabOrigin();
        log("右键偷鼠标取消：触发前状态已变化");
        return;
      }
      manualGrabHomeX = pos.x;
      manualGrabHomeY = pos.y;
      manualGrabHomeReady = true;
      if (!(await claimMultiMouse(2))) {
        manualGrabStarting = false;
        grabSource = "idle";
        clearManualGrabOrigin();
        log("右键偷鼠标取消：鼠标锁已被优先级更高的奶龙占用");
        return;
      }
      log(`右键偷鼠标开始 origin=(${manualGrabHomeX},${manualGrabHomeY})`);
      enter("grab-idle-approach", "menu-grab");
      manualGrabStarting = false;
      if (petState !== "grab-idle-approach") {
        grabSource = "idle";
        clearManualGrabOrigin();
        log("右键偷鼠标取消：进入靠近状态失败");
      }
    } catch (err) {
      manualGrabStarting = false;
      grabSource = "idle";
      clearManualGrabOrigin();
      log(`右键偷鼠标原点读取失败: ${String(err)}`);
    }
  })();
}

window.addEventListener("contextmenu", async (e) => {
  e.preventDefault();
  if (!hitTest(e.clientX, e.clientY)) return;
  if (gameActive || gameStarting) {
    // 游戏期间（含准备阶段）右键仅保留“退出”安全出口；设置、安静、拖拽、卸载入口全部锁定。
    try {
      const menu = await Menu.new({
        items: [{ id: "ctx-game-quit", text: "退出", action: () => void invoke("quit_app") }],
      });
      await menu.popup();
    } catch (err) {
      console.error("[S5.20] 游戏右键菜单失败", err);
    }
    return;
  }
  resetIdleTimer();
  const chaseActive = petState === "chase";
  const stateLocked =
    wakeProtect ||
    introActive ||
    isGrabBusyState();
  const behaviorLocked = stateLocked || isQuietActive() || chaseActive;
  const gameMenu = await getGameMenuState();
  let manualGrabEnabled = canStartManualGrab();
  let manualGrabText = "偷鼠标";
  if (manualGrabEnabled && multiSchedulerActive) {
    try {
      const status = await invoke<MultiMouseStatus>("multi_mouse_status");
      if (status.owner && status.owner !== WINDOW_LABEL && status.priority >= 2) {
        manualGrabEnabled = false;
        manualGrabText = "偷鼠标 · 另一只奶龙正在拖鼠标";
      }
    } catch {
      /* 锁状态读取失败时不阻塞菜单 */
    }
  }
  try {
    const menu = await Menu.new({
      items: [
        {
          // S5.15：右键菜单 id 统一加 ctx- 前缀，避免与托盘菜单的 settings/quiet/quit 冲突。
          id: "ctx-sleep",
          text: petState === "sleep" ? "唤醒奶龙" : "让奶龙睡觉",
          enabled: !behaviorLocked,
          action: () => {
            // S5.11：右键唤醒直达 idle——不进 wake-pause、不显示唤醒框、不追鼠标、不进保护期
            toggleSleepFromMenu();
          },
        },
        {
          id: "ctx-walk",
          text: "散步",
          enabled: !behaviorLocked,
          action: () => {
            if (multiSchedulerActive) {
              if (!requestSyncMenuAction("walk")) enter("walk", "menu-walk");
            } else {
              enter("walk", "menu-walk");
            }
          },
        },
        {
          id: "ctx-laugh",
          text: "大笑一下",
          enabled: !behaviorLocked,
          action: () => {
            if (multiSchedulerActive) {
              if (!requestSyncMenuAction("laugh")) void requestNormalLaugh("menu-laugh");
            } else {
              enter("laugh", "menu-laugh");
            }
          },
        },
        {
          id: "ctx-game",
          text: gameMenu.text,
          enabled: gameMenu.enabled,
          action: () => void requestGameFromMenu(),
        },
        {
          id: "ctx-chase",
          text: "跟着鼠标跑",
          enabled: !behaviorLocked,
          action: () => beginManualChase(),
        },
        {
          id: "ctx-manual-grab",
          text: manualGrabText,
          enabled: manualGrabEnabled,
          action: () => beginManualGrab(),
        },
        {
          id: "ctx-quiet",
          // S5.15：不使用 checked。Tauri 的 CheckMenuItem 在当前版本点击后不回调 action，
          // 表现为“点安静模式无反应”；改用普通项 + 开/关文案。
          // S5.17：同步开显示全局状态；同步关显示当前这只的独立状态。
          text: isQuietActive() ? "安静模式：开" : "安静模式：关",
          // 安静模式本身始终可用：追逐/抢鼠标期间也能用它立即终止流程
          enabled: true,
          action: () => {
            const before = isQuietActive();
            log(`右键菜单安静模式切换: ${before ? "开->关" : "关->开"}`);
            if (multiSchedulerActive && !settingsRef.multiSyncActions) {
              toggleLocalQuiet("menu");
            } else {
              setQuietMode(!settingsRef.quietMode, "menu");
            }
          },
        },
        {
          id: "ctx-settings",
          text: "设置…",
          action: () => void openSettings(),
        },
        {
          id: "ctx-reset",
          text: "重置到屏幕右下角",
          enabled: !chaseActive,
          action: () => void resetPosition(),
        },
        {
          id: "ctx-quit",
          text: "退出",
          action: () => void invoke("quit_app"),
        },
      ],
    });
    await menu.popup();
  } catch (err) {
    console.error("[S5.8] 右键菜单失败", err);
  }
});

// ---------------- 位置校正 ----------------
async function ensureOnScreen(): Promise<void> {
  try {
    const monitor = await currentMonitor();
    if (!monitor) return;
    const pos = await appWindow.outerPosition();
    const size = await appWindow.outerSize();
    const monL = monitor.position.x;
    const monT = monitor.position.y;
    const monR = monL + monitor.size.width;
    const monB = monT + monitor.size.height;
    const off =
      pos.x < monL - 8 ||
      pos.y < monT - 8 ||
      pos.x + size.width > monR + 8 ||
      pos.y + size.height > monB + 8;
    if (off) await resetPosition();
  } catch (err) {
    console.error("[S5.8] 位置校正失败", err);
  }
}

async function resetPosition(): Promise<void> {
  if (gameActive) return;
  const monitor = await currentMonitor();
  if (!monitor) return;
  const size = await appWindow.outerSize();
  const scale = await appWindow.scaleFactor();
  const x = monitor.position.x + monitor.size.width - size.width - Math.round(24 * scale);
  const y = monitor.position.y + monitor.size.height - size.height - Math.round(80 * scale);
  await appWindow.setPosition(new PhysicalPosition(Math.round(x), Math.round(y)));
}

// ---------------- 调试入口 ----------------
(window as unknown as Record<string, unknown>).__pet = {
  label: () => WINDOW_LABEL,
  multi: () => ({
    label: WINDOW_LABEL,
    primary: IS_PRIMARY,
    active: multiSchedulerActive,
    mouseHeld: multiMouseHeld,
    dialogHeld: multiDialogHeld,
    mouse: multiMouseHeld,
    enabled: settingsRef.multiPetEnabled,
    count: settingsRef.petCount,
    syncActions: settingsRef.multiSyncActions,
    quiet: isQuietActive(),
    localQuiet: localQuietMode,
  }),
  play: (state: PetState) => enter(state, "debug"),
  state: () => petState,
  zzz: () => Boolean(zzzEl?.classList.contains("on")),
  logs: () => LOG_RING.slice(),
  errors: () => ERR_RING.slice(),
  stats: () => ({ wake: statWake, late: statLate, click: statClick, protectIgnored: statProtectClick }),
  resetStats: () => {
    statWake = 0;
    statLate = 0;
    statClick = 0;
    statProtectClick = 0;
  },
  click: (n = 1) => {
    for (let i = 0; i < n; i += 1) onIdleClick();
  },
  streak: () => ({
    count: clickCount,
    threshold: laughThreshold,
    comboIn: comboDeadline ? Math.max(0, comboDeadline - Date.now()) : -1,
  }),
  setThreshold: (n: number) => {
    if (n > 0) {
      laughThreshold = n;
      thresholdLocked = n;
    } else {
      thresholdLocked = null;
      laughThreshold = randomInt(LAUGH_MIN_CLICKS, LAUGH_MAX_CLICKS);
    }
  },
  armed: () => sleepArmed,
  settings: () => ({ ...settingsRef }),
  floats: () => (deLayer ? deLayer.children.length : 0),
  idleIn: () => (petState === "idle" ? Math.max(0, idleDeadline - Date.now()) : -1),
  idleState: () => ({
    state: petState,
    action: settingsRef.idleAction,
    deadlineIn: idleDeadline ? Math.max(0, idleDeadline - Date.now()) : -1,
    pausedRemaining: idleActionRemainingMs,
    dialogIn: idleDialogDeadline ? Math.max(0, idleDialogDeadline - Date.now()) : -1,
    dialogActive,
    quiet: settingsRef.quietMode,
  }),
  setQuiet: (on: boolean) => {
    setQuietMode(on, "debug");
    return settingsRef.quietMode;
  },
  sleepBubble: (text = "黄桃罐头…想吃…", ms = 60_000) => {
    showDialog("sleep", text, ms);
    return true;
  },
  idleNow: () => {
    clearDialog();
    idleDeadline = Date.now() - 1;
    idleDialogDeadline = Date.now() + 60_000;
    return true;
  },
  cursor: () => cursorPosition(),
  chaseState: () => ({
    x: Math.round(chasePosX),
    y: Math.round(chasePosY),
    ready: chaseReady,
    snap: chaseSnap,
    source: chaseSource,
    limit: chaseLimitSec,
  }),
  origins: () => ({
    sleep: { x: sleepHomeX, y: sleepHomeY, ready: sleepHomeReady },
    chase: { x: chaseOriginX, y: chaseOriginY, ready: chaseOriginReady },
    manualGrab: { x: manualGrabHomeX, y: manualGrabHomeY, ready: manualGrabHomeReady },
    idleGrab: { x: idleGrabHomeX, y: idleGrabHomeY, ready: idleGrabHomeReady },
    returnKind: returnTargetKind,
    returnReady: returnTargetReady,
    returnFailPending: returnFailDialogPending,
  }),
  menuChase: () => beginManualChase(),
  menuGrab: () => beginManualGrab(),
  menuQuiet: () => setQuietMode(!settingsRef.quietMode, "debug-menu"),
  canManualGrab: () => canStartManualGrab(),
  // S5.9：跟随速度实际生效值（普通段 lerp 随设置变，吸附段固定）
  chaseLerp: () => ({
    normal: Math.min(0.9, CHASE_LERP * settingsRef.followSpeed),
    snap: CHASE_SNAP_LERP,
    speed: settingsRef.followSpeed,
    snapActive: chaseSnap,
  }),
  face: () => faceRight,
  anim: () => (frame.getAttribute("src") ?? "").split("/").pop() ?? "",
  dialog: () => ({ active: dialogActive, kind: dialogKind, text: bubbleEl?.textContent ?? "" }),
  say: (idx: number) => {
    const lines = standingDisplayLines(dialogTexts.standing);
    const i = Math.max(0, Math.min(lines.length - 1, idx));
    const isSpecial = specialStandingDisplayIndex(dialogTexts.standing) !== null && i === SPECIAL_LINE_INDEX;
    poolSets.standing = poolSets.standing.filter((n) => n !== i);
    showDialog(
      isSpecial ? "special" : "standing",
      lines[i],
      isSpecial ? SPECIAL_DIALOG_MS : DIALOG_MS,
      { standingIndex: i }
    );
  },
  saySpecial: () => {
    const lines = standingDisplayLines(dialogTexts.standing);
    if (specialStandingDisplayIndex(dialogTexts.standing) === null || lines.length <= SPECIAL_LINE_INDEX) {
      return false;
    }
    poolSets.standing = poolSets.standing.filter((n) => n !== SPECIAL_LINE_INDEX);
    showDialog(
      "special",
      lines[SPECIAL_LINE_INDEX],
      SPECIAL_DIALOG_MS,
      { standingIndex: SPECIAL_LINE_INDEX }
    );
    return true;
  },
  pool: () => ({
    standing: poolSets.standing.slice(),
    sleep: poolSets.sleep.slice(),
    walk: poolSets.walk.slice(),
    catch: poolSets.catch.slice(),
    wake: poolSets.wake.slice(),
    punish: poolSets.punish.slice(),
    idleGrab: poolSets.idleGrab.slice(),
    returnFail: poolSets.returnFail.slice(),
    disappointed: poolSets.disappointed.slice(),
  }),
  resetPools: () => {
    (Object.keys(poolSets) as PoolKey[]).forEach((k) => {
      poolSets[k] = [];
    });
    log("dialog pools reset");
  },
  // 直接触发一次站立对话并返回文案，用于循环抽取验收
  nextStanding: () => {
    const pick = pickStanding();
    return pick.index === SPECIAL_LINE_INDEX ? `[SPECIAL] ${pick.text}` : pick.text;
  },
  tap: () => handleClick(),
  menuSleep: () => toggleSleepFromMenu(),
  wakeTest: () => enter("wake-pause", "wake-mousedown"),
  forceIdle: () => {
    laughChain = 0;
    clearDialog();
    enter("idle", "force-idle");
  },
  fadeDialog: () => fadeDialog(),
  calmIn: () => (calmUntil > 0 ? Math.max(0, calmUntil - Date.now()) : 0),
  setCalm: (ms: number) => {
    calmUntil = Date.now() + ms;
  },
  chain: () => laughChain,
  setChain: (n: number) => {
    laughChain = n;
  },
  sleepWakeIn: () => (petState === "sleep" && sleepWakeAt ? Math.max(0, sleepWakeAt - Date.now()) : -1),
  setSleepWakeIn: (ms: number) => {
    window.clearTimeout(sleepWakeTimer);
    sleepWakeAt = Date.now() + ms;
    sleepWakeTimer = window.setTimeout(() => {
      if (petState !== "sleep") return;
      log("sleep natural wake (debug)");
      enter("idle", "sleep-natural");
    }, ms) as unknown as number;
  },
  sleepHome: () => ({ x: sleepHomeX, y: sleepHomeY, ready: sleepHomeReady }),
  debug: (on?: boolean) => {
    setDebug(typeof on === "boolean" ? on : !debugOn);
    return debugOn;
  },
  dialogOff: (on?: boolean) => {
    dialogSuppressed = typeof on === "boolean" ? on : !dialogSuppressed;
    if (dialogSuppressed) clearDialog();
    return dialogSuppressed;
  },
  idleOff: (on?: boolean) => {
    autoIdleOff = typeof on === "boolean" ? on : !autoIdleOff;
    return autoIdleOff;
  },
  clickInfo: () => ({ ...clickInfo }),
  laughTiming: () => player.getTiming(),
  posCheck: () => lastPosCheck,
  openSettings: () => void openSettings(),
  // S5.12：自我介绍 / 抢鼠标 / 散步调试
  intro: () => ({
    active: introActive,
    done: introDone,
    index: introIndex,
    dialog: bubbleEl?.textContent ?? "",
  }),
  startIntro: () => startIntro("debug"),
  cancelIntro: () => {
    if (introActive) finishIntro("debug");
    return !introActive;
  },
  clearIntroDone: () => {
    introDone = false;
    try {
      localStorage.removeItem(INTRO_DONE_KEY);
    } catch {
      /* 忽略 */
    }
    log("intro completed marker cleared");
  },
  grab: () => ({
    state: petState,
    fallback: grabFallback,
    active: petState === "grab-punish" || petState === "grab-idle",
    work: grabWork ? { ...grabWork } : null,
    expected: [Math.round(grabExpectedX), Math.round(grabExpectedY)],
    cursor: [Math.round(grabCursorX), Math.round(grabCursorY)],
    dir: [grabIdleDirX, grabIdleDirY],
    faceDir: grabFaceDirX,
    home: { x: idleGrabHomeX, y: idleGrabHomeY, ready: idleGrabHomeReady },
    wakeReturn: { x: wakeReturnX, y: wakeReturnY, ready: wakeReturnReady },
  }),
  forcePunishGrab: () => {
    enter("grab-punish", "debug-punish");
  },
  forceIdleGrab: () => {
    enter("grab-idle-approach", "debug-idle");
  },
  stopGrab: (reason = "debug") => {
    stopPointerSession(reason);
    if (petState === "grab-punish" || petState === "grab-idle" || petState === "grab-idle-approach") {
      enter("idle", `debug-${reason}`);
    }
  },
  bubble: () => {
    if (!bubbleEl) return null;
    const r = bubbleEl.getBoundingClientRect();
    return {
      kind: dialogKind,
      text: bubbleEl.textContent,
      rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
      lines: bubbleEl && bubbleIsTwoLine(bubbleEl) ? 2 : 1,
      lift: bubbleEl.style.getPropertyValue("--bubble-lift"),
      left: bubbleEl.style.left,
      top: bubbleEl.style.top,
    };
  },
  testBubble: (text: string, kind: DialogKind = "standing", ms = 3000) => {
    showDialog(kind, text, ms);
    return true;
  },
  hideBubble: () => {
    clearDialog();
    return true;
  },
  walkInfo: () => ({
    mode: walkRangeMode,
    box: [Math.round(walkBoxL), Math.round(walkBoxT), Math.round(walkBoxR), Math.round(walkBoxB)],
    pos: [Math.round(walkPosX), Math.round(walkPosY)],
    target: [Math.round(walkTargetX), Math.round(walkTargetY)],
    ready: walkBoxReady,
    hits: walkBoundaryHits,
    raf: Boolean(walkRaf),
  }),
  pointer: async () => {
    try {
      return await invoke<CursorWorkArea>("cursor_work_area");
    } catch (err) {
      return { error: String(err) };
    }
  },
  // S5.22：真假奶龙随机性测试入口；只记录本进程最近 10 局，不持久化。
  gameState: () => ({
    active: gameActive,
    starting: gameStarting,
    phase: gamePhase,
    id: gameId,
    labels: gameLabels.slice(),
    ready: Array.from(gameReady),
    stopped: Array.from(gameStopped),
  }),
  gameTrace: () => JSON.parse(JSON.stringify(gameTraces)) as GameTrace[],
  startGame: () => {
    void startGameOrchestrator();
    return true;
  },
  selectGame: (petId = "main") => {
    handleGameSelected(petId);
    return { active: gameActive, phase: gamePhase, selected: petId };
  },
  endGame: (reason = "debug") => {
    finishGame(reason);
    return true;
  },
  // S5.10：尺寸与保护期调试入口
  size: () => {
    const { u, side } = computeLayout();
    return { pct: sizePct, u, side, inner: [innerWidth, innerHeight], dpr: devicePixelRatio, stateScale, sleepScale: sleepStateScale };
  },
  setSizePct: (pct: number) => {
    const next = Math.min(200, Math.max(50, Math.round(pct / 5) * 5));
    settingsRef.scale = next;
    sizePct = next;
    void applyLayout("settings");
    return next;
  },
  protect: () => ({ on: wakeProtect, afterDialog: wakeProtectEndAfterDialog, ignored: statProtectClick }),
  resetProtectStats: () => {
    statProtectClick = 0;
  },
  setZoom: (n: number) => {
    void getCurrentWebview().setZoom(n);
    return n;
  },
  winInfo: async () => {
    const [pos, size, sf, mon] = await Promise.all([
      appWindow.outerPosition(),
      appWindow.outerSize(),
      appWindow.scaleFactor(),
      currentMonitor(),
    ]);
    return {
      pos: [pos.x, pos.y],
      size: [size.width, size.height],
      sf,
      monitor: mon ? { p: [mon.position.x, mon.position.y], s: [mon.size.width, mon.size.height], sf: mon.scaleFactor } : null,
      inner: [innerWidth, innerHeight],
      dpr: devicePixelRatio,
    };
  },
};

// ---------------- 启动 ----------------
let uninstallPreparing = false;

async function prepareForUninstall(): Promise<void> {
  if (gameActive || gameStarting) {
    log("uninstall blocked: game active");
    return;
  }
  if (uninstallPreparing) return;
  uninstallPreparing = true;

  // 正在大笑/自我介绍/抢鼠标/唤醒保护期时，先给当前流程最多 2.8 秒自然收尾；
  // Rust 侧最多等 3 秒，超过后继续卸载，避免流程卡死。
  const active =
    introActive ||
    wakeProtect ||
    petState === "laugh" ||
    petState === "intro" ||
    petState.startsWith("grab-");
  if (active) {
    const deadline = Date.now() + 2800;
    while (Date.now() < deadline && (introActive || wakeProtect || petState !== "idle")) {
      await new Promise<void>((resolve) => window.setTimeout(resolve, 100));
    }
  }

  try {
    stopPointerSession("uninstall");
    stopProximityWatch();
    window.clearTimeout(wakePauseTimer);
    wakePauseTimer = 0;
    window.clearTimeout(sleepWakeTimer);
    sleepWakeTimer = 0;
    window.clearInterval(sleepDialogTimer);
    sleepDialogTimer = 0;
    window.clearInterval(catchPollTimer);
    catchPollTimer = 0;
    player.stopAudio();
    if (laughVideo) {
      try {
        laughVideo.pause();
        laughVideo.currentTime = 0;
      } catch {
        /* 视频尚未加载完成时忽略 */
      }
    }
    introActive = false;
    window.clearTimeout(introTimer);
    introTimer = 0;
    clearDialog();
    wakeProtect = false;
    wakeProtectEndAfterDialog = false;
    syncLaughInProgress = false;

    if (petState !== "idle") enter("idle", "uninstall");
    // 进入仅卸载流程后不再触发站立对话、空闲切换或连击超时。
    idleDeadline = Number.MAX_SAFE_INTEGER;
    idleDialogDeadline = Number.MAX_SAFE_INTEGER;
    idleActionRemainingMs = -1;
    calmUntil = 0;
    comboDeadline = 0;
    clickCount = 0;
    reportMultiState("idle");
  } finally {
    // Rust 以 ready 计数判断是否可以隐藏窗口；异常也必须回报，避免超时后才继续。
    await invoke("uninstall_ready", { petId: WINDOW_LABEL }).catch(() => {});
  }
}

void listen("uninstall-prepare", () => {
  void prepareForUninstall();
});

void listen("uninstall-restore", () => {
  uninstallPreparing = false;
  stopPointerSession("uninstall-restore");
  if (petState !== "idle") enter("idle", "uninstall-restore");
  resetIdleTimer();
  resetIdleDialogTimer();
});

if (IS_SECONDARY) {
  window.addEventListener("beforeunload", () => {
    // 普通奶龙被关闭时尽量同步清理全局锁；主奶龙移除普通奶龙时也会主动 unregister。
    void invoke("multi_unregister_pet", { petId: WINDOW_LABEL }).catch(() => {});
    void invoke("grab_stop").catch(() => {});
  });
}
sizePct = settingsRef.scale;
applyDialogStyle();
void applyLayout("boot");
void resetPageZoom("boot");

// S5.10：DPI / 显示器变化时按绝对值重算一次（不是每帧、也不是状态切换时）
void appWindow.onScaleChanged(() => {
  void (async () => {
    try {
      const sf = await appWindow.scaleFactor();
      log(`dpi changed -> reapply layout (dpi=${Math.round(sf * 100)}%)`);
    } catch {
      /* 忽略 */
    }
    void applyLayout("dpi", true);
  })();
});

let moveLayoutTimer = 0;
void appWindow.onMoved(() => {
  scheduleSavePetPosition();
  window.clearTimeout(moveLayoutTimer);
  moveLayoutTimer = window.setTimeout(() => void applyLayout("monitor"), 500) as unknown as number;
});

// S5.20：真假奶龙跨窗口事件。emitTo 会回声广播，必须按 target 过滤。
void listen<GameEventPayload>("game-event", (event) => {
  const payload = event.payload;
  if (payload.target && payload.target !== WINDOW_LABEL) return;
  handleGameEvent(payload);
});
void listen<{ petId: string }>("game-start-request", () => {
  if (!IS_PRIMARY) return;
  void startGameOrchestrator();
});
void listen<GamePetEvent>("game-pet-event", (event) => {
  if (!IS_PRIMARY) return;
  handleGamePetEvent(event.payload);
});

player
  .boot()
  .then((manifest) => {
    window.__ready = true;
    frameSide = manifest.frameSize.width;
    void ensureOnScreen();

    // S5.11：zzz 锚点按 sleep 状态系数换算（headAnchor 仍按 512 基准存储）
    const sleepClip = manifest.animations.sleep as
      | { headAnchor?: { x: number; y: number }; dialogAnchor?: { x: number; y: number } }
      | undefined;
    if (sleepClip?.headAnchor) sleepHeadAnchor = { ...sleepClip.headAnchor };
    if (sleepClip?.dialogAnchor) sleepDialogAnchor = { ...sleepClip.dialogAnchor };
    sleepStateScale = player.getClipScale("sleep");
    updateZzzAnchor();

    // 奶德+N 位置：待机帧头部锚点
    const idleHead = (manifest.animations.idle as { headAnchor?: { x: number; y: number } } | undefined)
      ?.headAnchor;
    if (idleHead) deHead = { ...idleHead };

    resetIdleTimer();
    resetIdleDialogTimer();
    syncTrayQuiet(settingsRef.quietMode);
    log(`boot ok · 9 states · idle · threshold=${laughThreshold}`);
    console.log(
      `[S5.8] ${manifest.displayName} 就绪 · ${Object.keys(manifest.animations).length} 个动画 · ${manifest.frameSize.width}×${manifest.frameSize.height}`
    );
    maybeStartIntroOnBoot();
    void initMultiOnBoot();
  })
  .catch((err) => {
    console.error("[S5.8] 启动失败", err);
  });



