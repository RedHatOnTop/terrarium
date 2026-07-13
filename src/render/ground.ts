// The ground the town stands on.
//
// A civilization is not a set of buildings dropped on a lawn — it is a *surface*.
// Feet wear a track, carts widen it, someone lays gravel in it, someone else sets
// stones, and eight ages later there is asphalt with a line painted down it. The
// island had none of that: a stone-age camp and a luminous megacity stood on the
// identical untouched grass, which is the single loudest thing wrong with the
// frame, because it says nobody has ever lived here.
//
// So this lays a real surface on the town plan: lanes, the square, an apron under
// every lot, and the fields — and it re-paves the lot of it every time the age
// turns. Three meshes, rebuilt only when the town or the age actually changes:
//
//   surface  roads + plaza + lots        rebuilt on new lots or a new age
//   fields   crop parcels, furrowed      geometry on new farms, colour on the season
//   glow     lane strips, the last age   additive, night-facing
//
// Everything is welded to `terrain.surfaceY`, the *drawn* height rather than the
// noise, so the paving hugs the triangles instead of hovering over the hollows.

import * as THREE from 'three';
import type { World } from '../sim/world';
import type { Terrain } from './terrain';
import { laneAt, type Lane, type TownPlan } from './townPlan';
import { mulberry32 } from '../sim/rng';
import { GROUND } from './palette';

const LIFT = 0.055;        // clear of the triangle it rides on, and nothing more

interface Paving {
  road: number;            // the wearing course
  plaza: number;           // the square, always a shade more formal than the lane
  jitter: number;          // per-quad value spread — this is what reads as *stones*
  width: number;           // lane width multiplier
  rough: number;
  dashes: boolean;         // a painted centre line
  glow?: number;           // luminous edge strips
}

// Eight ages of road-building. The widths grow because the traffic does; the
// jitter falls because a road stops being a collection of things and becomes a
// surface; the colour cools because tar is not clay.
const PAVE: Paving[] = [
  { road: 0x7c6a4f, plaza: 0x86745a, jitter: 0.10, width: 0.72, rough: 1.0, dashes: false },
  { road: 0x806c4e, plaza: 0x8a7659, jitter: 0.11, width: 0.80, rough: 1.0, dashes: false },
  { road: 0x8a7050, plaza: 0x957c5c, jitter: 0.10, width: 0.95, rough: 0.98, dashes: false },
  { road: 0x9a8e76, plaza: 0xa89c85, jitter: 0.13, width: 1.05, rough: 0.95, dashes: false },
  { road: 0x877c6d, plaza: 0x8f8578, jitter: 0.17, width: 1.12, rough: 0.92, dashes: false },
  { road: 0x726d66, plaza: 0x7a756e, jitter: 0.12, width: 1.24, rough: 0.88, dashes: false },
  { road: 0x4e5054, plaza: 0x5a5c60, jitter: 0.05, width: 1.42, rough: 0.80, dashes: true },
  { road: 0x35393f, plaza: 0x3f444b, jitter: 0.04, width: 1.52, rough: 0.62, dashes: true, glow: 0x6fe0e8 },
];

// A field is the only thing in town that is *supposed* to change colour four times
// a year, and the only one anybody would notice not doing it.
const SOIL = 0x6b5236;
const CROP: [number, number][] = [
  [0x8fae5a, 0x6f9247],   // spring — shoots, still more earth than crop
  [0x86b04e, 0x5f9440],   // summer — full stand
  [0xd8b357, 0xba8f3e],   // autumn — gold, and then the stubble
  [0x9aa398, 0x7d8a80],   // winter — stubble under frost
];

type Buf = { pos: number[]; col: number[] };

const push = (b: Buf, x: number, y: number, z: number, c: THREE.Color) => {
  b.pos.push(x, y, z);
  b.col.push(c.r, c.g, c.b);
};

function makeMesh(b: Buf, mat: THREE.Material): THREE.Mesh {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(b.col, 3));
  g.computeVertexNormals();
  const m = new THREE.Mesh(g, mat);
  m.receiveShadow = true;
  return m;
}

export class Ground {
  readonly group = new THREE.Group();

  private surface: THREE.Mesh | null = null;
  private fields: THREE.Mesh | null = null;
  private glow: THREE.Mesh | null = null;
  private surfaceKey = '';
  private fieldKey = '';
  private farms: { x: number; z: number; rot: number }[] = [];

