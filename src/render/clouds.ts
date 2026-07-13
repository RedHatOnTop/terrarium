// Drifting cumulus puffs. Each cloud is a few merged icosahedron blobs,
// instanced and slowly carried across the island; they cast real (dithered,
// so half-strength) shadows that sweep over the terrain — one of the oldest
// calm-tricks in the book.

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { WORLD_SIZE } from '../sim/world';

const COUNT = 13;

interface CloudTrack {
  x: number; z: number; y: number;
  speed: number;
  scale: number;
  wobble: number;
}

export class Clouds {
  readonly mesh: THREE.InstancedMesh;
  private tracks: CloudTrack[] = [];
  private mat: THREE.MeshLambertMaterial;
  private dummy = new THREE.Object3D();

  constructor() {
    const parts: THREE.BufferGeometry[] = [];
    const blob = (x: number, y: number, z: number, s: number) => {
      const g = new THREE.IcosahedronGeometry(s, 1);
      g.translate(x, y, z);
      parts.push(g);
    };
    blob(0, 0, 0, 7);
    blob(6.5, -1, 1.5, 5);
    blob(-6, -0.8, -1, 4.6);
    blob(2, 2.6, -2, 4.2);
    blob(-2.5, 1.8, 2.5, 3.6);
    const geo = mergeGeometries(parts);
    geo.scale(1, 0.55, 1);

    this.mat = new THREE.MeshLambertMaterial({
      color: 0xffffff, transparent: true, opacity: 0.85,
      flatShading: true, depthWrite: false,
    });
    this.mesh = new THREE.InstancedMesh(geo, this.mat, COUNT);
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = false;
    this.mesh.frustumCulled = false;

    // dithered depth so cloud shadows come out dappled, not pitch black
    const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
    depth.onBeforeCompile = shader => {
      shader.fragmentShader = shader.fragmentShader.replace(
        'void main() {',
        'void main() {\n\tif (mod(gl_FragCoord.x + gl_FragCoord.y, 2.0) < 1.0) discard;',
      );
    };
    this.mesh.customDepthMaterial = depth;

    const spread = WORLD_SIZE * 0.9;
    for (let i = 0; i < COUNT; i++) {
      this.tracks.push({
        x: (Math.random() * 2 - 1) * spread,
        z: (Math.random() * 2 - 1) * spread * 0.8,
        y: 115 + Math.random() * 45,
        speed: 1.6 + Math.random() * 1.6,
        scale: 0.8 + Math.random() * 1.5,
        wobble: Math.random() * Math.PI * 2,
      });
    }
  }

  update(dt: number, time: number, gloom: number) {
    const limit = WORLD_SIZE * 1.05;
    for (let i = 0; i < COUNT; i++) {
      const c = this.tracks[i];
      c.x += c.speed * (1 + gloom * 1.5) * dt;
      if (c.x > limit) { c.x = -limit; c.z = (Math.random() * 2 - 1) * limit * 0.8; }
      this.dummy.position.set(c.x, c.y + Math.sin(time * 0.1 + c.wobble) * 3, c.z);
      this.dummy.scale.setScalar(c.scale * (1 + gloom * 0.3));
      this.dummy.rotation.y = c.wobble;
      this.dummy.updateMatrix();
      this.mesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mat.color.setScalar(1 - gloom * 0.45);
    this.mat.opacity = 0.85 + gloom * 0.1;
  }
}
