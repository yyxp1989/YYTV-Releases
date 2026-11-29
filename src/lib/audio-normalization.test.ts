import { describe, expect, it, vi, afterEach } from 'vitest';
import { LoudnessMeter, NormalizerDSP, ProgramLoudness, designKWeighting } from '../../public/audio/normalizer-core.js';
import { AudioNormalizationController, normalizeAudioSettings } from './audio-normalization';

const tone = (rate: number, seconds: number, amplitude: number, frequency = 1000) => Float32Array.from({ length: Math.round(rate * seconds) }, (_, i) => amplitude * Math.sin(2 * Math.PI * frequency * i / rate));
const rms = (data: Float32Array) => Math.sqrt(data.reduce((sum, x) => sum + x * x, 0) / data.length);
function process(dsp: NormalizerDSP, seconds: number, amplitude: number, volume = 1) {
  dsp.transport(volume, false, true);
  const input = tone(dsp.rate, seconds, amplitude * volume), result = new Float32Array(input.length);
  for (let i = 0; i < input.length; i += 128) {
    const part = input.subarray(i, i + 128), out = new Float32Array(part.length);
    dsp.process([part, part], [out, new Float32Array(part.length)]); result.set(out, i);
  }
  return result;
}
function enabled(rate = 48000) {
  const dsp = new NormalizerDSP(rate); dsp.configure({ enabled: true, targetLufs: -18, strength: 100 }); return dsp;
}

