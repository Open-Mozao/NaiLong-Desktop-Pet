export type AnimationClip = {
  frames?: string[];
  fps?: number;
  loop?: boolean;
  /** "video" 表示用 <video> 播放，其余按图片序列播放 */
  type?: "frames" | "video";
  src?: string;
  returnTo?: string;
  /** S5.9：视频相对窗口的显示缩放系数（由 manifest 实测给定，不硬编码在代码里） */
  videoScale?: number;
  /** S5.11：状态级显示缩放系数（如 sleep 比 idle 大 12%，按实测收紧），默认 1 */
  scale?: number;
  /** S5.11：状态内对话/zzz 锚点，按 512 基准存储 */
  headAnchor?: { x: number; y: number };
  /** S5.12：睡觉对话专用锚点，按 512 基准存储，渲染时乘状态系数 */
  dialogAnchor?: { x: number; y: number };
  /** S5.9：独立音轨（原视频前段若为静音，音频已裁掉静音头） */
  audioSrc?: string;
  /** S5.9：视频起播位置（秒），跳过原片开头的静音/空镜段，与裁过的音频对齐 */
  videoStartSec?: number;
};

export type Manifest = {
  id: string;
  displayName: string;
  author?: string;
  frameSize: { width: number; height: number };
  anchor: { x: number; y: number };
  animations: Record<string, AnimationClip>;
};

const MANIFEST_URL = "./pets/nailong/manifest.json";
const FRAME_DIR = "./pets/nailong/frames/";
const IDLE = "idle";
const ONESHOT_HOLD_MS = 500;

export class SpritePlayer {
  private readonly cache = new Map<string, HTMLImageElement>();
  private clips: Record<string, AnimationClip> = {};
  private current = IDLE;
  private index = 0;
  private elapsed = 0;
  private holdLeft = 0;
  private lastTs = 0;
  private rafId = 0;
  private frameW = 512;
  private frameH = 512;
  private video: HTMLVideoElement | null = null;
  private videoClip: AnimationClip | null = null;
  /** S5.9：独立音轨实例只创建一次，重复触发只做「停 -> 归零 -> 重播」 */
  private audio: HTMLAudioElement | null = null;
  private audioSrcCache = "";
  private audioWarmed = false;
  /** S5.7：wake-pause 用，冻结在当前帧不推进 */
  private frozen = false;
  /** S5.9：最近一次大笑的起播计时（供验收脚本读取，不参与业务逻辑） */
  private timing: { audioMs: number | null; videoMs: number | null; syncMs: number | null } = {
    audioMs: null,
    videoMs: null,
    syncMs: null,
  };

  /** S5.9：验收用——返回最近一次带独立音轨的视频起播耗时与音画偏差 */
  getTiming(): { audioMs: number | null; videoMs: number | null; syncMs: number | null } {
    return { ...this.timing };
  }

  /** 每切一帧回调一次，S4 用它同步 alpha 命中遮罩 */
  onRender?: (img: HTMLImageElement, width: number, height: number) => void;

  /** S5.6：播放器内部切状态时通知外部（click 播完、视频 ended、看门狗兜底） */
  onPlay?: (state: string) => void;

  constructor(private readonly el: HTMLImageElement) {}

  get state(): string {
    return this.current;
  }

  get frameSize(): { width: number; height: number } {
    return { width: this.frameW, height: this.frameH };
  }

  /** S5.11：读取某状态的显示缩放系数，未声明按 1.0 */
  getClipScale(state: string): number {
    const s = this.clips[state]?.scale;
    return typeof s === "number" && s > 0 ? s : 1;
  }

  /** S5.5：把页面里的 <video> 交给播放器接管 */
  attachVideo(video: HTMLVideoElement): void {
    this.video = video;
    video.addEventListener("ended", () => {
      const clip = this.videoClip;
      this.stopAudio();
      this.play(clip?.returnTo ?? IDLE);
    });
    video.addEventListener("error", () => {
      console.error("[S5.5] 透明视频加载/解码失败");
      const clip = this.videoClip;
      this.stopAudio();
      this.play(clip?.returnTo ?? IDLE);
    });
  }

  /**
   * S5.10：视频显示尺寸由主窗口的统一尺寸函数给出（固定 px），
   * 不再依赖 CSS 100% / 视频 intrinsic size 撑开容器；transform 只负责 manifest 系数缩放。
   */
  setDisplaySize(px: number): void {
    if (!this.video) return;
    this.video.style.width = `${px}px`;
    this.video.style.height = `${px}px`;
  }

  stopAudio(): void {
    if (!this.audio) return;
    try {
      this.audio.pause();
      this.audio.currentTime = 0;
    } catch {
      /* 忽略 */
    }
  }

