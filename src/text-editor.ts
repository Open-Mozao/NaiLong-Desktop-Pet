import { emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  DIALOG_TEXT_GROUPS,
  LOCKED_STANDING_INSERT_INDEX,
  LOCKED_STANDING_TEXT,
  TEXT_GROUP_MAX,
  TEXT_GROUP_MIN,
  TEXT_MAX_LENGTH,
  defaultDialogTexts,
  loadDialogTexts,
  normalizeEditableTexts,
  saveDialogTexts,
  specialStandingDisplayIndex,
  type DialogTexts,
  type DialogTextGroup,
} from "./dialog-texts";

const win = getCurrentWindow();
const groupsEl = el<HTMLDivElement>("groups");
const errorEl = el<HTMLDivElement>("text-error");
const dirtyEl = el<HTMLElement>("dirty-state");
const resetAllBtn = el<HTMLButtonElement>("reset-all");
const saveBtn = el<HTMLButtonElement>("save-texts");
const closeBtn = el<HTMLButtonElement>("close-texts");
const textScroll = el<HTMLElement>("text-scroll");
const modalMask = el<HTMLDivElement>("text-modal");
const modalTitle = el<HTMLElement>("text-modal-title");
const modalBody = el<HTMLElement>("text-modal-body");
const modalCancel = el<HTMLButtonElement>("text-modal-cancel");
const modalOk = el<HTMLButtonElement>("text-modal-ok");

function el<T extends HTMLElement>(id: string): T {
  const node = document.querySelector<T>(`#${id}`);
  if (!node) throw new Error(`#${id} 不存在`);
  return node;
}

let current: DialogTexts = loadDialogTexts();
let dirty = false;
const inputs = new Map<DialogTextGroup, HTMLTextAreaElement[]>();

function setStatus(text: string, kind: "clean" | "dirty" | "error" = "clean"): void {
  dirtyEl.textContent = text;
  dirtyEl.classList.toggle("dirty", kind === "dirty");
  dirtyEl.classList.toggle("error", kind === "error");
}

function showError(text: string): void {
  errorEl.textContent = text;
  errorEl.hidden = false;
}

function clearError(): void {
  errorEl.textContent = "";
  errorEl.hidden = true;
}

function markDirty(): void {
  dirty = true;
  setStatus("有未保存修改", "dirty");
}

function updateCount(ta: HTMLTextAreaElement, counter: HTMLElement): void {
  counter.textContent = `${ta.value.length}/${TEXT_MAX_LENGTH}`;
}

function addNote(container: HTMLElement, text: string): void {
  const p = document.createElement("p");
  p.className = "text-note";
  p.textContent = text;
  container.appendChild(p);
}

function groupCountText(key: DialogTextGroup): string {
  const n = current[key].length;
  return key === "standing" ? `${n} 条可编辑 + 1 锁定` : `${n} 条`;
}

function syncDomToCurrent(): void {
  for (const [key, list] of inputs.entries()) {
    current[key] = list.map((ta) => ta.value);
  }
}

