import { getVersion } from "@tauri-apps/api/app";
import { emitTo, listen } from "@tauri-apps/api/event";
import { PhysicalPosition } from "@tauri-apps/api/dpi";
import { getCurrentWindow, primaryMonitor } from "@tauri-apps/api/window";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { disable, enable, isEnabled } from "@tauri-apps/plugin-autostart";
import {
  DEFAULT_SETTINGS,
  loadSettings,
  normalizeIdleProbability,
  normalizeSettings,
  saveSettings,
  type IdleAction,
  type PetSettings,
  type WakeMode,
  type WalkRangeMode,
} from "./settings-store";
import {
  defaultDialogTexts,
  saveDialogTexts,
} from "./dialog-texts";

const win = getCurrentWindow();
const settings: PetSettings = loadSettings();
const settingsScroll = el<HTMLElement>("settings-scroll");

function el<T extends HTMLElement>(id: string): T {
  const node = document.querySelector<T>(`#${id}`);
  if (!node) throw new Error(`#${id} 不存在`);
  return node;
}

const autostartEl = el<HTMLInputElement>("autostart");
const autostartStatus = el<HTMLParagraphElement>("autostart-status");
const scaleTiers = el<HTMLDivElement>("scale-tiers");
const deScaleTiers = el<HTMLDivElement>("de-scale-tiers");
const dialogTextTiers = el<HTMLDivElement>("dialog-text-tiers");
const idleTimeoutTiers = el<HTMLDivElement>("idle-timeout-tiers");
const idleActionGroup = el<HTMLDivElement>("idle-action");
const wakeModeGroup = el<HTMLDivElement>("wake-mode");
const walkRangeModeGroup = el<HTMLDivElement>("walk-range-mode");
const dialogGapTiers = el<HTMLDivElement>("dialog-gap-tiers");
const sleepTimeTiers = el<HTMLDivElement>("sleep-time-tiers");
const punishGrabSecTiers = el<HTMLDivElement>("punish-grab-sec-tiers");
const idleGrabSecTiers = el<HTMLDivElement>("idle-grab-sec-tiers");
const idleWalkPct = el<HTMLInputElement>("idle-walk-pct");
const idleWalkPctNumber = el<HTMLInputElement>("idle-walk-pct-number");
const idleSleepPct = el<HTMLInputElement>("idle-sleep-pct");
const idleSleepPctNumber = el<HTMLInputElement>("idle-sleep-pct-number");
const idleGrabPct = el<HTMLInputElement>("idle-grab-pct");
const idleGrabPctNumber = el<HTMLInputElement>("idle-grab-pct-number");
const idleProbWarning = el<HTMLElement>("idle-prob-warning");
const wakeDistance = el<HTMLInputElement>("wake-distance");
const wakeDistanceNumber = el<HTMLInputElement>("wake-distance-number");
const followSeconds = el<HTMLInputElement>("follow-seconds");
const followSecondsNumber = el<HTMLInputElement>("follow-seconds-number");
const followSpeed = el<HTMLInputElement>("follow-speed");
const followSpeedNumber = el<HTMLInputElement>("follow-speed-number");
const dialogWidthPct = el<HTMLInputElement>("dialog-width-pct");
const dialogWidthPctNumber = el<HTMLInputElement>("dialog-width-pct-number");
const laughOnClick = el<HTMLInputElement>("laugh-on-click");
const chatEnabled = el<HTMLInputElement>("chat-enabled");
const followOnWake = el<HTMLInputElement>("follow-on-wake");
const returnAfterCatch = el<HTMLInputElement>("return-after-catch");
const punishGrab = el<HTMLInputElement>("punish-grab");
const idleGrab = el<HTMLInputElement>("idle-grab");
const quietMode = el<HTMLInputElement>("quiet-mode");
const playIntroBtn = el<HTMLButtonElement>("play-intro");
const closeSettingsBtn = el<HTMLButtonElement>("close-settings");
const restoreDefaultsBtn = el<HTMLButtonElement>("restore-defaults");
const openTextEditorBtn = el<HTMLButtonElement>("open-text-editor");
const versionEl = el<HTMLElement>("version");
const modalMask = el<HTMLDivElement>("modal-mask");
const modalTitle = el<HTMLElement>("modal-title");
const modalText = el<HTMLElement>("modal-text");
const modalCancel = el<HTMLButtonElement>("modal-cancel");
const modalConfirm = el<HTMLButtonElement>("modal-confirm");