  /**
   * S5.9：借用户的第一次点击（有手势授权）静音播极短一瞬，
   * 让 WebView2 提前完成音频输出设备初始化，之后正式播放就不会卡第一声。
   */
  warmAudio(): void {
    if (!this.audio || this.audioWarmed) return;
    this.audioWarmed = true;
    try {
      const prevVolume = this.audio.volume;
      this.audio.volume = 0;
      const p = this.audio.play();
      if (p && typeof p.then === "function") {
        p.then(() => {
          window.setTimeout(() => {
            try {
              this.audio?.pause();
              if (this.audio) this.audio.currentTime = 0;
              if (this.audio) this.audio.volume = prevVolume;
            } catch {
              /* 忽略 */
            }
          }, 40);
        }).catch(() => {
          if (this.audio) this.audio.volume = prevVolume;
        });
      } else if (this.audio) {
        this.audio.volume = prevVolume;
      }
    } catch {
      /* 忽略 */
    }
  }

  async boot(): Promise<Manifest> {
    const res = await fetch(MANIFEST_URL);
    if (!res.ok) throw new Error(`manifest HTTP ${res.status}`);
    const manifest = (await res.json()) as Manifest;
    this.clips = manifest.animations;
    this.frameW = manifest.frameSize.width;
    this.frameH = manifest.frameSize.height;

    const files = new Set<string>();
    for (const clip of Object.values(this.clips)) {
      if (clip.type === "video") continue;
      for (const frame of clip.frames ?? []) files.add(frame);
    }
    await Promise.all([...files].map((file) => this.preload(file)));

    // 视频源只在 manifest 里声明一处
    for (const clip of Object.values(this.clips)) {
      if (clip.type === "video" && clip.src && this.video && !this.video.src) {
        // S5.9：资源协议下的 webm 不可 seek（seekable 恒为 [0,0]），
        // 需要从指定时间起播的片子先整段读进内存转成 blob URL，blob 是可 seek 的。
        const src =
          clip.videoStartSec && clip.videoStartSec > 0 ? await this.toBlobUrl(clip.src) : clip.src;
        this.video.src = src;
        this.video.load();
      }
      // S5.9：独立音轨在启动阶段就建好并预载，避免每次触发重新解码
      if (clip.type === "video" && clip.audioSrc) {
        this.ensureAudio(clip.audioSrc);
      }
    }

    this.play(IDLE);
    this.lastTs = performance.now();
    this.rafId = requestAnimationFrame(this.tick);
    return manifest;
  }

  /** S5.9：把视频读成 blob URL —— 只有 blob 在资源协议下才能 seek 到指定时间 */
  private async toBlobUrl(src: string): Promise<string> {
    try {
      const res = await fetch(src);
      if (!res.ok) return src;
      const buf = await res.arrayBuffer();
      return URL.createObjectURL(new Blob([buf], { type: "video/webm" }));
    } catch (err) {
      console.warn("[S5.9] 视频转 blob 失败，退回原地址（可能无法跳到指定时间）", err);
      return src;
    }
  }

  /** S5.9：音频元素只建一次，切换源时才重新 load */
  private ensureAudio(src: string): HTMLAudioElement | null {
    try {
      if (!this.audio) {
        this.audio = new Audio();
        this.audio.preload = "auto";
        this.audio.volume = 1;
      }
      if (this.audioSrcCache !== src) {
        this.audio.src = src;
        this.audioSrcCache = src;
        this.audio.load();
      }
      return this.audio;
    } catch (err) {
      console.warn("[S5.9] 音频初始化失败", err);
      return null;
    }
  }