function makeEditableRow(
  key: DialogTextGroup,
  editableIndex: number,
  displayNumber: number
): HTMLDivElement {
  const row = document.createElement("div");
  row.className = "text-row";
  row.dataset.index = String(editableIndex);
  row.dataset.displayIndex = String(displayNumber - 1);

  const index = document.createElement("span");
  index.className = "text-index";
  index.textContent = String(displayNumber);

  const wrap = document.createElement("div");
  wrap.className = "text-input-wrap";
  const ta = document.createElement("textarea");
  ta.className = "text-input";
  ta.rows = 2;
  ta.maxLength = TEXT_MAX_LENGTH;
  ta.spellcheck = false;
  ta.value = current[key][editableIndex] ?? "";
  ta.setAttribute("aria-label", `${labelOf(key)}第 ${displayNumber} 条`);

  const meta = document.createElement("div");
  meta.className = "text-meta";
  const note = document.createElement("span");
  const counter = document.createElement("span");
  counter.className = "char-count";
  updateCount(ta, counter);

  ta.addEventListener("input", () => {
    updateCount(ta, counter);
    markDirty();
    clearError();
  });
  ta.addEventListener("beforeinput", (event) => {
    const data = (event as InputEvent).data;
    if (!data) return;
    const start = ta.selectionStart ?? 0;
    const end = ta.selectionEnd ?? 0;
    const nextLength = ta.value.length - (end - start) + data.length;
    if (nextLength > TEXT_MAX_LENGTH) {
      event.preventDefault();
      note.textContent = `最多 ${TEXT_MAX_LENGTH} 个字符，超出部分未输入。`;
      note.classList.add("invalid-note");
      setStatus("有未保存修改", "dirty");
    }
  });
  ta.addEventListener("paste", (event) => {
    const text = event.clipboardData?.getData("text") ?? "";
    const start = ta.selectionStart ?? 0;
    const end = ta.selectionEnd ?? 0;
    const nextLength = ta.value.length - (end - start) + text.length;
    if (nextLength > TEXT_MAX_LENGTH) {
      event.preventDefault();
      note.textContent = `最多 ${TEXT_MAX_LENGTH} 个字符，粘贴内容过长，未写入。`;
      note.classList.add("invalid-note");
      setStatus("有未保存修改", "dirty");
    }
  });

  const specialIndex = key === "standing" ? specialStandingDisplayIndex(current.standing) : null;
  if (specialIndex !== null && displayNumber - 1 === specialIndex) {
    note.textContent = "此条点击会触发连续大笑，行为不随文本改变。";
  }
  meta.append(note, counter);

  const del = document.createElement("button");
  del.type = "button";
  del.className = "text-delete";
  del.textContent = "删除";
  const canDelete = current[key].length > TEXT_GROUP_MIN;
  del.disabled = !canDelete;
  del.title = canDelete ? `删除${labelOf(key)}第 ${displayNumber} 条` : "每组至少保留 1 条可编辑文本";
  del.addEventListener("click", () => {
    void requestDelete(key, editableIndex);
  });

  wrap.append(ta, meta);
  row.append(index, wrap, del);
  return row;
}

function makeLockedRow(displayNumber: number): HTMLDivElement {
  const row = document.createElement("div");
  row.className = "text-row locked";
  row.dataset.locked = "1";

  const index = document.createElement("span");
  index.className = "text-index";
  index.textContent = String(displayNumber);

  const wrap = document.createElement("div");
  wrap.className = "text-input-wrap";
  const ta = document.createElement("textarea");
  ta.className = "text-input";
  ta.rows = 2;
  ta.value = LOCKED_STANDING_TEXT;
  ta.disabled = true;
  ta.readOnly = true;
  ta.tabIndex = -1;
  ta.classList.add("locked");
  // 按 S5.16b：锁定项不附加注释、提示或悬浮说明；只以灰色输入框呈现。
  ta.removeAttribute("title");
  wrap.append(ta);

  row.append(index, wrap);
  return row;
}

function labelOf(key: DialogTextGroup): string {
  return DIALOG_TEXT_GROUPS.find((g) => g.key === key)?.label ?? key;
}

function buildGroup(info: (typeof DIALOG_TEXT_GROUPS)[number]): HTMLElement {
  const section = document.createElement("section");
  section.className = "text-group";
  section.dataset.group = info.key;

  const header = document.createElement("div");
  header.className = "text-group-header";
  const titleWrap = document.createElement("div");
  titleWrap.className = "text-group-title";
  const h2 = document.createElement("h2");
  h2.textContent = info.label;
  const count = document.createElement("span");
  count.className = "text-count";
  count.textContent = groupCountText(info.key);
  titleWrap.append(h2, count);
  const reset = document.createElement("button");
  reset.type = "button";
  reset.className = "group-reset";
  reset.textContent = "恢复本组默认";
  reset.addEventListener("click", () => {
    void resetGroup(info.key);
  });
  header.append(titleWrap, reset);
  section.appendChild(header);

  const body = document.createElement("div");
  body.className = "text-group-body";
  if (info.note) addNote(body, info.note);

  const values = current[info.key];
  const list: HTMLTextAreaElement[] = [];
  const lockedAt = info.key === "standing"
    ? Math.min(LOCKED_STANDING_INSERT_INDEX, values.length)
    : -1;

  for (let i = 0; i < values.length; i += 1) {
    if (info.key === "standing" && i === lockedAt) {
      body.appendChild(makeLockedRow(i + 1));
    }
    const displayNumber = info.key === "standing" && i >= lockedAt ? i + 2 : i + 1;
    const row = makeEditableRow(info.key, i, displayNumber);
    body.appendChild(row);
    list.push(row.querySelector<HTMLTextAreaElement>(".text-input")!);
  }
  if (info.key === "standing" && lockedAt === values.length) {
    body.appendChild(makeLockedRow(values.length + 1));
  }

  const add = document.createElement("button");
  add.type = "button";
  add.className = "text-add";
  add.textContent = "添加一条";
  const canAdd = values.length < TEXT_GROUP_MAX;
  add.disabled = !canAdd;
  add.title = canAdd ? `在${info.label}组末尾添加一条` : `每组最多 ${TEXT_GROUP_MAX} 条可编辑文本`;
  add.addEventListener("click", () => {
    void addLine(info.key);
  });
  body.appendChild(add);

  inputs.set(info.key, list);
  section.appendChild(body);
  return section;
}

