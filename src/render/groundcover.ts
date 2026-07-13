// What grows in the two metres between everything else.
//
// The island was a solid of flat green triangles, and a solid of flat green
// triangles is a *floor*, not a meadow — no matter how good the buildings on it
// are. This is the layer that gives the eye something to land on at the scale of
// a person: tufts, flowers in the growing seasons, pebbles on the stony ground,
// reeds where the land goes into the water.
//
// It is scattered once, deterministically, and then *carved*: when the town lays a
// lane, or paves a square, or ploughs a field, every tuft under it is zeroed. Grass
// growing through a road is the single most obvious way to give away a decal, and
// the only way not to have it is to make the town actually clear its ground.

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { World, ISLAND_R } from '../sim/world';
import type { Terrain } from './terrain';
import { laneAt, type Lane } from './townPlan';
import { GROUND } from './palette';
import { mulberry32 } from '../sim/rng';

const TUFTS = 13000;
const FLOWER_CAP = 2400;
const PEBBLES = 900;
const REEDS = 700;

// A flower is a season, more than it is a plant.
const BLOOMS: number[][] = [
  [0xf2f0e4, 0xf0c9dd, 0xf3e07a, 0xe8e2f0],   // spring — everything at once
  [0xf3e07a, 0xe86f6f, 0xf2f0e4, 0xc9a0e0],   // summer — hot colours
  [0xd9a24a, 0xc06a3a],                       // autumn — the last of them
  [],                                          // winter
];

/** One tuft: three blades, each a three-sided spike. Nine triangles, no waste. */
function tuftGeo(): THREE.BufferGeometry {
  const blades: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 3; i++) {
    const g = new THREE.ConeGeometry(0.075, 0.42 + i * 0.06, 3, 1, true);
    g.translate(0, (0.42 + i * 0.06) / 2, 0);
    const a = (i / 3) * Math.PI * 2 + 0.5;
    g.rotateZ(Math.cos(a) * 0.30);
    g.rotateX(Math.sin(a) * 0.30);
    g.translate(Math.cos(a) * 0.055, 0, Math.sin(a) * 0.055);
    blades.push(g);
  }
  return mergeGeometries(blades)!;
}

export class Groundcover {
  readonly group = new THREE.Group();

  private tufts: THREE.InstancedMesh;
  private flowers: THREE.InstancedMesh;
  private pebbles: THREE.InstancedMesh;
  private reeds: THREE.InstancedMesh;

  private tx: Float32Array;
  private tz: Float32Array;
  private ts: Float32Array;         // base scale; zeroed where the town has paved
  private trot: Float32Array;
  private flowerOf: number[] = [];  // tuft index each flower sits on
  private season = -1;
  private dummy = new THREE.Object3D();
  private c = new THREE.Color();
  private wind = { value: 0 };