  private surfaceMat = new THREE.MeshStandardMaterial({
    vertexColors: true, flatShading: true, roughness: 0.94, metalness: 0,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  private fieldMat = new THREE.MeshStandardMaterial({
    vertexColors: true, flatShading: true, roughness: 0.96, metalness: 0,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  private glowMat = new THREE.MeshBasicMaterial({
    vertexColors: true, transparent: true, opacity: 0.0,
    blending: THREE.AdditiveBlending, depthWrite: false,
  });

  private c = new THREE.Color();
  private a = { x: 0, z: 0 };
  private b = { x: 0, z: 0 };

  constructor(private world: World, private terrain: Terrain) {}

  setFarms(farms: { x: number; z: number; rot: number }[]) { this.farms = farms; }

  /** Night lifts the lane strips of the last age; nothing else here animates. */
  update(night: number, era: number) {
    this.glowMat.opacity = era === 7 ? 0.22 + night * 0.55 : 0;
  }

  /**
   * Re-lay the ground if the town or the age has moved on. Cheap to call every
   * frame: it hashes what it drew last and does nothing until that changes.
   */
  sync(plan: TownPlan, era: number, season: number, growth: number) {
    const key = `${era}:${plan.lanes.length}`;
    if (key !== this.surfaceKey) {
      this.surfaceKey = key;
      this.buildSurface(plan, era);
    }
    // growth is quantised to eighths — a field that recolours every frame would
    // rebuild a hundred thousand floats a second to move a colour by nothing
    const fkey = `${this.farms.length}:${season}:${(growth * 8) | 0}`;
    if (fkey !== this.fieldKey) {
      this.fieldKey = fkey;
      this.buildFields(season, growth);
    }
  }

  // ---- roads, square, lots ---------------------------------------------------

  private buildSurface(plan: TownPlan, era: number) {
    const p = PAVE[Math.min(era, PAVE.length - 1)];
    const buf: Buf = { pos: [], col: [] };
    const glowBuf: Buf = { pos: [], col: [] };
    const rand = mulberry32(this.world.seed + 313);

    this.disc(buf, plan.townX, plan.townZ, plan.plazaRadius(era), p.plaza, p.jitter * 0.7, rand, 18);

    for (const l of plan.lanes) {
      const traffic = plan.nodes[l.fromIdx].traffic;
      // a lane that half the town walks down is not the same lane as a footpath to
      // one shed: width follows the traffic that the plan already knows about
      const w = (l.main ? 2.1 : 1.5) * p.width * (1 + Math.min(0.32, traffic * 0.05));
      this.ribbon(buf, glowBuf, l, w, p, rand);
    }

    // an apron of the same paving under every lot: a doorstep. Without it a house
    // meets grass at the sill, which no house has ever done
    for (let i = 1; i < plan.nodes.length; i++) {
      const n = plan.nodes[i];
      this.disc(buf, n.x, n.z, 2.3 + n.traffic * 0.12, p.road, p.jitter, rand, 9);
    }

    if (this.surface) { this.group.remove(this.surface); this.surface.geometry.dispose(); }
    this.surface = makeMesh(buf, this.surfaceMat);
    this.surfaceMat.roughness = p.rough;
    this.group.add(this.surface);

    if (this.glow) { this.group.remove(this.glow); this.glow.geometry.dispose(); }
    this.glow = glowBuf.pos.length ? makeMesh(glowBuf, this.glowMat) : null;
    if (this.glow) { this.glow.receiveShadow = false; this.group.add(this.glow); }
  }

  /** One lane, swept as a ribbon of quads that follows the ground under it. */
  private ribbon(buf: Buf, glow: Buf, l: Lane, width: number, p: Paving, rand: () => number) {
    const len = Math.hypot(l.x2 - l.x1, l.z2 - l.z1);
    const steps = Math.max(4, Math.min(28, Math.round(len / 2.2)));
    const half = width / 2;
    const base = new THREE.Color(p.road);
    const y = (x: number, z: number) => this.terrain.surfaceY(x, z) + LIFT;

    // walk the curve first, then take each cross-section's normal from its two
    // neighbours: a one-sided difference squares the quad to the wrong bit of the
    // bend and pinches the ribbon on the corners
    const pts: { x: number; z: number }[] = [];
    for (let i = 0; i <= steps; i++) {
      const q = { x: 0, z: 0 };
      laneAt(l, i / steps, q);
      pts.push(q);
    }
    const nrm = pts.map((_, i) => {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(steps, i + 1)];
      const dx = b.x - a.x, dz = b.z - a.z;
      const d = Math.hypot(dx, dz) || 1;
      return { x: -dz / d, z: dx / d };
    });
    // a lane frays where it meets a doorstep and runs full width in the middle
    const halfAt = (i: number) => half * (0.70 + 0.30 * Math.sin(Math.PI * (i / steps)) ** 0.5);

    const rib = (out: Buf, inset: number, side: number, lift: number, band: number) => {
      for (let i = 0; i < steps; i++) {
        const wa = halfAt(i), wb = halfAt(i + 1);
        const a = pts[i], b = pts[i + 1], na = nrm[i], nb = nrm[i + 1];
        // side 0 = the full carriageway; ±1 = a strip hugging that kerb
        const a0 = side === 0 ? -wa : side * (wa - inset);
        const a1 = side === 0 ? wa : side * wa;
        const b0 = side === 0 ? -wb : side * (wb - inset);
        const b1 = side === 0 ? wb : side * wb;
        const sa0 = { x: a.x + na.x * a0, z: a.z + na.z * a0 };
        const sa1 = { x: a.x + na.x * a1, z: a.z + na.z * a1 };
        const sb0 = { x: b.x + nb.x * b0, z: b.z + nb.z * b0 };
        const sb1 = { x: b.x + nb.x * b1, z: b.z + nb.z * b1 };
        if (band > 0) this.c.setHex(band).multiplyScalar(1);
        else this.c.copy(base).multiplyScalar(1 - p.jitter * 0.5 + rand() * p.jitter);
        // wound so the face normal comes out +Y: with the lane's own (tangent,
        // normal) frame the orientation is the same whichever way the lane runs
        for (const [u, v, w] of [[sa0, sa1, sb0], [sb0, sa1, sb1]] as const) {
          push(out, u.x, y(u.x, u.z) + lift, u.z, this.c);
          push(out, v.x, y(v.x, v.z) + lift, v.z, this.c);
          push(out, w.x, y(w.x, w.z) + lift, w.z, this.c);
        }
      }
    };

    rib(buf, 0, 0, 0, 0);
    // the painted line, and — in the last age — the light along the kerb
    if (p.dashes && l.main && half > 1.2) {
      for (let i = 0; i < steps; i += 2) {
        const a = pts[i], b = pts[Math.min(steps, i + 1)], na = nrm[i], nb = nrm[Math.min(steps, i + 1)];
        this.c.setHex(p.glow ? 0xdfe9ee : 0xe8e2cc);
        const q = [
          { x: a.x - na.x * 0.15, z: a.z - na.z * 0.15 },
          { x: b.x - nb.x * 0.15, z: b.z - nb.z * 0.15 },
          { x: a.x + na.x * 0.15, z: a.z + na.z * 0.15 },
          { x: b.x + nb.x * 0.15, z: b.z + nb.z * 0.15 },
        ];
        for (const [u, v, w] of [[q[0], q[2], q[1]], [q[1], q[2], q[3]]] as const) {
          push(buf, u.x, y(u.x, u.z) + 0.012, u.z, this.c);
          push(buf, v.x, y(v.x, v.z) + 0.012, v.z, this.c);
          push(buf, w.x, y(w.x, w.z) + 0.012, w.z, this.c);
        }
      }
    }
    if (p.glow && l.main) {
      rib(glow, 0.24, -1, 0.02, p.glow);
      rib(glow, 0.24, 1, 0.02, p.glow);
    }
  }

  /**
   * A worn patch — the square, or the doorstep of a lot.
   *
   * Laid in rings of stones rather than poured as one disc. A single fan of pie
   * slices from the centre gives every triangle a vertex at the middle of the
   * square, so the jitter smears into a starburst and the whole thing reads as one
   * flat pour of tan. Rings give the eye paving: small units, each its own shade,
   * getting bigger toward the edge, exactly like every square ever laid.
   */
  private disc(buf: Buf, cx: number, cz: number, r: number, hex: number, jitter: number, rand: () => number, segs: number) {
    const base = new THREE.Color(hex);
    const rings = r > 5 ? 3 : 2;
    const y = (x: number, z: number) => this.terrain.surfaceY(x, z) + LIFT;
    const edge: number[] = [];
    for (let i = 0; i < segs; i++) edge.push(0.84 + rand() * 0.26);   // a ragged rim

    for (let g = 0; g < rings; g++) {
      const t0 = g / rings, t1 = (g + 1) / rings;
      for (let i = 0; i < segs; i++) {
        const a0 = (i / segs) * Math.PI * 2, a1 = ((i + 1) / segs) * Math.PI * 2;
        // only the outermost ring frays; the inner courses stay true
        const f0 = g === rings - 1 ? edge[i] : 1;
        const f1 = g === rings - 1 ? edge[(i + 1) % segs] : 1;
        const q = [
          [cx + Math.cos(a0) * r * t0, cz + Math.sin(a0) * r * t0],
          [cx + Math.cos(a1) * r * t0, cz + Math.sin(a1) * r * t0],
          [cx + Math.cos(a1) * r * t1 * f1, cz + Math.sin(a1) * r * t1 * f1],
          [cx + Math.cos(a0) * r * t1 * f0, cz + Math.sin(a0) * r * t1 * f0],
        ];
        this.c.copy(base).multiplyScalar(1 - jitter * 0.5 + rand() * jitter);
        // (inner a0, inner a1, outer a1) and (inner a0, outer a1, outer a0) both
        // come out +Y; the innermost course has no inner edge, so it is a fan
        const tris = g === 0
          ? [[q[0], q[2], q[3]]]
          : [[q[0], q[1], q[2]], [q[0], q[2], q[3]]];
        for (const [u, v, w] of tris) {
          push(buf, u[0], y(u[0], u[1]), u[1], this.c);
          push(buf, v[0], y(v[0], v[1]), v[1], this.c);
          push(buf, w[0], y(w[0], w[1]), w[1], this.c);
        }
      }
    }
  }

  // ---- fields ----------------------------------------------------------------

  /**
   * A farm is a *field*, not a shed. Furrows, in rows, the whole parcel turning
   * over with the year: tilled earth in spring with the shoots barely in it, a
   * full green stand at midsummer, gold at harvest, stubble under the frost. Half
   * the reason to have an agrarian age at all is to be able to look at this.
   */
  private buildFields(season: number, growth: number) {
    const buf: Buf = { pos: [], col: [] };
    const rand = mulberry32(this.world.seed + 991);
    const soil = new THREE.Color(SOIL);
    const [ca, cb] = CROP[season];
    const crop = new THREE.Color(ca);
    const cropB = new THREE.Color(cb);
    if (season === 3) soil.lerp(GROUND[3].snow, 0.35);
    // spring is the field coming up out of the earth; autumn is it going back in
    const stand = season === 0 ? 0.25 + growth * 0.65
      : season === 1 ? 0.92
      : season === 2 ? 0.9 - growth * 0.6
      : 0.35;
    const y = (x: number, z: number) => this.terrain.surfaceY(x, z) + LIFT + 0.02;

    for (const f of this.farms) {
      const half = 5.6, halfZ = 4.2;
      const rows = 9;
      const cos = Math.cos(f.rot), sin = Math.sin(f.rot);
      const W = (u: number, v: number, out: { x: number; z: number }) => {
        out.x = f.x + u * cos - v * sin;
        out.z = f.z + u * sin + v * cos;
      };
      for (let r = 0; r < rows; r++) {
        const v0 = -halfZ + (r / rows) * halfZ * 2;
        const v1 = -halfZ + ((r + 1) / rows) * halfZ * 2;
        // alternate furrow and ridge: the ridge carries the crop, the furrow the earth
        const ridge = r % 2 === 0;
        const t = ridge ? stand : stand * 0.35;
        this.c.copy(soil).lerp(rand() < 0.5 ? crop : cropB, t);
        this.c.multiplyScalar(0.93 + rand() * 0.14);
        const u0 = -half * (0.94 + rand() * 0.08);
        const u1 = half * (0.94 + rand() * 0.08);
        const { a, b } = this;
        W(u0, v0, a); const p0 = { x: a.x, z: a.z };
        W(u1, v0, b); const p1 = { x: b.x, z: b.z };
        W(u1, v1, a); const p2 = { x: a.x, z: a.z };
        W(u0, v1, b); const p3 = { x: b.x, z: b.z };
        const yr = ridge ? 0.06 : 0;   // the ridges stand a little proud of the furrows
        push(buf, p0.x, y(p0.x, p0.z) + yr, p0.z, this.c);
        push(buf, p2.x, y(p2.x, p2.z) + yr, p2.z, this.c);
        push(buf, p1.x, y(p1.x, p1.z) + yr, p1.z, this.c);
        push(buf, p0.x, y(p0.x, p0.z) + yr, p0.z, this.c);
        push(buf, p3.x, y(p3.x, p3.z) + yr, p3.z, this.c);
        push(buf, p2.x, y(p2.x, p2.z) + yr, p2.z, this.c);
      }
    }

    if (this.fields) { this.group.remove(this.fields); this.fields.geometry.dispose(); }
    this.fields = buf.pos.length ? makeMesh(buf, this.fieldMat) : null;
    if (this.fields) this.group.add(this.fields);
  }
}
