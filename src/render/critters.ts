// Small wildlife: deer grazing the forest edge (they startle and bound away
// when villagers wander close), pastel butterflies over the meadows in the
// warm seasons, and the occasional fish arcing out of the bay.

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { World } from '../sim/world';
import type { Agent } from '../sim/sim';

const DEER = 6;
const FLIES = 14;

interface DeerState {
  x: number; z: number; heading: number;
  tx: number; tz: number;
  speed: number; linger: number;
}

interface FishState { t: number; wait: number; x: number; z: number; dir: number; }

export class Critters {
  readonly group = new THREE.Group();

  private deerMesh: THREE.InstancedMesh;
  private deer: DeerState[] = [];
  private flyMesh: THREE.InstancedMesh;
  private flySeeds: { x: number; z: number; p: number }[] = [];
  private flyVis = 0;
  private fishMeshes: THREE.Mesh[] = [];
  private rings: THREE.Mesh[] = [];
  private fish: FishState[] = [];
  private dummy = new THREE.Object3D();
  private fleeCheck = 0;

  constructor(private world: World) {
    // deer: a handful of merged boxes reads perfectly at diorama distance
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, rz = 0) => {
      const g = new THREE.BoxGeometry(w, h, d);
      if (rz) g.rotateZ(rz);
      g.translate(x, y, z);
      parts.push(g);
    };
    box(1.5, 0.75, 0.62, 0, 1.05, 0);            // body
    box(0.55, 0.9, 0.34, 0.85, 1.55, 0, -0.5);   // neck
    box(0.5, 0.32, 0.3, 1.15, 1.95, 0);          // head
    for (const [lx, lz] of [[-0.55, -0.2], [-0.55, 0.2], [0.5, -0.2], [0.5, 0.2]]) {
      box(0.16, 0.75, 0.16, lx, 0.38, lz);
    }
    const deerGeo = mergeGeometries(parts);
    this.deerMesh = new THREE.InstancedMesh(
      deerGeo,
      new THREE.MeshLambertMaterial({ color: 0xb3906a, flatShading: true }),
      DEER,
    );
    this.deerMesh.castShadow = true;
    this.deerMesh.frustumCulled = false;
    this.group.add(this.deerMesh);

    const f = world.pois.forest;
    for (let i = 0; i < DEER; i++) {
      const { x, z } = this.deerSpot(f.x, f.z);
      this.deer.push({ x, z, heading: Math.random() * Math.PI * 2, tx: x, tz: z, speed: 0, linger: Math.random() * 6 });
    }