const AUTOSTART_ON = "已加入开机启动（HKCU\\...\\CurrentVersion\\Run）";
const AUTOSTART_OFF = "未设置开机启动";

let broadcastQueue: Promise<void> = Promise.resolve();

async function broadcast(): Promise<void> {
  // S5.17：设置全局共享；多奶龙模式下每只奶龙都要收到同一份快照。
  const snapshot = { ...settings };
  const windows = await WebviewWindow.getAll();
  const labels = new Set<string>(["main"]);
  for (const item of windows) {
    if (item.label === "main" || item.label.startsWith("pet-") || item.label === "advanced") {
      labels.add(item.label);
    }
  }
  await Promise.allSettled(
    Array.from(labels).map((label) => emitTo(label, "settings-changed", snapshot))
  );
}

function commit(): void {
  if (!saveSettings(settings)) {
    // 持久化失败时回退默认值，界面同步刷新，不崩溃、不白屏
    console.error("[S5.14] 设置保存失败，回退默认值");
    Object.assign(settings, DEFAULT_SETTINGS);
    syncControls();
    broadcastQueue = broadcastQueue.then(broadcast).catch((err) => {
      console.error("[S5.14] 通知桌宠窗口失败", err);
    });
    return;
  }
  broadcastQueue = broadcastQueue.then(broadcast).catch((err) => {
    console.error("[S5.14] 通知桌宠窗口失败", err);
  });
}

function markSegment(group: HTMLElement, value: string): void {
  for (const btn of group.querySelectorAll<HTMLButtonElement>("button")) {
    btn.classList.toggle("active", btn.dataset.value === value);
  }
}

let modalResolve: ((ok: boolean) => void) | null = null;

function askConfirm(title: string, text: string, confirmLabel = "确认"): Promise<boolean> {
  return new Promise((resolve) => {
    modalResolve = resolve;
    modalTitle.textContent = title;
    modalText.textContent = text;
    modalConfirm.textContent = confirmLabel;
    modalMask.hidden = false;
    modalCancel.focus();
  });
}

function closeModal(ok: boolean): void {
  if (modalMask.hidden) return;
  modalMask.hidden = true;
  const resolve = modalResolve;
  modalResolve = null;
  resolve?.(ok);
}

modalCancel.addEventListener("click", () => closeModal(false));
modalConfirm.addEventListener("click", () => closeModal(true));
modalMask.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    event.preventDefault();
    closeModal(false);
  }
});

type SliderBinding = {
  range: HTMLInputElement;
  number: HTMLInputElement;
  min: number;
  max: number;
  step: number;
  decimals: number;
  get: () => number;
  apply: (value: number) => void;
};

const sliderBindings: SliderBinding[] = [];

function formatValue(value: number, decimals: number): string {
  return decimals > 0 ? value.toFixed(decimals) : String(Math.round(value));
}

function normalizeValue(value: number, min: number, max: number, step: number, decimals: number): number {
  if (!Number.isFinite(value)) return min;
  const clamped = Math.min(max, Math.max(min, value));
  const snapped = step > 0 ? min + Math.round((clamped - min) / step) * step : clamped;
  const rounded = Number(snapped.toFixed(decimals));
  return Math.min(max, Math.max(min, rounded));
}

function setBindingDisplay(binding: SliderBinding, value: number): void {
  const v = normalizeValue(value, binding.min, binding.max, binding.step, binding.decimals);
  binding.range.value = String(v);
  binding.number.value = formatValue(v, binding.decimals);
  binding.number.classList.remove("invalid");
  binding.number.closest(".number-box")?.classList.remove("invalid");
}

