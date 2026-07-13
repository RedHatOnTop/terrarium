// The cinematographer. Auto mode drifts between points of interest — the
// town, a rising wonder, someone walking the shore road — cutting to events
// when the sim announces them. Grab the mouse and it hands you the camera;
// leave it alone for a while and it gently takes over again.

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { Sim } from '../sim/sim';
import type { PoiKey } from '../sim/sim';

interface Shot {
  target: THREE.Vector3;
  radius: number;
  radiusEnd: number;     // the shot dollies from radius to radiusEnd across its life
  elevation: number;     // rad above horizon
  azimuth: number;
  drift: number;         // rad/s orbital drift
  duration: number;      // seconds before the next ambient shot
  followAgent: number;   // -1 or agent index
  fov: number;           // a long lens flattens and miniaturizes; a wide one is intimate
  composeX: number;      // subject off-center, as a fraction of radius
  composeY: number;
}

const IDLE_RESUME = 25;

function rand(a: number, b: number) { return a + Math.random() * (b - a); }

export class CameraDirector {
  readonly camera: THREE.PerspectiveCamera;
  manual = false;

  private controls: OrbitControls;
  private sim: Sim;
  private shot: Shot;
  private shotAge = 0;

  /** The villager the lens is on, or -1. The HUD card rides this. */
  get followedAgent(): number { return this.shot.followAgent; }
  private blend = 1;             // 0..1 transition into current shot
  private fromPos = new THREE.Vector3();
  private fromTarget = new THREE.Vector3();
  private fromFov = 42;
  private curTarget = new THREE.Vector3();
  private aim = new THREE.Vector3();
  private right = new THREE.Vector3();
  private lookAt = new THREE.Vector3();
  private idleT = 0;
  private pending: { poi: PoiKey; x?: number; z?: number } | null = null;
  private recap: { x: number; z: number }[] = [];
  private photo = false;

  constructor(sim: Sim, canvas: HTMLCanvasElement, aspect: number) {
    this.sim = sim;
    this.camera = new THREE.PerspectiveCamera(42, aspect, 0.5, 2500);
    const c = sim.world.pois.center;
    this.camera.position.set(c.x + 60, 55, c.z + 60);
    this.curTarget.set(c.x, 6, c.z);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.06;
    this.controls.maxPolarAngle = Math.PI * 0.49;
    this.controls.minDistance = 8;
    this.controls.maxDistance = 420;
    this.controls.enabled = false;

    this.shot = this.ambientShot();
    this.beginShot(this.shot);

    const wake = () => { this.idleT = 0; };
    canvas.addEventListener('pointerdown', () => {
      this.manual = true;
      this.controls.enabled = true;
      this.controls.target.copy(this.curTarget);
      this.idleT = 0;
    });
    canvas.addEventListener('pointermove', wake);
    canvas.addEventListener('wheel', () => {
      if (!this.manual) {
        this.manual = true;
        this.controls.enabled = true;
        this.controls.target.copy(this.curTarget);
      }
      this.idleT = 0;
    }, { passive: true });
  }

  /** Cut (softly) to an event location. */
  cutTo(poi: PoiKey, at?: { x: number; z: number }) {
    this.pending = { poi, x: at?.x, z: at?.z };
  }

  /** Screenshot rig: park on one framing and never cut away. */
  hold(x: number, z: number, radius: number, elevation: number, azimuth?: number) {
    const s = this.makeShot(x, z, radius, 1e9);
    s.elevation = elevation;
    s.drift = 0.004;
    s.radiusEnd = radius;
    if (azimuth !== undefined) s.azimuth = azimuth;
    this.pending = null;
    this.beginShot(s);
    this.blend = 1;
    this.fromFov = s.fov;
    this.camera.position.set(
      x + Math.cos(s.azimuth) * Math.cos(elevation) * radius,
      s.target.y + Math.sin(elevation) * radius,
      z + Math.sin(s.azimuth) * Math.cos(elevation) * radius,
    );
  }

  /** Screenshot rig: where the sun is, so a shot can be aimed into it. */
  get sunAz(): number { return this.sunAzimuth(); }

  /** Hand the lens to one villager for a while (from a click on them). */
  followAgent(idx: number) {
    const a = this.sim.agents[idx];
    if (!a) return;
    this.manual = false;
    this.controls.enabled = false;
    const s = this.makeShot(a.x, a.z, 11 + Math.random() * 5, 28, idx);
    s.elevation = 0.18 + Math.random() * 0.2;
    this.beginShot(s);
  }

  /** Photo mode: manual camera that never times back to auto. */
  setPhoto(on: boolean) {
    this.photo = on;
    if (on) {
      this.manual = true;
      this.controls.enabled = true;
      this.controls.target.copy(this.curTarget);
    }
    this.idleT = 0;
  }

