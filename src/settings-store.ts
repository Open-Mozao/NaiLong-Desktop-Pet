export type IdleAction = "random" | "sleep" | "walk" | "drag";
export type WakeMode = "click" | "proximity" | "both";
export type WalkRangeMode = "third" | "half" | "full";

export type PetSettings = {
  /** 桌宠大小（百分比档位：80/100/120/150/200；S5.19 默认 120） */
  scale: number;
  /** 奶德+N 字号缩放（档位：0.8/0.9/1/1.25/1.5；S5.19 默认 1.0） */
  deScale: number;
  /** 所有对话框文字大小（百分比档位：80/100/120/140/160；S5.19 默认 100） */
  dialogTextPct: number;
  /** 空闲触发时间（秒；档位 30/60/180/300/600，内部仍按秒计时） */
  idleTimeoutSec: number;
  /** 空闲行为 */
  idleAction: IdleAction;
  /** 空闲随机概率：走路（0–100，步进 5；相对比例，不要求合计 100） */
  idleWalkPct: number;
  /** 空闲随机概率：睡觉 */
  idleSleepPct: number;
  /** 空闲随机概率：偷鼠标 */
  idleGrabPct: number;
  /** 站立随机对话间隔档位（秒；15/30/60，实际在档位 ±3 秒浮动） */
  dialogGapSec: number;
  /** 是否开启奶龙闲聊（仅控制 idle 站立随机对话及其思考图） */
  chatEnabled: boolean;
  /** 睡觉后自然醒时间（分钟：1/3/5/10；0 表示永远无法自然醒） */
  sleepTimeMin: number;
  /** 站立点击累计是否触发大笑（S5.19 默认关） */
  laughOnClick: boolean;
  /** 唤醒方式 */
  wakeMode: WakeMode;
  /** 靠近唤醒距离（逻辑 px），30–60 */
  wakeDistance: number;
  /** 醒来后是否跟随鼠标 */
  followOnWake: boolean;
  /** 跟随/追击时间上限（秒），S5.8 起为「几秒内没追上就算失败」，2–5 */
  followSeconds: number;
  /** 跟随速度倍数，0.5–2.0（S5.9）；只影响 chase 普通插值，不影响吸附与返程 */
  followSpeed: number;
  /** 散步范围档位（S5.12）：以进入散步时的位置为中心的三档活动范围 */
  walkRangeMode: WalkRangeMode;
  /** 追上后走回睡觉处（S5.12，默认关） */
  returnAfterCatch: boolean;
  /** 惩罚形态抢鼠标（S5.12，默认开） */
  punishGrab: boolean;
  /** 空闲形态抢鼠标（S5.12，默认开） */
  idleGrab: boolean;
  /** S5.19：惩罚形态拖动鼠标时长（档位 5/10/15 秒，默认 10） */
  punishGrabSec: number;
  /** S5.19：空闲形态拖动鼠标时长（档位 5/10/15 秒，默认 10） */
  idleGrabSec: number;
  /** S5.12R：所有对话框最大宽度（百分比，60–140，步进 5） */
  dialogWidthPct: number;
  /** S5.12R：安静模式（右键菜单/托盘/设置页切换）；只保留站立对话与点击奶德 */
  quietMode: boolean;
  /** S5.17：多奶龙总开关；关闭时完全走单奶龙模式 */
  multiPetEnabled: boolean;
  /** S5.17：多奶龙数量 1–10；开关关闭时保留上次值 */
  petCount: number;
  /** S5.17：多奶龙同步按钮；开启后右键大笑/散步/安静模式广播给全部奶龙 */
  multiSyncActions: boolean;
  /** S5.19：多奶龙模式下普通奶龙是否参与空闲偷鼠标；主奶龙始终按全局设置参与 */
  multiGrab: boolean;
};

export const DEFAULT_SETTINGS: PetSettings = {
  scale: 120,
  deScale: 1,
  dialogTextPct: 100,
  idleTimeoutSec: 30,
  idleAction: "random",
  idleWalkPct: 50,
  idleSleepPct: 15,
  idleGrabPct: 35,
  dialogGapSec: 30,
  chatEnabled: true,
  sleepTimeMin: 5,
  laughOnClick: false,
  wakeMode: "both",
  wakeDistance: 40,
  followOnWake: true,
  followSeconds: 3,
  followSpeed: 1,
  walkRangeMode: "full",
  returnAfterCatch: false,
  punishGrab: true,
  idleGrab: true,
  punishGrabSec: 10,
  idleGrabSec: 10,
  dialogWidthPct: 100,
  quietMode: false,
  multiPetEnabled: false,
  // S5.20：默认 10 只；仅在从未保存过数量时作为开关首次开启的初值
  petCount: 10,
  multiSyncActions: true,
  multiGrab: true,
};