function bindSlider(binding: SliderBinding): void {
  sliderBindings.push(binding);

  const applyFromRange = (): void => {
    const v = normalizeValue(
      Number(binding.range.value),
      binding.min,
      binding.max,
      binding.step,
      binding.decimals
    );
    binding.apply(v);
    binding.number.value = formatValue(v, binding.decimals);
    binding.number.classList.remove("invalid");
    binding.number.closest(".number-box")?.classList.remove("invalid");
    commit();
  };

  const applyFromNumber = (clamp: boolean): void => {
    const raw = Number(binding.number.value);
    const box = binding.number.closest(".number-box");
    if (!Number.isFinite(raw) || binding.number.value.trim() === "") {
      if (clamp) {
        setBindingDisplay(binding, binding.get());
        binding.number.classList.add("invalid");
        box?.classList.add("invalid");
        window.setTimeout(() => {
          binding.number.classList.remove("invalid");
          box?.classList.remove("invalid");
        }, 520);
      }
      return;
    }

    const inRange = raw >= binding.min && raw <= binding.max;
    if (!inRange) {
      binding.number.classList.add("invalid");
      box?.classList.add("invalid");
      if (!clamp) return;
    } else {
      binding.number.classList.remove("invalid");
      box?.classList.remove("invalid");
    }

    const v = normalizeValue(raw, binding.min, binding.max, binding.step, binding.decimals);
    binding.range.value = String(v);
    binding.number.value = formatValue(v, binding.decimals);
    binding.apply(v);
    if (clamp && !inRange) {
      window.setTimeout(() => {
        binding.number.classList.remove("invalid");
        box?.classList.remove("invalid");
      }, 520);
    }
    commit();
  };

  binding.range.addEventListener("input", applyFromRange);
  binding.range.addEventListener("change", applyFromRange);
  binding.number.addEventListener("input", () => applyFromNumber(false));
  binding.number.addEventListener("change", () => applyFromNumber(true));
  binding.number.addEventListener("blur", () => {
    if (binding.number.classList.contains("invalid")) applyFromNumber(true);
  });
}

function syncSliders(): void {
  for (const binding of sliderBindings) {
    setBindingDisplay(binding, binding.get());
  }
}

/* ---- S5.15 依赖隐藏：不满足依赖时直接隐藏，不占行，值原样保留 ---- */
function settingRow(name: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`.setting-row[data-setting="${name}"]`);
}

function setRowHidden(row: HTMLElement | null, hidden: boolean): void {
  if (!row) return;
  row.hidden = hidden;
  row.classList.toggle("is-hidden", hidden);
  for (const control of row.querySelectorAll<HTMLInputElement | HTMLButtonElement>(
    "input, button"
  )) {
    control.disabled = false;
  }
}

function updateGroupVisibility(): void {
  for (const group of document.querySelectorAll<HTMLElement>(".settings-group")) {
    const rows = Array.from(group.querySelectorAll<HTMLElement>(".setting-row"));
    if (rows.length === 0) {
      // S5.19：只读说明行移除后，空组标题一并隐藏；关于页的 dl/details 不算空。
      const body = group.querySelector<HTMLElement>(".group-body");
      const hasContent = Boolean(body && Array.from(body.children).some((child) => !(child as HTMLElement).hidden));
      group.hidden = !hasContent;
      continue;
    }
    const anyVisible = rows.some((row) => !row.hidden);
    group.hidden = !anyVisible;
    for (const row of rows) row.classList.remove("is-first-visible");
    const firstVisible = rows.find((row) => !row.hidden);
    firstVisible?.classList.add("is-first-visible");
  }
}

let probWarningTimer = 0;

function showProbabilityWarning(text: string): void {
  idleProbWarning.textContent = text;
  idleProbWarning.hidden = false;
  window.clearTimeout(probWarningTimer);
  probWarningTimer = window.setTimeout(() => {
    idleProbWarning.hidden = true;
  }, 3600) as unknown as number;
}

function allIdleProbabilitiesZero(): boolean {
  return settings.idleWalkPct + settings.idleSleepPct + settings.idleGrabPct <= 0;
}

