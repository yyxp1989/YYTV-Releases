export interface AudioNormalizationSettings {
  enabled: boolean;
  targetLufs: number;
  strength: number;
}

export const DEFAULT_AUDIO_NORMALIZATION: Readonly<AudioNormalizationSettings> = {
  enabled: false, targetLufs: -18, strength: 50,
};

export function normalizeAudioSettings(value: unknown): AudioNormalizationSettings {
  const data = value && typeof value === 'object' ? value as Partial<AudioNormalizationSettings> : {};
  const bounded = (value: unknown, fallback: number, min: number, max: number) => typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, Math.round(value))) : fallback;
  return {
    enabled: data.enabled === true,
    targetLufs: bounded(data.targetLufs, -18, -30, -12),
    strength: bounded(data.strength, 50, 0, 100),
  };
}

export interface AudioNormalizationStatus {
  state: 'off' | 'starting' | 'active' | 'waiting' | 'unavailable';
  reason?: string;
  sampledSeconds?: number;
  protected?: boolean;
}

/** One context/source per video for the whole player lifetime, including bypass. */
export class AudioNormalizationController {
  private context: AudioContext | null = null;
  private source: MediaElementAudioSourceNode | null = null;
  private processor: AudioWorkletNode | null = null;
  private settings = normalizeAudioSettings(undefined);
  private initializing: Promise<void> | null = null;
  private disposed = false;
  private failed = false;
  private generation = 0;
  private status = '';