  constructor(private world: World, private terrain: Terrain) {
    const rand = mulberry32(world.seed + 4242);

    const bend = (m: THREE.MeshStandardMaterial, amount: number) => {
      m.onBeforeCompile = shader => {
        shader.uniforms.uTime = this.wind;
        shader.vertexShader = 'uniform float uTime;\n' + shader.vertexShader.replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          {
            vec4 iw = instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
            float g = sin(uTime * 1.9 + iw.x * 0.35 + iw.z * 0.28)
                    * (0.55 + 0.45 * sin(uTime * 0.4 + iw.x * 0.02));
            transformed.x += g * ${amount.toFixed(3)} * max(0.0, transformed.y);
            transformed.z += g * ${(amount * 0.5).toFixed(3)} * max(0.0, transformed.y);
          }`,
        );
      };
      return m;
    };

    this.tufts = new THREE.InstancedMesh(
      tuftGeo(),
      bend(new THREE.MeshStandardMaterial({ flatShading: true, roughness: 0.95, metalness: 0 }), 0.32),
      TUFTS,
    );
    this.tufts.frustumCulled = false;
    this.tufts.receiveShadow = true;

    this.flowers = new THREE.InstancedMesh(
      new THREE.ConeGeometry(0.085, 0.10, 5),
      bend(new THREE.MeshStandardMaterial({ flatShading: true, roughness: 0.7, metalness: 0 }), 0.32),
      FLOWER_CAP,
    );
    this.flowers.frustumCulled = false;
    this.flowers.count = 0;

    this.pebbles = new THREE.InstancedMesh(
      new THREE.DodecahedronGeometry(0.16, 0),
      new THREE.MeshStandardMaterial({ color: 0x9a9187, flatShading: true, roughness: 0.95 }),
      PEBBLES,
    );
    this.pebbles.receiveShadow = true;

    const reed = new THREE.ConeGeometry(0.06, 1.5, 3, 1, true);
    reed.translate(0, 0.75, 0);
    this.reeds = new THREE.InstancedMesh(
      reed,
      bend(new THREE.MeshStandardMaterial({ color: 0x6c7f4a, flatShading: true, roughness: 0.9 }), 0.20),
      REEDS,
    );
    this.reeds.frustumCulled = false;

    this.tx = new Float32Array(TUFTS);
    this.tz = new Float32Array(TUFTS);
    this.ts = new Float32Array(TUFTS);
    this.trot = new Float32Array(TUFTS);

    // Two thirds of the tufts inside ninety metres of town, one third out over the
    // island. Uniform scatter over a 420 m square puts almost nothing where the
    // camera actually lives, and everything where it never goes.
    //
    // And it grows in *clumps*. An even scatter of single tufts is the thing that
    // reads as a rash on the ground rather than as a meadow — grass has always got
    // there by seeding from grass, so it comes in patches with bare ground between.
    let n = 0;
    for (let k = 0; k < TUFTS * 6 && n < TUFTS; k++) {
      let cx: number, cz: number;
      if (k % 3 !== 0) {
        const a = rand() * Math.PI * 2;
        const r = 6 + 88 * Math.sqrt(rand());
        cx = world.townX + Math.cos(a) * r;
        cz = world.townZ + Math.sin(a) * r;
      } else {
        cx = (rand() * 2 - 1) * ISLAND_R;
        cz = (rand() * 2 - 1) * ISLAND_R;
      }
      const ch = world.heightAt(cx, cz);
      if (ch < 1.3 || ch > 21) continue;
      const cslope = world.slopeAt(cx, cz);
      if (cslope > 0.85) continue;
      if (rand() < cslope * 0.7) continue;      // the steeper it is, the barer it is

      const clump = 2 + ((rand() * 5) | 0);
      const spread = 0.9 + rand() * 1.9;
      for (let c = 0; c < clump && n < TUFTS; c++) {
        const a = rand() * Math.PI * 2;
        const r = spread * Math.sqrt(rand());
        const x = cx + Math.cos(a) * r;
        const z = cz + Math.sin(a) * r;
        if (world.heightAt(x, z) < 1.2) continue;
        this.tx[n] = x; this.tz[n] = z;
        this.ts[n] = 0.62 + rand() * 0.72;
        this.trot[n] = rand() * Math.PI * 2;
        if (rand() < 0.16 && this.flowerOf.length < FLOWER_CAP) this.flowerOf.push(n);
        n++;
      }
    }
    this.tufts.count = n;

    for (let i = 0; i < PEBBLES; i++) {
      let x = 0, z = 0, ok = false;
      for (let k = 0; k < 24 && !ok; k++) {
        x = (rand() * 2 - 1) * ISLAND_R;
        z = (rand() * 2 - 1) * ISLAND_R;
        const h = world.heightAt(x, z);
        ok = h > 0.4 && (h < 2.4 || world.slopeAt(x, z) > 0.5);   // the beach and the scree
      }
      this.dummy.position.set(x, terrain.surfaceY(x, z) - 0.04, z);
      this.dummy.rotation.set(rand() * 3, rand() * 3, rand() * 3);
      this.dummy.scale.setScalar((0.5 + rand() * 1.5) * (ok ? 1 : 0));
      this.dummy.updateMatrix();
      this.pebbles.setMatrixAt(i, this.dummy.matrix);
    }
    this.pebbles.instanceMatrix.needsUpdate = true;

    // reeds: the narrow band where the land is only just out of the water
    let r = 0;
    for (let k = 0; k < REEDS * 40 && r < REEDS; k++) {
      const x = (rand() * 2 - 1) * ISLAND_R;
      const z = (rand() * 2 - 1) * ISLAND_R;
      const h = world.heightAt(x, z);
      if (h < 0.15 || h > 1.1) continue;
      this.dummy.position.set(x, terrain.surfaceY(x, z) - 0.1, z);
      this.dummy.rotation.set((rand() - 0.5) * 0.3, rand() * 3, (rand() - 0.5) * 0.3);
      this.dummy.scale.set(1, 0.55 + rand() * 0.85, 1);
      this.dummy.updateMatrix();
      this.reeds.setMatrixAt(r, this.dummy.matrix);
      r++;
    }
    this.reeds.count = r;

    this.writeTufts();
    this.group.add(this.tufts, this.flowers, this.pebbles, this.reeds);
  }

  /**
   * The town clears its own ground. Anything the plan has just paved — a lane, the
   * square, a doorstep, a ploughed field — kills the cover under it for good.
   */
  carve(lanes: Lane[], plaza: { x: number; z: number; r: number } | null,
    lots: { x: number; z: number; kind: string }[]) {
    let hit = false;
    const kill = (x: number, z: number, r: number) => {
      const r2 = r * r;
      for (let i = 0; i < this.tufts.count; i++) {
        if (this.ts[i] === 0) continue;
        const dx = this.tx[i] - x, dz = this.tz[i] - z;
        if (dx * dx + dz * dz < r2) { this.ts[i] = 0; hit = true; }
      }
    };
    if (plaza) kill(plaza.x, plaza.z, plaza.r + 1.4);
    const p = { x: 0, z: 0 };
    for (const l of lanes) {
      const w = l.main ? 2.6 : 2.0;
      for (let s = 0; s <= 10; s++) {
        laneAt(l, s / 10, p);
        kill(p.x, p.z, w);
      }
    }
    for (const lot of lots) kill(lot.x, lot.z, lot.kind === 'farm' ? 7.2 : 3.4);
    if (hit) this.writeTufts();
  }

  private writeTufts() {
    const winter = this.season === 3;
    for (let i = 0; i < this.tufts.count; i++) {
      const s = this.ts[i] * (winter ? 0.45 : 1);
      this.dummy.position.set(this.tx[i], this.terrain.surfaceY(this.tx[i], this.tz[i]) - 0.05, this.tz[i]);
      this.dummy.rotation.set(0, this.trot[i], 0);
      this.dummy.scale.set(s, s * (0.8 + (i % 7) * 0.06), s);
      this.dummy.updateMatrix();
      this.tufts.setMatrixAt(i, this.dummy.matrix);
    }
    this.tufts.instanceMatrix.needsUpdate = true;

    // a flower whose tuft has been paved over does not get to keep blooming
    let f = 0;
    const blooms = BLOOMS[Math.max(0, this.season)];
    if (blooms.length) {
      for (const t of this.flowerOf) {
        if (this.ts[t] === 0) continue;
        const s = this.ts[t];
        this.dummy.position.set(
          this.tx[t], this.terrain.surfaceY(this.tx[t], this.tz[t]) + 0.30 * s, this.tz[t]);
        this.dummy.rotation.set(0, this.trot[t], 0);
        this.dummy.scale.setScalar(s);
        this.dummy.updateMatrix();
        this.flowers.setMatrixAt(f, this.dummy.matrix);
        this.flowers.setColorAt(f, this.c.setHex(blooms[t % blooms.length]));
        f++;
      }
    }
    this.flowers.count = f;
    this.flowers.instanceMatrix.needsUpdate = true;
    if (this.flowers.instanceColor) this.flowers.instanceColor.needsUpdate = true;
  }

  setSeason(season: number) {
    if (season === this.season) return;
    this.season = season;

    const g = GROUND[season];
    const rand = mulberry32(this.world.seed + 77);
    for (let i = 0; i < this.tufts.count; i++) {
      this.c.copy(g.grassA).lerp(g.grassB, rand());
      // a shade deeper and greener than the ground it stands in — enough to read as
      // a separate thing, not enough to speckle
      this.c.offsetHSL(0, 0.04, -0.025);
      if (season === 3) this.c.lerp(g.snow, 0.35);
      this.tufts.setColorAt(i, this.c);
    }
    this.tufts.instanceColor!.needsUpdate = true;
    this.writeTufts();   // winter also crops the tufts back, and drops the flowers
  }

  update(time: number) { this.wind.value = time; }
}
