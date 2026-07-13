// Low-poly island terrain: non-indexed plane, one flat color per face, height
// and season drive the color. Seasonal changes crossfade on the CPU over a
// couple of seconds (194k floats — fine at transition time, zero cost after).

import * as THREE from 'three';
import { World, WORLD_SIZE, smoothstep } from '../sim/world';
import { GROUND, DROUGHT_GRASS } from './palette';
import { mulberry32 } from '../sim/rng';
import { laneAt, type Lane } from './townPlan';

const SEGS = 170;
const STEP = WORLD_SIZE / SEGS;

export class Terrain {
  readonly mesh: THREE.Mesh;
  private colorAttr: THREE.BufferAttribute;
  private faceHeight: Float32Array;    // centroid height per face
  private faceSlope: Float32Array;
  private faceVar: Float32Array;       // stable per-face variation 0..1
  private faceX: Float32Array;         // centroid, for path rasterisation
  private faceZ: Float32Array;
  private faceWear: Float32Array;      // 0..1 trampled ground along the paths
  private from: Float32Array;
  private to: Float32Array;
  private mixT = 1;                    // 1 = transition done
  private currentKey = '';
  private seeded = false;              // has the plaza been worn in yet
  private lastSeason = 0;
  private lastDrought = 0;
  private lastWet = 0;

  constructor(private world: World) {
    let geo: THREE.BufferGeometry = new THREE.PlaneGeometry(WORLD_SIZE, WORLD_SIZE, SEGS, SEGS);
    geo.rotateX(-Math.PI / 2);
    geo = geo.toNonIndexed();
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      pos.setY(i, world.heightAt(pos.getX(i), pos.getZ(i)));
    }
    geo.computeVertexNormals();

    const faceCount = pos.count / 3;
    this.faceHeight = new Float32Array(faceCount);
    this.faceSlope = new Float32Array(faceCount);
    this.faceVar = new Float32Array(faceCount);
    this.faceX = new Float32Array(faceCount);
    this.faceZ = new Float32Array(faceCount);
    this.faceWear = new Float32Array(faceCount);
    const rand = mulberry32(world.seed + 99);
    for (let f = 0; f < faceCount; f++) {
      const i = f * 3;
      const y0 = pos.getY(i), y1 = pos.getY(i + 1), y2 = pos.getY(i + 2);
      this.faceHeight[f] = (y0 + y1 + y2) / 3;
      this.faceSlope[f] = Math.max(y0, y1, y2) - Math.min(y0, y1, y2);
      this.faceVar[f] = rand();
      this.faceX[f] = (pos.getX(i) + pos.getX(i + 1) + pos.getX(i + 2)) / 3;
      this.faceZ[f] = (pos.getZ(i) + pos.getZ(i + 1) + pos.getZ(i + 2)) / 3;
    }

    const colors = new Float32Array(pos.count * 3);
    this.colorAttr = new THREE.BufferAttribute(colors, 3);
    geo.setAttribute('color', this.colorAttr);
    this.from = new Float32Array(faceCount * 3);
    this.to = new Float32Array(faceCount * 3);

    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true, flatShading: true, roughness: 0.95, metalness: 0,
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.receiveShadow = true;

