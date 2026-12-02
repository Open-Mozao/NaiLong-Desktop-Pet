export type DialogTextGroup =
  | "standing"
  | "sleep"
  | "walk"
  | "catch"
  | "wake"
  | "punish"
  | "idleGrab"
  | "returnFail"
  | "disappointed"
  | "combo";

export type DialogTexts = Record<DialogTextGroup, string[]>;

export type DialogTextGroupInfo = {
  key: DialogTextGroup;
  label: string;
  /** 默认可编辑条数；站立不含锁定项。 */
  count: number;
  note?: string;
};

export const TEXT_MAX_LENGTH = 60;
export const TEXT_GROUP_MIN = 1;
export const TEXT_GROUP_MAX = 20;
export const DIALOG_TEXTS_KEY = "nailong.dialogTexts.v1";

/** 站立第 7 条的固定文案；不进入持久化，也不进入文本自定义输入框。 */
export const LOCKED_STANDING_TEXT = "你知道莫躁吗？那是个很优秀的人。";
/** 默认位置为第 7 条；可编辑条目不足 6 条时自动落在末尾。 */
export const LOCKED_STANDING_INSERT_INDEX = 6;
/** 兼容旧命名：站立第 7 条的展示索引（默认情况）。 */
export const LOCKED_STANDING_INDEX = LOCKED_STANDING_INSERT_INDEX;
/** 站立第 11 条（默认展示索引 10）固定 5 秒 + 连续大笑。 */
export const SPECIAL_STANDING_INDEX = 10;
/** 兼容旧命名：站立第 7 条点击打开固定链接。 */
export const DOUYIN_STANDING_INDEX = LOCKED_STANDING_INSERT_INDEX;

/** 自我介绍固定 3 条、每条 4 秒；不进入文本自定义，也不参与持久化。 */
export const INTRO_TEXTS: readonly string[] = [
  "你好，我叫奶龙，从今天起你也是奶家人了。",
  "作为奶龙，我会在你的电脑上睡觉，大笑。",
  "如果我在睡觉，你最好别来打扰我。",
];

export const DEFAULT_DIALOG_TEXTS: DialogTexts = {
  standing: [
    "今天过得怎么样？",
    "你是奶家人吗？",
    "我有一个秘密～悄悄告诉你～",
    "为什么我看到黄桃罐头会害怕？",
    "奶家人，奶家魂，奶家就是人上人。",
    "养我真的是你最正确的决定！",
    "网上有很多关于我的视频，你应该没看过吧？",
    "我想睡觉了。",
    "我只做你的小奶龙。",
    "我现在很烦，你点我的话，我就一直大笑。",
  ],
  sleep: ["没有工作和学习…睡得好香…", "黄桃罐头…想吃…", "不能…叫醒我…"],
  walk: [
    "龙体需要活动活动了…",
    "饭后走一走，活到九十九。",
    "不会有人比我还懒吧？",
    "工作久了该走一走了。",
    "在你电脑上逛逛。",
  ],
  catch: ["我追上你了", "别想逃", "你的胆子真是肥嘟嘟的。"],
  wake: ["你刚刚叫醒我了是吧？", "何意味？", "敢吵奶家人，你完蛋了！"],
  punish: ["这下给你的教训应该足够了。", "给你长长记性。", "没给你点关机不错了。"],
  idleGrab: [
    "我只是想让你注意到我。",
    "我说是帮你工作，你信吗？",
    "你摸鱼，我都看不下去了。",
    "哎呀，被发现了。",
    "我偷感很重吗？",
  ],
  returnFail: ["你等着，下次我一定追上。", "本奶龙不会忘记的。", "欺负我跑得慢。"],
  disappointed: ["何意味…", "你欺负我…", "你没有心…"],
  combo: [
    "别点了，不嫌累吗？",
    "没见过你这么无聊的。",
    "你点的本龙很痒…",
    "换位思考下，如果我点你呢？",
    "我真求了。",
  ],
};

export const DIALOG_TEXT_GROUPS: readonly DialogTextGroupInfo[] = [
  { key: "standing", label: "站立", count: 10 },
  { key: "sleep", label: "睡觉", count: 3 },
  { key: "walk", label: "散步", count: 5 },
  { key: "catch", label: "追上", count: 3 },
  {
    key: "wake",
    label: "唤醒",
    count: 3,
    note: "点击/靠近唤醒后的站立动作文本框，固定 2 秒。",
  },
  { key: "punish", label: "惩罚", count: 3 },
  { key: "idleGrab", label: "空闲拖鼠标", count: 5 },
  {
    key: "returnFail",
    label: "失败返程",
    count: 3,
    note: "仅“睡觉被吵醒没追上并到达睡眠原位后”弹出，固定 3 秒。",
  },
  {
    key: "disappointed",
    label: "失望",
    count: 3,
    note: "仅“睡觉被吵醒、3 秒内没追上”的失望动作期间显示，固定 2 秒。",
  },
  {
    key: "combo",
    label: "连击",
    count: 5,
    note: "连击数 ≥1 时每约 15 秒随机显示一条，固定 2 秒；不占站立对话开关。",
  },
];

