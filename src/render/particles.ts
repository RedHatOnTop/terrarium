// Weather and life particles: rain, snow, chimney smoke, fire, fireflies.
// All pool-based Points systems with soft sprite textures — cheap and cozy.

import * as THREE from 'three';
import type { SmokeEmitter, FireSite } from './buildings';

// A rain drop is a streak, not a dot. Drawn as a dot it reads as snow — which is
// exactly how the first storm came out.
function streak(): THREE.Texture {
  const cv = document.createElement('canvas');
  cv.width = 32; cv.height = 32;
  const ctx = cv.getContext('2d')!;
  // the sprite is screen-aligned and cannot be rotated per particle, so the tilt
  // is baked in — a vertical drop under a slanting wind looks wrong
  ctx.translate(16, 16); ctx.rotate(0.26); ctx.translate(-16, -16);
  const g = ctx.createLinearGradient(0, 0, 0, 32);
  g.addColorStop(0, 'rgba(220,235,250,0)');
  g.addColorStop(0.5, 'rgba(220,235,250,1)');
  g.addColorStop(1, 'rgba(220,235,250,0)');
  ctx.fillStyle = g;
  ctx.fillRect(14.5, 0, 3, 32);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.filter = 'blur(1px)';
  ctx.drawImage(cv, 0, 0);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function softDot(size = 64, inner = 0.1, rgb = '255,255,255'): THREE.Texture {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d')!;
  const g = ctx.createRadialGradient(size / 2, size / 2, size * inner, size / 2, size / 2, size / 2);
  g.addColorStop(0, `rgba(${rgb},1)`);
  g.addColorStop(1, `rgba(${rgb},0)`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

class Pool {
  points: THREE.Points;
  pos: Float32Array;
  vel: Float32Array;
  age: Float32Array;
  life: Float32Array;
  n: number;
  primed = false;
  private attr: THREE.BufferAttribute;

  constructor(n: number, mat: THREE.PointsMaterial) {
    this.n = n;
    this.pos = new Float32Array(n * 3);
    this.vel = new Float32Array(n * 3);
    this.age = new Float32Array(n).fill(1e9);
    this.life = new Float32Array(n).fill(1);
    const geo = new THREE.BufferGeometry();
    this.attr = new THREE.BufferAttribute(this.pos, 3);
    this.attr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.attr);
    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
    // park everyone far underground
    for (let i = 0; i < n; i++) this.pos[i * 3 + 1] = -500;
  }

  commit() { this.attr.needsUpdate = true; }
}

export class Particles {
  readonly group = new THREE.Group();

  private rain: Pool;
  private snow: Pool;
  private smoke: Pool;
  private fire: Pool;
  private flies: Pool;
  private petals: Pool;
  private smokeCursor = 0;
  private fireCursor = 0;
  private petalPrimed = false;
  private fireLight: THREE.PointLight;
  private hearthLight: THREE.PointLight;

  rainAmount = 0;    // fade targets, set per frame by main
  rainSlant = 0;     // world units/s the wind pushes the fall sideways
  snowAmount = 0;
  fliesAmount = 0;
  petalAmount = 0;
  /** blossom in spring, leaf in autumn — the same drifting fall, two colors */
  petalTint = new THREE.Color(0xffd7e4);

  constructor() {
    this.rain = new Pool(1400, new THREE.PointsMaterial({
      map: streak(), size: 2.2, transparent: true, opacity: 0,
      depthWrite: false, color: 0xdae8f4,
    }));
    this.snow = new Pool(900, new THREE.PointsMaterial({
      map: softDot(32, 0.0, '255,255,255'), size: 1.5, transparent: true, opacity: 0,
      depthWrite: false,
    }));
    this.smoke = new Pool(360, new THREE.PointsMaterial({
      map: softDot(64, 0.0, '210,205,200'), size: 3.2, transparent: true, opacity: 0.35,
      depthWrite: false,
    }));
    this.fire = new Pool(300, new THREE.PointsMaterial({
      map: softDot(48, 0.0, '255,170,80'), size: 2.4, transparent: true, opacity: 0.9,
      depthWrite: false, blending: THREE.AdditiveBlending, color: 0xffb066,
    }));
    this.flies = new Pool(90, new THREE.PointsMaterial({
      map: softDot(32, 0.0, '255,235,150'), size: 1.4, transparent: true, opacity: 0,
      depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    // size is in *world units*: at 1.7 a petal was a metre and a half across and
    // drifted past the lens as a fat orange balloon
    this.petals = new Pool(420, new THREE.PointsMaterial({
      map: softDot(32, 0.3, '255,255,255'), size: 0.45, transparent: true, opacity: 0,
      depthWrite: false,
    }));
    this.group.add(this.rain.points, this.snow.points, this.smoke.points,
      this.fire.points, this.flies.points, this.petals.points);

    this.fireLight = new THREE.PointLight(0xff9a4a, 0, 40, 1.8);
    this.hearthLight = new THREE.PointLight(0xff9a4a, 0, 30, 1.6);
    this.group.add(this.fireLight, this.hearthLight);
  }

  update(
    dt: number, time: number,
    focus: THREE.Vector3,
    heightAt: (x: number, z: number) => number,
    smokeEmitters: SmokeEmitter[],
    fireSites: FireSite[],
    hearth: { x: number; y: number; z: number; on: boolean } | null,
    night: number,
  ) {
    // --- rain / snow: recycle within a disc around the camera focus
    const fall = (p: Pool, amount: number, speed: number, drift: number, slant = 0) => {
      const mat = p.points.material as THREE.PointsMaterial;
      const R = 130;
      // The first storm frame must already be a storm. Filling the column from an
      // empty sky means a page reloaded in a downpour opens on clear air and takes
      // a second or two to start raining — and in a four-frame screenshot it never
      // rains at all.
      if (!p.primed && amount > 0.05) {
        p.primed = true;
        mat.opacity = amount * 0.95;
        for (let i = 0; i < p.n; i++) {
          const ix = i * 3;
          p.pos[ix] = focus.x + (Math.random() * 2 - 1) * R;
          p.pos[ix + 2] = focus.z + (Math.random() * 2 - 1) * R;
          p.pos[ix + 1] = Math.max(0, heightAt(p.pos[ix], p.pos[ix + 2]))
            + Math.random() * 100;
        }
      }
      mat.opacity += (amount * 0.95 - mat.opacity) * Math.min(1, dt * 2);
      if (mat.opacity < 0.01 && amount === 0) return;
      for (let i = 0; i < p.n; i++) {
        const ix = i * 3;
        if (p.pos[ix + 1] < -100) {
          if (amount > 0 && Math.random() < amount * 0.1) {
            p.pos[ix] = focus.x + (Math.random() * 2 - 1) * R;
            p.pos[ix + 1] = 60 + Math.random() * 40;
            p.pos[ix + 2] = focus.z + (Math.random() * 2 - 1) * R;
          }
          continue;
        }
        // rain that falls straight down is a screensaver: it is the wind in it
        // that makes weather look like weather
        p.pos[ix] += (Math.sin(time * 0.8 + i) * drift + slant) * dt;
        p.pos[ix + 1] -= speed * dt * (0.8 + (i % 7) * 0.06);
        if (p.pos[ix + 1] < Math.max(0, heightAt(p.pos[ix], p.pos[ix + 2]))) {
          p.pos[ix + 1] = amount > 0 ? 60 + Math.random() * 40 : -500;
          p.pos[ix] = focus.x + (Math.random() * 2 - 1) * R;
          p.pos[ix + 2] = focus.z + (Math.random() * 2 - 1) * R;
        }
      }
      p.commit();
    };
    fall(this.rain, this.rainAmount, 55, 2, this.rainSlant);
    fall(this.snow, this.snowAmount, 6, 4, this.rainSlant * 0.25);

    // --- smoke: emit from chimneys and hearths
    let budget = dt * 60;
    for (const e of smokeEmitters) {
      if (Math.random() < e.rate * dt * 2 && budget-- > 0) this.spawnSmoke(e.x, e.y, e.z, 1);
    }
    for (const f of fireSites) {
      for (let k = 0; k < 3; k++) if (Math.random() < dt * 14) this.spawnSmoke(f.x, f.y + 1.5, f.z, 2.2);
    }
    if (hearth?.on) {
      if (Math.random() < dt * 4) this.spawnSmoke(hearth.x, hearth.y + 1.2, hearth.z, 1.4);
    }
    for (let i = 0; i < this.smoke.n; i++) {
      const ix = i * 3;
      if (this.smoke.pos[ix + 1] < -100) continue;
      this.smoke.age[i] += dt;
      if (this.smoke.age[i] > this.smoke.life[i]) { this.smoke.pos[ix + 1] = -500; continue; }
      this.smoke.pos[ix] += (this.smoke.vel[ix] + Math.sin(time + i) * 0.3) * dt;
      this.smoke.pos[ix + 1] += this.smoke.vel[ix + 1] * dt;
      this.smoke.pos[ix + 2] += (this.smoke.vel[ix + 2] + Math.cos(time * 0.9 + i) * 0.3) * dt;
    }
    this.smoke.commit();

    // --- fire: bursts at burning buildings + the hearth wonder
    const emitFire = (x: number, y: number, z: number, vigor: number) => {
      if (Math.random() > dt * 25 * vigor) return;
      const i = this.fireCursor = (this.fireCursor + 1) % this.fire.n;
      const ix = i * 3;
      this.fire.pos[ix] = x + (Math.random() - 0.5) * 1.6;
      this.fire.pos[ix + 1] = y;
      this.fire.pos[ix + 2] = z + (Math.random() - 0.5) * 1.6;
      this.fire.vel[ix] = (Math.random() - 0.5) * 0.6;
      this.fire.vel[ix + 1] = 2.5 + Math.random() * 2.5;
      this.fire.vel[ix + 2] = (Math.random() - 0.5) * 0.6;
      this.fire.age[i] = 0;
      this.fire.life[i] = 0.5 + Math.random() * 0.5;
    };
    for (const f of fireSites) emitFire(f.x, f.y, f.z, 1.4);
    if (hearth?.on) emitFire(hearth.x, hearth.y + 0.6, hearth.z, 0.8);
    for (let i = 0; i < this.fire.n; i++) {
      const ix = i * 3;
      if (this.fire.pos[ix + 1] < -100) continue;
      this.fire.age[i] += dt;
      if (this.fire.age[i] > this.fire.life[i]) { this.fire.pos[ix + 1] = -500; continue; }
      this.fire.pos[ix] += this.fire.vel[ix] * dt;
      this.fire.pos[ix + 1] += this.fire.vel[ix + 1] * dt;
      this.fire.pos[ix + 2] += this.fire.vel[ix + 2] * dt;
    }
    this.fire.commit();

    // fire light rides the first burning building; hearth light flickers at night
    if (fireSites.length) {
      const f = fireSites[0];
      this.fireLight.position.set(f.x, f.y + 2, f.z);
      this.fireLight.intensity = 60 + Math.sin(time * 17) * 18;
    } else this.fireLight.intensity = 0;
    if (hearth?.on) {
      this.hearthLight.position.set(hearth.x, hearth.y + 2.2, hearth.z);
      this.hearthLight.intensity = (18 + Math.sin(time * 11) * 5 + Math.sin(time * 23) * 3) * night;
    } else this.hearthLight.intensity = 0;

    // --- fireflies: lazy figure-eights near the focus meadow
    const fmat = this.flies.points.material as THREE.PointsMaterial;
    fmat.opacity += (this.fliesAmount * 0.9 - fmat.opacity) * Math.min(1, dt);
    if (fmat.opacity > 0.02) {
      for (let i = 0; i < this.flies.n; i++) {
        const ix = i * 3;
        const cx = focus.x + Math.sin(i * 2.4) * 40;
        const cz = focus.z + Math.cos(i * 3.1) * 40;
        const x = cx + Math.sin(time * 0.5 + i * 2.1) * 6;
        const z = cz + Math.cos(time * 0.37 + i * 1.3) * 6;
        this.flies.pos[ix] = x;
        this.flies.pos[ix + 1] = Math.max(0.5, heightAt(x, z)) + 1.2 + Math.sin(time * 1.3 + i) * 0.8;
        this.flies.pos[ix + 2] = z;
      }
      this.flies.commit();
    }

    // --- blossom and leaf fall. A petal does not drop: it slides off the air,
    // stalls, and slides back the other way. That sideways hesitation is the
    // whole effect — falling it straight down just looks like beige snow.
    const p = this.petals;
    const pmat = p.points.material as THREE.PointsMaterial;
    pmat.opacity += (this.petalAmount * 0.85 - pmat.opacity) * Math.min(1, dt * 1.5);
    // The season's color must not crossfade up from white on the first frame, and
    // the air must not fill up over twenty seconds either: a page opened in autumn
    // opens with leaves already falling.
    if (!this.petalPrimed) {
      this.petalPrimed = true;
      pmat.color.copy(this.petalTint);
      pmat.opacity = this.petalAmount * 0.85;
      for (let i = 0; i < p.n; i++) this.spawnPetal(i, focus, heightAt, Math.random() * 26 + 1);
    }
    pmat.color.lerp(this.petalTint, Math.min(1, dt * 0.5));
    if (pmat.opacity > 0.01) {
      for (let i = 0; i < p.n; i++) {
        const ix = i * 3;
        if (p.pos[ix + 1] < -100) {
          if (this.petalAmount > 0 && Math.random() < this.petalAmount * 0.05) {
            this.spawnPetal(i, focus, heightAt, 7 + Math.random() * 22);
          }
          continue;
        }
        const ph = p.vel[ix + 2];
        p.pos[ix] += Math.sin(time * 1.3 + ph) * p.vel[ix] * dt;
        p.pos[ix + 2] += Math.cos(time * 0.9 + ph * 1.7) * p.vel[ix] * dt;
        p.pos[ix + 1] -= p.vel[ix + 1] * dt;
        if (p.pos[ix + 1] < Math.max(0, heightAt(p.pos[ix], p.pos[ix + 2])) + 0.15) {
          p.pos[ix + 1] = -500;
        }
      }
      p.commit();
    }
  }

  private spawnPetal(
    i: number, focus: THREE.Vector3,
    heightAt: (x: number, z: number) => number, above: number,
  ) {
    const p = this.petals;
    const ix = i * 3;
    const R = 90;
    const x = focus.x + (Math.random() * 2 - 1) * R;
    const z = focus.z + (Math.random() * 2 - 1) * R;
    p.pos[ix] = x;
    p.pos[ix + 1] = Math.max(0, heightAt(x, z)) + above;
    p.pos[ix + 2] = z;
    p.vel[ix] = 0.7 + Math.random() * 1.7;       // sway reach
    p.vel[ix + 1] = 1.0 + Math.random() * 1.2;   // fall speed
    p.vel[ix + 2] = Math.random() * Math.PI * 2; // phase
  }

  private spawnSmoke(x: number, y: number, z: number, vigor: number) {
    const i = this.smokeCursor = (this.smokeCursor + 1) % this.smoke.n;
    const ix = i * 3;
    this.smoke.pos[ix] = x; this.smoke.pos[ix + 1] = y; this.smoke.pos[ix + 2] = z;
    this.smoke.vel[ix] = (Math.random() - 0.5) * 0.4;
    this.smoke.vel[ix + 1] = (1.2 + Math.random()) * vigor;
    this.smoke.vel[ix + 2] = (Math.random() - 0.5) * 0.4;
    this.smoke.age[i] = 0;
    this.smoke.life[i] = 2.5 + Math.random() * 2.5;
  }
}