    this.computeTarget(0, 0);
    this.from.set(this.to);
    this.applyMix(1);
  }

  /**
   * The height of the ground *as drawn*, not as the noise function imagines it.
   *
   * The mesh is a 2.47 m grid of flat triangles, so the drawn surface sags below
   * `heightAt` between the vertices — by as much as a third of a metre on a bank.
   * Anything laid on the ground (a road, a field, a tuft of grass) has to use the
   * triangle it is actually sitting on, or it floats over the hollows and sinks
   * into the rises, which is precisely the artefact that gives away a decal.
   */
  surfaceY(x: number, z: number): number {
    const gx = (x + WORLD_SIZE / 2) / STEP;
    const gz = (z + WORLD_SIZE / 2) / STEP;
    const ix = Math.max(0, Math.min(SEGS - 1, Math.floor(gx)));
    const iz = Math.max(0, Math.min(SEGS - 1, Math.floor(gz)));
    const u = Math.max(0, Math.min(1, gx - ix));
    const v = Math.max(0, Math.min(1, gz - iz));
    const x0 = ix * STEP - WORLD_SIZE / 2, x1 = x0 + STEP;
    const z0 = iz * STEP - WORLD_SIZE / 2, z1 = z0 + STEP;
    const h = this.world.heightAt.bind(this.world);
    // PlaneGeometry splits each cell into (a,b,d) and (b,c,d): the diagonal runs
    // from the +x,-z corner to the -x,+z one, so u+v ≤ 1 picks the first triangle
    if (u + v <= 1) {
      const ha = h(x0, z0), hb = h(x0, z1), hd = h(x1, z0);
      return ha + (hd - ha) * u + (hb - ha) * v;
    }
    const hb = h(x0, z1), hc = h(x1, z1), hd = h(x1, z0);
    return hc + (hb - hc) * (1 - u) + (hd - hc) * (1 - v);
  }

  /** Call when season/drought/wetness changes; call update(dt) every frame. */
  setSeason(season: number, drought: number, wet = 0) {
    const key = `${season}:${drought.toFixed(1)}:${wet.toFixed(1)}`;
    if (key === this.currentKey) return;
    this.currentKey = key;
    this.lastSeason = season; this.lastDrought = drought; this.lastWet = wet;
    // current visual state becomes the fade source
    this.captureCurrent();
    this.computeTarget(season, drought, wet);
    this.mixT = 0;
  }

  /**
   * The dirt the road wears into the ground around itself.
   *
   * The lane surface itself is a real mesh now (see ground.ts) — this is the
   * shoulder: the wide, ragged, walked-on halo that a paved strip never has and
   * that every road that people actually use always does. Without it the town's
   * streets read as stickers laid on a lawn.
   *
   * Incremental on purpose: each new lot rasterises only its own lane (57k faces ×
   * one lane), so a build never hitches the frame. Old shoulders never move —
   * which is also the honest behaviour: ground, once trodden, stays trodden.
   */
  stain(lanes: Lane[], plazaR: number) {
    if (!lanes.length && this.seeded) return;
    if (!this.seeded) {
      this.seeded = true;
      this.rasterDisc(this.world.townX, this.world.townZ, plazaR + 1.5, 0.62);
    }
    const p = { x: 0, z: 0 };
    for (const l of lanes) {
      const strength = l.main ? 0.60 : 0.34;
      let px = l.x1, pz = l.z1;
      for (let i = 1; i <= 5; i++) {
        laneAt(l, i / 5, p);
        this.rasterSeg(px, pz, p.x, p.z, strength);
        px = p.x; pz = p.z;
      }
    }
    this.captureCurrent();
    this.computeTarget(this.lastSeason, this.lastDrought, this.lastWet);
    this.mixT = 0;
  }

  private rasterSeg(x1: number, z1: number, x2: number, z2: number, strength: number) {
    const dx = x2 - x1, dz = z2 - z1;
    const lenSq = dx * dx + dz * dz || 1;
    // wider and softer than the road it shoulders: this is scuffed grass, not paving
    const core = 1.9, feather = 4.4;
    const minX = Math.min(x1, x2) - feather, maxX = Math.max(x1, x2) + feather;
    const minZ = Math.min(z1, z2) - feather, maxZ = Math.max(z1, z2) + feather;
    for (let f = 0; f < this.faceWear.length; f++) {
      const fx = this.faceX[f], fz = this.faceZ[f];
      if (fx < minX || fx > maxX || fz < minZ || fz > maxZ) continue;
      const t = Math.max(0, Math.min(1, ((fx - x1) * dx + (fz - z1) * dz) / lenSq));
      const d = Math.hypot(fx - (x1 + dx * t), fz - (z1 + dz * t));
      let w = smoothstep(feather, core, d) * strength;
      // paths thin out over rock and vanish into the beach — nobody paves a cliff
      if (this.faceSlope[f] > 1.45) w *= 0.45;
      if (this.faceHeight[f] < 1.6) w *= 0.2;
      w *= 0.75 + this.faceVar[f] * 0.35;   // ragged edges, not a painted stripe
      if (w > this.faceWear[f]) this.faceWear[f] = Math.min(1, w);
    }
  }

  private rasterDisc(x: number, z: number, r: number, strength: number) {
    for (let f = 0; f < this.faceWear.length; f++) {
      const d = Math.hypot(this.faceX[f] - x, this.faceZ[f] - z);
      if (d > r + 1.6) continue;
      let w = smoothstep(r + 1.6, r * 0.5, d) * strength;
      w *= 0.8 + this.faceVar[f] * 0.25;
      if (w > this.faceWear[f]) this.faceWear[f] = Math.min(1, w);
    }
  }

  update(dt: number) {
    if (this.mixT >= 1) return;
    this.mixT = Math.min(1, this.mixT + dt / 2.5);
    this.applyMix(this.mixT * this.mixT * (3 - 2 * this.mixT));
  }

  private captureCurrent() {
    const c = this.colorAttr.array as Float32Array;
    const faceCount = this.faceHeight.length;
    for (let f = 0; f < faceCount; f++) {
      const i = f * 9;
      this.from[f * 3] = c[i]; this.from[f * 3 + 1] = c[i + 1]; this.from[f * 3 + 2] = c[i + 2];
    }
  }

  private computeTarget(season: number, drought: number, wet = 0) {
    const p = GROUND[season];
    const wetMul = 1 - wet * 0.18;
    const ga = p.grassA.clone().lerp(DROUGHT_GRASS[0], drought);
    const gb = p.grassB.clone().lerp(DROUGHT_GRASS[1], drought);
    // trodden earth, tinted off the season's own sand so it belongs to the light.
    // In winter the paths stay visible through the snow — trampled, not plowed.
    const dirt = p.sand.clone().lerp(new THREE.Color(0x6b4d33), 0.62);
    if (season === 3) dirt.lerp(p.snow, 0.30);
    const tmp = new THREE.Color();
    const faceCount = this.faceHeight.length;
    for (let f = 0; f < faceCount; f++) {
      const h = this.faceHeight[f];
      const slope = this.faceSlope[f];
      const v = this.faceVar[f];
      if (h < 1.4) tmp.copy(p.sand).offsetHSL(0, 0, (v - 0.5) * 0.05);
      else if (slope > 1.35) tmp.copy(p.rock).offsetHSL(0, 0, (v - 0.5) * 0.10);
      else {
        tmp.copy(ga).lerp(gb, v);
        if (h < 2.6) tmp.lerp(p.sand, (2.6 - h) / 1.2 * 0.5);
        // winter snow settles where the ground is flat and open. Keying it off a
        // per-face random gives salt-and-pepper, not drifts, and an evenly white
        // island loses every bit of its shape — slope is what has to drive it.
        if (season === 3) {
          const cover = 0.10 + 0.72 * smoothstep(1.5, 0.3, slope) * smoothstep(0.8, 10.0, h);
          tmp.lerp(p.snow, Math.min(0.9, cover + (v - 0.5) * 0.10));
        }
      }

      // Summit snow. A hard `h > snowline` cut painted every face above the line
      // pure white — including the cliff faces, which snow slides straight off —
      // and left a jagged white scar across the ridges. It has to come in over a
      // band, and it has to prefer the flat ground, exactly like the winter cover.
      const alt = smoothstep(p.snowline, p.snowline + 9, h);
      if (alt > 0.001) {
        const settle = 0.2 + 0.8 * smoothstep(1.4, 0.5, slope);
        tmp.lerp(p.snow, alt * settle * 0.88 + (v - 0.5) * 0.04 * alt);
      }
      // rain-darkened ground, strongest on the lowlands where puddles sit
      if (wet > 0 && h < p.snowline) tmp.multiplyScalar(wetMul - wet * 0.06 * Math.max(0, 1 - h / 8));
      // the path web goes on last so feet win over snow, drought and rain alike
      const wear = this.faceWear[f];
      if (wear > 0.01) tmp.lerp(dirt, Math.min(0.78, wear));
      this.to[f * 3] = tmp.r; this.to[f * 3 + 1] = tmp.g; this.to[f * 3 + 2] = tmp.b;
    }
  }

  private applyMix(k: number) {
    const c = this.colorAttr.array as Float32Array;
    const faceCount = this.faceHeight.length;
    for (let f = 0; f < faceCount; f++) {
      const r = this.from[f * 3] + (this.to[f * 3] - this.from[f * 3]) * k;
      const g = this.from[f * 3 + 1] + (this.to[f * 3 + 1] - this.from[f * 3 + 1]) * k;
      const b = this.from[f * 3 + 2] + (this.to[f * 3 + 2] - this.from[f * 3 + 2]) * k;
      const i = f * 9;
      c[i] = r; c[i + 1] = g; c[i + 2] = b;
      c[i + 3] = r; c[i + 4] = g; c[i + 5] = b;
      c[i + 6] = r; c[i + 7] = g; c[i + 8] = b;
    }
    this.colorAttr.needsUpdate = true;
  }
}
