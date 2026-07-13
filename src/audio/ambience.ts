// The living soundscape: wind, waves, rain, thunder, crickets, birdsong and
// fire crackle, all mixed per-frame from what the camera is actually looking
// at. Slow modulation (swell, gusts) runs in JS since update() is called
// every frame anyway — no audio-rate LFO plumbing.

import type { AudioEngine } from './engine';

export interface AmbienceMix {
  wind: number;        // 0..1 camera height + storm
  waves: number;       // 0..1 how close the focus is to the shore
  rain: number;        // 0..1
  storm: number;       // 0..1 adds low rumble under the rain
  birds: number;       // 0..1 daytime, fair weather
  crickets: number;    // 0..1 summer night
  fire: number;        // 0..1 hearth/fire near the focus
}

type Layer = { filter: BiquadFilterNode; gain: GainNode };

export class Ambience {
  private built = false;
  private wind!: Layer;
  private waves!: Layer;
  private wash!: Layer;      // second offset swell so the sea never loops
  private rain!: Layer;
  private rainBody!: Layer;  // low patter under the high hiss
  private rumble!: Layer;
  private crickets!: Layer;
  private cricketOscs: OscillatorNode[] = [];
  private fire!: Layer;
  private birdTimer = 4;
  private t = 0;
  private fireLevel = 0;     // remembered for pop scheduling

  constructor(private engine: AudioEngine) {}

  private build() {
    const e = this.engine;
    // pink noise for the broadband nature layers — white reads as TV static
    this.wind = e.noiseLayer('bandpass', 480, 0.5, true);
    this.waves = e.noiseLayer('lowpass', 420, 0.8, true);
    this.wash = e.noiseLayer('lowpass', 700, 0.8, true);
    this.rain = e.noiseLayer('bandpass', 2700, 0.35);
    this.rainBody = e.noiseLayer('lowpass', 1100, 0.8, true);
    this.rumble = e.noiseLayer('lowpass', 90, 0.8, true);
    this.fire = e.noiseLayer('bandpass', 1500, 1.0, true);

    // crickets: pure tones with audio-rate AM — a sawtooth up here aliases
    // into inharmonic garbage, a pulsed sine is what the insect actually does
    this.crickets = e.noiseLayer('bandpass', 4300, 8);
    const ctx = e.ctx!;
    for (const f of [4250, 4520]) {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = f;
      const am = ctx.createGain();
      am.gain.value = 0.5;
      const lfo = ctx.createOscillator();
      lfo.frequency.value = 28 + Math.random() * 10;
      const lg = ctx.createGain();
      lg.gain.value = 0.5;
      lfo.connect(lg).connect(am.gain);
      osc.connect(am).connect(this.crickets.filter);
      osc.start();
      lfo.start();
      this.cricketOscs.push(osc);
    }
  }

  update(dt: number, m: AmbienceMix) {
    if (!this.engine.ctx) return;
    if (!this.built) { this.build(); this.built = true; }
    this.t += dt;
    const t = this.t;
    // setTargetAtTime instead of direct assignment: per-frame value jumps
    // step at frame rate and read as zipper noise on quiet layers
    const now = this.engine.ctx.currentTime;
    const set = (l: Layer, v: number, tc = 0.18) => {
      l.gain.gain.setTargetAtTime(v, now, tc);
    };

    const gust = 0.7 + 0.3 * Math.sin(t * 0.31) * Math.sin(t * 0.13 + 2);
    set(this.wind, (0.020 + m.wind * 0.085) * gust);
    this.wind.filter.frequency.value = 380 + 260 * (0.5 + 0.5 * Math.sin(t * 0.17));

    // two swells beating against each other ≈ irregular surf
    const swellA = Math.pow(0.5 + 0.5 * Math.sin(t * 0.72), 2.2);
    const swellB = Math.pow(0.5 + 0.5 * Math.sin(t * 0.53 + 1.7), 2.2);
    set(this.waves, m.waves * (0.02 + 0.11 * swellA));
    set(this.wash, m.waves * (0.01 + 0.05 * swellB));

    set(this.rain, m.rain * 0.065);
    set(this.rainBody, m.rain * 0.045);
    set(this.rumble, m.storm * (0.05 + 0.03 * Math.sin(t * 0.9)));

    const chirpGate = Math.sin(t * 26) > 0.2 ? 1 : 0;
    const phraseGate = Math.sin(t * 0.9) > -0.3 ? 1 : 0;
    set(this.crickets, m.crickets * 0.022 * chirpGate * phraseGate, 0.04);

    // steady hiss bed; the crackle itself is discrete pops below
    set(this.fire, m.fire * (0.022 + 0.008 * Math.sin(t * 1.7)));
    this.fireLevel = m.fire;
    if (m.fire > 0.04 && Math.random() < dt * (1.5 + m.fire * 8)) this.pop();

    this.birdTimer -= dt;
    if (this.birdTimer <= 0) {
      this.birdTimer = 2.5 + Math.random() * 9;
      if (m.birds > 0.3 && Math.random() < m.birds) this.chirp();
    }
  }

