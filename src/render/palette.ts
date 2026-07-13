// The color system. One warm pastel family, seasonal variation, a day-phase
// sky score, and per-era wardrobe. All hue decisions live here.

import * as THREE from 'three';

const C = (hex: number) => new THREE.Color(hex);

export const SEASONS = ['spring', 'summer', 'autumn', 'winter'] as const;

export interface GroundPalette {
  grassA: THREE.Color; grassB: THREE.Color;
  sand: THREE.Color;
  rock: THREE.Color;
  snowline: number;
  snow: THREE.Color;
}

// index by season: 0 spring, 1 summer, 2 autumn, 3 winter
export const GROUND: GroundPalette[] = [
  // snowlines sit high on purpose: below ~21 the white creeps down the hillsides
  // and the island stops reading as a warm place
  { grassA: C(0x8fbf6a), grassB: C(0x6ca854), sand: C(0xe8d5a3), rock: C(0x9a8f84), snowline: 22.0, snow: C(0xf4f6f2) },
  { grassA: C(0x7bb254), grassB: C(0x578f43), sand: C(0xeeddab), rock: C(0x9c9083), snowline: 23.5, snow: C(0xf4f6f2) },
  { grassA: C(0xc2a05c), grassB: C(0x9d8148), sand: C(0xe4cf9e), rock: C(0x968a7e), snowline: 21.0, snow: C(0xf2f3ef) },
  // winter keeps real value range: a flat white island reads as a blown-out
  // frame, so the snow stays off the low ground and the rock shows through
  { grassA: C(0x8d9c94), grassB: C(0x69786f), sand: C(0xb0a687), rock: C(0x5e5a57), snowline: 13.0, snow: C(0xf6f8f6) },
];

// summer drought bleaches the meadow toward straw
export const DROUGHT_GRASS: [THREE.Color, THREE.Color] = [C(0xd3b96d), C(0xb59a55)];

export const TRUNK = C(0x7a5c44);

// canopy variation range [a, b] per season
export const BROADLEAF: [THREE.Color, THREE.Color][] = [
  [C(0x92c96f), C(0x6fae57)],   // spring — fresh
  [C(0x63a84f), C(0x47893c)],   // summer — deep
  [C(0xd99a44), C(0xc25f33)],   // autumn — fire
  [C(0x9b8877), C(0x7d6f62)],   // winter — bare wood tones
];
export const CONIFER: [THREE.Color, THREE.Color][] = [
  [C(0x4f8a55), C(0x3c7247)],
  [C(0x477f4e), C(0x356a40)],
  [C(0x4d7f50), C(0x3a6a42)],
  [C(0xb9cec0), C(0x8fae9a)],   // winter — snow-dusted
];

export const WATER = {
  deep: C(0x1e5f7e),
  shallow: C(0x4fb3c1),
  foam: C(0xeafaf6),
  deepWinter: C(0x2a5468),
  shallowWinter: C(0x6fa9b5),
};

// ---- sky score --------------------------------------------------------------

export interface SkyFrame {
  t: number;                    // dayPhase 0..1 (0 = midnight)
  top: THREE.Color; horizon: THREE.Color;
  sun: THREE.Color; sunI: number;
  hemiSky: THREE.Color; hemiGround: THREE.Color; hemiI: number;
  fog: THREE.Color;
  stars: number;                // 0..1
}

const F = (t: number, top: number, horizon: number, sun: number, sunI: number,
  hemiSky: number, hemiGround: number, hemiI: number, fog: number, stars: number): SkyFrame =>
  ({ t, top: C(top), horizon: C(horizon), sun: C(sun), sunI, hemiSky: C(hemiSky), hemiGround: C(hemiGround), hemiI, fog: C(fog), stars });

export const SKY_SCORE: SkyFrame[] = [
  F(0.00, 0x070b22, 0x141b3d, 0x8fa8ff, 0.05, 0x1c2647, 0x11131f, 0.35, 0x0d1330, 1.0),
  F(0.20, 0x0d1230, 0x2c2450, 0xb08cff, 0.06, 0x252c52, 0x161522, 0.38, 0x181742, 0.85),
  F(0.26, 0x3f4a7e, 0xf2a06b, 0xffb070, 1.30, 0x63628e, 0x3d3230, 0.55, 0xe4986f, 0.15),
  F(0.34, 0x7fb3dd, 0xf6e3c2, 0xfff0d0, 2.10, 0x9db8d8, 0x6a6152, 0.75, 0xd9e4e4, 0.0),
  F(0.50, 0x8ecdee, 0xeef7f4, 0xfff6e2, 2.60, 0xbdd8ea, 0x7b7261, 0.85, 0xe4f0ef, 0.0),
  F(0.66, 0x86bfe6, 0xf4ead0, 0xffedc9, 2.20, 0xaac4dc, 0x746b59, 0.78, 0xe0e9e3, 0.0),
  F(0.74, 0x5d7ab2, 0xffb877, 0xffa257, 1.45, 0x7e7fa2, 0x4f4238, 0.60, 0xf0aa76, 0.1),
  F(0.80, 0x2a3263, 0xe07a6d, 0xff8f66, 0.55, 0x474e7c, 0x2c2733, 0.45, 0x9c5f68, 0.45),
  F(0.86, 0x101636, 0x3d2f5c, 0xa090ff, 0.08, 0x272f55, 0x181724, 0.36, 0x252052, 0.9),
  F(1.00, 0x070b22, 0x141b3d, 0x8fa8ff, 0.05, 0x1c2647, 0x11131f, 0.35, 0x0d1330, 1.0),
];