describe('program-level audio normalization', () => {
  it('validates settings without coercion or NaN leaking into audio parameters', () => {
    expect(normalizeAudioSettings(undefined)).toEqual({ enabled: false, targetLufs: -18, strength: 50 });
    expect(normalizeAudioSettings({ enabled: 'yes', targetLufs: Infinity, strength: '90' })).toEqual({ enabled: false, targetLufs: -18, strength: 50 });
    expect(normalizeAudioSettings({ enabled: true, targetLufs: -99, strength: 101 })).toEqual({ enabled: true, targetLufs: -30, strength: 100 });
  });
  it('matches published 48 kHz K-weighting coefficients', () => {
    const [shelf, hp] = designKWeighting(48000);
    [1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585].forEach((value, i) => expect(shelf[i]).toBeCloseTo(value, 11));
    expect(hp[3]).toBeCloseTo(-1.99004745483398, 11);
  });
  it.each([44100, 48000, 96000])('measures stereo 1 kHz accurately at %i Hz and preserves 6 dB amplitude differences', rate => {
    const readings = [0.1, 0.05].map(amplitude => {
      const meter = new LoudnessMeter(rate), input = tone(rate, 4, amplitude);
      input.forEach(x => meter.push(x, x)); return meter.shortTerm;
    });
    expect(readings[0]).toBeCloseTo(-20, 0); expect(readings[0] - readings[1]).toBeCloseTo(6.0206, 3);
  });
  it('waits for 30 s of useful audio and then freezes the program estimate', () => {
    const program = new ProgramLoudness();
    const meter = { count: 100, momentary: -28 };
    for (let i = 0; i < 299; i++) program.update(meter);
    expect(program.locked).toBe(false); expect(program.correction(-18, 100)).toBe(0);
    program.update(meter);
    expect(program.locked).toBe(true); expect(program.lufs).toBeCloseTo(-28, 5);
    for (let i = 0; i < 500; i++) program.update({ count: 100, momentary: -45 });
    expect(program.lufs).toBeCloseTo(-28, 5); expect(program.correction(-18, 100)).toBeCloseTo(10, 5);
    expect(program.correction(-18, 50)).toBeCloseTo(5, 5);
  });
  it('excludes silence from sampling; insufficient samples keep unity after a bounded wait', () => {
    const program = new ProgramLoudness();
    for (let i = 0; i < 1200; i++) program.update({ count: 100, momentary: -Infinity });
    expect(program.locked).toBe(true); expect(program.count).toBe(0); expect(program.correction(-18, 100)).toBe(0);
    expect(program.powers.length).toBe(300);
  });
  it('uses relative gating, scales correction by strength, and bounds fixed gain', () => {
    const program = new ProgramLoudness();
    for (let i = 0; i < 300; i++) program.update({ count: 100, momentary: i < 150 ? -20 : -40 });
    expect(program.lufs).toBeCloseTo(-20, 5);
    program.lufs = -26;
    expect(program.correction(-18, 50)).toBe(4);
    expect(program.correction(-18, 100)).toBe(8);
    program.lufs = -35; expect(program.correction(-18, 100)).toBe(12);
    program.lufs = -1; expect(program.correction(-30, 100)).toBe(-24);
  });
  it('a brief near-full-scale peak during sampling does not suppress the whole program boost', () => {
    const dsp = enabled(8000);
    process(dsp, 10, 0.04);
    const peak = process(dsp, 0.02, 0.99);
    process(dsp, 24, 0.04);
    expect(dsp.program.locked).toBe(true);
    expect(dsp.gainDb).toBeGreaterThan(4);
    expect(dsp.gainDb).toBeCloseTo(dsp.program.correction(-18, 100), 3);
    expect(Math.max(...peak.map(Math.abs))).toBeLessThanOrEqual(Math.pow(10, -1 / 20) + 0.00001);
  });
  it('keeps a fixed correction during quiet scenes instead of separately boosting them', () => {
    const dsp = enabled(8000);
    process(dsp, 32, 0.04); const gain = dsp.gainDb, loudness = dsp.program.lufs;
    const original = process(dsp, 3, 0.04).subarray(8000);
    const quiet = process(dsp, 8, 0.004).subarray(32000);
    expect(dsp.program.locked).toBe(true); expect(dsp.gainDb).toBeCloseTo(gain, 3); expect(dsp.program.lufs).toBe(loudness);
    expect(20 * Math.log10(rms(original) / rms(quiet))).toBeCloseTo(20, 1);
  });
  it('honors manual volume after correction rather than compensating it away', () => {
    const dsp = enabled(8000); process(dsp, 32, 0.04);
    const full = process(dsp, 3, 0.04).subarray(8000), half = process(dsp, 3, 0.04, 0.5).subarray(8000);
    expect(rms(full) / rms(half)).toBeCloseTo(2, 3);
  });
  it('attenuates sudden loud inserts, preserves the locked estimate, and bounds sample peaks', () => {
    const dsp = enabled(8000); process(dsp, 33, 0.04);
    const lufs = dsp.program.lufs, gain = dsp.gainDb;
    const ad = process(dsp, 2, 1);
    expect(Math.max(...ad.map(Math.abs))).toBeLessThanOrEqual(Math.pow(10, -1 / 20) + 0.00001);
    const meter = new LoudnessMeter(8000); ad.subarray(8000).forEach(x => meter.push(x, x));
    expect(meter.momentary).toBeLessThan(-14.5); expect(dsp.guardDb).toBeGreaterThan(10);
    expect(dsp.program.lufs).toBe(lufs); expect(dsp.gainDb).toBeCloseTo(gain, 3);
  });
  it('returns zero when muted or volume is zero and restores the same fixed gain', () => {
    const dsp = enabled(8000); process(dsp, 33, 0.04); const loudness = dsp.program.lufs;
    dsp.transport(1, true, true); const out = new Float32Array(128); dsp.process([new Float32Array(128)], [out, new Float32Array(128)]);
    expect(out.every(x => x === 0)).toBe(true);
    dsp.transport(0, false, true); dsp.process([new Float32Array(128)], [out, new Float32Array(128)]);
    expect(out.every(x => x === 0)).toBe(true);
    process(dsp, 2, 0.04); expect(dsp.program.lufs).toBe(loudness);
  });
  it('bypasses without altering volume, uses bounded storage and resets for a new source', () => {
    const dsp = enabled(8000); process(dsp, 33, 0.04);
    dsp.configure({ enabled: false, targetLufs: -18, strength: 100 });
    const out = process(dsp, 1, 0.04).subarray(4000);
    expect(rms(out)).toBeCloseTo(0.04 / Math.sqrt(2), 5);
    expect(dsp.peakValues.length).toBeLessThan(50);
    dsp.reset(); expect(dsp.program.locked).toBe(false); expect(dsp.gainDb).toBe(0);
  });
});