    // butterflies: tiny double-sided quads, wing-flap by X-scale
    this.flyMesh = new THREE.InstancedMesh(
      new THREE.PlaneGeometry(0.5, 0.34),
      new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide }),
      FLIES,
    );
    this.flyMesh.frustumCulled = false;
    const palette = [0xffd1e0, 0xfff3b0, 0xcfe8ff, 0xe8d5ff, 0xd4f3d2];
    for (let i = 0; i < FLIES; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = 14 + Math.random() * 38;
      this.flySeeds.push({
        x: world.townX + Math.cos(a) * r,
        z: world.townZ + Math.sin(a) * r,
        p: Math.random() * Math.PI * 2,
      });
      this.flyMesh.setColorAt(i, new THREE.Color(palette[i % palette.length]));
    }
    this.flyMesh.instanceColor!.needsUpdate = true;
    this.group.add(this.flyMesh);

    // fish: silver dart + an expanding splash ring
    for (let i = 0; i < 2; i++) {
      const fishGeo = new THREE.ConeGeometry(0.16, 0.9, 5);
      fishGeo.rotateZ(-Math.PI / 2);
      const mesh = new THREE.Mesh(fishGeo, new THREE.MeshLambertMaterial({ color: 0xb9cdd6, flatShading: true }));
      mesh.visible = false;
      this.fishMeshes.push(mesh);
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(0.5, 0.72, 20),
        new THREE.MeshBasicMaterial({ color: 0xeaf6f6, transparent: true, opacity: 0, depthWrite: false }),
      );
      ring.rotation.x = -Math.PI / 2;
      this.rings.push(ring);
      this.group.add(mesh, ring);
      this.fish.push({ t: 1e9, wait: 4 + Math.random() * 12, x: 0, z: 0, dir: 0 });
    }
  }

  private deerSpot(cx: number, cz: number): { x: number; z: number } {
    for (let k = 0; k < 20; k++) {
      const a = Math.random() * Math.PI * 2;
      const r = 8 + Math.random() * 55;
      const x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r;
      if (this.world.isLand(x, z, 1.2) && this.world.slopeAt(x, z) < 0.5) return { x, z };
    }
    return { x: cx, z: cz };
  }

  update(dt: number, time: number, agents: Agent[], season: number, day: boolean, raining: boolean) {
    // --- deer
    this.fleeCheck -= dt;
    const f = this.world.pois.forest;
    for (let i = 0; i < DEER; i++) {
      const d = this.deer[i];
      if (this.fleeCheck <= 0) {
        for (const a of agents) {
          if (Math.hypot(a.x - d.x, a.z - d.z) < 11) {
            const away = Math.atan2(d.z - a.z, d.x - a.x);
            d.tx = d.x + Math.cos(away) * 28;
            d.tz = d.z + Math.sin(away) * 28;
            if (!this.world.isLand(d.tx, d.tz, 1.2)) { d.tx = f.x; d.tz = f.z; }
            d.speed = 7.5; d.linger = 0;
            break;
          }
        }
      }
      const dx = d.tx - d.x, dz = d.tz - d.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 0.8) {
        d.speed = 0;
        d.linger -= dt;
        if (d.linger <= 0) {
          const s = this.deerSpot(f.x, f.z);
          d.tx = s.x; d.tz = s.z; d.speed = 1.1; d.linger = 3 + Math.random() * 9;
        }
      } else {
        const want = Math.atan2(dz, dx);
        let turn = want - d.heading;
        while (turn > Math.PI) turn -= Math.PI * 2;
        while (turn < -Math.PI) turn += Math.PI * 2;
        d.heading += Math.max(-3 * dt, Math.min(3 * dt, turn));
        d.x += Math.cos(d.heading) * d.speed * dt;
        d.z += Math.sin(d.heading) * d.speed * dt;
      }
      const bound = d.speed > 4 ? Math.abs(Math.sin(time * 9 + i)) * 0.5 : 0;
      this.dummy.position.set(d.x, Math.max(0.4, this.world.heightAt(d.x, d.z)) + bound, d.z);
      this.dummy.rotation.set(0, -d.heading, 0);
      this.dummy.scale.setScalar(0.85 + (i % 3) * 0.12);
      this.dummy.updateMatrix();
      this.deerMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.deerMesh.instanceMatrix.needsUpdate = true;

    // --- butterflies
    const flyTarget = (season === 0 || season === 1) && day && !raining ? 1 : 0;
    this.flyVis += (flyTarget - this.flyVis) * Math.min(1, dt * 0.8);
    this.flyMesh.visible = this.flyVis > 0.02;
    if (this.flyMesh.visible) {
      for (let i = 0; i < FLIES; i++) {
        const s = this.flySeeds[i];
        const x = s.x + Math.sin(time * 0.7 + s.p) * 4 + Math.sin(time * 2.3 + s.p * 3) * 1.2;
        const z = s.z + Math.cos(time * 0.5 + s.p * 2) * 4;
        const y = Math.max(0.5, this.world.heightAt(x, z)) + 1.1 + Math.sin(time * 1.9 + s.p) * 0.5;
        this.dummy.position.set(x, y, z);
        this.dummy.rotation.set(0, time * 0.7 + s.p, 0);
        this.dummy.scale.set(this.flyVis * (0.4 + Math.abs(Math.sin(time * 16 + s.p)) * 0.6), this.flyVis, this.flyVis);
        this.dummy.updateMatrix();
        this.flyMesh.setMatrixAt(i, this.dummy.matrix);
      }
      this.flyMesh.instanceMatrix.needsUpdate = true;
    }

    // --- fish leaps
    const shore = this.world.pois.shore;
    for (let i = 0; i < this.fish.length; i++) {
      const fs = this.fish[i];
      const mesh = this.fishMeshes[i];
      const ring = this.rings[i];
      if (fs.t > 1) {
        mesh.visible = false;
        fs.wait -= dt;
        const rm = ring.material as THREE.MeshBasicMaterial;
        rm.opacity = Math.max(0, rm.opacity - dt * 0.8);
        ring.scale.addScalar(dt * 2.5);
        if (fs.wait <= 0) {
          fs.wait = 8 + Math.random() * 16;
          // find open water just off the shore poi
          for (let k = 0; k < 12; k++) {
            const a = Math.random() * Math.PI * 2;
            const x = shore.x + Math.cos(a) * (6 + Math.random() * 22);
            const z = shore.z + Math.sin(a) * (6 + Math.random() * 22);
            if (this.world.heightAt(x, z) < -2) { fs.x = x; fs.z = z; fs.t = 0; fs.dir = Math.random() * Math.PI * 2; break; }
          }
        }
        continue;
      }
      fs.t += dt / 0.85;
      const arc = Math.sin(Math.PI * Math.min(1, fs.t));
      const along = (fs.t - 0.5) * 2.4;
      mesh.visible = true;
      mesh.position.set(fs.x + Math.cos(fs.dir) * along, arc * 2.1 - 0.35, fs.z + Math.sin(fs.dir) * along);
      mesh.rotation.set(0, -fs.dir, (0.5 - fs.t) * 2.2);
      if (fs.t >= 1) {
        ring.position.set(mesh.position.x, 0.12, mesh.position.z);
        ring.scale.setScalar(1);
        (ring.material as THREE.MeshBasicMaterial).opacity = 0.7;
      }
    }
  }
}