function render(preserveScroll = true): void {
  const top = preserveScroll ? textScroll.scrollTop : 0;
  groupsEl.replaceChildren();
  inputs.clear();
  for (const info of DIALOG_TEXT_GROUPS) {
    groupsEl.appendChild(buildGroup(info));
  }
  if (preserveScroll) textScroll.scrollTop = top;
}

function focusLast(key: DialogTextGroup): void {
  const section = groupsEl.querySelector<HTMLElement>(`[data-group="${key}"]`);
  const list = section?.querySelectorAll<HTMLTextAreaElement>(".text-input:not([disabled])");
  const last = list?.[list.length - 1];
  last?.focus();
  last?.scrollIntoView({ block: "nearest" });
}

function applyTexts(texts: DialogTexts, status = "已同步"): void {
  current = normalizeEditableTexts(texts);
  render();
  dirty = false;
  setStatus(status);
  clearError();
}

function collect(): DialogTexts | null {
  const next = {} as DialogTexts;
  let firstInvalid: HTMLTextAreaElement | null = null;
  let emptyGroup = false;

  for (const info of DIALOG_TEXT_GROUPS) {
    const list = inputs.get(info.key) ?? [];
    const values: string[] = [];
    for (const ta of list) {
      const value = ta.value.replace(/\s*\r?\n\s*/g, " ").replace(/\s+/g, " ").trim();
      ta.classList.remove("invalid");
      if (!value) {
        ta.classList.add("invalid");
        if (!firstInvalid) firstInvalid = ta;
        continue;
      }
      if (value.length > TEXT_MAX_LENGTH) {
        ta.classList.add("invalid");
        if (!firstInvalid) firstInvalid = ta;
        continue;
      }
      values.push(value);
    }
    if (!values.length) emptyGroup = true;
    next[info.key] = values;
  }

  if (firstInvalid || emptyGroup) {
    showError(
      emptyGroup
        ? "每组至少保留 1 条可编辑文本。"
        : "有空白或超长文本，已高亮；请补全后再保存。"
    );
    setStatus("保存失败", "error");
    firstInvalid?.focus();
    return null;
  }
  return next;
}

function save(): boolean {
  const next = collect();
  if (!next) return false;
  if (!saveDialogTexts(next)) {
    showError("写入持久化失败，文本未保存。");
    setStatus("保存失败", "error");
    return false;
  }
  current = normalizeEditableTexts(next);
  render();
  dirty = false;
  setStatus("已保存");
  clearError();
  void emitTo("main", "texts-changed", current).catch((err) => {
    console.error("[S5.16] 通知主窗文本更新失败", err);
  });
  console.info("[S5.16b] dialog texts saved");
  return true;
}

async function addLine(key: DialogTextGroup): Promise<void> {
  syncDomToCurrent();
  if (current[key].length >= TEXT_GROUP_MAX) return;
  current[key].push("");
  render();
  markDirty();
  clearError();
  focusLast(key);
}

