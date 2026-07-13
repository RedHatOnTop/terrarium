// Deterministic island: heightfield, town site, building slots, vegetation
// scatter and camera POIs all derive from one seed. Pure data — no three.js
// imports here; the render layer reads this.

import { Simplex2, mulberry32 } from './rng';

export const WORLD_SIZE = 420;         // ground plane extent
export const ISLAND_R = 175;           // nominal island radius
export const WATER_LEVEL = 0;

export interface Slot {
  x: number; z: number; y: number;
  ring: number;         // distance rank from town center, drives unlock order
  rot: number;          // building yaw
  kind: 'house' | 'farm' | 'wonder';
  wonderEra?: number;   // for wonder slots: which era's monument lives here
}

export interface TreeSpot { x: number; z: number; y: number; s: number; kind: 0 | 1; townDist: number; }
export interface RockSpot { x: number; z: number; y: number; s: number; rot: number; }

export class World {
  readonly seed: number;
  private noise: Simplex2;
  private ridge: Simplex2;

  townX = 0; townZ = 0;
  slots: Slot[] = [];
  trees: TreeSpot[] = [];
  rocks: RockSpot[] = [];
  pois: Record<'center' | 'shore' | 'peak' | 'forest', { x: number; z: number }>;

  constructor(seed: number) {
    this.seed = seed;
    this.noise = new Simplex2(seed);
    this.ridge = new Simplex2(seed ^ 0x9e3779b9);
    this.pois = { center: { x: 0, z: 0 }, shore: { x: 0, z: 0 }, peak: { x: 0, z: 0 }, forest: { x: 0, z: 0 } };
    this.pickTownSite();
    this.buildSlots();
    this.scatterNature();
    this.findPois();
  }

  heightAt(x: number, z: number): number {
    const d = Math.hypot(x, z) / ISLAND_R;
    // island mask: full inside 55% radius, fades to deep sea past the rim
    const mask = 1 - smoothstep(0.55, 1.02, d);
    const base = this.noise.fbm(x * 0.006, z * 0.006, 4) * 0.5 + 0.5;
    const ridged = 1 - Math.abs(this.ridge.fbm(x * 0.004 + 7.3, z * 0.004 - 2.1, 3));
    let h = Math.pow(base, 1.25) * 20 + Math.pow(ridged, 3.2) * 16;
    h = h * mask - 3.0;
    return h;
  }

  slopeAt(x: number, z: number): number {
    const e = 1.5;
    const h = this.heightAt(x, z);
    return Math.max(
      Math.abs(this.heightAt(x + e, z) - h),
      Math.abs(this.heightAt(x, z + e) - h),
    ) / e;
  }

  isLand(x: number, z: number, margin = 0.6): boolean {
    return this.heightAt(x, z) > WATER_LEVEL + margin;
  }

  private pickTownSite() {
    // scan a spiral of candidates; want gentle land a bit inland, not high up
    const rand = mulberry32(this.seed + 11);
    let best = { x: 0, z: 0, score: -Infinity };
    for (let i = 0; i < 400; i++) {
      const a = rand() * Math.PI * 2;
      const r = 20 + rand() * 95;
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      const h = this.heightAt(x, z);
      if (h < 2 || h > 9) continue;
      const slope = this.slopeAt(x, z);
      // prefer flat, low, roomy: sample a small disc for average flatness
      let flat = 0;
      for (let k = 0; k < 6; k++) {
        const bx = x + Math.cos(k) * 12, bz = z + Math.sin(k) * 12;
        const bh = this.heightAt(bx, bz);
        flat += bh > 1.2 && bh < 11 ? 1 : 0;
      }
      const score = flat - slope * 6 - h * 0.15;
      if (score > best.score) best = { x, z, score };
    }
    this.townX = best.x; this.townZ = best.z;
  }

