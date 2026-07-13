// Procedural era architecture. Every building is a handful of primitives
// merged into one vertex-colored mesh (one draw call per building), plus an
// optional emissive "windows" mesh that lights up at night, plus optional
// animated parts (windmill blades, holo rings, beacons).
//
// Silhouette rules per era:
//   1 stone      dome huts & hide tipis
//   2 agrarian   mud walls, straw gables
//   3 ancient    cream plaster, terracotta roofs
//   4 medieval   timber frames, steep roofs, chimneys
//   5 industrial two-storey brick, slate, smoking chimneys
//   6 modern     concrete & glass slabs with lit floor bands
//   7 hyper      white tapered spires with neon rims

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { World, smoothstep, type Slot } from '../sim/world';
import type { Sim, BuildingState } from '../sim/sim';
import { mulberry32 } from '../sim/rng';

export interface SmokeEmitter { x: number; y: number; z: number; rate: number; }
export interface FireSite { x: number; y: number; z: number; }

const C = (hex: number) => new THREE.Color(hex);

// ---- geometry helpers -------------------------------------------------------

type Part = THREE.BufferGeometry;

function paint(geo: THREE.BufferGeometry, color: THREE.Color, m?: THREE.Matrix4): Part {
  let g = geo.index ? geo.toNonIndexed() : geo;
  if (g === geo) g = geo.clone();
  g.deleteAttribute('uv');
  if (m) g.applyMatrix4(m);
  const n = g.getAttribute('position').count;
  const colors = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { colors[i * 3] = color.r; colors[i * 3 + 1] = color.g; colors[i * 3 + 2] = color.b; }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  g.computeVertexNormals();
  return g;
}

const M = (x: number, y: number, z: number, ry = 0, sx = 1, sy = 1, sz = 1) =>
  new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(0, ry, 0)),
    new THREE.Vector3(sx, sy, sz),
  );

/**
 * Gable roof prism: width w (x), height h, depth d (z), base at y=0.
 *
 * Winding is the whole ballgame here. The material is FrontSide, so a slope wound
 * the wrong way is culled and the roof becomes an open shell you look straight
 * through — from above, at the wall's own top face, which is the same cream as the
 * plaster and therefore reads as a *deliberately* light roof panel rather than a
 * hole. Both slopes were wound backwards, on both roof types, from the very first
 * building. What made it finally visible was the eaves trim: with the slopes gone,
 * the fascia and the ridge cap hang in mid-air, and *that* is unmistakable.
 *
 * The soffit matters for the same reason from the other side: without a bottom
 * face, a low camera looks up into the culled underside and sees a black hole.
 */
function gable(w: number, h: number, d: number): THREE.BufferGeometry {
  const hw = w / 2, hd = d / 2;
  const v = (x: number, y: number, z: number) => [x, y, z];
  const tris: number[][] = [];
  const quad = (a: number[], b: number[], c: number[], dd: number[]) => { tris.push(a, b, c, a, c, dd); };
  const A = v(-hw, 0, -hd), B = v(hw, 0, -hd), T1 = v(0, h, -hd);
  const A2 = v(-hw, 0, hd), B2 = v(hw, 0, hd), T2 = v(0, h, hd);
  tris.push(B, A, T1);           // front cap
  tris.push(A2, B2, T2);         // back cap
  quad(A2, T2, T1, A);           // left slope
  quad(T2, B2, B, T1);           // right slope
  quad(A, B, B2, A2);            // soffit
  const pos = new Float32Array(tris.flat());
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  return g;
}

const box = (w: number, h: number, d: number) => {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(0, h / 2, 0);
  return g;
};
const cyl = (r1: number, r2: number, h: number, seg = 8) => {
  const g = new THREE.CylinderGeometry(r1, r2, h, seg);
  g.translate(0, h / 2, 0);
  return g;
};
const cone = (r: number, h: number, seg = 8) => {
  const g = new THREE.ConeGeometry(r, h, seg);
  g.translate(0, h / 2, 0);
  return g;
};

/**
 * Hip roof: a gable with its ends folded in, the ridge spanning only the middle
 * `ridge` fraction of the depth. Half the houses want this and half want a plain
 * gable — a street where every roof is the same prism reads as a spreadsheet.
 */
function hip(w: number, h: number, d: number, ridge = 0.45): THREE.BufferGeometry {
  const hw = w / 2, hd = d / 2, rz = hd * ridge;
  const A = [-hw, 0, -hd], B = [hw, 0, -hd], Cc = [hw, 0, hd], D = [-hw, 0, hd];
  const R1 = [0, h, -rz], R2 = [0, h, rz];
  const tris: number[][] = [];
  const quad = (a: number[], b: number[], c: number[], e: number[]) => { tris.push(a, b, c, a, c, e); };
  tris.push(B, A, R1);        // front hip
  tris.push(D, Cc, R2);       // back hip
  quad(D, R2, R1, A);         // left slope
  quad(R2, Cc, B, R1);        // right slope
  quad(A, B, Cc, D);          // soffit
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(tris.flat()), 3));
  return g;
}

/**
 * Mono-pitch lean-to roof: a slab with thickness, tilted, low edge at y=0.
 *
 * `side` is which way it falls, and it is not cosmetic. The lean-to's wall is a
 * flat-topped box, so wherever the slab rides *above* that top there is a wedge of
 * open air between them — and from above you look straight through it at the wall's
 * own top face. The wedge has to fall against the house, where the main wall plugs
 * it. Sloping the roof the other way leaves the hole facing open ground, which is
 * how half the agrarian huts ended up with a plank hovering over a shed.
 */
function shedRoof(w: number, rise: number, d: number, side: number, t = 0.16): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(Math.hypot(w, rise), t, d);
  g.rotateZ(-side * Math.atan2(rise, w));   // high toward the house, low at the eave
  g.translate(0, rise / 2, 0);
  return g;
}

/** Same color, nudged — so a row of houses is a row of houses, not a clone army. */
function vary(c: THREE.Color, rand: () => number, hue = 0.02, light = 0.06): THREE.Color {
  return c.clone().offsetHSL((rand() - 0.5) * hue, (rand() - 0.5) * 0.10, (rand() - 0.5) * light);
}

const pick = <T,>(a: readonly T[], rand: () => number): T => a[(rand() * a.length) | 0];

/**
 * The parts that make a box read as a dwelling: a stone footing, a door someone
 * could walk through, and a roof that overhangs far enough to throw a shadow on
 * the wall. Without these it is a crate.
 */
function dwelling(
  w: number, d: number, wallH: number, wall: THREE.Color, stone: THREE.Color, trim: THREE.Color,
): Part[] {
  return [
    paint(box(w + 0.22, 0.28, d + 0.22), stone),                               // plinth
    paint(box(w, wallH, d), wall, M(0, 0.28, 0)),
    paint(box(0.62, 1.15, 0.1), trim, M(0, 0.28, d / 2 + 0.02)),               // door
    paint(box(0.78, 0.12, 0.16), trim, M(0, 1.43, d / 2 + 0.02)),              // lintel
  ];
}

/**
 * A buried stone footing.
 *
 * Every building is placed on a single height sample taken at the centre of its
 * slot, so on any slope at all the downhill corner of the plinth hangs in the
 * air. This measures the ground under the four corners of the actual footprint
 * and sinks a footing to the lowest of them — underground on the uphill side,
 * and on the downhill side the sliver that shows reads as a retaining base.
 */