export const SETTINGS_KEY = "nailong.settings";
/** S5.17：同步按钮单独持久化，避免与多奶龙开关/数量互相覆盖 */
export const MULTI_SYNC_KEY = "nailong.multiSyncActions";
export const INTRO_DONE_KEY = "nailong.introDone";

/** S5.19：设置界面使用的档位值，运行逻辑只认这些值。 */
export const SCALE_TIERS = [80, 100, 120, 150, 200] as const;
export const DE_SCALE_TIERS = [0.8, 0.9, 1, 1.25, 1.5] as const;
export const DIALOG_TEXT_TIERS = [80, 100, 120, 140, 160] as const;
export const IDLE_TIMEOUT_TIERS = [30, 60, 180, 300, 600] as const;
export const DIALOG_GAP_TIERS = [15, 30, 60] as const;
/** S5.19：实际对话间隔在档位上下浮动 ±3 秒（README 固定写明）。 */
export const DIALOG_GAP_JITTER_SEC = 3;
export const SLEEP_TIME_TIERS = [1, 3, 5, 10, 0] as const;
export const GRAB_SEC_TIERS = [5, 10, 15] as const;
export const IDLE_PROB_STEP = 5;

/** S5.12R：对话最大宽度范围（百分比） */
export const DIALOG_WIDTH_MIN_PCT = 60;
export const DIALOG_WIDTH_MAX_PCT = 140;
export const DIALOG_SIZE_STEP_PCT = 5;
/** S5.17：多奶龙数量范围 */
export const MULTI_PET_MIN = 1;
export const MULTI_PET_MAX = 10;

/** 固定规则（不可配置，仅 README 说明） */
export const CALM_PERIOD_MS = 60_000;
export const COMBO_WINDOW_MS = 2_000;