  private buildSlots() {
    const rand = mulberry32(this.seed + 23);
    const GA = Math.PI * (3 - Math.sqrt(5)); // golden angle
    const houses: Slot[] = [];
    let i = 0, tries = 0;
    while (houses.length < 70 && tries < 600) {
      const r = 9 + 3.4 * Math.sqrt(i);
      const a = i * GA + rand() * 0.25;
      i++; tries++;
      const x = this.townX + Math.cos(a) * r;
      const z = this.townZ + Math.sin(a) * r;
      const y = this.heightAt(x, z);
      if (y < 1.2 || y > 14 || this.slopeAt(x, z) > 0.55) continue;
      houses.push({ x, z, y, ring: r, rot: Math.atan2(this.townX - x, this.townZ - z) + (rand() - 0.5) * 0.6, kind: 'house' });
    }
    houses.sort((p, q) => p.ring - q.ring);

    // wonders: one per era 1..7, on distinct sites. Temple & windmill like
    // high ground; the rest sit near the town heart.
    const wonders: Slot[] = [];
    const wantHigh = new Set([3, 4]); // ancient temple, medieval windmill
    for (let era = 1; era <= 7; era++) {
      let best: Slot | null = null; let bestScore = -Infinity;
      for (let k = 0; k < 160; k++) {
        const a = rand() * Math.PI * 2;
        const r = wantHigh.has(era) ? 26 + rand() * 46 : 6 + rand() * 22;
        const x = this.townX + Math.cos(a) * r;
        const z = this.townZ + Math.sin(a) * r;
        const y = this.heightAt(x, z);
        if (y < 1.2 || this.slopeAt(x, z) > 0.5) continue;
        if (wonders.some(w => Math.hypot(w.x - x, w.z - z) < 14)) continue;
        if (houses.some(h => Math.hypot(h.x - x, h.z - z) < 8)) continue;
        const score = wantHigh.has(era) ? y : -r;
        if (score > bestScore) { bestScore = score; best = { x, z, y, ring: r, rot: rand() * Math.PI * 2, kind: 'wonder', wonderEra: era }; }
      }
      if (best) wonders.push(best);
    }

    // farms: flat low ring outside the houses
    const farms: Slot[] = [];
    let fi = 0; tries = 0;
    while (farms.length < 16 && tries < 500) {
      const r = 30 + 2.6 * Math.sqrt(fi * 18);
      const a = fi * GA * 1.7 + 0.9;
      fi++; tries++;
      const x = this.townX + Math.cos(a) * r;
      const z = this.townZ + Math.sin(a) * r;
      const y = this.heightAt(x, z);
      if (y < 1.0 || y > 8 || this.slopeAt(x, z) > 0.3) continue;
      if (wonders.some(w => Math.hypot(w.x - x, w.z - z) < 12)) continue;
      farms.push({ x, z, y, ring: r, rot: Math.floor(rand() * 4) * Math.PI * 0.5, kind: 'farm' });
    }
    farms.sort((p, q) => p.ring - q.ring);

    this.slots = [...houses, ...wonders, ...farms];
  }

  private scatterNature() {
    const rand = mulberry32(this.seed + 47);
    for (let k = 0; k < 4000 && this.trees.length < 950; k++) {
      const x = (rand() * 2 - 1) * ISLAND_R;
      const z = (rand() * 2 - 1) * ISLAND_R;
      const y = this.heightAt(x, z);
      if (y < 1.0 || y > 19) continue;
      if (this.slopeAt(x, z) > 0.85) continue;
      const forest = this.noise.fbm(x * 0.012 + 40, z * 0.012 - 40, 3);
      if (forest < -0.05 + rand() * 0.25) continue;
      const townDist = Math.hypot(x - this.townX, z - this.townZ);
      if (townDist < 7) continue;
      const kind: 0 | 1 = y > 11 || rand() < 0.25 ? 1 : 0; // conifers up high
      this.trees.push({ x, z, y, s: 0.75 + rand() * 0.65, kind, townDist });
    }
    for (let k = 0; k < 800 && this.rocks.length < 130; k++) {
      const x = (rand() * 2 - 1) * ISLAND_R;
      const z = (rand() * 2 - 1) * ISLAND_R;
      const y = this.heightAt(x, z);
      if (y < 0.4 || (y > 2.5 && this.slopeAt(x, z) < 0.35 && rand() < 0.7)) continue;
      if (Math.hypot(x - this.townX, z - this.townZ) < 12) continue;
      this.rocks.push({ x, z, y, s: 0.6 + rand() * 1.8, rot: rand() * Math.PI * 2 });
    }
  }

  private findPois() {
    this.pois.center = { x: this.townX, z: this.townZ };
    // shore: walk from town center outward to the waterline
    let sx = this.townX, sz = this.townZ;
    const dirA = Math.atan2(-this.townZ, -this.townX) + Math.PI; // away from island center
    for (let r = 0; r < ISLAND_R; r += 2) {
      const x = this.townX + Math.cos(dirA) * r;
      const z = this.townZ + Math.sin(dirA) * r;
      if (this.heightAt(x, z) < WATER_LEVEL + 0.5) { sx = x; sz = z; break; }
      sx = x; sz = z;
    }
    this.pois.shore = { x: sx, z: sz };
    // peak: coarse scan
    let px = 0, pz = 0, ph = -Infinity;
    for (let gx = -ISLAND_R; gx <= ISLAND_R; gx += 8) {
      for (let gz = -ISLAND_R; gz <= ISLAND_R; gz += 8) {
        const h = this.heightAt(gx, gz);
        if (h > ph) { ph = h; px = gx; pz = gz; }
      }
    }
    this.pois.peak = { x: px, z: pz };
    // forest: centroid of the densest tree cluster (coarse bucket)
    const buckets = new Map<string, { x: number; z: number; n: number }>();
    for (const t of this.trees) {
      const key = `${Math.round(t.x / 40)},${Math.round(t.z / 40)}`;
      const b = buckets.get(key) ?? { x: 0, z: 0, n: 0 };
      b.x += t.x; b.z += t.z; b.n++;
      buckets.set(key, b);
    }
    let bestB = { x: this.townX, z: this.townZ, n: 0 };
    for (const b of buckets.values()) if (b.n > bestB.n) bestB = b;
    this.pois.forest = { x: bestB.x / Math.max(1, bestB.n), z: bestB.z / Math.max(1, bestB.n) };
  }
}

export function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