  /** One discrete fire crackle: a filtered noise tick a few ms long. */
  private pop() {
    const ctx = this.engine.ctx!;
    const t0 = ctx.currentTime + Math.random() * 0.03;
    const src = ctx.createBufferSource();
    src.buffer = this.engine.noise;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 700 + Math.random() * 2200;
    bp.Q.value = 2.5;
    const dur = 0.015 + Math.random() * 0.05;
    const g = ctx.createGain();
    g.gain.setValueAtTime(this.fireLevel * (0.03 + Math.random() * 0.05), t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(bp).connect(g).connect(this.engine.ambBus);
    src.start(t0, Math.random() * 3);
    src.stop(t0 + dur + 0.02);
  }

  /** One little procedural bird phrase, panned somewhere in the trees. */
  private chirp() {
    const ctx = this.engine.ctx!;
    const t0 = ctx.currentTime + Math.random() * 0.3;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const pan = ctx.createStereoPanner();
    pan.pan.value = Math.random() * 1.4 - 0.7;
    osc.type = 'sine';
    gain.gain.value = 0;
    osc.connect(gain).connect(pan).connect(this.engine.ambBus);
    gain.connect(this.engine.reverb);

    const base = 2300 + Math.random() * 1500;
    let t = t0;
    const syllables = 2 + (Math.random() * 3 | 0);
    osc.frequency.setValueAtTime(base, t);
    for (let i = 0; i < syllables; i++) {
      const dur = 0.05 + Math.random() * 0.09;
      const peak = base * (1.1 + Math.random() * 0.35);
      osc.frequency.exponentialRampToValueAtTime(peak, t + dur * 0.5);
      osc.frequency.exponentialRampToValueAtTime(base * (0.9 + Math.random() * 0.15), t + dur);
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.022 + Math.random() * 0.012, t + dur * 0.3);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      t += dur + 0.03 + Math.random() * 0.1;
    }
    osc.start(t0);
    osc.stop(t + 0.1);
  }

  /** Distant thunder, `delay` seconds after the flash. */
  thunder(delay: number) {
    const ctx = this.engine.ctx;
    if (!ctx) return;
    const t0 = ctx.currentTime + delay;
    const dur = 2.2 + Math.random() * 1.8;

    const src = ctx.createBufferSource();
    src.buffer = this.engine.pink;
    src.loop = true;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(320, t0);
    lp.frequency.exponentialRampToValueAtTime(45, t0 + dur);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(0.30 + Math.random() * 0.15, t0 + 0.10);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(lp).connect(gain).connect(this.engine.ambBus);
    gain.connect(this.engine.reverb);
    src.start(t0);
    src.stop(t0 + dur + 0.1);

    const sub = ctx.createOscillator();
    sub.frequency.setValueAtTime(52, t0);
    sub.frequency.exponentialRampToValueAtTime(28, t0 + dur);
    const sg = ctx.createGain();
    sg.gain.setValueAtTime(0.0001, t0);
    sg.gain.exponentialRampToValueAtTime(0.12, t0 + 0.15);
    sg.gain.exponentialRampToValueAtTime(0.0001, t0 + dur * 0.8);
    sub.connect(sg).connect(this.engine.ambBus);
    sub.start(t0);
    sub.stop(t0 + dur);
  }
}