function applyIdleProbability(
  key: "idleWalkPct" | "idleSleepPct" | "idleGrabPct",
  value: number
): void {
  settings[key] = normalizeIdleProbability(value);
  if (!allIdleProbabilitiesZero()) return;
  settings.idleWalkPct = DEFAULT_SETTINGS.idleWalkPct;
  settings.idleSleepPct = DEFAULT_SETTINGS.idleSleepPct;
  settings.idleGrabPct = DEFAULT_SETTINGS.idleGrabPct;
  showProbabilityWarning("至少一项需大于 0%，已恢复默认 50 / 15 / 35");
  // apply 之后 bindSlider 还会写回当前输入；下一拍统一切回回退值。
  window.setTimeout(syncSliders, 0);
}

function updateDependencies(): void {
  const scrollTop = settingsScroll.scrollTop;
  const punishOn = settings.punishGrab;
  const followOn = settings.followOnWake;
  const clickOnly = settings.wakeMode === "click";
  const idleGrabOn = settings.idleGrab;
  const idleSleepOnly = settings.idleAction === "sleep";
  const randomOnly = settings.idleAction === "random";
  const quietOn = settings.quietMode;

  // 唤醒与跟随
  setRowHidden(settingRow("followSpeed"), !followOn);
  setRowHidden(settingRow("followSeconds"), !followOn);
  setRowHidden(settingRow("wakeDistance"), clickOnly);

  // 鼠标互动
  setRowHidden(settingRow("punishGrabSec"), !punishOn);
  setRowHidden(settingRow("returnAfterCatch"), punishOn);
  setRowHidden(settingRow("idleGrabSec"), !idleGrabOn);

  // 空闲行为：安静模式整组隐藏；概率只在“随机”时显示。
  const idleGroup = document.querySelector<HTMLElement>('[data-group="idle"]');
  if (idleGroup) {
    for (const row of idleGroup.querySelectorAll<HTMLElement>(".setting-row")) {
      setRowHidden(row, quietOn);
    }
    setRowHidden(settingRow("walkRangeMode"), quietOn || idleSleepOnly);
    setRowHidden(settingRow("idleTimeoutSec"), quietOn);
    setRowHidden(settingRow("idleAction"), quietOn);
    setRowHidden(settingRow("idleWalkPct"), quietOn || !randomOnly);
    setRowHidden(settingRow("idleSleepPct"), quietOn || !randomOnly);
    setRowHidden(settingRow("idleGrabPct"), quietOn || !randomOnly || !idleGrabOn);
  }
  if (quietOn || !randomOnly) idleProbWarning.hidden = true;

  // S5.16：关闭空闲形态抢鼠标时，隐藏“仅拖动鼠标”选项（不置灰、不占位）。
  const dragOption = idleActionGroup.querySelector<HTMLButtonElement>('[data-value="drag"]');
  if (dragOption) dragOption.hidden = !idleGrabOn;

  // 安静模式开启时整组隐藏鼠标互动
  const mouseGroup = document.querySelector<HTMLElement>('[data-group="mouse"]');
  if (mouseGroup) {
    for (const row of mouseGroup.querySelectorAll<HTMLElement>(".setting-row")) {
      setRowHidden(row, quietOn);
    }
    // 整组恢复显示时，不能让依赖隐藏项跟着一起出现；按各自依赖再收敛一次。
    setRowHidden(settingRow("punishGrabSec"), quietOn || !punishOn);
    setRowHidden(settingRow("idleGrabSec"), quietOn || !idleGrabOn);
  }

  updateGroupVisibility();
  const maxTop = Math.max(0, settingsScroll.scrollHeight - settingsScroll.clientHeight);
  settingsScroll.scrollTop = Math.min(scrollTop, maxTop);
}

function syncControls(): void {
  markSegment(scaleTiers, String(settings.scale));
  markSegment(deScaleTiers, String(settings.deScale));
  markSegment(dialogTextTiers, String(settings.dialogTextPct));
  markSegment(idleTimeoutTiers, String(settings.idleTimeoutSec));
  markSegment(idleActionGroup, settings.idleAction);
  markSegment(wakeModeGroup, settings.wakeMode);
  markSegment(walkRangeModeGroup, settings.walkRangeMode);
  markSegment(dialogGapTiers, String(settings.dialogGapSec));
  markSegment(sleepTimeTiers, String(settings.sleepTimeMin));
  markSegment(punishGrabSecTiers, String(settings.punishGrabSec));
  markSegment(idleGrabSecTiers, String(settings.idleGrabSec));

  syncSliders();

  laughOnClick.checked = settings.laughOnClick;
  chatEnabled.checked = settings.chatEnabled;
  followOnWake.checked = settings.followOnWake;
  returnAfterCatch.checked = settings.returnAfterCatch;
  punishGrab.checked = settings.punishGrab;
  idleGrab.checked = settings.idleGrab;
  quietMode.checked = settings.quietMode;

  updateDependencies();
}

