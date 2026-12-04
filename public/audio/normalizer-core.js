/*
 * YYTV local loudness normalization.
 * K-weighting design and strength-scaled LUFS correction adapted from EqualLoud
 * https://github.com/Mzaxd/EqualLoud (4b5fc3cc2799e82ca9eff47efc3cb73fb40a5290)
 * Copyright (c) 2024–2026 mzaxd. MIT; see EqualLoud-LICENSE.txt.
 * YYTV: bounded program sampling, fixed gain, volume compensation and an
 * independent, attenuation-only overload guard. No extension/UI runtime.
 */

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const dbToGain = db => Math.pow(10, db / 20);
const powerToLufs = power => power > 1e-16 ? -0.691 + 10 * Math.log10(power) : -Infinity;

export function designKWeighting(rate) {
  const fs = clamp(rate, 8000, 192000);
  const k = Math.tan(Math.PI * 1681.9744509555319 / fs);
  const vh = dbToGain(3.99984385397), vb = Math.pow(vh, 0.499666774155), q = 0.7071752369554193;
  const a0 = 1 + k / q + k * k;
  const hp = Math.tan(Math.PI * 38.13547087613982 / fs), hq = 0.5003270373253953;
  const h0 = 1 + hp / hq + hp * hp;
  return [
    [(vh + vb * k / q + k * k) / a0, 2 * (k * k - vh) / a0, (vh - vb * k / q + k * k) / a0, 2 * (k * k - 1) / a0, (1 - k / q + k * k) / a0],
    [1, -2, 1, 2 * (hp * hp - 1) / h0, (1 - hp / hq + hp * hp) / h0],
  ];
}

// Transposed direct form II, state per channel and stage. No allocations per sample.
function filter(x, c, state, at) {
  const y = c[0] * x + state[at];
  state[at] = c[1] * x - c[3] * y + state[at + 1];
  state[at + 1] = c[2] * x - c[4] * y;
  return y;
}

/** 100 ms energy slices; exact 400 ms / 3 s windows once warmed up. Stereo input. */
export class LoudnessMeter {
  momentary = -Infinity;
  shortTerm = -Infinity;
  fast = -Infinity;
  count = 0;
  constructor(rate) {
    this.coefficients = designKWeighting(rate);
    this.hopSamples = Math.round(rate / 10);
    this.states = new Float64Array(8);
    this.history = new Float64Array(30);
    this.reset();
  }
  reset() {
    this.states.fill(0); this.history.fill(0);
    this.samples = 0; this.energy = 0; this.count = 0; this.cursor = 0;
    this.momentary = -Infinity; this.shortTerm = -Infinity;
    this.fast = -Infinity;
  }
  push(left, right) {
    const l = filter(filter(left, this.coefficients[0], this.states, 0), this.coefficients[1], this.states, 2);
    const r = filter(filter(right, this.coefficients[0], this.states, 4), this.coefficients[1], this.states, 6);
    this.energy += l * l + r * r;
    if (++this.samples < this.hopSamples) return false;
    this.history[this.cursor] = this.energy / this.samples;
    this.fast = powerToLufs(this.energy / this.samples);
    this.cursor = (this.cursor + 1) % 30; this.count++;
    this.energy = 0; this.samples = 0;
    let momentary = 0, shortTerm = 0;
    const n = Math.min(this.count, 30), m = Math.min(n, 4);
    for (let i = 0; i < n; i++) {
      const power = this.history[(this.cursor + 29 - i) % 30];
      shortTerm += power;
      if (i < m) momentary += power;
    }
    this.momentary = powerToLufs(momentary / m);
    this.shortTerm = powerToLufs(shortTerm / n);
    return true;
  }
}

/** One estimate per episode/source, then freeze. Never track quiet scenes. */
export class ProgramLoudness {
  count = 0;
  hops = 0;
  locked = false;
  lufs = -Infinity;
  constructor() { this.powers = new Float64Array(300); this.reset(); }
  reset() {
    this.count = 0; this.hops = 0; this.locked = false;
    this.lufs = -Infinity; this.powers.fill(0);
  }
  update(meter) {
    if (this.locked) return;
    this.hops++;
    // Ignore silence/room noise when collecting 30 s of useful program audio.
    if (meter.count >= 4 && meter.momentary > -55) this.powers[this.count++] = Math.pow(10, (meter.momentary + 0.691) / 10);
    if (this.count >= 300 || this.hops >= 1200) {
      if (this.count >= 50) {
        let sum = 0;
        for (let i = 0; i < this.count; i++) sum += this.powers[i];
        const gate = sum / this.count / 10; // BS.1770 relative gate: -10 LU.
        let gatedSum = 0, valid = 0;
        for (let i = 0; i < this.count; i++) if (this.powers[i] > gate) { gatedSum += this.powers[i]; valid++; }
        this.lufs = powerToLufs(gatedSum / Math.max(1, valid));
      }
      this.locked = true;
    }
  }
  correction(target, strength) {
    if (!this.locked || !Number.isFinite(this.lufs)) return 0;
    const needed = (target - this.lufs) * strength / 100;
    // A rare full-scale peak does not describe program loudness. Do not let it
    // veto gain for the whole episode; the independent look-ahead limiter and
    // loud-insert guard handle overload without boosting quiet passages.
    return clamp(needed, -24, 12);
  }
}

