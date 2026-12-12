import { NormalizerDSP } from './normalizer-core.js';

class YYTVNormalizer extends AudioWorkletProcessor {
  constructor() {
    super();
    this.dsp = new NormalizerDSP(sampleRate);
    this.samples = 0; this.alive = true;
    this.port.onmessage = ({ data }) => {
      if (data.type === 'settings') this.dsp.configure(data.settings);
      if (data.type === 'transport') this.dsp.transport(data.volume, data.muted, data.playing);
      if (data.type === 'reset') this.dsp.reset();
      if (data.type === 'seek') this.dsp.meter.reset();
      if (data.type === 'dispose') this.alive = false;
    };
  }
  process(inputs, outputs) {
    if (!this.alive) return false;
    this.dsp.process(inputs[0] || [], outputs[0]);
    this.samples += outputs[0][0]?.length || 128;
    if (this.samples >= sampleRate / 2) {
      this.samples = 0;
      this.port.postMessage({ type: 'meter', sampledSeconds: this.dsp.program.count / 10, locked: this.dsp.program.locked, lufs: this.dsp.program.lufs, gainDb: this.dsp.gainDb, protectionDb: this.dsp.guardDb });
    }
    return true;
  }
}
registerProcessor('yytv-normalizer', YYTVNormalizer);