function footing(parts: Part[], slot: Slot, world: World, color: THREE.Color): Part | null {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const g of parts) {
    const p = g.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      if (p.getY(i) > 0.6) continue;          // the walls and the roof, not the footprint
      const x = p.getX(i), z = p.getZ(i);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
  }
  if (!Number.isFinite(minX) || maxX - minX < 0.2) return null;

  const w = maxX - minX, d = maxZ - minZ;
  const cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2;
  const cos = Math.cos(slot.rot), sin = Math.sin(slot.rot);
  let low = slot.y;
  // the corners plus the edge midpoints: on a saddle the lowest ground under a
  // building is not at a corner
  for (const [ox, oz] of [
    [-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1],
  ] as const) {
    const lx = cx + ox * w / 2, lz = cz + oz * d / 2;
    low = Math.min(low, world.heightAt(
      slot.x + lx * cos - lz * sin,
      slot.z + lx * sin + lz * cos,
    ));
  }
  // the group already sits 0.25 below the slot. The extra 0.8 is margin: the
  // terrain mesh interpolates between its own grid, and the whole thing is buried
  // anyway — being too deep costs nothing, being too shallow is a floating house.
  const h = Math.min(6, Math.max(1.0, slot.y - 0.25 - low + 0.8)) + 0.15;
  const g = new THREE.BoxGeometry(w * 0.97, h, d * 0.97);
  g.translate(cx, 0.15 - h / 2, cz);
  return paint(g, color);
}

// ---- building recipes -------------------------------------------------------

interface Recipe {
  base: Part[];               // vertex-colored parts
  windows?: Part[];           // emissive (shared night material)
  neon?: Part[];              // emissive (always-on accent material)
  glass?: Part[];
  animated?: { kind: 'windmill' | 'holo' | 'beacon'; geo: THREE.BufferGeometry; y: number };
  smoke?: { x: number; y: number; z: number; rate: number }[];
  fireAnchorY?: number;       // where flames sit when burning
}

// A palette per era instead of one hex per era. The houses were all the exact
// same color, which is what made a village read as a bag of identical crates.
const WALLS = {
  agrarian: [0xc9a97c, 0xd2b48a, 0xbe9d70, 0xd8c096].map(C),
  ancient: [0xe9dfc8, 0xf0e6d2, 0xe0d3b8, 0xecdcbd].map(C),
  medieval: [0xe6d9bd, 0xefe4cb, 0xdccdae, 0xe9dcc2].map(C),
  brick: [0x9e5b45, 0xa9634b, 0x8f5340, 0xb06d52].map(C),
  concrete: [0xcfd4d8, 0xb9c2c9, 0xc4ccd2, 0xaeb8c0].map(C),
} as const;
const ROOFS = {
  straw: [0xd9bc72, 0xcfae64, 0xe0c682].map(C),
  terracotta: [0xb5654a, 0xc07052, 0xa85c43, 0xc47d5c].map(C),
  timber: [0x7a5a4a, 0x6b4e40, 0x866652].map(C),
  slate: [0x59606a, 0x4e555f, 0x646c76].map(C),
} as const;
const STONE = C(0x9a9084);
const DARKWOOD = C(0x5a4632);
const PANE = C(0x46505e);

/**
 * Punched windows: a framed reveal in the vertex-colored shell with a pane set
 * proud of it, returned separately so the pane joins the emissive night mesh.
 *
 * A blank wall is the single thing that makes a house read as a crate — there is
 * nothing on it to size the building by, and nothing to light at dusk. Before
 * this only the industrial era and up had any windows at all, which is why the
 * medieval town went completely dark at night and the ancient one looked like a
 * pile of cream boxes at noon.
 */
function punchWindows(
  w: number, d: number, y: number, frame: THREE.Color,
): { base: Part[]; panes: Part[] } {
  const base: Part[] = [];
  const panes: Part[] = [];
  const ww = 0.40, wh = 0.52, F = 0.15;
  const along = (span: number) => {
    const n = Math.max(1, Math.round(span / 1.4));
    const out: number[] = [];
    for (let i = 0; i < n; i++) out.push(((i + 0.5) / n - 0.5) * span * 0.78);
    return out;
  };
  for (const dir of [1, -1]) {
    for (const t of along(w)) {
      if (dir === 1 && Math.abs(t) < 0.5) continue;   // the door already lives there
      const z = dir * (d / 2);
      base.push(paint(box(ww + F, wh + F, 0.06), frame, M(t, y - F / 2, z + dir * 0.03)));
      panes.push(paint(box(ww, wh, 0.06), PANE, M(t, y, z + dir * 0.055)));
    }
    for (const t of along(d)) {
      const x = dir * (w / 2);
      base.push(paint(box(0.06, wh + F, ww + F), frame, M(x + dir * 0.03, y - F / 2, t)));
      panes.push(paint(box(0.06, wh, ww), PANE, M(x + dir * 0.055, y, t)));
    }
  }
  return { base, panes };
}

/**
 * Ridge cap + eaves fascia. Cheap, and it turns a bare prism into a built roof.
 *
 * `ridgeLen` is not the roof depth. A hip roof's ridge spans only the middle
 * fraction of it, and a full-length cap laid on one runs straight off both hips
 * and hangs in the air — a magenta-paint pass showed every hipped house in the
 * town wearing a spear through its roof.
 */
function roofTrim(
  w: number, d: number, ridgeY: number, eaveY: number, c: THREE.Color, ridgeLen = d,
): Part[] {
  const dark = c.clone().offsetHSL(0, 0.02, -0.07);
  return [
    paint(box(0.20, 0.14, ridgeLen), dark, M(0, ridgeY - 0.07, 0)),
    paint(box(w, 0.10, 0.09), dark, M(0, eaveY - 0.05, d / 2 - 0.045)),
    paint(box(w, 0.10, 0.09), dark, M(0, eaveY - 0.05, -(d / 2 - 0.045))),
  ];
}

/** Re-seat a finished prop group somewhere on the lot. */
function place(parts: Part[], m: THREE.Matrix4): Part[] {
  for (const g of parts) g.applyMatrix4(m);
  return parts;
}

// ---- yard props ---------------------------------------------------------------
// The difference between a model of a house and a house someone lives in is the
// stuff leaning against it. None of these are load-bearing; all of them are why
// the lot reads as occupied.

/** Split firewood in courses, the universal sign of someone planning to stay. */
function woodpile(rand: () => number): Part[] {
  const parts: Part[] = [];
  for (const [count, y] of [[4, 0.11], [3, 0.30], [2, 0.48]] as const) {
    for (let j = 0; j < count; j++) {
      const g = new THREE.CylinderGeometry(0.11, 0.11, 0.85 + rand() * 0.25, 5);
      g.rotateX(Math.PI / 2);
      parts.push(paint(g, vary(C(0x7a563c), rand, 0.02, 0.14),
        M((j - (count - 1) / 2) * 0.25, y, (rand() - 0.5) * 0.08)));
    }
  }
  return parts;
}

function barrel(rand: () => number): Part[] {
  const wood = vary(C(0x8a6242), rand, 0.02, 0.08);
  return [
    paint(cyl(0.24, 0.29, 0.6, 9), wood),
    paint(cyl(0.30, 0.30, 0.05, 9), C(0x4c4034), M(0, 0.12, 0)),
    paint(cyl(0.30, 0.30, 0.05, 9), C(0x4c4034), M(0, 0.44, 0)),
  ];
}

/** A cluster of clay jars by the door — oil, grain, water. Reads as a hot climate. */
function amphorae(rand: () => number): Part[] {
  const parts: Part[] = [];
  const n = 2 + ((rand() * 2) | 0);
  for (let i = 0; i < n; i++) {
    const clay = vary(C(0xb0714e), rand, 0.02, 0.10);
    const x = (i - (n - 1) / 2) * 0.42, z = (rand() - 0.5) * 0.2;
    const h = 0.42 + rand() * 0.16;
    parts.push(paint(cyl(0.13, 0.19, h, 7), clay, M(x, 0, z)));
    parts.push(paint(cyl(0.09, 0.11, 0.10, 7), clay, M(x, h, z)));
  }
  return parts;
}

function crates(rand: () => number): Part[] {
  const parts: Part[] = [];
  const wood = vary(C(0x9a7a52), rand, 0.02, 0.10);
  parts.push(paint(box(0.52, 0.52, 0.52), wood, M(0, 0, 0, rand() * 0.5)));
  parts.push(paint(box(0.46, 0.46, 0.46), vary(wood, rand), M(0.5, 0, 0.15, rand() * 0.8)));
  if (rand() < 0.6) parts.push(paint(box(0.42, 0.42, 0.42), vary(wood, rand), M(0.22, 0.52, 0.05, rand())));
  return parts;
}

