// WebAudio bootstrap. Browsers gate audio behind a user gesture, so the graph
// is built lazily on the first pointer/key event and every caller must treat
// `ctx` as possibly-null until then. Every sound in the app is synthesized
// from oscillators and one shared noise loop — zero audio assets.

const MUTE_KEY = 'terrarium-muted';

// Full-scale synth output is fatiguing; sit well below it by default.
const DEFAULT_VOLUME = 0.4;

export class AudioEngine {
  ctx: AudioContext | null = null;
  ambBus!: GainNode;
  musicBus!: GainNode;
  noise!: AudioBuffer;
  pink!: AudioBuffer;     // -3dB/oct: wind, surf and rumble without the hiss
  reverb!: GainNode;      // send here for a long soft tail

  onstate: (muted: boolean) => void = () => {};

  private master!: GainNode;
  private muted = localStorage.getItem(MUTE_KEY) === '1';

  get isMuted(): boolean { return this.muted; }

  /** First user gesture. Safe to call every time — resumes if suspended. */
  start() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    const ctx = this.ctx = new AudioContext();

    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : DEFAULT_VOLUME;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -20; comp.knee.value = 14; comp.ratio.value = 5;
    this.master.connect(comp).connect(ctx.destination);

    this.ambBus = ctx.createGain();
    this.ambBus.gain.value = 1;
    this.ambBus.connect(this.master);
    this.musicBus = ctx.createGain();
    this.musicBus.gain.value = 1;
    this.musicBus.connect(this.master);

    // shared white-noise loop for wind/waves/rain/fire/thunder
    const n = ctx.sampleRate * 4;
    this.noise = ctx.createBuffer(1, n, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;

    // pink noise (Paul Kellett economy filter over the same length)
    this.pink = ctx.createBuffer(1, n, ctx.sampleRate);
    const p = this.pink.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < n; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.997 * b0 + 0.029 * w;
      b1 = 0.985 * b1 + 0.0326 * w;
      b2 = 0.95 * b2 + 0.0526 * w;
      p[i] = (b0 + b1 + b2 + w * 0.05) * 1.2; // ≈ white-noise RMS
    }

    // synthetic hall: stereo noise with an exponential tail
    const conv = ctx.createConvolver();
    const rn = (ctx.sampleRate * 3.0) | 0;
    const ir = ctx.createBuffer(2, rn, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const cd = ir.getChannelData(ch);
      for (let i = 0; i < rn; i++) cd[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / rn, 2.8);
    }
    conv.buffer = ir;
    const wet = ctx.createGain();
    wet.gain.value = 0.55;
    this.reverb = ctx.createGain();
    this.reverb.connect(conv).connect(wet).connect(this.master);

    this.onstate(this.muted);
  }

  setMuted(m: boolean) {
    this.muted = m;
    localStorage.setItem(MUTE_KEY, m ? '1' : '0');
    if (this.ctx && this.master) {
      const t = this.ctx.currentTime;
      this.master.gain.cancelScheduledValues(t);
      this.master.gain.setTargetAtTime(m ? 0 : DEFAULT_VOLUME, t, 0.25);
    }
    this.onstate(m);
  }

  toggle() { this.setMuted(!this.muted); }

  /** Looped noise → filter → gain(0): the workhorse ambience layer. */
  noiseLayer(type: BiquadFilterType, freq: number, q = 0.8, pink = false): { filter: BiquadFilterNode; gain: GainNode } {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = pink ? this.pink : this.noise;
    src.loop = true;
    src.start(0, Math.random() * 3);
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = freq;
    filter.Q.value = q;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    src.connect(filter).connect(gain).connect(this.ambBus);
    return { filter, gain };
  }
}