afterEach(() => vi.unstubAllGlobals());
describe('one audio graph per video and safe fallback', () => {
  function environment(options: { secure?: boolean; moduleError?: boolean; cors?: string; suspended?: boolean } = {}) {
    const connections: unknown[] = [], sources: unknown[] = [], processors: { onprocessorerror: (() => void) | null; port: { postMessage: ReturnType<typeof vi.fn>; onmessage: unknown }; disconnect: ReturnType<typeof vi.fn> }[] = [];
    class Context {
      state = options.suspended ? 'suspended' : 'running';
      destination = {}; onstatechange = null;
      resume = vi.fn(async () => { this.state = 'running'; });
      close = vi.fn(async () => { this.state = 'closed'; });
      audioWorklet = { addModule: vi.fn(async () => { if (options.moduleError) throw Error('module failed'); }) };
      createMediaElementSource = vi.fn(() => { const s = { connect: (target: unknown) => connections.push(target), disconnect: vi.fn() }; sources.push(s); return s; });
    }
    class Processor {
      onprocessorerror = null; port = { postMessage: vi.fn(), onmessage: null };
      connect = vi.fn(); disconnect = vi.fn(); constructor() { processors.push(this); }
    }
    const video = Object.assign(new EventTarget(), { currentSrc: 'https://media.example/episode.mp4', crossOrigin: options.cors ?? 'anonymous', readyState: 3, paused: false, ended: false, seeking: false, volume: 0.8, muted: false });
    vi.stubGlobal('window', { isSecureContext: options.secure !== false, AudioContext: Context, AudioWorkletNode: Processor });
    vi.stubGlobal('document', new EventTarget()); vi.stubGlobal('location', { href: 'https://libretv.localhost/watch', origin: 'https://libretv.localhost' });
    vi.stubGlobal('AudioContext', Context); vi.stubGlobal('AudioWorkletNode', Processor);
    const status = vi.fn(), controller = new AudioNormalizationController(video as unknown as HTMLVideoElement, status);
    return { video, status, controller, processors, sources, connections };
  }
  const settle = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
  it('does not capture audio until enabled; toggling, seeking and changing sources reuse it', async () => {
    const e = environment(); e.controller.configure(normalizeAudioSettings(undefined)); await settle(); expect(e.sources).toHaveLength(0);
    e.controller.configure({ enabled: true, targetLufs: -18, strength: 50 }); await settle();
    for (let i = 0; i < 6; i++) { e.controller.configure({ enabled: false, targetLufs: -18, strength: 50 }); e.controller.configure({ enabled: true, targetLufs: -18, strength: 50 }); }
    e.video.dispatchEvent(new Event('seeking')); e.controller.resetForMedia(); e.video.dispatchEvent(new Event('playing')); await settle();
    expect(e.sources).toHaveLength(1); expect(e.processors).toHaveLength(1);
    expect(e.processors[0].port.postMessage).toHaveBeenCalledWith({ type: 'seek' });
    e.controller.dispose();
  });
  it.each([{ secure: false }, { cors: '' }, { moduleError: true }])('leaves original playback uncaptured when unsupported: %j', async options => {
    const e = environment(options); e.controller.configure({ enabled: true, targetLufs: -18, strength: 50 }); await settle();
    expect(e.sources).toHaveLength(0); e.controller.dispose();
  });
  it('reconnects the captured source directly if processing fails', async () => {
    const e = environment(); e.controller.configure({ enabled: true, targetLufs: -18, strength: 50 }); await settle();
    e.processors[0].onprocessorerror?.();
    expect(e.connections).toHaveLength(2); expect(e.status).toHaveBeenLastCalledWith(expect.objectContaining({ state: 'unavailable' })); e.controller.dispose();
  });
});