/**
 * A street lamp. The lantern joins the house's window mesh, so it strikes at the
 * same dusk hour the windows do — which is exactly when a street earns a lamp.
 */
function lamppost(dark: THREE.Color): { base: Part[]; glow: Part } {
  return {
    base: [
      paint(cyl(0.06, 0.10, 2.55, 6), dark),
      paint(box(0.48, 0.07, 0.07), dark, M(0.18, 2.52, 0)),
      paint(box(0.18, 0.06, 0.18), dark, M(0.40, 2.46, 0)),
    ],
    glow: paint(box(0.13, 0.20, 0.13), C(0xfff2d0), M(0.40, 2.26, 0)),
  };
}

function houseRecipe(tier: number, rand: () => number): Recipe {
  switch (tier) {
    case 0:
    case 1: {
      // A hut is a hut, but it needs a mouth. A featureless dome is a pebble.
      const stones: Part[] = [];
      const n = 4 + ((rand() * 4) | 0);
      for (let i = 0; i < n; i++) {
        const a = rand() * Math.PI * 2, rr = 1.5 + rand() * 0.5;
        stones.push(paint(
          new THREE.DodecahedronGeometry(0.16 + rand() * 0.14, 0),
          vary(STONE, rand), M(Math.cos(a) * rr, 0.06, Math.sin(a) * rr)));
      }
      if (rand() < 0.5) {
        const r = 1.4 + rand() * 0.5;
        const dome = new THREE.SphereGeometry(r, 8, 5, 0, Math.PI * 2, 0, Math.PI / 2);
        return {
          base: [
            paint(dome, vary(C(0x8a6b4f), rand)),
            paint(box(0.5, 0.85, 0.28), C(0x2e2419), M(0, 0, r * 0.82)),   // doorway
            ...stones,
          ],
          fireAnchorY: r,
        };
      }
      const r = 1.3 + rand() * 0.4;
      const poles: Part[] = [];
      for (let i = 0; i < 3; i++) {
        const g = new THREE.CylinderGeometry(0.05, 0.05, 0.9, 4);
        g.rotateZ(0.3).rotateY(i * 2.1);
        poles.push(paint(g, DARKWOOD, M(0, r * 2.05, 0)));
      }
      return {
        base: [
          paint(cone(r, r * 2.1, 8), vary(C(0xbb9c6d), rand)),
          paint(box(0.44, 0.8, 0.25), C(0x2e2419), M(0, 0, r * 0.7)),
          ...poles, ...stones,
        ],
        fireAnchorY: r * 1.4,
      };
    }
    case 2: {
      const w = 2.4 + rand() * 0.8, d = 2.0 + rand() * 0.6;
      const wall = vary(pick(WALLS.agrarian, rand), rand);
      const roof = vary(pick(ROOFS.straw, rand), rand);
      const wallH = 1.7;
      const parts = dwelling(w, d, wallH, wall, STONE, DARKWOOD);
      const win = punchWindows(w, d, 0.85, DARKWOOD);
      parts.push(...win.base);
      // straw roofs sag and overhang hard — that deep eave shadow is most of what
      // makes a thatched cottage look thatched
      const rh = wallH + 0.28;
      parts.push(rand() < 0.45
        ? paint(hip(w * 1.3, 1.25, d * 1.3), roof, M(0, rh, 0))
        : paint(gable(w * 1.3, 1.25, d * 1.28), roof, M(0, rh, 0)));
      if (rand() < 0.4) {
        // a lean-to on the gable end: two rectangles are a farm, one is a box
        const sw = 1.1, sd = d * 0.7, rise = 0.5, wallY = 1.2;
        const side = rand() < 0.5 ? -1 : 1;
        const sx = side * (w / 2 + sw / 2);
        // The shed's wall has to climb with its own roof. Left flat-topped under a
        // pitched slab it leaves a wedge of open air on the house side, and from the
        // gable end you look straight through it at the wall's top face.
        const shed = box(sw, wallY, sd);
        const p = shed.getAttribute('position');
        for (let i = 0; i < p.count; i++) {
          if (p.getY(i) > wallY / 2 && p.getX(i) * side < 0) p.setY(i, wallY + rise * 0.9);
        }
        parts.push(paint(shed, vary(wall, rand), M(sx, 0.28, 0)));
        parts.push(paint(shedRoof(sw * 1.3, rise, sd * 1.2, side), roof, M(sx, 0.28 + wallY, 0)));
      }
      if (rand() < 0.65) {
        parts.push(...place(woodpile(rand),
          M((rand() < 0.5 ? -1 : 1) * (w / 2 + 0.45), 0.08, d * 0.1, rand() * Math.PI)));
      }
      return { base: parts, windows: win.panes, fireAnchorY: 2.2 };
    }
    case 3: {
      const w = 2.6 + rand() * 0.9, d = 2.1 + rand() * 0.7;
      const wall = vary(pick(WALLS.ancient, rand), rand);
      const roof = vary(pick(ROOFS.terracotta, rand), rand);
      const trim = C(0x7a5540);
      const wallH = 2.0;
      const parts = dwelling(w, d, wallH, wall, STONE, trim);
      const win = punchWindows(w, d, 0.95, trim);
      parts.push(...win.base);
      const rh = wallH + 0.28;

      // A third of the street is flat-roofed with a parapet and a stair up to the
      // terrace. Pitching every single roof is what flattened this era into a
      // generic village — the terraces are what make it read as somewhere hot.
      const flat = rand() < 0.34;
      if (flat) {
        // the deck is swept plaster, not tile. Painted terracotta it read as a
        // rooftop swimming pool.
        parts.push(paint(box(w + 0.16, 0.16, d + 0.16), C(0xdccfb4), M(0, rh, 0)));
        for (const [sx, sz, bw, bd] of [
          [0, 1, w + 0.16, 0.12], [0, -1, w + 0.16, 0.12],
          [1, 0, 0.12, d + 0.16], [-1, 0, 0.12, d + 0.16],
        ] as const) {
          const px = sx * (w / 2 + 0.02), pz = sz * (d / 2 + 0.02);
          parts.push(paint(box(bw, 0.42, bd), vary(wall, rand), M(px, rh + 0.16, pz)));
          parts.push(paint(box(bw + 0.08, 0.07, bd + 0.08), roof, M(px, rh + 0.58, pz)));
        }
        // the outside stair — every flat roof in the world has one
        const sx = (rand() < 0.5 ? -1 : 1) * (w / 2 + 0.3);
        for (let i = 0; i < 6; i++) {
          parts.push(paint(box(0.52, (i + 1) * 0.38, 0.34), vary(STONE, rand),
            M(sx, 0, d / 2 - 0.35 - i * 0.34)));
        }
      } else {
        const rise = 0.95 + rand() * 0.3;
        const hipped = rand() < 0.55;
        const rw = w * 1.24, rd = hipped ? d * 1.24 : d * 1.2;
        parts.push(hipped
          ? paint(hip(rw, rise, rd, 0.35), roof, M(0, rh, 0))
          : paint(gable(rw, rise, rd), roof, M(0, rh, 0)));
        parts.push(...roofTrim(rw, rd, rh + rise, rh, roof, hipped ? rd * 0.35 : rd));
      }

      // A shaded porch along the front: the one thing that says warm climate. It
      // was a flat slab hung off the wall on two posts too thin to see — a plank
      // nailed to the house. A solid awning is the other failure: any canopy wider
      // than the house and set anywhere near eave height reads, from a camera above
      // the horizon, as a second roof flapping off the first. So: a pergola. Posts,
      // a lintel, open rafters. It sits well under the eave, throws a striped shadow
      // onto its own deck, and can never be mistaken for roof.
      if (rand() < 0.5) {
        const run = 1.0, head = 1.62;
        const zc = d / 2 + run / 2;
        const postZ = d / 2 + run - 0.14;
        const beamY = 0.28 + head;
        parts.push(paint(box(w * 0.9, 0.28, run), vary(STONE, rand), M(0, 0, zc)));
        for (const px of [-1, 1]) {
          parts.push(paint(cyl(0.11, 0.15, head, 7), C(0xe8dfc8), M(px * (w / 2 - 0.24), 0.28, postZ)));
        }
        parts.push(paint(box(w * 0.88, 0.16, 0.20), DARKWOOD, M(0, beamY, postZ)));
        for (let i = 0; i < 4; i++) {
          const t = ((i + 0.5) / 4 - 0.5) * w * 0.8;
          parts.push(paint(box(0.10, 0.10, run + 0.30), DARKWOOD,
            M(t, beamY + 0.16, d / 2 + (run + 0.30) / 2 - 0.15)));
        }
      }
      if (rand() < 0.55) {
        parts.push(...place(amphorae(rand),
          M((rand() < 0.5 ? -1 : 1) * (w / 2 + 0.42), 0.08, d * 0.3, rand())));
      }
      return { base: parts, windows: win.panes, fireAnchorY: 2.4 };
    }
    case 4: {
      const w = 2.7 + rand() * 0.9, d = 2.2 + rand() * 0.6;
      const wall = vary(pick(WALLS.medieval, rand), rand);
      const roof = vary(pick(ROOFS.timber, rand), rand);
      const wallH = 2.3;
      const parts = dwelling(w, d, wallH, wall, STONE, DARKWOOD);

      // exposed timber frame: corner posts, a sill, and a pair of braces. This is
      // the whole silhouette of the era and it was four bare posts before.
      for (const [px, pz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
        parts.push(paint(box(0.2, wallH, 0.2), DARKWOOD,
          M(px * (w / 2 - 0.08), 0.28, pz * (d / 2 - 0.08))));
      }
      parts.push(paint(box(w + 0.04, 0.16, 0.2), DARKWOOD, M(0, 1.35, d / 2 - 0.08)));
      parts.push(paint(box(w + 0.04, 0.16, 0.2), DARKWOOD, M(0, 1.35, -(d / 2 - 0.08))));

      // the jetty: the upper floor oversails the lower one. Nothing else reads as
      // medieval so instantly.
      const jetty = rand() < 0.55;
      const upW = jetty ? w + 0.5 : w;
      const upD = jetty ? d + 0.4 : d;
      const win = punchWindows(w, d, 0.68, DARKWOOD);   // ducks under the mid-rail at 1.35
      if (jetty) {
        parts.push(paint(box(upW, 1.3, upD), vary(wall, rand), M(0, wallH + 0.28, 0)));
        parts.push(paint(box(upW + 0.04, 0.14, upD + 0.04), DARKWOOD, M(0, wallH + 0.24, 0)));
        const up = punchWindows(upW, upD, wallH + 0.72, DARKWOOD);
        parts.push(...up.base);
        win.panes.push(...up.panes);
      }
      parts.push(...win.base);
      const rh = wallH + 0.28 + (jetty ? 1.3 : 0);
      // steep roofs. A medieval pitch is nearly 55°, not the 30° a prism defaults to
      const rise = 1.9 + rand() * 0.5;
      parts.push(paint(gable(upW * 1.16, rise, upD * 1.2), roof, M(0, rh, 0)));
      parts.push(...roofTrim(upW * 1.16, upD * 1.2, rh + rise, rh, roof));

      // The stack straddles the ridge. Sat out on the slope at 1.6 it was *shorter*
      // than the 2.4 m ridge beside it, so it never cleared the roof — it read as a
      // grey stub punched through the tiles.
      const cz = (rand() < 0.5 ? -1 : 1) * upD * 0.28;
      const ch = rise + 0.75;
      parts.push(paint(box(0.46, ch, 0.46), vary(STONE, rand), M(0, rh, cz)));
      parts.push(paint(box(0.6, 0.14, 0.6), C(0x6f665c), M(0, rh + ch, cz)));
      const side = rand() < 0.5 ? -1 : 1;
      if (rand() < 0.6) {
        parts.push(...place(woodpile(rand), M(side * (w / 2 + 0.45), 0.08, -d * 0.15, rand() * Math.PI)));
      }
      if (rand() < 0.5) {
        parts.push(...place(barrel(rand), M(-side * (w / 2 + 0.4), 0.08, d * 0.32)));
        if (rand() < 0.5) parts.push(...place(barrel(rand), M(-side * (w / 2 + 0.42), 0.08, d * 0.32 - 0.62)));
      }
      return {
        base: parts,
        windows: win.panes,
        smoke: [{ x: 0, y: rh + ch + 0.3, z: cz, rate: 0.35 }],
        fireAnchorY: 2.8,
      };
    }
    case 5: {
      const w = 2.9 + rand() * 1.0, d = 2.4 + rand() * 0.6;
      const wall = vary(pick(WALLS.brick, rand), rand);
      const roof = vary(pick(ROOFS.slate, rand), rand);
      const wallH = 3.6;
      const parts = dwelling(w, d, wallH, wall, C(0x7c736a), C(0x3d3229));
      // A window on each floor, punched. A ribbon band running the whole perimeter
      // is right for a modern slab and completely wrong here — on a brick terrace
      // it reads as a racing stripe painted round the house.
      const sash = C(0xe8e1d6);
      const g0 = punchWindows(w, d, 0.75, sash);
      const g1 = punchWindows(w, d, 2.30, sash);
      parts.push(...g0.base, ...g1.base);
      // a course of pale stone at the eaves and at the first floor — a brick
      // terrace is banded, and the bands are what give it scale
      parts.push(paint(box(w + 0.08, 0.16, d + 0.08), C(0xd8cfc2), M(0, 1.72, 0)));
      parts.push(paint(box(w + 0.14, 0.22, d + 0.14), C(0xd8cfc2), M(0, wallH + 0.12, 0)));
      const rh = wallH + 0.34;
      const rise = 1.2 + rand() * 0.4;
      parts.push(paint(gable(w * 1.12, rise, d * 1.14), roof, M(0, rh, 0)));
      parts.push(...roofTrim(w * 1.12, d * 1.14, rh + rise, rh, roof));
      const cx = w * 0.26;
      parts.push(paint(box(0.5, 1.7, 0.5), vary(wall, rand), M(cx, rh, 0)));
      parts.push(paint(box(0.62, 0.16, 0.62), C(0x5c5147), M(cx, rh + 1.7, 0)));
      // two chimney pots, because one is a stack and two is a house
      for (const px of [-0.13, 0.13]) {
        parts.push(paint(cyl(0.09, 0.08, 0.34, 6), C(0xc4703f), M(cx + px, rh + 1.86, 0)));
      }
      const panes = [...g0.panes, ...g1.panes];
      if (rand() < 0.4) {
        parts.push(...place(crates(rand), M((rand() < 0.5 ? -1 : 1) * (w / 2 + 0.55), 0.08, -d * 0.2, rand())));
      }
      if (rand() < 0.65) {
        // gaslight on the street corner — the first era whose nights are lit outdoors
        const lam = lamppost(C(0x2f3430));
        const lx = (rand() < 0.5 ? -1 : 1) * (w / 2 + 0.75);
        const lm = M(lx, 0.08, d / 2 + 0.85, Math.PI / 2 + (lx > 0 ? Math.PI : 0));
        parts.push(...place(lam.base, lm));
        panes.push(...place([lam.glow], lm));
      }
      return {
        base: parts,
        windows: panes,
        smoke: [{ x: cx, y: rh + 2.2, z: 0, rate: 0.6 }],
        fireAnchorY: 3.4,
      };
    }
    case 6: {
      const w = 2.8 + rand() * 1.2, d = 2.8 + rand() * 1.0;
      const h = 4.5 + rand() * 5.5;
      const wall = vary(pick(WALLS.concrete, rand), rand);
      const floors = Math.floor(h / 1.7);
      const wins: Part[] = [];
      for (let f = 0; f < floors; f++) {
        wins.push(paint(box(w * 1.03, 0.32, d * 1.03), C(0xffffff), M(0, 0.8 + f * 1.7, 0)));
      }
      const parts: Part[] = [
        paint(box(w, h, d), wall),
        // a vertical service core breaking one face — a plain slab has no scale
        paint(box(0.5, h + 0.5, 0.35), vary(wall, rand, 0.01, 0.10),
          M(w * (rand() < 0.5 ? -0.32 : 0.32), 0, d / 2)),
      ];
      // the setback crown, not a lid
      const topH = 0.9 + rand() * 0.8;
      parts.push(paint(box(w * 0.72, topH, d * 0.72), vary(wall, rand, 0.01, 0.08), M(0, h, 0)));
      parts.push(paint(box(w * 0.28, 0.5, d * 0.28), C(0x8d949b), M(0, h + topH, 0)));
      if (rand() < 0.4) {
        parts.push(paint(cyl(0.05, 0.05, 1.6 + rand() * 1.4, 4), C(0x666c73), M(w * 0.2, h + topH + 0.5, 0)));
      }
      if (rand() < 0.55) {
        const lam = lamppost(C(0x53595e));
        const lx = (rand() < 0.5 ? -1 : 1) * (w / 2 + 0.8);
        const lm = M(lx, 0.08, d / 2 + 0.9, Math.PI / 2 + (lx > 0 ? Math.PI : 0));
        parts.push(...place(lam.base, lm));
        wins.push(...place([lam.glow], lm));
      }
      return { base: parts, windows: wins, fireAnchorY: h * 0.7 };
    }
    default: {
      // Three things make a skyline: massing classes, a crown that is not always
      // the same crown, and glass. One tapered cylinder with a cone on top, stamped
      // across the district, gave a box of sharpened pencils — every tower the same
      // width, the same white, the same point. (The version before *that* wore a
      // collar 16% wider than its shaft, which made every setback a flying saucer.)
      const base: Part[] = [];
      const neon: Part[] = [];
      const wins: Part[] = [];
      const sides = rand() < 0.5 ? 6 : 8;
      // one district, two materials: most towers are the pale shell, but a fifth
      // are near-black glass. A skyline in a single color is a bar chart.
      const darkTower = rand() < 0.22;
      const shell = darkTower
        ? vary(C(0x39424d), rand, 0.02, 0.05)
        : vary(C(0xe9eef2), rand, 0.03, 0.09);
      const ring = new THREE.TorusGeometry(1, 0.05, 6, 24).rotateX(Math.PI / 2);
      const hoop = (rad: number, y: number) =>
        neon.push(paint(ring.clone().scale(rad, 1, rad), C(0xffffff), M(0, y, 0)));

      // Slab massing for a third of the district. Every tower a cylinder is the
      // pencil-box problem all over again, one shape instead of one width.
      if (rand() < 0.36) {
        let w = 2.8 + rand() * 1.6, d = 2.3 + rand() * 1.2, y = 0;
        const tiers = 2 + ((rand() * 2) | 0);
        for (let s = 0; s < tiers; s++) {
          const h = 3.8 + rand() * 4.2;
          base.push(paint(box(w, h, d), shell, M(0, y, 0)));
          const floors = Math.floor(h / 1.6);
          for (let fl = 0; fl < floors; fl++) {
            wins.push(paint(box(w * 1.02, 0.26, d * 1.02), C(0xffffff), M(0, y + 0.7 + fl * 1.6, 0)));
          }
          y += h;
          neon.push(paint(box(w + 0.08, 0.07, d + 0.08), C(0xffffff), M(0, y - 0.04, 0)));
          w *= 0.74 + rand() * 0.1; d *= 0.8;
        }
        if (rand() < 0.6) {
          base.push(paint(box(w * 0.5, 0.8, d * 0.5), shell, M(0, y, 0)));
          base.push(paint(cyl(0.06, 0.09, 1.8 + rand() * 2.0, 5), C(0xb9c2c9), M(0, y + 0.8, 0)));
        } else {
          // a thin full-height fin standing off the roof — the signature of a slab
          base.push(paint(box(0.22, 2.2 + rand() * 1.4, d * 0.5), shell, M(w * 0.18, y, 0)));
        }
        return { base, neon, windows: wins, fireAnchorY: y * 0.6 };
      }

      const roll = rand();
      const segs = roll < 0.22 ? 4 : roll < 0.68 ? 3 : 2;   // a few landmarks, mostly mid-rise
      let r = (roll < 0.22 ? 1.5 : roll < 0.68 ? 1.9 : 2.5) + rand() * 0.5;
      let y = 0;

      // A podium. A tower that lands in a broad plinth has massing; one that spears
      // straight out of the grass is a pillar.
      if (rand() < 0.55) {
        const pr = r * 1.7, ph = 1.1 + rand() * 0.9;
        base.push(paint(cyl(pr * 0.95, pr, ph, sides), shell));
        hoop(pr * 0.97, ph);
        y = ph;
      }

      for (let s = 0; s < segs; s++) {
        const sh = 3.4 + rand() * 3.2;
        const rt = r * (0.88 + rand() * 0.08);
        base.push(paint(cyl(rt, r, sh, sides), shell, M(0, y, 0)));

        // a glass spine running the full height of the shaft. It is the one thing
        // that separates a tower from a column, and it was missing entirely.
        for (const dz of [1, -1]) {
          wins.push(paint(box(r * 0.55, sh - 0.35, 0.12), C(0xffffff),
            M(0, y + 0.18, dz * r * 0.93)));
        }
        const bands = Math.max(1, Math.floor(sh / 2.4));
        for (let f = 0; f < bands; f++) {
          const t = (f + 0.6) / bands;
          const rb = r + (rt - r) * t;
          wins.push(paint(cyl(rb - 0.03, rb - 0.01, 0.24, sides), C(0xffffff), M(0, y + sh * t, 0)));
        }
        y += sh;
        if (s < segs - 1) {
          base.push(paint(cyl(rt * 1.05, rt * 1.05, 0.18, sides), shell, M(0, y - 0.09, 0)));
          hoop(rt * 1.08, y);
        }
        r = rt;
      }

      const crown = rand();
      if (crown < 0.3) {
        base.push(paint(cone(r * 0.88, 1.1 + rand() * 1.3, sides), shell, M(0, y, 0)));
      } else if (crown < 0.68) {
        // flat cap and a mast, with the beacon hoop at the parapet
        base.push(paint(cyl(r * 1.06, r * 1.06, 0.22, sides), shell, M(0, y, 0)));
        base.push(paint(cyl(0.06, 0.10, 2.0 + rand() * 2.2, 5), C(0xb9c2c9), M(0, y + 0.22, 0)));
        hoop(r * 1.04, y + 0.22);
      } else {
        const dome = new THREE.SphereGeometry(r * 0.96, sides * 2, 6, 0, Math.PI * 2, 0, Math.PI / 2);
        base.push(paint(dome, shell, M(0, y, 0)));
        hoop(r * 0.96, y + 0.02);
      }
      return { base, neon, windows: wins, fireAnchorY: y * 0.6 };
    }
  }
}

function wonderRecipe(era: number): Recipe {
  switch (era) {
    case 1: { // the great hearth
      const stones: Part[] = [];
      for (let i = 0; i < 9; i++) {
        const a = (i / 9) * Math.PI * 2;
        stones.push(paint(new THREE.DodecahedronGeometry(0.55, 0), C(0x8d8378), M(Math.cos(a) * 3.2, 0.2, Math.sin(a) * 3.2)));
      }
      const logs: Part[] = [];
      for (let i = 0; i < 4; i++) {
        const g = new THREE.CylinderGeometry(0.16, 0.16, 2.4, 5);
        g.rotateZ(Math.PI / 2.6).rotateY(i * Math.PI / 4);
        logs.push(paint(g, C(0x6e4a3a), M(0, 0.5, 0)));
      }
      return {
        base: [paint(cyl(4.2, 4.5, 0.25, 16), C(0x9c8468)), ...stones, ...logs],
        smoke: [{ x: 0, y: 1.6, z: 0, rate: 1.4 }],
      };
    }
    case 2: { // well + granary
      const parts: Part[] = [];

      // Granary, raised clear of the ground on staddle stones — that gap under the
      // floor is the whole point of a granary and it is what makes it read as one.
      for (const [gx, gz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
        parts.push(paint(cyl(0.22, 0.32, 0.7, 7), C(0x8d8378), M(2.2 + gx * 1.05, 0, gz * 1.05)));
        parts.push(paint(cyl(0.42, 0.24, 0.18, 8), C(0x9a9084), M(2.2 + gx * 1.05, 0.7, gz * 1.05)));
      }
      parts.push(paint(box(3.2, 0.22, 3.2), DARKWOOD, M(2.2, 0.88, 0)));
      parts.push(paint(cyl(1.5, 1.6, 2.4, 9), C(0xc9a97c), M(2.2, 1.10, 0)));
      parts.push(paint(box(0.7, 1.2, 0.1), DARKWOOD, M(2.2, 1.10, 1.55)));
      parts.push(paint(cyl(1.85, 1.85, 0.16, 9), C(0x8a6a4a), M(2.2, 3.50, 0)));  // eaves board
      parts.push(paint(cone(1.95, 1.5, 9), C(0xd9bc72), M(2.2, 3.60, 0)));
      // the ladder, leaning on the door
      for (let i = 0; i < 4; i++) {
        parts.push(paint(box(0.5, 0.07, 0.07), DARKWOOD, M(2.2, 0.24 + i * 0.24, 1.9)));
      }

      // The well. It was a prism floating over two sticks. A well is a curb you can
      // sit on, two stout posts standing *on* it, a windlass with a crank, and a
      // bucket hanging in the shaft.
      const wx = -2.4;
      parts.push(paint(cyl(1.02, 1.10, 0.78, 10), C(0x8d8378), M(wx, 0, 0)));
      parts.push(paint(cyl(1.16, 1.16, 0.16, 10), C(0xa39a8d), M(wx, 0.78, 0)));  // coping
      parts.push(paint(cyl(0.86, 0.86, 0.10, 10), C(0x2f3a42), M(wx, 0.84, 0)));  // the water
      for (const px of [-1, 1]) {
        parts.push(paint(box(0.18, 1.55, 0.18), DARKWOOD, M(wx + px * 0.86, 0.94, 0)));
      }
      const drum = new THREE.CylinderGeometry(0.16, 0.16, 1.5, 8).rotateZ(Math.PI / 2);
      parts.push(paint(drum, C(0x6e4a3a), M(wx, 2.10, 0)));
      const crank = new THREE.TorusGeometry(0.24, 0.045, 5, 10).rotateY(Math.PI / 2);
      parts.push(paint(crank, C(0x5a4632), M(wx + 0.92, 2.10, 0)));
      parts.push(paint(box(0.03, 0.95, 0.03), C(0x4a4038), M(wx, 1.15, 0)));      // the rope
      parts.push(paint(cyl(0.22, 0.19, 0.30, 8), C(0x7a5a3c), M(wx, 1.02, 0)));   // the bucket
      parts.push(paint(box(2.5, 0.12, 2.1), C(0x7a5a3c), M(wx, 2.49, 0)));        // roof plate
      parts.push(paint(gable(2.5, 0.85, 2.1), C(0x94714c), M(wx, 2.55, 0)));

      return { base: parts };
    }
    case 3: { // hilltop temple
      const cols: Part[] = [];
      for (const sx of [-1, 1]) {
        for (let i = 0; i < 4; i++) {
          cols.push(paint(cyl(0.26, 0.3, 2.6, 7), C(0xf0e9d6), M(sx * 1.9, 0.9, -2.1 + i * 1.4)));
        }
      }
      return {
        base: [
          paint(box(6.2, 0.35, 7.0), C(0xe4dcc4)),
          paint(box(5.4, 0.35, 6.2), C(0xefe8d2), M(0, 0.35, 0)),
          paint(box(4.6, 0.3, 5.4), C(0xf4efdd), M(0, 0.6, 0)),
          ...cols,
          paint(box(4.7, 0.4, 5.6), C(0xf0e9d6), M(0, 3.5, 0)),
          paint(gable(4.9, 1.1, 5.8), C(0xe9e0c8), M(0, 3.9, 0)),
        ],
        neon: [paint(box(0.2, 0.12, 5.8), C(0xffffff), M(0, 5.0, 0))],
      };
    }
    case 4: { // windmill
      const blade = new THREE.BoxGeometry(0.28, 7.6, 0.06);
      const blades = mergeGeometries([
        blade.clone(),
        blade.clone().applyMatrix4(new THREE.Matrix4().makeRotationZ(Math.PI / 2)),
      ])!;
      return {
        base: [
          paint(cyl(2.0, 2.6, 6.4, 9), C(0xbfb5a5)),
          paint(cone(2.3, 1.8, 9), C(0x6e4a3a), M(0, 6.4, 0)),
        ],
        animated: { kind: 'windmill', geo: paint(blades, C(0xd8cdb4)), y: 5.6 },
      };
    }
    case 5: { // the great works
      return {
        base: [
          paint(box(8.5, 3.4, 5), C(0x8d5240)),
          paint(gable(8.7, 1.4, 5.2), C(0x4d545e), M(0, 3.4, 0)),
          paint(cyl(0.55, 0.75, 7.5, 8), C(0x7a4a3c), M(-2.6, 0, 1.2)),
          paint(cyl(0.5, 0.68, 6.4, 8), C(0x7a4a3c), M(-0.8, 0, 1.4)),
        ],
        windows: [
          paint(box(8.6, 0.45, 5.05), C(0xffffff), M(0, 1.5, 0)),
        ],
        smoke: [
          { x: -2.6, y: 7.8, z: 1.2, rate: 1.6 },
          { x: -0.8, y: 6.7, z: 1.4, rate: 1.2 },
        ],
      };
    }
    case 6: { // the landmark tower
      const h = 17;
      const wins: Part[] = [];
      for (let f = 0; f < 9; f++) wins.push(paint(box(3.3, 0.38, 3.3), C(0xffffff), M(0, 0.9 + f * 1.8, 0)));
      return {
        base: [
          paint(box(3.2, h, 3.2), C(0xaebfca)),
          paint(box(2.2, 1.2, 2.2), C(0x8d949b), M(0, h, 0)),
          paint(cyl(0.1, 0.1, 2.6, 5), C(0x666c73), M(0, h + 1.2, 0)),
        ],
        windows: wins,
        animated: { kind: 'beacon', geo: paint(new THREE.SphereGeometry(0.3, 8, 6), C(0xffffff)), y: h + 3.6 },
      };
    }
    default: { // era 7: the arcology
      const tiers: Part[] = [];
      const rings: Part[] = [];
      let y = 0;
      const spec = [[5.2, 6.5], [4.0, 5.0], [2.9, 4.0], [1.9, 3.2]] as const;
      for (const [r, h] of spec) {
        tiers.push(paint(cyl(r * 0.82, r, h, 6), C(0xeef2f6), M(0, y, 0)));
        y += h;
        rings.push(paint(new THREE.TorusGeometry(r * 0.86, 0.12, 6, 30).rotateX(Math.PI / 2), C(0xffffff), M(0, y, 0)));
      }
      tiers.push(paint(cone(1.2, 4.5, 6), C(0xe4ecf2), M(0, y, 0)));
      return {
        base: tiers,
        neon: rings,
        animated: { kind: 'holo', geo: paint(new THREE.TorusGeometry(3.4, 0.07, 6, 40).rotateX(Math.PI / 2), C(0xffffff)), y: y + 6 },
      };
    }
  }
}

function farmRecipe(tier: number, season: number): Recipe {
  const soil = paint(box(6.4, 0.3, 4.6), C(0x7a5a40));
  if (tier >= 7) {
    return {
      base: [soil],
      glass: [paint(gable(6.0, 2.2, 4.2), C(0xffffff), M(0, 0.3, 0))],
      neon: [paint(box(6.2, 0.08, 0.14), C(0xffffff), M(0, 2.55, 0))],
    };
  }
  const cropColor = season === 3 ? null
    : season === 2 ? C(0xd8b45a)
    : season === 1 ? C(0x86a94e)
    : C(0x9cc06a);
  const rows: Part[] = [];
  if (cropColor) {
    const n = tier >= 5 ? 5 : 4;
    for (let i = 0; i < n; i++) {
      rows.push(paint(box(5.6, 0.5 + (tier >= 5 ? 0.15 : 0), 0.55), cropColor, M(0, 0.3, -1.8 + i * (3.6 / (n - 1)))));
    }
  }
  return { base: [soil, ...rows] };
}

// ---- scaffold (shared) ------------------------------------------------------

function scaffoldGeo(): THREE.BufferGeometry {
  const parts: Part[] = [];
  const c = C(0x8a6b4f);
  for (const [px, pz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
    parts.push(paint(box(0.18, 4.2, 0.18), c, M(px * 1.9, 0, pz * 1.9)));
  }
  for (const y of [1.5, 3.9]) {
    parts.push(paint(box(4.0, 0.14, 0.14), c, M(0, y, -1.9)));
    parts.push(paint(box(4.0, 0.14, 0.14), c, M(0, y, 1.9)));
    parts.push(paint(box(0.14, 0.14, 4.0), c, M(-1.9, y, 0)));
    parts.push(paint(box(0.14, 0.14, 4.0), c, M(1.9, y, 0)));
  }
  return mergeGeometries(parts)!;
}

// ---- the layer ---------------------------------------------------------------

interface Built {
  key: string;
  group: THREE.Group;
  shell: THREE.Group;   // the building itself; rises under the scaffold
  baseMat: THREE.MeshStandardMaterial;
  // Construction reveals the building through a horizontal clip plane riding up
  // with progress: footing, then walls, then roof — the order a crew builds in.
  // The old way scaled the whole shell flat, which squashed the finished roof
  // into a pancake hovering inside the scaffold cage.
  clip?: THREE.Plane;
  riseH: number;        // world height of the shell, for the reveal
  groundY: number;      // world y of the shell's base
  animated?: { kind: 'windmill' | 'holo' | 'beacon'; mesh: THREE.Mesh };
  recipe: Recipe;
  // Every house gets its own window material and its own hour to light it. On a
  // shared material the entire town snaps on at the same instant, which is the
  // single most artificial thing an evening can do.
  win?: { mat: THREE.MeshStandardMaterial; spill: THREE.MeshBasicMaterial };
  lightPhase: number;   // 0..1, when in the dusk this one lights
  candle: boolean;      // pre-industrial windows breathe; electric ones do not
  // winter snow caps: lerp up-facing vertex colors toward white
  snow?: { attr: THREE.BufferAttribute; base: Float32Array; w: Float32Array };
  snowApplied: number;
}

function spillTexture(): THREE.Texture {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 64;
  const ctx = cv.getContext('2d')!;
  const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class Buildings {
  readonly group = new THREE.Group();
  smokeEmitters: SmokeEmitter[] = [];
  fireSites: FireSite[] = [];

  private world: World;
  private built = new Map<number, Built>();
  private windowsMat: THREE.MeshStandardMaterial;
  private neonMat: THREE.MeshStandardMaterial;
  private neonMats: THREE.MeshStandardMaterial[];
  private glassMat: THREE.MeshStandardMaterial;
  private scaffold: THREE.BufferGeometry;
  private scaffoldMat: THREE.MeshStandardMaterial;
  private season = 0;
  private snowK = 0;
  private spillGeo = new THREE.CircleGeometry(5.4, 20);
  private spillMat = new THREE.MeshBasicMaterial({
    map: spillTexture(), color: 0xffc98a, transparent: true, opacity: 0,
    blending: THREE.AdditiveBlending, depthWrite: false,
  });

  constructor(world: World) {
    this.world = world;
    // an unlit window is glass, not a hole: at 0x1c222c the dark bands read as
    // black slashes cut into a pale wall in daylight
    this.windowsMat = new THREE.MeshStandardMaterial({
      color: 0x46505e, emissive: C(0xffd98a), emissiveIntensity: 0,
      roughness: 0.4, flatShading: true, vertexColors: true,
    });
    this.neonMat = new THREE.MeshStandardMaterial({
      color: 0x10141c, emissive: C(0x6fe0e8), emissiveIntensity: 2.0,
      roughness: 0.35, flatShading: true, vertexColors: true,
    });
    this.neonMats = [this.neonMat];
    for (const hex of [0xc38fff, 0xffc46b]) {
      const m = this.neonMat.clone();
      m.emissive = C(hex);
      this.neonMats.push(m);
    }
    this.glassMat = new THREE.MeshStandardMaterial({
      color: 0xcfe8ec, transparent: true, opacity: 0.35, roughness: 0.15,
      flatShading: true, vertexColors: true,
    });
    this.scaffold = scaffoldGeo();
    this.scaffoldMat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.9 });
  }

  /** Diff sim state against what's on stage; rebuild only what changed. */
  sync(sim: Sim, season: number) {
    if (season !== this.season) { this.season = season; this.rebuildFarms(sim); }
    this.smokeEmitters.length = 0;
    this.fireSites.length = 0;

    for (const b of sim.buildings) {
      const slot = this.world.slots[b.slotIdx];
      const key = `${b.phase}:${b.tier}:${slot.kind === 'farm' ? this.season : ''}`;
      let rec = this.built.get(b.slotIdx);

      if (b.phase === 'hidden') {
        if (rec) { this.dispose(b.slotIdx); }
        continue;
      }
      if (!rec || rec.key !== key) {
        if (rec) this.dispose(b.slotIdx);
        rec = this.spawn(b, slot, key);
      }

      // phase-driven presentation
      if (b.phase === 'scaffold' || b.phase === 'rebuilding') {
        const k = Math.min(1, b.t);
        const e = k * k * (3 - 2 * k);
        // the reveal plane rides up with progress; the footing shows first, the
        // ridge last. A head start of 0.35 keeps day one from being a bare pad.
        if (rec.clip) rec.clip.constant = rec.groundY + 0.35 + e * rec.riseH;
        rec.baseMat.color.setScalar(1);
      } else if (b.phase === 'burning') {
        const char = 1 - Math.min(0.55, b.t * 0.7);
        rec.baseMat.color.setScalar(char);
        const fy = (rec.recipe.fireAnchorY ?? 2) * 0.6;
        this.fireSites.push({ x: slot.x, y: slot.y + fy, z: slot.z });
      } else {
        rec.baseMat.color.setScalar(1);
        if (rec.recipe.smoke) {
          for (const s of rec.recipe.smoke) {
            // smoke only when hearths burn: cold eras always, else at night+winter more
            this.smokeEmitters.push({
              x: slot.x + s.x * Math.cos(slot.rot) - s.z * Math.sin(slot.rot),
              y: slot.y + s.y,
              z: slot.z + s.x * Math.sin(slot.rot) + s.z * Math.cos(slot.rot),
              rate: s.rate,
            });
          }
        }
      }
    }
  }

  private rebuildFarms(sim: Sim) {
    for (const b of sim.buildings) {
      if (this.world.slots[b.slotIdx].kind === 'farm' && this.built.has(b.slotIdx)) {
        this.dispose(b.slotIdx);
      }
    }
  }

  private spawn(b: BuildingState, slot: Slot, key: string): Built {
    const rand = mulberry32(this.world.seed + b.slotIdx * 31);
    const recipe = slot.kind === 'wonder' ? wonderRecipe(slot.wonderEra!)
      : slot.kind === 'farm' ? farmRecipe(b.tier, this.season)
      : houseRecipe(b.tier, rand);

    if (slot.kind !== 'wonder') {
      // a farm is a flat plate and floats exactly like a house does
      const foot = footing(recipe.base, slot, this.world,
        slot.kind === 'farm' ? C(0x6b533c) : C(0x6f675e));
      if (foot) recipe.base.unshift(foot);
    }

    const group = new THREE.Group();
    group.position.set(slot.x, slot.y - 0.25, slot.z);
    group.rotation.y = slot.rot;
    const shell = new THREE.Group();
    group.add(shell);

    const rising = b.phase === 'scaffold' || b.phase === 'rebuilding';
    const baseMat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.85 });
    const baseGeo = mergeGeometries(recipe.base)!;
    baseGeo.computeBoundingBox();
    const bb = baseGeo.boundingBox!;
    let clip: THREE.Plane | undefined;
    if (rising) {
      clip = new THREE.Plane(new THREE.Vector3(0, -1, 0), slot.y - 0.25);
      baseMat.clippingPlanes = [clip];
      baseMat.clipShadows = true;
    }
    const baseMesh = new THREE.Mesh(baseGeo, baseMat);
    baseMesh.castShadow = true;
    baseMesh.receiveShadow = true;
    shell.add(baseMesh);

    let win: Built['win'];
    if (recipe.windows?.length) {
      const mat = this.windowsMat.clone();
      if (clip) { mat.clippingPlanes = [clip]; mat.clipShadows = true; }
      shell.add(new THREE.Mesh(mergeGeometries(recipe.windows)!, mat));
      // warm pool of window light on the ground at night
      const spillMat = this.spillMat.clone();
      const spill = new THREE.Mesh(this.spillGeo, spillMat);
      spill.name = 'spill';
      spill.rotation.x = -Math.PI / 2;
      spill.position.y = 0.42;
      spill.renderOrder = 1;
      group.add(spill);
      win = { mat, spill: spillMat };
    }
    // neon, glass and the animated crown ride shared materials, which one
    // building's clip plane must not touch — they simply wait for the opening
    if (!rising) {
      if (recipe.neon?.length) {
        const nm = slot.kind === 'house' ? this.neonMats[(rand() * this.neonMats.length) | 0] : this.neonMat;
        shell.add(new THREE.Mesh(mergeGeometries(recipe.neon)!, nm));
      }
      if (recipe.glass?.length) {
        shell.add(new THREE.Mesh(mergeGeometries(recipe.glass)!, this.glassMat));
      }
    }

    let animated: Built['animated'];
    if (recipe.animated && !rising) {
      const mat = recipe.animated.kind === 'windmill' ? baseMat : this.neonMat;
      const mesh = new THREE.Mesh(recipe.animated.geo, mat);
      mesh.position.set(0, recipe.animated.y, recipe.animated.kind === 'windmill' ? 2.5 : 0);
      mesh.castShadow = true;
      shell.add(mesh);
      animated = { kind: recipe.animated.kind, mesh };
    }

    if (rising) {
      // the cage fits the building it is raising: snug on a hut, tall on a mill
      const sc = new THREE.Mesh(this.scaffold, this.scaffoldMat);
      sc.name = 'scaffold';
      sc.scale.set(
        Math.max(0.5, (Math.max(-bb.min.x, bb.max.x) + 0.4) / 1.9),
        Math.min(3.2, Math.max(0.4, (bb.max.y + 0.35) / 4.2)),
        Math.max(0.5, (Math.max(-bb.min.z, bb.max.z) + 0.4) / 1.9),
      );
      group.add(sc);
    }

    this.group.add(group);
    const rec: Built = {
      key, group, shell, baseMat, animated, recipe, win, clip,
      riseH: bb.max.y + 0.3, groundY: slot.y - 0.25,
      lightPhase: rand(), candle: b.tier <= 2, snowApplied: 0,
    };

    // up-facing vertices (roofs, ledges) take the snow
    const normals = baseGeo.getAttribute('normal') as THREE.BufferAttribute;
    const colorAttr = baseGeo.getAttribute('color') as THREE.BufferAttribute;
    const w = new Float32Array(colorAttr.count);
    let any = false;
    for (let i = 0; i < w.length; i++) {
      const ny = normals.getY(i);
      const t = Math.min(1, Math.max(0, (ny - 0.45) / 0.4));
      w[i] = t * t * (3 - 2 * t);
      if (w[i] > 0.01) any = true;
    }
    if (any) {
      rec.snow = { attr: colorAttr, base: (colorAttr.array as Float32Array).slice(), w };
      if (this.snowK > 0.02) this.applySnow(rec, this.snowK);
    }

    this.built.set(b.slotIdx, rec);
    return rec;
  }

  private applySnow(rec: Built, k: number) {
    if (!rec.snow) return;
    const arr = rec.snow.attr.array as Float32Array;
    const { base, w } = rec.snow;
    for (let i = 0; i < w.length; i++) {
      const t = w[i] * k;
      const j = i * 3;
      arr[j] = base[j] + (0.93 - base[j]) * t;
      arr[j + 1] = base[j + 1] + (0.94 - base[j + 1]) * t;
      arr[j + 2] = base[j + 2] + (0.97 - base[j + 2]) * t;
    }
    rec.snow.attr.needsUpdate = true;
    rec.snowApplied = k;
  }

  /** Eased winter amount 0..1 — roofs whiten as it settles. */
  setSnow(k: number) {
    this.snowK = k;
    for (const rec of this.built.values()) {
      if (rec.snow && Math.abs(rec.snowApplied - k) > 0.03) this.applySnow(rec, k);
    }
  }

  private dispose(slotIdx: number) {
    const rec = this.built.get(slotIdx);
    if (!rec) return;
    rec.group.traverse(o => {
      if (o instanceof THREE.Mesh && o.name !== 'scaffold' && o.name !== 'spill') o.geometry.dispose();
    });
    rec.baseMat.dispose();
    rec.win?.mat.dispose();
    rec.win?.spill.dispose();
    this.group.remove(rec.group);
    this.built.delete(slotIdx);
  }

  update(dt: number, time: number, night: number) {
    for (const m of this.neonMats) m.emissiveIntensity = 0.65 + night * 0.85;
    for (const rec of this.built.values()) {
      if (rec.win) {
        // Each house waits its own share of the dusk before someone inside strikes
        // a light — so the town comes on window by window over a few minutes, the
        // way a real valley does, rather than all at once on a switch.
        const t0 = 0.05 + rec.lightPhase * 0.45;
        let lit = smoothstep(t0, t0 + 0.16, night);
        if (rec.candle) {
          lit *= 1 + Math.sin(time * 3.1 + rec.lightPhase * 40) * 0.05
                   + Math.sin(time * 7.7 + rec.lightPhase * 13) * 0.03;
        }
        rec.win.mat.emissiveIntensity = lit * 0.85;
        rec.win.spill.opacity = lit * 0.13;
      }
      if (!rec.animated) continue;
      if (rec.animated.kind === 'windmill') rec.animated.mesh.rotation.z += dt * 0.7;
      else if (rec.animated.kind === 'holo') {
        rec.animated.mesh.rotation.y += dt * 0.4;
        rec.animated.mesh.position.y += Math.sin(time * 0.8) * 0.004;
      } else {
        const on = Math.sin(time * 2.2) > 0.4 ? 1 : 0.15;
        rec.animated.mesh.scale.setScalar(0.6 + on * 0.6);
      }
    }
  }

  /** Current visual town radius — used to clear trees. */
  townRadius(sim: Sim): number {
    let r = 8;
    for (const b of sim.buildings) {
      if (b.phase === 'hidden') continue;
      const s = this.world.slots[b.slotIdx];
      if (s.kind === 'farm') continue;
      const d = Math.hypot(s.x - this.world.townX, s.z - this.world.townZ);
      if (d + 4 > r) r = d + 4;
    }
    return r;
  }
}