function bindTier(
  group: HTMLElement,
  apply: (raw: string) => void
): void {
  group.addEventListener("click", (event) => {
    const btn = (event.target as HTMLElement).closest<HTMLButtonElement>("button");
    if (!btn || btn.hidden) return;
    const raw = btn.dataset.value;
    if (raw === undefined) return;
    apply(raw);
    syncControls();
    commit();
  });
}

// ---- 开机自启（外部系统项，不属于 PetSettings） ----
function setStatus(text: string, isError = false): void {
  autostartStatus.textContent = text;
  autostartStatus.classList.toggle("error", isError);
}

async function refreshAutostart(): Promise<void> {
  try {
    const on = await isEnabled();
    autostartEl.checked = on;
    setStatus(on ? AUTOSTART_ON : AUTOSTART_OFF);
  } catch (err) {
    setStatus(`读取自启状态失败：${String(err)}`, true);
  }
}

autostartEl.addEventListener("change", async () => {
  const want = autostartEl.checked;
  autostartEl.disabled = true;
  setStatus("正在写入…");
  try {
    if (want) await enable();
    else await disable();
    const actual = await isEnabled();
    autostartEl.checked = actual;
    setStatus(actual ? AUTOSTART_ON : AUTOSTART_OFF);
  } catch (err) {
    autostartEl.checked = !want;
    setStatus(`操作失败：${String(err)}`, true);
  } finally {
    autostartEl.disabled = false;
  }
});

// ---- 外观：三组档位 ----
bindTier(scaleTiers, (raw) => {
  settings.scale = Number(raw);
});
bindTier(deScaleTiers, (raw) => {
  settings.deScale = Number(raw);
});
bindTier(dialogTextTiers, (raw) => {
  settings.dialogTextPct = Number(raw);
});

// ---- 空闲行为：档位 + 概率 ----
bindTier(idleTimeoutTiers, (raw) => {
  settings.idleTimeoutSec = Number(raw);
});

idleActionGroup.addEventListener("click", (event) => {
  const btn = (event.target as HTMLElement).closest<HTMLButtonElement>("button");
  if (!btn || btn.hidden) return;
  settings.idleAction = (btn.dataset.value ?? "random") as IdleAction;
  markSegment(idleActionGroup, settings.idleAction);
  updateDependencies();
  commit();
});

bindSlider({
  range: idleWalkPct,
  number: idleWalkPctNumber,
  min: 0,
  max: 100,
  step: 5,
  decimals: 0,
  get: () => settings.idleWalkPct,
  apply: (v) => applyIdleProbability("idleWalkPct", v),
});

bindSlider({
  range: idleSleepPct,
  number: idleSleepPctNumber,
  min: 0,
  max: 100,
  step: 5,
  decimals: 0,
  get: () => settings.idleSleepPct,
  apply: (v) => applyIdleProbability("idleSleepPct", v),
});

bindSlider({
  range: idleGrabPct,
  number: idleGrabPctNumber,
  min: 0,
  max: 100,
  step: 5,
  decimals: 0,
  get: () => settings.idleGrabPct,
  apply: (v) => applyIdleProbability("idleGrabPct", v),
});

// ---- 散步范围 ----
walkRangeModeGroup.addEventListener("click", (event) => {
  const btn = (event.target as HTMLElement).closest<HTMLButtonElement>("button");
  if (!btn) return;
  settings.walkRangeMode = (btn.dataset.value ?? "full") as WalkRangeMode;
  markSegment(walkRangeModeGroup, settings.walkRangeMode);
  commit();
});

// ---- 对话 ----
bindTier(dialogGapTiers, (raw) => {
  settings.dialogGapSec = Number(raw);
});