  /** Welcome-back montage: a slow cut across each point in turn. */
  playRecap(points: { x: number; z: number }[]) {
    this.recap = points.slice(0, 6);
    this.pending = null;
    this.advanceRecap();
  }

  private advanceRecap() {
    const p = this.recap.shift();
    if (!p) return;
    this.beginShot(this.makeShot(p.x, p.z, 20 + Math.random() * 10, 7.5));
  }

  private poiXZ(poi: PoiKey): { x: number; z: number } {
    if (poi === 'wonder') {
      // most recent built wonder, else center
      const w = [...this.sim.buildings].reverse().find(b =>
        b.phase !== 'hidden' && this.sim.world.slots[b.slotIdx].kind === 'wonder');
      if (w) { const s = this.sim.world.slots[w.slotIdx]; return { x: s.x, z: s.z }; }
      return this.sim.world.pois.center;
    }
    return this.sim.world.pois[poi] ?? this.sim.world.pois.center;
  }

  private groundY(x: number, z: number): number {
    return Math.max(0, this.sim.world.heightAt(x, z));
  }

  private makeShot(x: number, z: number, radius: number, duration: number, followAgent = -1): Shot {
    return {
      target: new THREE.Vector3(x, this.groundY(x, z) + radius * 0.08 + 2, z),
      radius,
      // every shot moves, always toward the subject: a slow push-in reads as
      // attention, a pull-out as letting go. Standing perfectly still reads as a
      // screensaver.
      radiusEnd: radius * rand(0.80, 1.10),
      elevation: 0.28 + Math.random() * 0.35,
      azimuth: Math.random() * Math.PI * 2,
      drift: (Math.random() < 0.5 ? -1 : 1) * (0.012 + Math.random() * 0.03),
      duration,
      followAgent,
      fov: 42,
      // dead center is the one place a subject never goes
      composeX: (Math.random() < 0.5 ? -1 : 1) * rand(0.07, 0.14),
      composeY: rand(0.02, 0.09),
    };
  }

  /** Where the sun sits in the XZ plane right now — for backlit shots. */
  private sunAzimuth(): number {
    const ang = (this.sim.dayPhase - 0.25) * Math.PI * 2;
    return Math.atan2(0.35, Math.cos(ang));
  }

  private ambientShot(): Shot {
    const w = this.sim.world;
    const sunEl = Math.sin((this.sim.dayPhase - 0.25) * Math.PI * 2);
    const golden = sunEl > 0.02 && sunEl < 0.30;
    const roll = Math.random();

    // golden hour is a gift and it is short: when it comes, shoot into the sun.
    // The island goes to silhouette, the god rays fire, the sea turns to foil.
    if (golden && roll < 0.34) {
      const p = Math.random() < 0.5 ? w.pois.shore : { x: w.townX, z: w.townZ };
      const s = this.makeShot(p.x, p.z, rand(45, 95), rand(26, 36));
      // stand on the far side of the subject from the sun and look back at it
      s.azimuth = this.sunAzimuth() + Math.PI + rand(-0.25, 0.25);
      s.elevation = rand(0.10, 0.20);
      s.drift = (Math.random() < 0.5 ? -1 : 1) * 0.008;
      s.fov = rand(34, 42);
      s.radiusEnd = s.radius * rand(0.86, 0.94);
      return s;
    }

    if (roll < 0.26) {
      // town life. A long lens across the rooftops — compression is what makes a
      // model village look like a model village.
      const s = this.makeShot(
        w.townX + (Math.random() - 0.5) * 16, w.townZ + (Math.random() - 0.5) * 16,
        rand(28, 58), rand(24, 34));
      s.fov = rand(32, 40);
      return s;
    }
    if (roll < 0.42 && this.sim.agents.length) {
      // walk with someone on their errand
      const idx = (Math.random() * this.sim.agents.length) | 0;
      const s = this.makeShot(0, 0, rand(11, 19), rand(22, 30), idx);
      s.elevation = rand(0.14, 0.30);
      s.fov = rand(44, 52);
      s.radiusEnd = s.radius * rand(0.85, 1.0);
      return s;
    }
    if (roll < 0.54) {
      // street level: low, beside a standing house, almost in the lane
      const standing = this.sim.buildings.filter(b =>
        b.phase === 'built' && this.sim.world.slots[b.slotIdx].kind === 'house');
      if (standing.length) {
        const sl = this.sim.world.slots[standing[(Math.random() * standing.length) | 0].slotIdx];
        const s = this.makeShot(sl.x, sl.z, rand(9, 16), rand(20, 28));
        s.target.y = this.groundY(sl.x, sl.z) + 2.4;
        s.elevation = rand(0.06, 0.16);
        s.fov = rand(50, 60);
        s.drift *= 1.8;
        s.radiusEnd = s.radius * rand(0.82, 0.95);
        return s;
      }
    }
    if (roll < 0.64) {
      const which = (['shore', 'forest', 'peak'] as const)[(Math.random() * 3) | 0];
      const p = w.pois[which];
      const s = this.makeShot(p.x, p.z, rand(38, 70), rand(24, 32));
      s.fov = rand(36, 46);
      return s;
    }
    if (roll < 0.80) {
      const p = this.poiXZ('wonder');
      const s = this.makeShot(p.x, p.z, rand(20, 38), rand(24, 32));
      // look up at a wonder; it is the only thing on the island worth looking up at
      s.elevation = rand(0.12, 0.30);
      s.fov = rand(42, 52);
      s.radiusEnd = s.radius * rand(0.78, 0.90);
      return s;
    }
    // the establishing vista: long, slow, and held far past the point where a
    // game would have cut away
    const s = this.makeShot(w.townX * 0.4, w.townZ * 0.4, rand(140, 230), rand(30, 42));
    s.elevation = rand(0.30, 0.46);
    s.fov = rand(28, 34);
    s.drift = (Math.random() < 0.5 ? -1 : 1) * rand(0.004, 0.010);
    s.radiusEnd = s.radius * rand(0.88, 0.97);
    return s;
  }