/**
 * Audio thread engine. Chromium's MediaElementSource includes element.volume;
 * remove it for measurement/processing and restore it AFTER all corrections.
 * Zero/mute stays zero and freezes analysis. Stereo-linked protection preserves
 * the stereo image. A 5 ms look-ahead limiter caps SAMPLE peaks at -1 dBFS;
 * this is not advertised as a certified inter-sample/true-peak limiter.
 */
export class NormalizerDSP {
  gainDb = 0;
  guardDb = 0;
  constructor(rate) {
    this.rate = rate;
    this.meter = new LoudnessMeter(rate);
    this.program = new ProgramLoudness();
    this.settings = { enabled: false, targetLufs: -18, strength: 50 };
    this.volume = 1; this.muted = false; this.playing = false;
    this.delay = Math.ceil(rate * 0.005);
    this.leftDelay = new Float64Array(this.delay + 1);
    this.rightDelay = new Float64Array(this.delay + 1);
    // Monotonic deque of future peaks: amortized O(1), memory bounded to 5 ms.
    this.peakValues = new Float64Array(this.delay + 2);
    this.peakIndices = new Float64Array(this.delay + 2);
    this.guardAttack = 1 - Math.exp(-1 / (rate * 0.005));
    this.guardRelease = 1 - Math.exp(-1 / (rate * 0.8));
    this.limiterRelease = 1 - Math.exp(-1 / (rate * 0.08));
    this.reset();
  }
  configure(settings) {
    const wasEnabled = this.settings.enabled;
    this.settings = { ...settings };
    if (wasEnabled !== settings.enabled) this.meter.reset();
  }
  transport(volume, muted, playing) {
    if (this.muted !== muted || this.playing !== playing || (this.volume <= 0.001) !== (volume <= 0.001)) this.meter.reset();
    this.volume = volume; this.muted = muted; this.playing = playing;
  }
  resetMeasurements() {
    this.meter.reset(); this.program.reset(); this.gainDb = 0;
    this.guardDb = 0; this.guardDesired = 0;
  }
  reset() {
    this.resetMeasurements();
    this.leftDelay.fill(0); this.rightDelay.fill(0);
    this.head = 0; this.tail = 0; this.sequence = 0;
    this.limiterGain = 1; this.mix = 0;
  }
  process(input, output) {
    const left = input[0], right = input[1] || left;
    const outL = output[0], outR = output[1];
    if (!outL) return;
    const { enabled, targetLufs, strength } = this.settings;
    const active = enabled && this.playing && !this.muted && this.volume > 0.001;
    const userVolume = Math.max(0.001, this.volume);
    const ceiling = dbToGain(-1), size = this.peakValues.length;
    const fixedGain = this.program.correction(targetLufs, strength);
    for (let i = 0; i < outL.length; i++) {
      // Muted/zero input must never be reconstructed from remembered samples.
      let l = Number.isFinite(left?.[i]) ? left[i] : 0;
      let r = Number.isFinite(right?.[i]) ? right[i] : l;
      if (active) {
        l /= userVolume; r /= userVolume;
        if (this.meter.push(l, r)) {
          this.program.update(this.meter);
          // Separate protection only attenuates sudden excessive loudness. It
          // never raises quiet passages or changes the locked program estimate.
          // 100 ms detection + 5 ms attack; allow 3 LU of program dynamics.
          this.guardDesired = clamp(this.meter.fast + this.gainDb - (targetLufs + 3), 0, 48);
        }
        this.gainDb += clamp(fixedGain - this.gainDb, -24 / this.rate, 12 / this.rate);
        this.guardDb += (this.guardDesired - this.guardDb) * (this.guardDesired > this.guardDb ? this.guardAttack : this.guardRelease);
        const corrected = dbToGain(this.gainDb - this.guardDb);
        // Smooth bypass in the same delay line, avoiding a phase jump on toggle.
        this.mix = Math.min(1, this.mix + 1 / (this.rate * 0.025));
        const blend = 1 + (corrected - 1) * this.mix;
        l *= blend; r *= blend;
      } else {
        this.mix = Math.max(0, this.mix - 1 / (this.rate * 0.025));
        // For bypass, preserve original audio even if it exceeds full scale.
        l /= userVolume; r /= userVolume;
        const blend = 1 + (dbToGain(this.gainDb - this.guardDb) - 1) * this.mix;
        l *= blend; r *= blend;
      }
      const n = this.sequence++, slot = n % this.leftDelay.length;
      this.leftDelay[slot] = l; this.rightDelay[slot] = r;
      const peak = Math.max(Math.abs(l), Math.abs(r));
      while (this.head !== this.tail && this.peakIndices[this.head] < n - this.delay) this.head = (this.head + 1) % size;
      while (this.head !== this.tail && this.peakValues[(this.tail + size - 1) % size] <= peak) this.tail = (this.tail + size - 1) % size;
      this.peakValues[this.tail] = peak; this.peakIndices[this.tail] = n; this.tail = (this.tail + 1) % size;
      const max = this.peakValues[this.head];
      const desired = max > ceiling ? ceiling / max : 1;
      this.limiterGain = desired < this.limiterGain ? desired : this.limiterGain + (desired - this.limiterGain) * this.limiterRelease;
      const limited = enabled ? this.limiterGain : 1 + (this.limiterGain - 1) * this.mix;
      const read = (n + 1) % this.leftDelay.length;
      outL[i] = n < this.delay || this.muted || this.volume === 0 ? 0 : this.leftDelay[read] * limited * this.volume;
      if (outR) outR[i] = n < this.delay || this.muted || this.volume === 0 ? 0 : this.rightDelay[read] * limited * this.volume;
    }
  }
}