chatEnabled.addEventListener("change", () => {
  settings.chatEnabled = chatEnabled.checked;
  commit();
});

bindSlider({
  range: dialogWidthPct,
  number: dialogWidthPctNumber,
  min: 60,
  max: 140,
  step: 5,
  decimals: 0,
  get: () => settings.dialogWidthPct,
  apply: (v) => {
    settings.dialogWidthPct = Math.min(140, Math.max(60, Math.round(v / 5) * 5));
  },
});

// ---- 唤醒与跟随 ----
bindTier(sleepTimeTiers, (raw) => {
  settings.sleepTimeMin = Number(raw);
});

wakeModeGroup.addEventListener("click", (event) => {
  const btn = (event.target as HTMLElement).closest<HTMLButtonElement>("button");
  if (!btn) return;
  settings.wakeMode = (btn.dataset.value ?? "both") as WakeMode;
  markSegment(wakeModeGroup, settings.wakeMode);
  updateDependencies();
  commit();
});

bindSlider({
  range: wakeDistance,
  number: wakeDistanceNumber,
  min: 30,
  max: 60,
  step: 1,
  decimals: 0,
  get: () => settings.wakeDistance,
  apply: (v) => {
    settings.wakeDistance = Math.min(60, Math.max(30, Math.round(v)));
  },
});

bindSlider({
  range: followSpeed,
  number: followSpeedNumber,
  min: 0.5,
  max: 2,
  step: 0.1,
  decimals: 1,
  get: () => settings.followSpeed,
  apply: (v) => {
    settings.followSpeed = Math.min(2, Math.max(0.5, Math.round(v * 10) / 10));
  },
});

bindSlider({
  range: followSeconds,
  number: followSecondsNumber,
  min: 2,
  max: 5,
  step: 1,
  decimals: 0,
  get: () => settings.followSeconds,
  apply: (v) => {
    settings.followSeconds = Math.min(5, Math.max(2, Math.round(v)));
  },
});

// ---- 鼠标互动：两档时长 ----
bindTier(punishGrabSecTiers, (raw) => {
  settings.punishGrabSec = Number(raw);
});
bindTier(idleGrabSecTiers, (raw) => {
  settings.idleGrabSec = Number(raw);
});

// ---- 开关 ----
laughOnClick.addEventListener("change", () => {
  settings.laughOnClick = laughOnClick.checked;
  commit();
});

followOnWake.addEventListener("change", () => {
  settings.followOnWake = followOnWake.checked;
  updateDependencies();
  commit();
});

returnAfterCatch.addEventListener("change", () => {
  if (returnAfterCatch.disabled) return;
  settings.returnAfterCatch = returnAfterCatch.checked;
  commit();
});

punishGrab.addEventListener("change", () => {
  settings.punishGrab = punishGrab.checked;
  updateDependencies();
  commit();
});

idleGrab.addEventListener("change", () => {
  settings.idleGrab = idleGrab.checked;
  if (!settings.idleGrab && settings.idleAction === "drag") {
    settings.idleAction = "random";
    markSegment(idleActionGroup, settings.idleAction);
    console.info("[S5.19] idleGrab 关闭，空闲行为由“仅拖动鼠标”回退为“随机”");
  }
  if (!settings.idleGrab && settings.idleWalkPct + settings.idleSleepPct <= 0) {
    settings.idleWalkPct = DEFAULT_SETTINGS.idleWalkPct;
    settings.idleSleepPct = DEFAULT_SETTINGS.idleSleepPct;
    showProbabilityWarning("关闭偷鼠标后，走路与睡觉至少一项需大于 0%，已恢复默认 50 / 15");
  }
  syncSliders();
  updateDependencies();
  commit();
});

quietMode.addEventListener("change", () => {
  settings.quietMode = quietMode.checked;
  updateDependencies();
  commit();
});

playIntroBtn.addEventListener("click", () => {
  void emitTo("main", "start-intro", {}).catch((err) => {
    console.error("[S5.14] 通知立即播放自我介绍失败", err);
  });
});

