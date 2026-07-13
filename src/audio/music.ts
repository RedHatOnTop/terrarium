// Generative music: sparse pentatonic notes random-walking over a quiet
// drone, everything drenched in the shared reverb. The instrument follows
// the era — breath flute in the wild ages, plucked string for the farming
// ages, bells for the built ages, soft pads for the electric ones.

import type { AudioEngine } from './engine';

// C major pentatonic across three octaves
const SCALE: number[] = [];
for (const oct of [0.5, 1, 2]) {
  for (const f of [261.63, 293.66, 329.63, 392.0, 440.0]) SCALE.push(f * oct);
}

type Voice = 'breath' | 'pluck' | 'bell' | 'pad';
const ERA_VOICE: Voice[] = ['breath', 'breath', 'pluck', 'pluck', 'bell', 'bell', 'pad', 'pad'];

export class Music {
  era = 0;
  festival = false;

  private timer = 3;
  private beatTimer = 0;
  private degree = 6;
  private droneOn = false;

  constructor(private engine: AudioEngine) {}

  update(dt: number, night: number) {
    const ctx = this.engine.ctx;
    if (!ctx) return;
    if (!this.droneOn) { this.drone(); this.droneOn = true; }

    this.timer -= dt * (this.festival ? 2.6 : 1);
    if (this.timer <= 0) {
      this.timer = 3.5 + Math.random() * 5.5 + night * 2;
      this.step();
    }

    if (this.festival) {
      this.beatTimer -= dt;
      if (this.beatTimer <= 0) {
        this.beatTimer = 0.62;
        this.drum(Math.random() < 0.25 ? 0.6 : 1);
      }
    }
  }

  /** Random-walk one note (sometimes a dyad) on the pentatonic scale. */
  private step() {
    this.degree += (Math.random() * 5 | 0) - 2;
    this.degree = Math.max(2, Math.min(SCALE.length - 2, this.degree));
    const voice = ERA_VOICE[Math.min(this.era, ERA_VOICE.length - 1)];
    this.note(SCALE[this.degree], voice, 1);
    if (Math.random() < 0.22) this.note(SCALE[this.degree - 2], voice, 0.6, 0.12);
  }

  /** Three rising notes for a discovery. */
  motif() {
    const voice = ERA_VOICE[Math.min(this.era, ERA_VOICE.length - 1)];
    const base = 5 + (Math.random() * 4 | 0);
    for (let i = 0; i < 3; i++) this.note(SCALE[base + i * 2], voice, 0.9 - i * 0.15, i * 0.21);
  }

  /** Slow chord swell for an era dawn. */
  swell() {
    for (const [i, d] of [0, 2, 4, 7].entries()) {
      this.note(SCALE[4 + d], 'pad', 0.8 - i * 0.1, i * 0.35);
    }
  }

  /** Tiny sparkle for a blessing / planted tree. */
  chime() {
    const base = 8 + (Math.random() * 3 | 0);
    this.note(SCALE[base], 'bell', 0.5);
    this.note(SCALE[base + 3], 'bell', 0.35, 0.15);
  }

  private out(when: number, peak: number, attack: number, release: number): GainNode {
    const ctx = this.engine.ctx!;
    const g = ctx.createGain();
    const t0 = ctx.currentTime + when;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.001, peak), t0 + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + attack + release);
    g.connect(this.engine.musicBus);
    g.connect(this.engine.reverb);
    return g;
  }

  private note(freq: number, voice: Voice, vel: number, when = 0) {
    const ctx = this.engine.ctx;
    if (!ctx || !freq) return;
    const t0 = ctx.currentTime + when;

    if (voice === 'breath') {
      const g = this.out(when, 0.055 * vel, 0.25, 2.2);
      const osc = ctx.createOscillator();
      osc.frequency.value = freq;
      osc.connect(g);
      osc.start(t0); osc.stop(t0 + 3);
      const breath = ctx.createBufferSource();
      breath.buffer = this.engine.noise;
      breath.loop = true;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass'; bp.frequency.value = freq * 2; bp.Q.value = 12;
      const bg = this.out(when, 0.02 * vel, 0.3, 1.8);
      breath.connect(bp).connect(bg);
      breath.start(t0); breath.stop(t0 + 3);

    } else if (voice === 'pluck') {
      // Karplus-Strong: a noise tap circling a tuned feedback delay
      const burst = ctx.createBufferSource();
      burst.buffer = this.engine.noise;
      const del = ctx.createDelay(0.05);
      del.delayTime.value = 1 / freq;
      const fb = ctx.createGain(); fb.gain.value = 0.935;
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2800;
      del.connect(lp).connect(fb).connect(del);
      const g = this.out(when, 0.16 * vel, 0.01, 2.4);
      burst.connect(del);
      del.connect(g);
      burst.start(t0);
      burst.stop(t0 + 0.015);
      window.setTimeout(() => { fb.disconnect(); del.disconnect(); }, (when + 3.2) * 1000);

    } else if (voice === 'bell') {
      for (const [ratio, amp, rel] of [[1, 0.6, 2.8], [2.42, 0.22, 1.6], [4.05, 0.09, 0.9]] as const) {
        const osc = ctx.createOscillator();
        osc.frequency.value = freq * ratio * (1 + (Math.random() - 0.5) * 0.002);
        const g = this.out(when, 0.09 * amp * vel, 0.012, rel);
        osc.connect(g);
        osc.start(t0); osc.stop(t0 + rel + 0.3);
      }

    } else {
      // pad: three detuned triangles under a gentle lowpass
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass'; lp.frequency.value = Math.min(2400, freq * 3);
      const g = this.out(when, 0.045 * vel, 1.6, 4.5);
      lp.connect(g);
      for (const cents of [-5, 0, 6]) {
        const osc = ctx.createOscillator();
        osc.type = 'triangle';
        osc.frequency.value = freq * Math.pow(2, cents / 1200);
        osc.connect(lp);
        osc.start(t0); osc.stop(t0 + 6.5);
      }
    }
  }

  /** Soft festival hand-drum. */
  private drum(vel: number) {
    const ctx = this.engine.ctx!;
    const t0 = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.frequency.setValueAtTime(140, t0);
    osc.frequency.exponentialRampToValueAtTime(55, t0 + 0.12);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.09 * vel, t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.22);
    g.connect(this.engine.musicBus);
    osc.connect(g);
    osc.start(t0); osc.stop(t0 + 0.3);
  }

  /** Quiet root-and-fifth bed under everything. */
  private drone() {
    const ctx = this.engine.ctx!;
    for (const [f, amp] of [[65.41, 0.016], [98.0, 0.010]] as const) {
      const osc = ctx.createOscillator();
      osc.frequency.value = f;
      const g = ctx.createGain();
      g.gain.value = 0;
      g.gain.setTargetAtTime(amp, ctx.currentTime, 6);
      osc.connect(g).connect(this.engine.musicBus);
      osc.start();
    }
  }
}