const scratch = {
  top: new THREE.Color(), horizon: new THREE.Color(), sun: new THREE.Color(),
  hemiSky: new THREE.Color(), hemiGround: new THREE.Color(), fog: new THREE.Color(),
};

export interface SkySample {
  top: THREE.Color; horizon: THREE.Color; sun: THREE.Color; sunI: number;
  hemiSky: THREE.Color; hemiGround: THREE.Color; hemiI: number;
  fog: THREE.Color; stars: number;
}

/** Sample the sky score at a day phase; returned colors are shared scratch. */
export function skyAt(phase: number): SkySample {
  const p = ((phase % 1) + 1) % 1;
  let a = SKY_SCORE[0], b = SKY_SCORE[SKY_SCORE.length - 1];
  for (let i = 0; i < SKY_SCORE.length - 1; i++) {
    if (p >= SKY_SCORE[i].t && p <= SKY_SCORE[i + 1].t) { a = SKY_SCORE[i]; b = SKY_SCORE[i + 1]; break; }
  }
  const span = Math.max(1e-5, b.t - a.t);
  const k = (p - a.t) / span;
  const e = k * k * (3 - 2 * k);
  return {
    top: scratch.top.copy(a.top).lerp(b.top, e),
    horizon: scratch.horizon.copy(a.horizon).lerp(b.horizon, e),
    sun: scratch.sun.copy(a.sun).lerp(b.sun, e),
    sunI: a.sunI + (b.sunI - a.sunI) * e,
    hemiSky: scratch.hemiSky.copy(a.hemiSky).lerp(b.hemiSky, e),
    hemiGround: scratch.hemiGround.copy(a.hemiGround).lerp(b.hemiGround, e),
    hemiI: a.hemiI + (b.hemiI - a.hemiI) * e,
    fog: scratch.fog.copy(a.fog).lerp(b.fog, e),
    stars: a.stars + (b.stars - a.stars) * e,
  };
}

// ---- wardrobe: agent body colors per era ------------------------------------

export const WARDROBE: THREE.Color[][] = [
  [C(0x6b4f3a), C(0x574033), C(0x7d6248)],                                            // dawn: fur
  [C(0x6b4f3a), C(0xa78a5f), C(0x8a6a4c), C(0x74563e)],                               // stone: fur + hide
  [C(0xcbb894), C(0xa66a4a), C(0x8f8a5f), C(0xb59a70)],                               // agrarian: undyed cloth, clay
  [C(0xe8e2d0), C(0x5a6b9e), C(0xb0653f), C(0xcfc4a4)],                               // ancient: linen, indigo, terracotta
  [C(0x7d8a5a), C(0x8a4a52), C(0x5a6b8e), C(0xb5a482), C(0x6e5a44)],                  // medieval: wool
  [C(0x4a4e5a), C(0x6e5a44), C(0x8a8d94), C(0x3d4a63), C(0x7a4a42)],                  // industrial: coats
  [C(0xd94f4f), C(0x4a90c2), C(0xe8c84a), C(0x58b06a), C(0xeaeaea), C(0x555a66)],     // modern: brights
  [C(0xf2f4f8), C(0x6fe0e8), C(0xd98fe8), C(0x8fa8ff), C(0xc9f2d8)],                  // hyper: glowwear
];

// Skin and hair are era-independent — the wardrobe changes, the people do not.
export const SKIN: THREE.Color[] = [
  C(0xe8c39e), C(0xd9a97c), C(0xc08e63), C(0xa2704a), C(0x8d5f3d), C(0x6d452c),
];
export const HAIR: THREE.Color[] = [
  C(0x241d18), C(0x3d2c1e), C(0x5a3f28), C(0x7d5a35), C(0x2f3336), C(0x9a8b74),
];