const GROUP_KEYS = DIALOG_TEXT_GROUPS.map((g) => g.key);

function cloneDefaults(): DialogTexts {
  return Object.fromEntries(
    GROUP_KEYS.map((key) => [key, DEFAULT_DIALOG_TEXTS[key].slice()])
  ) as DialogTexts;
}

function cleanText(value: unknown, fallback: string): string {
  const raw = typeof value === "string" ? value : "";
  const singleLine = raw.replace(/\s*\r?\n\s*/g, " ").replace(/\s+/g, " ").trim();
  return singleLine ? singleLine.slice(0, TEXT_MAX_LENGTH) : fallback;
}

export function standingDisplayLines(editable: readonly string[]): string[] {
  const list = editable.slice(0, TEXT_GROUP_MAX);
  const at = Math.min(LOCKED_STANDING_INSERT_INDEX, list.length);
  return [...list.slice(0, at), LOCKED_STANDING_TEXT, ...list.slice(at)];
}

export function lockedStandingDisplayIndex(editable: readonly string[]): number {
  return Math.min(LOCKED_STANDING_INSERT_INDEX, Math.min(editable.length, TEXT_GROUP_MAX));
}

export function specialStandingDisplayIndex(editable: readonly string[]): number | null {
  return editable.length >= 10 ? SPECIAL_STANDING_INDEX : null;
}

function normalizeFrom(raw: unknown): DialogTexts {
  const defaults = cloneDefaults();
  const source =
    raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const isV2 =
    source.version === 2 &&
    source.groups &&
    typeof source.groups === "object" &&
    !Array.isArray(source.groups);
  const groups = (isV2 ? source.groups : source) as Record<string, unknown>;

  for (const key of GROUP_KEYS) {
    const fallback = DEFAULT_DIALOG_TEXTS[key];
    const incomingRaw = Array.isArray(groups[key]) ? (groups[key] as unknown[]).slice() : [];
    let incoming = incomingRaw;

    // S5.16 旧结构：站立数组含第 7 条锁定项（存 null 或固定文案）。
    // 新结构只存可编辑列表，因此只在旧结构里移除锁定项，避免把可编辑的第 7 条误删。
    if (key === "standing" && !isV2 && incoming.length > LOCKED_STANDING_INSERT_INDEX) {
      const lockedValue = incoming[LOCKED_STANDING_INSERT_INDEX];
      if (lockedValue == null || lockedValue === LOCKED_STANDING_TEXT) {
        incoming = [
          ...incoming.slice(0, LOCKED_STANDING_INSERT_INDEX),
          ...incoming.slice(LOCKED_STANDING_INSERT_INDEX + 1),
        ];
      }
    }

    const out: string[] = [];
    const take = Math.min(incoming.length, TEXT_GROUP_MAX);
    for (let i = 0; i < take; i += 1) {
      out.push(cleanText(incoming[i], fallback[i] ?? fallback[fallback.length - 1]));
    }
    defaults[key] = out.length ? out : fallback.slice(0, TEXT_GROUP_MAX);
  }
  return defaults;
}

/**
 * 读取旧版固定数组或新版可变列表：
 * - 每组保留用户当前的条目数量（1–20）；
 * - 缺组补默认、空文本回退默认、超长截断；
 * - 旧版站立数组中的锁定项会被移除，新结构则原样保留可编辑列表。
 */
export function normalizeDialogTexts(raw: unknown): DialogTexts {
  return normalizeFrom(raw);
}

/** 内部/编辑页传入的“纯可编辑列表”，不按旧版锁定项规则剥离第 7 条。 */
export function normalizeEditableTexts(raw: unknown): DialogTexts {
  return normalizeFrom({ version: 2, groups: raw });
}

export function loadDialogTexts(): DialogTexts {
  try {
    const raw = localStorage.getItem(DIALOG_TEXTS_KEY);
    if (!raw) return cloneDefaults();
    return normalizeDialogTexts(JSON.parse(raw));
  } catch (err) {
    console.warn("[S5.16] 读取自定义文本失败，回退默认值", err);
    return cloneDefaults();
  }
}

/** 只持久化每组可编辑列表；站立锁定项永远由代码提供。 */
export function saveDialogTexts(texts: DialogTexts): boolean {
  try {
    const next = normalizeEditableTexts(texts);
    const groups: Record<string, string[]> = {};
    for (const key of GROUP_KEYS) {
      groups[key] = next[key].slice(0, TEXT_GROUP_MAX);
    }
    localStorage.setItem(DIALOG_TEXTS_KEY, JSON.stringify({ version: 2, groups }));
    return true;
  } catch (err) {
    console.error("[S5.16] 保存自定义文本失败", err);
    return false;
  }
}

export function defaultDialogTexts(): DialogTexts {
  return cloneDefaults();
}

/** 展示索引是否为锁定项（默认第 7 条；可编辑条目不足时为末尾）。 */
export function isLockedStandingLine(index: number, editableCount = LOCKED_STANDING_INSERT_INDEX + 1): boolean {
  return index === lockedStandingDisplayIndex(new Array(Math.max(1, editableCount)).fill(""));
}