  play(state: string): void {
    const clip = this.clips[state];
    if (!clip) return;

    if (clip.type === "video") {
      this.current = state;
      this.videoClip = clip;
      this.onPlay?.(state);
      this.el.style.display = "none";
      if (!this.video) {
        this.play(clip.returnTo ?? IDLE);
        return;
      }
      this.video.style.display = "block";
      // S5.9：按 manifest 的实测系数缩放，保持脚底基线对齐（transform-origin 在 CSS 里定）
      const vs = typeof clip.videoScale === "number" && clip.videoScale > 0 ? clip.videoScale : 1;
      this.video.style.transform = vs === 1 ? "" : `scale(${vs})`;
      // 有独立音轨时，视频本身静音，声音只由 audio 元素出
      this.video.muted = Boolean(clip.audioSrc);
      // 重复触发：先停再回到起点，避免音频叠加
      this.video.pause();
      const startAt = clip.videoStartSec && clip.videoStartSec > 0 ? clip.videoStartSec : 0;
      try {
        this.video.currentTime = startAt;
      } catch {
        /* 元数据未就绪时可能抛错，忽略 */
      }
      const played = this.video.play();
      if (played && typeof played.catch === "function") {
        played.catch((err) => {
          console.warn("[S5.5] video.play 失败，回退 idle", err);
          this.play(clip.returnTo ?? IDLE);
        });
      }
      // S5.9：音轨独立起播，但用视频的 playing 事件对齐 ——
      // 音频解码只要 10ms 左右，视频 VP9 alpha 解码要 110ms 左右，
      // 若两者同时 play() 音频会领先一截；改成等视频真正出画再放声音，误差压到几十毫秒。
      if (clip.audioSrc) {
        const audio = this.ensureAudio(clip.audioSrc);
        if (audio) {
          const t0 = performance.now();
          this.timing = { audioMs: null, videoMs: null, syncMs: null };
          const vEl = this.video;
          let started = false;
          const startAudio = (): void => {
            if (started || !audio) return;
            started = true;
            try {
              audio.pause();
              audio.currentTime = 0;
            } catch {
              /* 忽略未就绪异常 */
            }
            const ap = audio.play();
            if (ap && typeof ap.catch === "function") {
              ap.catch((err) => console.warn("[S5.9] 音频起播失败", err));
            }
          };
          audio.addEventListener(
            "playing",
            () => {
              if (this.timing.audioMs === null) this.timing.audioMs = Math.round(performance.now() - t0);
            },
            { once: true },
          );
          const onVideo = (): void => {
            if (this.timing.videoMs === null) this.timing.videoMs = Math.round(performance.now() - t0);
            startAudio();
          };
          if (vEl) {
            if (vEl.readyState >= 3 && !vEl.paused) onVideo();
            else vEl.addEventListener("playing", onVideo, { once: true });
          }
          // 兜底：视频迟迟不出画也不能没声音
          window.setTimeout(startAudio, 400);
          // 起播 1.2 秒后取一次音画时间差（正数=视频领先），只用于验收报告
          window.setTimeout(() => {
            try {
              if (audio && vEl) {
                this.timing.syncMs = Math.round((vEl.currentTime - startAt - audio.currentTime) * 1000);
              }
            } catch {
              /* 忽略 */
            }
          }, 1200);
        }
      }
      return;
    }

    // 任何图片动画都先把视频收起来
    if (this.video && this.video.style.display !== "none") {
      this.video.pause();
      this.video.style.display = "none";
    }
    // S5.9：离开视频状态时把独立音轨也停掉
    if (this.audio) {
      try {
        this.audio.pause();
      } catch {
        /* 忽略 */
      }
    }
    this.videoClip = null;
    this.el.style.display = "";

    this.current = state;
    this.index = 0;
    this.elapsed = 0;
    this.holdLeft = 0;
    this.onPlay?.(state);
    this.render();
  }

  /** S5.7：冻结/解冻动画推进（wake-pause 用静止首帧） */
  setFrozen(value: boolean): void {
    this.frozen = value;
  }

  stop(): void {
    cancelAnimationFrame(this.rafId);
    this.rafId = 0;
  }

  private preload(file: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = "async";
      img.onload = () => {
        this.cache.set(file, img);
        resolve();
      };
      img.onerror = () => reject(new Error(`帧加载失败: ${file}`));
      img.src = FRAME_DIR + file;
    });
  }

  private render(): void {
    const clip = this.clips[this.current];
    if (!clip || clip.type === "video" || !clip.frames) return;
    const img = this.cache.get(clip.frames[this.index]);
    if (!img) return;
    if (this.el.src !== img.src) this.el.src = img.src;
    this.onRender?.(img, this.frameW, this.frameH);
  }

  private readonly tick = (ts: number): void => {
    const dt = Math.min(ts - this.lastTs, 250);
    this.lastTs = ts;

    const clip = this.clips[this.current];
    if (!clip || clip.type === "video" || !clip.frames || !clip.frames.length) {
      // 兜底：WebView2 偶尔不派发 ended，这里补一次状态回收
      if (clip?.type === "video" && this.video && this.video.ended) {
        this.play(clip.returnTo ?? IDLE);
      }
      this.rafId = requestAnimationFrame(this.tick);
      return;
    }

    if (document.hidden) {
      this.rafId = requestAnimationFrame(this.tick);
      return;
    }

    if (this.frozen) {
      this.rafId = requestAnimationFrame(this.tick);
      return;
    }

    if (this.holdLeft > 0) {
      this.holdLeft -= dt;
      if (this.holdLeft <= 0) this.play(IDLE);
      this.rafId = requestAnimationFrame(this.tick);
      return;
    }

    const fps = clip.fps ?? 6;
    this.elapsed += dt;
    const frameMs = 1000 / fps;

    if (this.elapsed >= frameMs) {
      this.elapsed %= frameMs;
      if (this.index + 1 < clip.frames.length) {
        this.index += 1;
      } else if (clip.loop) {
        this.index = 0;
      } else {
        this.holdLeft = ONESHOT_HOLD_MS;
      }
      this.render();
    }

    this.rafId = requestAnimationFrame(this.tick);
  };
}
