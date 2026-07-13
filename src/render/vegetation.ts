// Instanced forest + rocks. Broadleaf trees are faceted blobs, conifers are
// stacked cones. Canopies sway in a light wind (vertex shader patch), change
// color with the seasons, and fold away as the town's clearing grows.

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { World } from '../sim/world';
import { TRUNK, BROADLEAF, CONIFER } from './palette';
import { mulberry32 } from '../sim/rng';
import type { PlantedTree } from '../sim/sim';

const PLANT_CAP = 48;
const GROW_SECONDS = 90;

export class Vegetation {
  readonly group = new THREE.Group();
  private broad: THREE.InstancedMesh;
  private conif: THREE.InstancedMesh;
  private trunks: THREE.InstancedMesh;
  private rocks: THREE.InstancedMesh;
  private plantedCanopy: THREE.InstancedMesh;
  private plantedTrunk: THREE.InstancedMesh;
  private world: World;
  private broadIdx: number[] = [];   // tree index per broadleaf instance
  private conifIdx: number[] = [];
  private treeScale: Float32Array;
  private season = -1;
  private townRadius = 0;
  private dummy = new THREE.Object3D();
  private windUniform = { value: 0 };

  constructor(world: World) {
    this.world = world;
    world.trees.forEach((t, i) => (t.kind === 1 ? this.conifIdx : this.broadIdx).push(i));
    this.treeScale = new Float32Array(world.trees.length).fill(1);

    const canopyMat = () => {
      const m = new THREE.MeshStandardMaterial({ flatShading: true, roughness: 0.9 });
      m.onBeforeCompile = (shader) => {
        shader.uniforms.uTime = this.windUniform;
        shader.vertexShader = 'uniform float uTime;\n' + shader.vertexShader.replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          {
            vec4 iw = instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
            float sway = sin(uTime * 1.3 + iw.x * 0.15 + iw.z * 0.17) * 0.10;
            transformed.x += sway * smoothstep(2.0, 7.0, transformed.y);
            transformed.z += sway * 0.6 * smoothstep(2.0, 7.0, transformed.y);
          }`,
        );
      };
      return m;
    };

    const blob = new THREE.IcosahedronGeometry(2.3, 1);
    blob.translate(0, 4.6, 0);
    this.broad = new THREE.InstancedMesh(blob, canopyMat(), this.broadIdx.length);

    const c1 = new THREE.ConeGeometry(2.1, 4.4, 7); c1.translate(0, 3.6, 0);
    const c2 = new THREE.ConeGeometry(1.5, 3.4, 7); c2.translate(0, 6.2, 0);
    const conifGeo = mergeGeometries([c1, c2])!;
    this.conif = new THREE.InstancedMesh(conifGeo, canopyMat(), this.conifIdx.length);

    const trunkGeo = new THREE.CylinderGeometry(0.28, 0.42, 3.4, 5);
    trunkGeo.translate(0, 1.7, 0);
    this.trunks = new THREE.InstancedMesh(
      trunkGeo,
      new THREE.MeshStandardMaterial({ color: TRUNK, flatShading: true, roughness: 0.95 }),
      world.trees.length,
    );

    for (const m of [this.broad, this.conif, this.trunks]) {
      m.castShadow = true;
      m.receiveShadow = true;
    }

    this.rocks = new THREE.InstancedMesh(
      new THREE.DodecahedronGeometry(1.1, 0),
      new THREE.MeshStandardMaterial({ color: 0x8d8378, flatShading: true, roughness: 0.95 }),
      world.rocks.length,
    );
    this.rocks.castShadow = true;
    this.rocks.receiveShadow = true;
    world.rocks.forEach((r, i) => {
      this.dummy.position.set(r.x, r.y - 0.3, r.z);
      this.dummy.rotation.set(0, r.rot, 0);
      this.dummy.scale.setScalar(r.s);
      this.dummy.updateMatrix();
      this.rocks.setMatrixAt(i, this.dummy.matrix);
    });
    this.rocks.instanceMatrix.needsUpdate = true;

    // player-planted saplings grow into full broadleafs over a minute or two
    const sapBlob = new THREE.IcosahedronGeometry(2.0, 1);
    sapBlob.translate(0, 4.0, 0);
    this.plantedCanopy = new THREE.InstancedMesh(sapBlob, canopyMat(), PLANT_CAP);
    const sapTrunk = new THREE.CylinderGeometry(0.22, 0.34, 3.0, 5);
    sapTrunk.translate(0, 1.5, 0);
    this.plantedTrunk = new THREE.InstancedMesh(
      sapTrunk,
      new THREE.MeshStandardMaterial({ color: TRUNK, flatShading: true, roughness: 0.95 }),
      PLANT_CAP,
    );
    for (const m of [this.plantedCanopy, this.plantedTrunk]) {
      m.castShadow = true;
      m.count = 0;
      m.frustumCulled = false;
    }

    this.writeTreeMatrices();
    this.setSeason(0);
    this.group.add(this.broad, this.conif, this.trunks, this.rocks, this.plantedCanopy, this.plantedTrunk);
  }

  /** Mirror the sim's planted-tree list; scale eases up as each one grows. */
  syncPlanted(planted: PlantedTree[]) {
    const n = Math.min(planted.length, PLANT_CAP);
    this.plantedCanopy.count = n;
    this.plantedTrunk.count = n;
    for (let i = 0; i < n; i++) {
      const p = planted[i];
      const g = Math.min(1, p.age / GROW_SECONDS);
      const s = 0.08 + (g * g * (3 - 2 * g)) * 0.95;
      const y = this.world.heightAt(p.x, p.z);
      this.dummy.position.set(p.x, y - 0.15, p.z);
      this.dummy.rotation.set(0, (p.x * 9.3 + p.z * 5.7) % Math.PI, 0);
      this.dummy.scale.setScalar(s);
      this.dummy.updateMatrix();
      this.plantedCanopy.setMatrixAt(i, this.dummy.matrix);
      this.plantedTrunk.setMatrixAt(i, this.dummy.matrix);
    }
    this.plantedCanopy.instanceMatrix.needsUpdate = true;
    this.plantedTrunk.instanceMatrix.needsUpdate = true;
  }

  private writeTreeMatrices() {
    const write = (mesh: THREE.InstancedMesh, indices: number[], conifer: boolean) => {
      indices.forEach((ti, li) => {
        const t = this.world.trees[ti];
        const s = t.s * this.treeScale[ti];
        this.dummy.position.set(t.x, t.y - 0.15, t.z);
        this.dummy.rotation.set(0, (t.x * 13.7 + t.z * 7.1) % Math.PI, 0);
        this.dummy.scale.set(s * (conifer ? 0.9 : 1), s, s * (conifer ? 0.9 : 1));
        this.dummy.updateMatrix();
        mesh.setMatrixAt(li, this.dummy.matrix);
      });
      mesh.instanceMatrix.needsUpdate = true;
    };
    write(this.broad, this.broadIdx, false);
    write(this.conif, this.conifIdx, true);

    this.world.trees.forEach((t, i) => {
      const s = t.s * this.treeScale[i];
      this.dummy.position.set(t.x, t.y - 0.15, t.z);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.set(s, s, s);
      this.dummy.updateMatrix();
      this.trunks.setMatrixAt(i, this.dummy.matrix);
    });
    this.trunks.instanceMatrix.needsUpdate = true;
  }

  setSeason(season: number) {
    if (season === this.season) return;
    this.season = season;
    const rand = mulberry32(this.world.seed + 7);
    const c = new THREE.Color();
    const tint = (mesh: THREE.InstancedMesh, indices: number[], range: [THREE.Color, THREE.Color][]) => {
      indices.forEach((_, li) => {
        const [a, b] = range[season];
        c.copy(a).lerp(b, rand());
        mesh.setColorAt(li, c);
      });
      mesh.instanceColor!.needsUpdate = true;
    };
    tint(this.broad, this.broadIdx, BROADLEAF);
    tint(this.conif, this.conifIdx, CONIFER);
    for (let i = 0; i < PLANT_CAP; i++) {
      const [a, b] = BROADLEAF[season];
      c.copy(a).lerp(b, (i * 0.37) % 1);
      this.plantedCanopy.setColorAt(i, c);
    }
    this.plantedCanopy.instanceColor!.needsUpdate = true;
  }

  /** Town clearing: trees inside the radius fold away over a second or two. */
  setTownRadius(r: number) { this.townRadius = r; }

  update(dt: number, time: number) {
    this.windUniform.value = time;
    let dirty = false;
    for (let i = 0; i < this.world.trees.length; i++) {
      const t = this.world.trees[i];
      const want = t.townDist < this.townRadius ? 0.001 : 1;
      const cur = this.treeScale[i];
      if (Math.abs(cur - want) > 0.002) {
        this.treeScale[i] = cur + (want - cur) * Math.min(1, dt * 1.5);
        dirty = true;
      }
    }
    if (dirty) this.writeTreeMatrices();
  }
}