const IDLE_ACTION_CHOICES: readonly IdleAction[] = ["random", "sleep", "walk", "drag"];
const WAKE_MODE_CHOICES: readonly WakeMode[] = ["click", "proximity", "both"];
const WALK_RANGE_CHOICES: readonly WalkRangeMode[] = ["third", "half", "full"];

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function pickEnum<T extends string>(allowed: readonly T[], value: unknown, fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

function boolOr(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/** S5.19：把任意旧值吸附到最近档位；等距时取较低档，避免尺寸/时长无意变大。 */
export function snapToTier(value: unknown, tiers: readonly number[], fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  let best = tiers[0] ?? fallback;
  let bestDiff = Math.abs(n - best);
  for (const tier of tiers.slice(1)) {
    const diff = Math.abs(n - tier);
    if (diff < bestDiff || (diff === bestDiff && tier < best)) {
      best = tier;
      bestDiff = diff;
    }
  }
  return best;
}

/**
 * S5.10/S5.19：桌宠大小统一走这里。
 * 兼容 S5.9 及以前的倍数写法（0.8 / 1 / 1.2）：≤3 视为倍数并换算成百分比。
 * 结果吸附到 80/100/120/150/200 五档。
 */
export function normalizeSizePct(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_SETTINGS.scale;
  const pct = n <= 3 ? n * 100 : n;
  return snapToTier(pct, SCALE_TIERS, DEFAULT_SETTINGS.scale);
}

export function normalizeDeScale(value: unknown): number {
  return snapToTier(value, DE_SCALE_TIERS, DEFAULT_SETTINGS.deScale);
}

export function normalizeDialogTextPct(value: unknown): number {
  return snapToTier(value, DIALOG_TEXT_TIERS, DEFAULT_SETTINGS.dialogTextPct);
}

export function normalizeIdleTimeoutSec(value: unknown): number {
  return snapToTier(value, IDLE_TIMEOUT_TIERS, DEFAULT_SETTINGS.idleTimeoutSec);
}

export function normalizeDialogGapSec(value: unknown): number {
  return snapToTier(value, DIALOG_GAP_TIERS, DEFAULT_SETTINGS.dialogGapSec);
}

export function normalizeSleepTimeMin(value: unknown): number {
  return snapToTier(value, SLEEP_TIME_TIERS, DEFAULT_SETTINGS.sleepTimeMin);
}

/** S5.19：≤7.5→5，7.6–12.5→10，>12.5→15；旧 3–30 秒滑条值全部保留语义。 */
export function normalizeGrabSec(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_SETTINGS.punishGrabSec;
  if (n <= 7.5) return 5;
  if (n <= 12.5) return 10;
  return 15;
}

export function normalizeIdleProbability(value: unknown): number {
  const n = clampNumber(value, 0, 100, 0);
  return Math.round(n / IDLE_PROB_STEP) * IDLE_PROB_STEP;
}

/** 旧版 dialogGapMin/Max（12–18 等）迁移：先取中点，再吸附到 15/30/60。 */
function resolveDialogGapSec(
  rawSec: unknown,
  rawMin: unknown,
  rawMax: unknown
): number {
  if (rawSec !== undefined) return normalizeDialogGapSec(rawSec);
  const min = Number(rawMin);
  const max = Number(rawMax);
  if (Number.isFinite(min) && Number.isFinite(max)) return normalizeDialogGapSec((min + max) / 2);
  if (Number.isFinite(min)) return normalizeDialogGapSec(min);
  if (Number.isFinite(max)) return normalizeDialogGapSec(max);
  return DEFAULT_SETTINGS.dialogGapSec;
}

function normalizeIdleProbabilities(
  walk: unknown,
  sleep: unknown,
  grab: unknown
): { idleWalkPct: number; idleSleepPct: number; idleGrabPct: number } {
  let idleWalkPct = normalizeIdleProbability(walk ?? DEFAULT_SETTINGS.idleWalkPct);
  let idleSleepPct = normalizeIdleProbability(sleep ?? DEFAULT_SETTINGS.idleSleepPct);
  let idleGrabPct = normalizeIdleProbability(grab ?? DEFAULT_SETTINGS.idleGrabPct);
  if (idleWalkPct + idleSleepPct + idleGrabPct <= 0) {
    idleWalkPct = DEFAULT_SETTINGS.idleWalkPct;
    idleSleepPct = DEFAULT_SETTINGS.idleSleepPct;
    idleGrabPct = DEFAULT_SETTINGS.idleGrabPct;
  }
  return { idleWalkPct, idleSleepPct, idleGrabPct };
}

/** S5.16/S5.19：关闭空闲形态抢鼠标时，“仅拖动鼠标”失去依赖，回退随机。 */
function resolveIdleAction(value: unknown, idleGrab: boolean): IdleAction {
  const action = pickEnum(IDLE_ACTION_CHOICES, value, DEFAULT_SETTINGS.idleAction);
  return action === "drag" && !idleGrab ? "random" : action;
}

function normalizeDialogPct(value: unknown, min: number, max: number, fallback: number): number {
  const n = clampNumber(value, min, max, fallback);
  return Math.round(n / DIALOG_SIZE_STEP_PCT) * DIALOG_SIZE_STEP_PCT;
}

/** S5.12：旧版百分比范围 → 三档；30–45 约三分之一，50–70 约半屏，75 以上全屏 */
export function normalizeWalkRangeMode(value: unknown, legacyPct?: unknown): WalkRangeMode {
  if (WALK_RANGE_CHOICES.includes(value as WalkRangeMode)) return value as WalkRangeMode;
  const pct = Number(legacyPct);
  if (!Number.isFinite(pct)) return DEFAULT_SETTINGS.walkRangeMode;
  if (pct <= 45) return "third";
  if (pct <= 70) return "half";
  return "full";
}

type LegacySettings = Partial<PetSettings> & {
  sleepMinutes?: number;
  walkRangePct?: number;
  dialogGapMin?: number;
  dialogGapMax?: number;
};

function buildSettings(
  input: LegacySettings,
  options: { loading: boolean; syncActions?: boolean }
): PetSettings {
  const idleGrab = boolOr(input.idleGrab, DEFAULT_SETTINGS.idleGrab);

  let idleTimeoutRaw = input.idleTimeoutSec;
  if (idleTimeoutRaw === undefined && options.loading && input.sleepMinutes !== undefined) {
    // 更老版本把“空闲触发时间”存成 sleepMinutes；不能与 S5.19 的睡觉时间混用。
    idleTimeoutRaw = Number(input.sleepMinutes) * 60;
  }

  // S5.7 的老数据：followSeconds 语义从「跟随多久」变成「几秒内没追上算失败」，
  // 旧值（默认 5）不是有意选择，升级时回到新默认 3。
  const isLegacyFollow =
    input.dialogGapSec === undefined &&
    input.dialogGapMin === undefined &&
    input.dialogGapMax === undefined;
  const followSeconds = options.loading && isLegacyFollow
    ? DEFAULT_SETTINGS.followSeconds
    : clampNumber(input.followSeconds, 2, 5, DEFAULT_SETTINGS.followSeconds);

  const probabilities = normalizeIdleProbabilities(
    input.idleWalkPct,
    input.idleSleepPct,
    input.idleGrabPct
  );

  return {
    scale: normalizeSizePct(input.scale),
    deScale: normalizeDeScale(input.deScale),
    dialogTextPct: normalizeDialogTextPct(input.dialogTextPct),
    idleTimeoutSec: normalizeIdleTimeoutSec(idleTimeoutRaw),
    idleAction: resolveIdleAction(input.idleAction, idleGrab),
    ...probabilities,
    dialogGapSec: resolveDialogGapSec(input.dialogGapSec, input.dialogGapMin, input.dialogGapMax),
    chatEnabled: boolOr(input.chatEnabled, DEFAULT_SETTINGS.chatEnabled),
    sleepTimeMin: normalizeSleepTimeMin(input.sleepTimeMin),
    laughOnClick: boolOr(input.laughOnClick, DEFAULT_SETTINGS.laughOnClick),
    wakeMode: pickEnum(WAKE_MODE_CHOICES, input.wakeMode, DEFAULT_SETTINGS.wakeMode),
    wakeDistance: clampNumber(input.wakeDistance, 30, 60, DEFAULT_SETTINGS.wakeDistance),
    followOnWake: boolOr(input.followOnWake, DEFAULT_SETTINGS.followOnWake),
    followSeconds,
    followSpeed: clampNumber(input.followSpeed, 0.5, 2, DEFAULT_SETTINGS.followSpeed),
    walkRangeMode: normalizeWalkRangeMode(input.walkRangeMode, input.walkRangePct),
    returnAfterCatch: boolOr(input.returnAfterCatch, DEFAULT_SETTINGS.returnAfterCatch),
    punishGrab: boolOr(input.punishGrab, DEFAULT_SETTINGS.punishGrab),
    idleGrab,
    punishGrabSec: normalizeGrabSec(input.punishGrabSec),
    idleGrabSec: normalizeGrabSec(input.idleGrabSec),
    dialogWidthPct: normalizeDialogPct(
      input.dialogWidthPct,
      DIALOG_WIDTH_MIN_PCT,
      DIALOG_WIDTH_MAX_PCT,
      DEFAULT_SETTINGS.dialogWidthPct
    ),
    quietMode: boolOr(input.quietMode, DEFAULT_SETTINGS.quietMode),
    multiPetEnabled: boolOr(input.multiPetEnabled, DEFAULT_SETTINGS.multiPetEnabled),
    petCount: Math.round(
      clampNumber(input.petCount, MULTI_PET_MIN, MULTI_PET_MAX, DEFAULT_SETTINGS.petCount)
    ),
    multiSyncActions:
      options.syncActions ?? boolOr(input.multiSyncActions, DEFAULT_SETTINGS.multiSyncActions),
    multiGrab: boolOr(input.multiGrab, DEFAULT_SETTINGS.multiGrab),
  };
}

/** 读设置，兼容 S5 时代的 { scale, sleepMinutes } 与 S5.7 的 followSeconds(3–10) 老数据 */
export function loadSettings(): PetSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as LegacySettings;
    // 同步按钮独立键优先；旧数据没有独立键时兼容读取 settings 内字段。
    const rawSync = localStorage.getItem(MULTI_SYNC_KEY);
    const syncActions =
      rawSync === "1" ? true : rawSync === "0" ? false : undefined;
    const normalized = buildSettings(parsed, { loading: true, syncActions });
    // S5.19：旧滑条值首次升级时就近吸附后立即写回，之后打开设置直接显示吸附后的档位。
    saveSettings(normalized);
    return normalized;
  } catch (err) {
    console.warn("[S5.12] 读取设置失败，回退默认值", err);
    return { ...DEFAULT_SETTINGS };
  }
}

/** S5.11：写入失败（localStorage 被禁用/配额满）时返回 false，由调用方回退默认值 */
export function saveSettings(next: PetSettings): boolean {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
    // 独立键与设置对象双写：独立键用于“互不覆盖”的持久化检查，设置对象用于跨窗广播快照。
    localStorage.setItem(MULTI_SYNC_KEY, next.multiSyncActions ? "1" : "0");
    return true;
  } catch (err) {
    console.error("[S5.12] 保存设置失败", err);
    return false;
  }
}

/** 外部（如设置窗口传来的旧 payload）也统一过一遍钳制 */
export function normalizeSettings(input: Partial<PetSettings> | null | undefined): PetSettings {
  if (!input) return { ...DEFAULT_SETTINGS };
  return buildSettings(input, { loading: false });
}
