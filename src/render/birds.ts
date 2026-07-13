// Birds: a dark flock that wheels over the island by day and roosts at dusk,
// plus a handful of gulls working the shoreline. Instanced chevrons; the
// flap is just an oscillating Y-scale on a slightly-bent wing shape.

import * as THREE from 'three';

const FLOCK = 22;
const GULLS = 8;
const COUNT = FLOCK + GULLS;

interface BirdSeed { phase: number; radius: number; speed: number; lift: number; flap: number; }

export class Birds {
  readonly mesh: THREE.InstancedMesh;
  private seeds: BirdSeed[] = [];
  private dummy = new THREE.Object3D();
  private up = 0;                  // 0 roosting/hidden → 1 airborne
  private anchor = new THREE.Vector3();

  constructor() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
      0.6, 0, 0, -0.4, 0, 0, -0.1, 0.14, 1.05,
      0.6, 0, 0, -0.1, 0.14, -1.05, -0.4, 0, 0,
    ]), 3));
    geo.computeVertexNormals();
    const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide });
    this.mesh = new THREE.InstancedMesh(geo, mat, COUNT);
    this.mesh.frustumCulled = false;

    const dark = new THREE.Color(0x3a3f4e);
    const white = new THREE.Color(0xf2f3f0);
    for (let i = 0; i < COUNT; i++) {
      this.seeds.push({
        phase: Math.random() * Math.PI * 2,
        radius: 5 + Math.random() * 12,
        speed: 0.35 + Math.random() * 0.2,
        lift: Math.random() * 6,
        flap: 7 + Math.random() * 4,
      });
      this.mesh.setColorAt(i, i < FLOCK ? dark : white);
    }
    this.mesh.instanceColor!.needsUpdate = true;
  }

  update(
    dt: number, time: number, dayPhase: number, gloom: number,
    forest: { x: number; z: number }, shore: { x: number; z: number },
    townX: number, townZ: number,
  ) {
    const daylight = dayPhase > 0.27 && dayPhase < 0.78 ? 1 : 0;
    const target = daylight * (1 - gloom * 0.8);
    this.up += (target - this.up) * Math.min(1, dt * 0.25);

    if (this.up < 0.02) {
      if (this.mesh.visible) this.mesh.visible = false;
      return;
    }
    this.mesh.visible = true;

    // the flock's anchor sweeps a lazy loop: forest → over town → back
    const sw = time * 0.021;
    this.anchor.set(
      forest.x + Math.cos(sw) * 70 + (townX - forest.x) * (0.5 + 0.5 * Math.sin(sw * 0.7)),
      12 + this.up * (42 + Math.sin(time * 0.09) * 10),
      forest.z + Math.sin(sw) * 70 + (townZ - forest.z) * (0.5 + 0.5 * Math.sin(sw * 0.7)),
    );

    for (let i = 0; i < COUNT; i++) {
      const s = this.seeds[i];
      const gull = i >= FLOCK;
      const cx = gull ? shore.x : this.anchor.x;
      const cz = gull ? shore.z : this.anchor.z;
      const cy = gull ? 8 + this.up * 14 : this.anchor.y;
      const w = s.speed * (gull ? 0.7 : 1);
      const a = time * w + s.phase;
      const r = s.radius * (gull ? 1.6 : 1);
      const x = cx + Math.cos(a) * r;
      const z = cz + Math.sin(a) * r;
      const y = cy + Math.sin(time * 0.6 + s.lift) * 2.5;
      // heading = tangent of the circle
      const dx = -Math.sin(a), dz = Math.cos(a);
      this.dummy.position.set(x, y, z);
      this.dummy.rotation.set(0, Math.atan2(-dz, dx), 0);
      const flap = Math.sin(time * s.flap + s.phase);
      this.dummy.scale.set(this.up, this.up * (0.3 + Math.abs(flap)) * (flap < 0 ? -1 : 1), this.up);
      this.dummy.updateMatrix();
      this.mesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}
