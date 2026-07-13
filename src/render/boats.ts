// The bay wakes up with the civilization: a lone canoe in the tribal ages,
// a sail in the age of kingdoms, a cargo ship for industry, and a silent
// hover-ferry for the luminous age. Each one just rides a deep-water orbit
// around the island, bobbing on the swell.

import * as THREE from 'three';
import type { World } from '../sim/world';

interface Vessel {
  group: THREE.Group;
  minEra: number;
  radius: number;
  angle: number;
  speed: number;        // world units / s along the orbit
  bobPhase: number;
  hover: number;        // ride height above the waterline
  scale: number;        // eased 0→1 on unlock
}

export class Boats {
  readonly group = new THREE.Group();
  private vessels: Vessel[] = [];

  constructor(world: World) {
    // find orbit radii where the full circle is comfortably underwater
    const safeRadius = (from: number): number => {
      for (let r = from; r < 260; r += 4) {
        let deep = true;
        for (let a = 0; a < Math.PI * 2; a += 0.25) {
          if (world.heightAt(Math.cos(a) * r, Math.sin(a) * r) > -2.5) { deep = false; break; }
        }
        if (deep) return r;
      }
      return 240;
    };
    const inner = safeRadius(130);

    const lambert = (color: number, emissive = 0, emissiveColor = 0x000000) =>
      new THREE.MeshLambertMaterial({
        color, flatShading: true,
        emissive: emissiveColor, emissiveIntensity: emissive,
      });

    // canoe: a sliver of wood and one paddler
    const canoe = new THREE.Group();
    {
      const hull = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.5, 0.8), lambert(0x7a5b3a));
      hull.position.y = 0.15;
      const paddler = new THREE.Mesh(new THREE.CapsuleGeometry(0.22, 0.5, 3, 6), lambert(0x8a6a4a));
      paddler.position.y = 0.85;
      canoe.add(hull, paddler);
    }

    // sailboat: hull, mast, triangular sail
    const sail = new THREE.Group();
    {
      const hull = new THREE.Mesh(new THREE.BoxGeometry(5.2, 0.9, 1.6), lambert(0x8a6242));
      hull.position.y = 0.3;
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.11, 5.4, 5), lambert(0x6e4f33));
      mast.position.y = 3.1;
      const cloth = new THREE.Mesh(new THREE.BufferGeometry(), lambert(0xf3ead6));
      cloth.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
        0.1, 0.6, 0, 0.1, 5.4, 0, 2.6, 0.9, 0,
      ]), 3));
      cloth.geometry.computeVertexNormals();
      (cloth.material as THREE.MeshLambertMaterial).side = THREE.DoubleSide;
      sail.add(hull, mast, cloth);
    }

    // cargo ship: long hull, bridge, a couple of containers
    const cargo = new THREE.Group();
    {
      const hull = new THREE.Mesh(new THREE.BoxGeometry(9, 1.6, 2.6), lambert(0x4e5a66));
      hull.position.y = 0.5;
      const bridge = new THREE.Mesh(new THREE.BoxGeometry(1.6, 2.2, 2.2), lambert(0xdfe3e6));
      bridge.position.set(-3.2, 2.2, 0);
      cargo.add(hull, bridge);
      const boxColors = [0xc96f5a, 0x6f9bc9, 0xd8b45a];
      for (let i = 0; i < 3; i++) {
        const c = new THREE.Mesh(new THREE.BoxGeometry(1.8, 1.0, 1.9), lambert(boxColors[i]));
        c.position.set(-0.6 + i * 2.0, 1.85, 0);
        cargo.add(c);
      }
    }

    // hover ferry: rounded slab gliding above the water, one thin light band
    const ferry = new THREE.Group();
    {
      const body = new THREE.Mesh(new THREE.CapsuleGeometry(1.0, 5.2, 4, 8), lambert(0xe8ecef));
      body.rotation.z = Math.PI / 2;
      body.scale.set(1, 0.55, 1);
      body.position.y = 0.6;
      const band = new THREE.Mesh(
        new THREE.BoxGeometry(5.4, 0.12, 2.08),
        lambert(0x9fe8ee, 0.9, 0x6fe0e8),
      );
      band.position.y = 0.35;
      ferry.add(body, band);
    }

    const defs: [THREE.Group, number, number, number, number][] = [
      // group, minEra, orbit radius, speed, hover
      [canoe, 2, inner, 1.6, 0],
      [sail, 4, inner + 14, 2.6, 0],
      [cargo, 6, inner + 30, 3.4, 0],
      [ferry, 7, inner + 6, 7.0, 1.6],
    ];
    for (const [g, minEra, radius, speed, hover] of defs) {
      g.traverse(o => { if (o instanceof THREE.Mesh) o.castShadow = true; });
      g.visible = false;
      this.group.add(g);
      this.vessels.push({
        group: g, minEra, radius, speed, hover,
        angle: Math.random() * Math.PI * 2,
        bobPhase: Math.random() * Math.PI * 2,
        scale: 0,
      });
    }
  }

  update(dt: number, time: number, eraIndex: number) {
    for (const v of this.vessels) {
      const want = eraIndex >= v.minEra ? 1 : 0;
      v.scale += (want - v.scale) * Math.min(1, dt * 0.5);
      if (v.scale < 0.02) { v.group.visible = false; continue; }
      v.group.visible = true;
      v.angle += (v.speed / v.radius) * dt;
      const x = Math.cos(v.angle) * v.radius;
      const z = Math.sin(v.angle) * v.radius;
      const bob = v.hover > 0 ? 0.1 : 0.22;
      v.group.position.set(x, v.hover + Math.sin(time * 0.9 + v.bobPhase) * bob, z);
      // tangent heading; hulls are modeled bow toward +X
      v.group.rotation.set(
        Math.sin(time * 0.7 + v.bobPhase) * 0.03,
        -Math.atan2(Math.cos(v.angle), -Math.sin(v.angle)),
        Math.sin(time * 1.1 + v.bobPhase) * (v.hover > 0 ? 0.01 : 0.05),
      );
      v.group.scale.setScalar(v.scale);
    }
  }
}