async function requestDelete(key: DialogTextGroup, index: number): Promise<void> {
  syncDomToCurrent();
  if (current[key].length <= TEXT_GROUP_MIN) return;
  const lockedAt = key === "standing"
    ? Math.min(LOCKED_STANDING_INSERT_INDEX, current[key].length)
    : -1;
  const displayNumber = key === "standing" && index >= lockedAt ? index + 2 : index + 1;
  const ok = await askConfirm(
    "删除这条文本？",
    `将从${labelOf(key)}组删除第 ${displayNumber} 条可编辑文本；点击保存后才会写入。\n` +
      "删除后仍可在保存前取消。",
    "删除"
  );
  if (!ok) return;
  current[key].splice(index, 1);
  render();
  markDirty();
  clearError();
}

async function resetGroup(key: DialogTextGroup): Promise<void> {
  syncDomToCurrent();
  const ok = await askConfirm(
    "恢复本组默认？",
    `将把${labelOf(key)}组恢复为默认条目列表；自定义增删的文本条目将一并恢复为默认。\n` +
      "保存前仍可取消。",
    "恢复本组默认"
  );
  if (!ok) return;
  current[key] = defaultDialogTexts()[key].slice();
  render();
  markDirty();
  clearError();
  console.info(`[S5.16b] reset group defaults: ${key}`);
}

function resetAll(): void {
  current = defaultDialogTexts();
  render();
  dirty = true;
  setStatus("有未保存修改", "dirty");
  clearError();
}

let modalResolve: ((ok: boolean) => void) | null = null;

function askConfirm(title: string, text: string, okLabel = "确认"): Promise<boolean> {
  return new Promise((resolve) => {
    modalResolve = resolve;
    modalTitle.textContent = title;
    modalBody.textContent = text;
    modalOk.textContent = okLabel;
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
modalOk.addEventListener("click", () => closeModal(true));
modalMask.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    event.preventDefault();
    closeModal(false);
  }
});

async function requestClose(): Promise<void> {
  if (dirty) {
    const ok = await askConfirm(
      "有未保存修改，是否放弃？",
      "关闭后本次修改不会保存；已保存的文本不受影响。",
      "放弃修改"
    );
    if (!ok) return;
    applyTexts(current, "已放弃未保存修改");
  }
  await win.hide();
}

saveBtn.addEventListener("click", () => {
  save();
});

resetAllBtn.addEventListener("click", () => {
  void (async () => {
    const ok = await askConfirm(
      "恢复全部文本默认？",
      "仅恢复全部可编辑文本组为默认条目列表，不恢复设置项；自定义增删的文本条目将一并恢复为默认。\n" +
        "此操作在保存前仍可取消。",
      "恢复全部文本"
    );
    if (!ok) return;
    resetAll();
  })();
});

closeBtn.addEventListener("click", () => {
  void requestClose();
});

void win.onCloseRequested(async (event) => {
  event.preventDefault();
  await requestClose();
});

// 主设置“恢复默认设置”时，二级窗口若打开，立即同步刷新。
void listen<DialogTexts>("texts-changed", (event) => {
  applyTexts(event.payload, "已按主设置同步刷新");
});

render(false);
setStatus("未修改");

// Agent 自检接口：不参与用户交互，只暴露只读状态与常用测试动作。
(window as unknown as Record<string, unknown>).__texts = {
  groups: () => DIALOG_TEXT_GROUPS.map((g) => ({ ...g })),
  counts: () =>
    Object.fromEntries(DIALOG_TEXT_GROUPS.map((g) => [g.key, inputs.get(g.key)?.length ?? 0])),
  values: () => current,
  dirty: () => dirty,
  inputCount: () => Array.from(inputs.values()).reduce((n, list) => n + list.length, 0),
  locked: () => {
    const row = groupsEl.querySelector<HTMLElement>(".text-row.locked");
    const ta = row?.querySelector<HTMLTextAreaElement>("textarea");
    return ta ? [ta.disabled] : [];
  },
  set: (key: DialogTextGroup, index: number, value: string) => {
    const ta = inputs.get(key)?.[index];
    if (!ta || ta.disabled) return false;
    ta.value = value;
    ta.dispatchEvent(new Event("input"));
    return true;
  },
  add: (key: DialogTextGroup) => addLine(key),
  remove: (key: DialogTextGroup, index: number) => requestDelete(key, index),
  save: () => save(),
  resetGroup: (key: DialogTextGroup) => resetGroup(key),
  resetAll: () => resetAll(),
  requestClose: () => requestClose(),
};
