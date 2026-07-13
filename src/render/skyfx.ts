// Rare sky rewards for the patient watcher: shooting stars on clear nights, and
// the aurora strength for the Luminous age. The curtain itself is painted by the
// sky dome (see sky.ts) — hung in the world as geometry it fell outside the
// frustum, because the camera is nearly always angled down at the island.

import * as THREE from 'three';

interface Meteor { mesh: THREE.Mesh; vel: THREE.Vector3; t: number; }

export class SkyFx {
  readonly group = new THREE.Group();
  /** 0..1, eased. Feed straight into Sky.update(). */
  auroraVis = 0;
  private primed = false;
  private meteors: Meteor[] = [];
  private meteorTimer = 20;

  constructor() {
    // three recycled streaks
    const streakGeo = new THREE.PlaneGeometry(26, 0.7);
    for (let i = 0; i < 3; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xeef2ff, transparent: true, opacity: 0,
        blending: THREE.AdditiveBlending, depthWrite: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(streakGeo, mat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      this.group.add(mesh);
      this.meteors.push({ mesh, vel: new THREE.Vector3(), t: 1e9 });
    }
  }

  update(dt: number, night: number, gloom: number, aurora: boolean) {
    const want = aurora && night > 0.55 && gloom < 0.3 ? 1 : 0;
    // the curtain fades in over half a minute, but if the page opens on a night
    // that already has one it should already be up
    if (!this.primed) { this.primed = true; this.auroraVis = want; }
    this.auroraVis += (want - this.auroraVis) * Math.min(1, dt * 0.06);

    // shooting stars on any clear night
    this.meteorTimer -= dt;
    if (this.meteorTimer <= 0) {
      this.meteorTimer = 35 + Math.random() * 70;
      if (night > 0.6 && gloom < 0.25) this.spawnMeteor();
    }
    for (const m of this.meteors) {
      if (m.t > 1) { m.mesh.visible = false; continue; }
      m.t += dt / 1.1;
      m.mesh.position.addScaledVector(m.vel, dt);
      const fade = Math.sin(Math.PI * Math.min(1, m.t));
      (m.mesh.material as THREE.MeshBasicMaterial).opacity = fade * 0.8;
      m.mesh.visible = true;
    }
  }

  private spawnMeteor() {
    const m = this.meteors.find(x => x.t > 1);
    if (!m) return;
    const a = Math.random() * Math.PI * 2;
    const r = 350 + Math.random() * 200;
    m.mesh.position.set(Math.cos(a) * r, 320 + Math.random() * 160, Math.sin(a) * r);
    m.vel.set((Math.random() - 0.5) * 220, -70 - Math.random() * 60, (Math.random() - 0.5) * 220);
    // align the streak with its flight path
    const dir = m.vel.clone().normalize();
    m.mesh.quaternion.setFromUnitVectors(new THREE.Vector3(1, 0, 0), dir);
    m.t = 0;
  }
}