  constructor(private video: HTMLVideoElement, private onStatus: (status: AudioNormalizationStatus) => void) {
    video.addEventListener('playing', this.onPlaying);
    video.addEventListener('pause', this.sendTransport);
    video.addEventListener('waiting', this.sendTransport);
    video.addEventListener('ended', this.sendTransport);
    video.addEventListener('volumechange', this.sendTransport);
    video.addEventListener('seeking', this.onSeeking);
    video.addEventListener('seeked', this.sendTransport);
    video.addEventListener('canplay', this.onPlaying);
    video.addEventListener('emptied', this.resetForMedia);
    // AudioContext.resume must be initiated during a real gesture when autoplay is blocked.
    document.addEventListener('pointerdown', this.onGesture, true);
    document.addEventListener('keydown', this.onGesture, true);
  }
  configure(value: AudioNormalizationSettings) {
    this.settings = normalizeAudioSettings(value);
    this.processor?.port.postMessage({ type: 'settings', settings: this.settings });
    this.sendTransport();
    if (this.settings.enabled && this.failed) this.publish({ state: 'unavailable', reason: '本次播放暂时无法均衡音量，已保留原始声音。' });
    else if (this.settings.enabled) void this.ensureGraph();
    else this.publish({ state: 'off' });
  }
  private publish(status: AudioNormalizationStatus) {
    if (this.disposed) return;
    const key = JSON.stringify(status);
    if (this.status !== key) { this.status = key; this.onStatus(status); }
  }
  private onPlaying = () => { this.sendTransport(); if (this.settings.enabled) void this.ensureGraph(); };
  private onGesture = () => {
    if (this.disposed) return;
    if (this.context?.state === 'suspended') void this.context.resume().then(this.sendTransport).catch(() => {});
    if (this.settings.enabled) void this.ensureGraph();
  };
  private sendTransport = () => {
    this.processor?.port.postMessage({ type: 'transport', volume: this.video.volume, muted: this.video.muted, playing: !this.video.paused && !this.video.ended && !this.video.seeking && this.video.readyState >= 3 });
    if (!this.settings.enabled) this.publish({ state: 'off' });
    else if (this.processor && !this.failed && (this.video.paused || this.video.muted || this.video.volume <= 0.001)) this.publish({ state: 'waiting' });
  };
  private onSeeking = () => { this.processor?.port.postMessage({ type: 'seek' }); this.sendTransport(); };
  resetForMedia = () => {
    this.generation++;
    this.processor?.port.postMessage({ type: 'reset' });
    if (this.settings.enabled && this.processor && !this.failed) this.publish({ state: 'starting' });
    this.sendTransport();
  };
  private eligible() {
    const src = this.video.currentSrc;
    if (!src || this.video.readyState < 2) return false;
    // A successfully loaded anonymous-CORS resource is safe. Do NOT claim an
    // unapproved element: WebAudio otherwise permanently routes it to silence.
    try {
      const url = new URL(src, location.href);
      return url.origin === location.origin || url.protocol === 'blob:' || url.protocol === 'data:' || this.video.crossOrigin === 'anonymous' || this.video.crossOrigin === 'use-credentials';
    } catch { return false; }
  }
  private async ensureGraph() {
    if (this.disposed || !this.settings.enabled || this.failed) return;
    if (!window.isSecureContext || !window.AudioContext || !window.AudioWorkletNode) {
      this.publish({ state: 'unavailable', reason: '当前网页不支持音量均衡，已保留原始声音；请在 Mac App 中使用。' }); return;
    }
    if (this.processor) { this.sendTransport(); return; }
    if (this.initializing) return this.initializing;
    if (!this.eligible()) { this.publish({ state: 'waiting' }); return; }
    this.publish({ state: 'starting' });
    this.initializing = this.createGraph().finally(() => {
      this.initializing = null;
      // A source can change while addModule is pending. Retry against the new
      // eligible source after the obsolete attempt, without claiming twice.
      if (!this.disposed && this.settings.enabled && !this.failed && !this.processor && this.context?.state === 'running' && this.eligible()) void this.ensureGraph();
    });
    return this.initializing;
  }
  private async createGraph() {
    try {
      const context = this.context ??= new AudioContext();
      context.onstatechange = () => { if (context.state === 'suspended' && this.settings.enabled) this.publish({ state: 'waiting' }); };
      // Resume BEFORE the irreversible media-element claim. If blocked, original
      // playback continues; a subsequent user gesture retries with the same context.
      if (context.state !== 'running') await context.resume();
      if (this.disposed || !this.settings.enabled || context.state !== 'running' || !this.eligible()) return;
      if (!context.audioWorklet) throw new Error('worklet unavailable');
      const generation = this.generation;
      await context.audioWorklet.addModule('/audio/normalizer-worklet.js');
      if (this.disposed || generation !== this.generation || !this.settings.enabled || context.state !== 'running' || !this.eligible()) return;
      const processor = new AudioWorkletNode(context, 'yytv-normalizer', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 2, channelCountMode: 'explicit', outputChannelCount: [2] });
      this.processor = processor;
      processor.onprocessorerror = () => this.failOpen();
      processor.port.onmessage = event => {
        if (event.data?.type !== 'meter' || !this.settings.enabled || this.failed) return;
        if (this.video.paused || this.video.muted || this.video.volume <= 0.001) this.publish({ state: 'waiting' });
        else this.publish({ state: event.data.locked ? 'active' : 'starting', sampledSeconds: Math.min(30, Math.max(0, Math.floor(event.data.sampledSeconds || 0))), protected: event.data.protectionDb > 1, reason: event.data.locked && !Number.isFinite(event.data.lufs) ? '有效声音不足，本集保留原始增益；突发高声保护仍生效。' : undefined });
      };
      processor.connect(context.destination);
      this.source = context.createMediaElementSource(this.video);
      this.source.connect(processor);
      processor.port.postMessage({ type: 'settings', settings: this.settings });
      this.sendTransport();
    } catch { if (!this.disposed) this.failOpen(); }
  }
  private failOpen() {
    this.failed = true;
    this.processor?.disconnect();
    if (this.processor) { this.processor.port.onmessage = null; this.processor.port.postMessage({ type: 'dispose' }); }
    if (this.source && this.context) {
      this.source.disconnect();
      this.source.connect(this.context.destination);
    }
    this.publish({ state: 'unavailable', reason: '本次播放暂时无法均衡音量，已保留原始声音。' });
  }
  dispose() {
    this.disposed = true;
    this.video.removeEventListener('playing', this.onPlaying);
    this.video.removeEventListener('pause', this.sendTransport);
    this.video.removeEventListener('waiting', this.sendTransport);
    this.video.removeEventListener('ended', this.sendTransport);
    this.video.removeEventListener('volumechange', this.sendTransport);
    this.video.removeEventListener('seeking', this.onSeeking);
    this.video.removeEventListener('seeked', this.sendTransport);
    this.video.removeEventListener('canplay', this.onPlaying);
    this.video.removeEventListener('emptied', this.resetForMedia);
    document.removeEventListener('pointerdown', this.onGesture, true);
    document.removeEventListener('keydown', this.onGesture, true);
    if (this.processor) { this.processor.port.onmessage = null; this.processor.onprocessorerror = null; this.processor.port.postMessage({ type: 'dispose' }); this.processor.disconnect(); }
    this.source?.disconnect();
    if (this.context) { this.context.onstatechange = null; void this.context.close().catch(() => {}); }
  }
}