  private beginShot(s: Shot) {
    this.fromPos.copy(this.camera.position);
    this.fromTarget.copy(this.curTarget);
    this.fromFov = this.camera.fov;
    this.shot = s;
    this.shotAge = 0;
    this.blend = 0;
  }

  update(dt: number, time: number) {
    if (this.manual) {
      this.idleT += dt;
      this.controls.update();
      this.curTarget.copy(this.controls.target);
      if (!this.photo && this.idleT > IDLE_RESUME) {
        this.manual = false;
        this.controls.enabled = false;
        this.beginShot(this.ambientShot());
      }
      return;
    }

    if (this.pending) {
      const p = this.pending; this.pending = null;
      const xz = p.x !== undefined && p.z !== undefined ? { x: p.x, z: p.z } : this.poiXZ(p.poi);
      const s = this.makeShot(xz.x, xz.z, 20 + Math.random() * 14, 16 + Math.random() * 6);
      this.beginShot(s);
    }

    const s = this.shot;
    this.shotAge += dt;
    if (this.shotAge > s.duration) {
      if (this.recap.length) this.advanceRecap();
      else this.beginShot(this.ambientShot());
      return;
    }

    // follow shots track their agent
    if (s.followAgent >= 0) {
      const a = this.sim.agents[s.followAgent];
      if (!a) { this.beginShot(this.ambientShot()); return; }
      s.target.x += (a.x - s.target.x) * Math.min(1, dt * 2);
      s.target.z += (a.z - s.target.z) * Math.min(1, dt * 2);
      const gy = this.groundY(s.target.x, s.target.z) + 2.5;
      s.target.y += (gy - s.target.y) * Math.min(1, dt * 2);
    }

    s.azimuth += s.drift * dt;
    // the dolly: ease the radius toward its end value across the whole shot, so
    // the move is fastest at the top and settles as the shot lands
    s.radius += (s.radiusEnd - s.radius) * Math.min(1, dt / Math.max(4, s.duration * 0.55));
    const breathe = 1 + Math.sin(time * 0.13) * 0.035;
    const r = s.radius * breathe;
    const goal = new THREE.Vector3(
      s.target.x + Math.cos(s.azimuth) * Math.cos(s.elevation) * r,
      s.target.y + Math.sin(s.elevation) * r,
      s.target.z + Math.sin(s.azimuth) * Math.cos(s.elevation) * r,
    );
    // keep the lens out of the dirt and the sea
    const minY = Math.max(this.groundY(goal.x, goal.z) + 3, 3);
    if (goal.y < minY) goal.y = minY;

    this.blend = Math.min(1, this.blend + dt / 7);
    const e = this.blend < 1 ? (1 - Math.pow(1 - this.blend, 3)) : 1;
    this.camera.position.lerpVectors(this.fromPos, goal, e);
    this.curTarget.lerpVectors(this.fromTarget, s.target, e);

    const fov = this.fromFov + (s.fov - this.fromFov) * e;
    if (Math.abs(this.camera.fov - fov) > 0.01) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }

    // Aim off the subject, not at it. The lens looks a little past and a little
    // above whatever it is watching, which puts the subject off the crosshair and
    // onto a third — and leaves the sky or the road it is walking into in frame.
    this.aim.subVectors(this.curTarget, this.camera.position);
    this.right.crossVectors(this.aim, this.camera.up).normalize();
    const scale = r * e;
    this.lookAt.copy(this.curTarget)
      .addScaledVector(this.right, s.composeX * scale)
      .addScaledVector(this.camera.up, s.composeY * scale);
    this.camera.lookAt(this.lookAt);
  }

  /** The subject, not the frame center — the focus plane and the audio ride this. */
  get focus(): THREE.Vector3 { return this.curTarget; }
}
