import { emitTo, listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { PhysicalPosition } from "@tauri-apps/api/dpi";
import { getCurrentWindow, primaryMonitor } from "@tauri-apps/api/window";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { UNINSTALL_ENABLED } from "./uninstall-config";
import {
  DEFAULT_SETTINGS,
  loadSettings,
  normalizeSettings,
  saveSettings,
  MULTI_PET_MIN,
  MULTI_PET_MAX,
  type PetSettings,
} from "./settings-store";

const win = getCurrentWindow();
const settings: PetSettings = loadSettings();

function el<T extends HTMLElement>(id: string): T {
  const node = document.querySelector<T>(`#${id}`);
  if (!node) throw new Error(`#${id} 不存在`);
  return node;
}

const enabledEl = el<HTMLInputElement>("multi-pet-enabled");
const countRow = el<HTMLDivElement>("multi-pet-count-row");
const countEl = el<HTMLInputElement>("multi-pet-count");
const syncRow = el<HTMLDivElement>("multi-sync-row");
const syncEl = el<HTMLInputElement>("multi-sync-actions");
const multiGrabRow = el<HTMLDivElement>("multi-grab-row");
const multiGrabEl = el<HTMLInputElement>("multi-grab");
const perfRow = el<HTMLElement>("multi-pet-perf");
const openTextEditorBtn = el<HTMLButtonElement>("open-text-editor");
const closeBtn = el<HTMLButtonElement>("close-advanced");
const dangerSection = document.querySelector<HTMLElement>('[data-group="danger"]');
const uninstallBtn = document.querySelector<HTMLButtonElement>("#uninstall-pet");
const uninstallStatus = document.querySelector<HTMLParagraphElement>("#uninstall-status");

let broadcastQueue: Promise<void> = Promise.resolve();

async function broadcast(): Promise<void> {
  const snapshot = { ...settings };
  const windows = await WebviewWindow.getAll();
  const labels = new Set<string>(["main"]);
  for (const item of windows) {
    if (
      item.label === "main" ||
      item.label.startsWith("pet-") ||
      item.label === "settings" ||
      item.label === "advanced"
    ) {
      labels.add(item.label);
    }
  }
  await Promise.allSettled(
    Array.from(labels).map((label) => emitTo(label, "settings-changed", snapshot))
  );
}

function commit(): void {
  if (!saveSettings(settings)) {
    console.error("[S5.17] 多奶龙设置保存失败");
    return;
  }
  broadcastQueue = broadcastQueue.then(broadcast).catch((err) => {
    console.error("[S5.17] 通知奶龙窗口失败", err);
  });
}

function clampCount(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_SETTINGS.petCount;
  return Math.min(MULTI_PET_MAX, Math.max(MULTI_PET_MIN, Math.round(n)));
}

function syncControls(): void {
  enabledEl.checked = settings.multiPetEnabled;
  countEl.value = String(clampCount(settings.petCount));
  syncEl.checked = settings.multiSyncActions;
  multiGrabEl.checked = settings.multiGrab;
  countRow.hidden = !settings.multiPetEnabled;
  countEl.disabled = !settings.multiPetEnabled;
  // 多奶龙关闭时隐藏同步按钮与“偷偷拖拽鼠标”，但保留当前值；再次开启时恢复显示原值。
  syncRow.hidden = !settings.multiPetEnabled;
  syncEl.disabled = !settings.multiPetEnabled;
  multiGrabRow.hidden = !settings.multiPetEnabled;
  multiGrabEl.disabled = !settings.multiPetEnabled;
  perfRow.hidden = !(settings.multiPetEnabled && clampCount(settings.petCount) > 5);
}

enabledEl.addEventListener("change", () => {
  settings.multiPetEnabled = enabledEl.checked;
  syncControls();
  commit();
});

syncEl.addEventListener("change", () => {
  settings.multiSyncActions = syncEl.checked;
  commit();
});

multiGrabEl.addEventListener("change", () => {
  settings.multiGrab = multiGrabEl.checked;
  commit();
});

countEl.addEventListener("input", () => {
  const raw = Number(countEl.value);
  if (!Number.isFinite(raw)) return;
  const next = clampCount(raw);
  settings.petCount = next;
  perfRow.hidden = !(settings.multiPetEnabled && next > 5);
  commit();
});

countEl.addEventListener("change", () => {
  const next = clampCount(countEl.value);
  settings.petCount = next;
  countEl.value = String(next);
  syncControls();
  commit();
});

async function openTextEditor(): Promise<void> {
  try {
    const editor = await WebviewWindow.getByLabel("texts");
    if (!editor) {
      console.error("[S5.17] texts 窗口不存在");
      return;
    }
    await editor.show();
    await editor.unminimize();
    const monitor = await primaryMonitor();
    const size = await editor.outerSize();
    if (monitor) {
      const wa = monitor.workArea;
      const x = wa.position.x + Math.round((wa.size.width - size.width) / 2);
      const y = wa.position.y + Math.round((wa.size.height - size.height) / 2);
      await editor.setPosition(
        new PhysicalPosition(
          Math.max(wa.position.x, Math.min(wa.position.x + wa.size.width - size.width, x)),
          Math.max(wa.position.y, Math.min(wa.position.y + wa.size.height - size.height, y))
        )
      );
    }
    await editor.setFocus();
  } catch (err) {
    console.error("[S5.17] 打开文本自定义窗口失败", err);
  }
}

openTextEditorBtn.addEventListener("click", () => {
  void openTextEditor();
});

interface UninstallResult {
  started: boolean;
  canceled: boolean;
  message: string;
}

async function uninstallPet(): Promise<void> {
  if (!UNINSTALL_ENABLED || !uninstallBtn) return;
  uninstallBtn.disabled = true;
  let started = false;
  if (uninstallStatus) {
    uninstallStatus.hidden = true;
    uninstallStatus.textContent = "";
  }

  try {
    const result = await invoke<UninstallResult>("uninstall_begin");
    started = result.started;
    if (!result.started && uninstallStatus) {
      uninstallStatus.textContent = result.message || "已取消卸载";
      uninstallStatus.hidden = false;
    }
    // started 后由 Rust 启动独立进度进程并退出主进程；这里不再改 UI，避免退出前闪烁。
  } catch (error) {
    if (uninstallStatus) {
      uninstallStatus.textContent =
        error instanceof Error ? error.message : String(error);
      uninstallStatus.hidden = false;
    }
  } finally {
    if (!started && uninstallBtn) uninstallBtn.disabled = false;
  }
}

if (!UNINSTALL_ENABLED) {
  if (dangerSection) dangerSection.hidden = true;
  if (uninstallBtn) uninstallBtn.disabled = true;
}

uninstallBtn?.addEventListener("click", () => {
  void uninstallPet();
});

closeBtn.addEventListener("click", () => {
  void win.hide();
});

void win.onCloseRequested(async (event) => {
  event.preventDefault();
  await win.hide();
});

// 分组折叠与设置页一致，仅当前 DOM 状态，不持久化。
for (const section of document.querySelectorAll<HTMLElement>(".settings-group")) {
  const header = section.querySelector<HTMLButtonElement>(".group-header");
  if (!header) continue;
  header.addEventListener("click", () => {
    const collapsed = section.classList.toggle("collapsed");
    header.setAttribute("aria-expanded", String(!collapsed));
  });
}

void listen<PetSettings>("settings-changed", (event) => {
  Object.assign(settings, normalizeSettings(event.payload));
  syncControls();
});

syncControls();