// ---- S5.16：恢复默认设置（设置项 + 文本 + 安静模式） ----
async function restoreAllDefaults(): Promise<void> {
  const ok = await askConfirm(
    "恢复默认设置？",
    "所有设置、自定义文字和安静模式都会回到默认，多奶龙会关闭；此操作不可撤销。\n" +
      "自我介绍不会重播，奶龙的位置也不会变。",
    "确认恢复"
  );
  if (!ok) return;

  const wasMulti = settings.multiPetEnabled;
  Object.assign(settings, DEFAULT_SETTINGS);
  if (wasMulti) {
    // 恢复默认要求立即释放指针、不播收尾；普通关闭多奶龙开关允许主奶龙拖完本轮。
    void emitTo("main", "restore-defaults-force-multi-off", {}).catch(() => {
      /* 主窗未就绪时忽略 */
    });
  }
  syncControls();
  commit();

  const texts = defaultDialogTexts();
  const saved = saveDialogTexts(texts);
  if (!saved) {
    console.error("[S5.16] 恢复默认设置时保存文本失败");
  }
  void emitTo("main", "texts-changed", texts).catch((err) => {
    console.error("[S5.16] 通知主窗恢复默认文本失败", err);
  });
  void emitTo("texts", "texts-changed", texts).catch(() => {
    /* 二级窗口未打开时忽略 */
  });
  console.info("[S5.19] 恢复默认设置完成：设置项 + 文本 + 安静模式");
}

restoreDefaultsBtn.addEventListener("click", () => {
  void restoreAllDefaults();
});

// ---- S5.17：高级选项 -> 多奶龙 + 文本自定义入口 ----
async function openAdvanced(): Promise<void> {
  try {
    const win = await WebviewWindow.getByLabel("advanced");
    if (!win) {
      console.error("[S5.17] advanced 窗口不存在");
      return;
    }
    await win.show();
    await win.unminimize();
    const monitor = await primaryMonitor();
    const size = await win.outerSize();
    if (monitor) {
      const wa = monitor.workArea;
      const x = wa.position.x + Math.round((wa.size.width - size.width) / 2);
      const y = wa.position.y + Math.round((wa.size.height - size.height) / 2);
      await win.setPosition(
        new PhysicalPosition(
          Math.max(wa.position.x, Math.min(wa.position.x + wa.size.width - size.width, x)),
          Math.max(wa.position.y, Math.min(wa.position.y + wa.size.height - size.height, y))
        )
      );
    }
    await win.setFocus();
  } catch (err) {
    console.error("[S5.17] 打开高级选项窗口失败", err);
  }
}

openTextEditorBtn.addEventListener("click", () => {
  void openAdvanced();
});

// S5.23：关于页折叠区不持久化，关闭/隐藏设置时恢复收起
function collapseAboutDetails(): void {
  for (const details of document.querySelectorAll<HTMLDetailsElement>("#group-about details")) {
    details.open = false;
  }
}

closeSettingsBtn.addEventListener("click", () => {
  collapseAboutDetails();
  void win.hide();
});

// 关闭设置窗 -> 隐藏，不销毁（避免反复重建 WebView）
void win.onCloseRequested(async (event) => {
  event.preventDefault();
  collapseAboutDetails();
  await win.hide();
});

// 兜底：被其他路径隐藏（如游戏开始）时也恢复收起
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") collapseAboutDetails();
});

// 分组折叠：默认全部展开；状态只保存在当前 DOM，不写入 localStorage
for (const section of document.querySelectorAll<HTMLElement>(".settings-group")) {
  const header = section.querySelector<HTMLButtonElement>(".group-header");
  if (!header) continue;
  header.addEventListener("click", () => {
    const collapsed = section.classList.toggle("collapsed");
    header.setAttribute("aria-expanded", String(!collapsed));
  });
}

syncControls();
void refreshAutostart();

// 右键菜单 / 托盘切换安静模式时，主窗把最新快照广播回来
void listen<PetSettings>("settings-changed", (event) => {
  Object.assign(settings, normalizeSettings(event.payload));
  syncControls();
});

void (async () => {
  try {
    versionEl.textContent = `v${await getVersion()}`;
  } catch {
    versionEl.textContent = "v1.2.3";
  }
})();
