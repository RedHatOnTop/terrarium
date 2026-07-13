import * as THREE from 'three';
import './ui/style.css';
import { Sim } from './sim/sim';
import { smoothstep } from './sim/world';
import { Terrain } from './render/terrain';
import { Ground } from './render/ground';
import { Groundcover } from './render/groundcover';
import { TownPlan, type Lot } from './render/townPlan';
import { Water } from './render/water';
import { Sky } from './render/sky';
import { Vegetation } from './render/vegetation';
import { Buildings } from './render/buildings';
import { AgentsView } from './render/agentsView';
import { Particles } from './render/particles';
import { Clouds } from './render/clouds';
import { Birds } from './render/birds';
import { Critters } from './render/critters';
import { Boats } from './render/boats';
import { SkyFx } from './render/skyfx';
import { Mist } from './render/mist';
import { CameraDirector } from './render/cameraDirector';
import { Post } from './render/post';
import { Hud } from './ui/hud';
import { skyAt } from './render/palette';
import { AudioEngine } from './audio/engine';
import { Ambience } from './audio/ambience';
import { Music } from './audio/music';

const canvas = document.getElementById('scene') as HTMLCanvasElement;

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
// construction sites reveal buildings bottom-up through a clip plane
renderer.localClippingEnabled = true;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;

// URL time-travel for development & screenshots:
//   ?fresh          wipe the save first
//   ?ff=20          fast-forward N hours of 1× time (implies no saving)
//   ?day=0.5        set day phase (0 midnight, 0.5 noon)
//   ?season=2       jump to season 0..3
//   ?look=center    open on a poi: center|shore|peak|forest|wonder
const qs = new URLSearchParams(location.search);
const dev = qs.has('ff') || qs.has('fresh');
if (qs.has('fresh')) Sim.wipe();

const sim = new Sim();
if (dev) (window as unknown as { sim: Sim }).sim = sim;   // a handle for the CDP probe rig
if (qs.has('ff')) {
  sim.ephemeral = true;
  sim.catchUp(Number(qs.get('ff')) * 3600, Infinity);
}
if (qs.has('day')) sim.dayPhase = Number(qs.get('day'));
if (qs.has('season')) sim.seasonPhase = (Number(qs.get('season')) + 0.5) / 4;
if (qs.has('speed')) sim.speed = Number(qs.get('speed'));
if (qs.has('weather')) {
  // screenshot rig: weather is a random roll, so a storm can never be framed
  // on demand without pinning it
  sim.weather = qs.get('weather') as typeof sim.weather;
  sim.weatherT = Infinity;
}
// a lightning strike sets a house alight roughly once a storm; that is far too
// rare to catch in a screenshot, so the rig can light one on command
if (qs.has('ignite')) sim.igniteRandomBuilding();

const scene = new THREE.Scene();

const terrain = new Terrain(sim.world);
// open on the season we saved in, not a fade from spring
terrain.setSeason(sim.season, 0, 0);
terrain.update(10);
const plan = new TownPlan(sim.world.townX, sim.world.townZ, sim.world.seed);
const ground = new Ground(sim.world, terrain);
const cover = new Groundcover(sim.world, terrain);
const water = new Water(sim.world);
const sky = new Sky(scene);
const vegetation = new Vegetation(sim.world);
const buildings = new Buildings(sim.world);
const agents = new AgentsView();
const particles = new Particles();
const clouds = new Clouds();
const birds = new Birds();
const critters = new Critters(sim.world);
const boats = new Boats(sim.world);
const skyfx = new SkyFx();
const mist = new Mist(sim.world);
scene.add(
  terrain.mesh, ground.group, cover.group, water.mesh, vegetation.group, buildings.group, agents.group,
  particles.group, clouds.mesh, birds.mesh, critters.group, boats.group, skyfx.group,
  mist.group,
);

const director = new CameraDirector(sim, canvas, window.innerWidth / window.innerHeight);
if (qs.has('look')) director.cutTo(qs.get('look') as never);
// ?follow=12 — put the lens on one villager, so the rig can shoot her card
if (qs.has('follow')) director.followAgent(Number(qs.get('follow')));
// ?hold=radius,elevation[,azimuth] — park the camera for a screenshot. Pass
// `sun` as the azimuth to stand opposite the sun and shoot back into it.
if (qs.has('hold')) {
  const parts = qs.get('hold')!.split(',');
  const [hr, he] = parts.map(Number);
  const az = parts[2] === undefined ? undefined
    : parts[2] === 'sun' ? director.sunAz + Math.PI
    : Number(parts[2]);
  director.hold(sim.world.townX, sim.world.townZ, hr, he, az);
}
const post = new Post(renderer, scene, director.camera, window.innerWidth, window.innerHeight);
const hud = new Hud(sim);

// ---- sound ------------------------------------------------------------------

const audio = new AudioEngine();
const ambience = new Ambience(audio);
const music = new Music(audio);
// browsers only allow audio after a gesture; any first touch unlocks it
window.addEventListener('pointerdown', () => audio.start());
window.addEventListener('keydown', () => audio.start());
// smoke test: headless has no gesture, so ?sound builds the graph on load and
// any wiring error lands in the console where the harness can see it
if (qs.has('sound')) audio.start();

const soundBtn = document.getElementById('sound') as HTMLButtonElement;
soundBtn.classList.toggle('on', !audio.isMuted);
soundBtn.addEventListener('click', () => { audio.start(); audio.toggle(); });
audio.onstate = muted => soundBtn.classList.toggle('on', !muted);

// ---- event wiring -----------------------------------------------------------

function wonderXZ(): { x: number; z: number } {
  const w = [...sim.buildings].reverse().find(b =>
    b.phase !== 'hidden' && sim.world.slots[b.slotIdx].kind === 'wonder');
  if (w) { const s = sim.world.slots[w.slotIdx]; return { x: s.x, z: s.z }; }
  return sim.world.pois.center;
}

sim.bus.on('discovery', e => {
  const xz = e.poi === 'wonder' ? wonderXZ() : sim.world.pois[e.poi];
  director.cutTo(e.poi, xz);
  sim.celebrateAt(xz.x, xz.z);
  music.motif();
});
sim.bus.on('era', () => music.swell());
sim.bus.on('fire', e => {
  const s = sim.world.slots[e.slotIdx];
  director.cutTo('center', { x: s.x, z: s.z });
});
sim.bus.on('built', e => {
  if (e.wonder) {
    const s = sim.world.slots[e.slotIdx];
    director.cutTo('wonder', { x: s.x, z: s.z });
    sim.celebrateAt(s.x, s.z);
  }
});
sim.bus.on('lightning', () => ambience.thunder(0.5 + Math.random() * 1.8));
sim.bus.on('festival', () => {
  const h = sim.hearthXZ() ?? sim.world.pois.center;
  director.cutTo('center', h);
});
sim.bus.on('offline', e => {
  // welcome back: a slow pan over what changed while you were gone
  if (e.seconds < 1800) return;
  const c = sim.world.pois.center;
  window.setTimeout(() => director.playRecap([
    { x: c.x, z: c.z }, wonderXZ(), sim.world.pois.shore, { x: c.x, z: c.z },
  ]), 1200);
});

window.addEventListener('resize', () => {
  renderer.setSize(window.innerWidth, window.innerHeight);
  director.camera.aspect = window.innerWidth / window.innerHeight;
  director.camera.updateProjectionMatrix();
  post.setSize(window.innerWidth, window.innerHeight);
});
window.addEventListener('beforeunload', () => sim.save());
document.addEventListener('visibilitychange', () => {
  if (document.hidden) sim.save();
});

// ---- gentle touch -------------------------------------------------------------
// click a villager → follow them; click open ground → plant a tree;
// press and hold → a blessing. Dragging is always just the camera.

const raycaster = new THREE.Raycaster();
const beamMat = new THREE.MeshBasicMaterial({
  color: 0xffe3a3, transparent: true, opacity: 0,
  blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
});
const beam = new THREE.Mesh(new THREE.CylinderGeometry(2.4, 3.6, 70, 14, 1, true), beamMat);
beam.visible = false;
scene.add(beam);
let blessAnim = 0;

function pickPoint(clientX: number, clientY: number): { agent: number } | { ground: THREE.Vector3 } | null {
  const ndc = new THREE.Vector2(
    (clientX / window.innerWidth) * 2 - 1,
    -(clientY / window.innerHeight) * 2 + 1,
  );
  raycaster.setFromCamera(ndc, director.camera);
  const villager = raycaster.intersectObject(agents.pick)[0];
  if (villager && villager.instanceId !== undefined) return { agent: villager.instanceId };
  const ground = raycaster.intersectObject(terrain.mesh)[0];
  if (ground) return { ground: ground.point };
  return null;
}

function blessAt(x: number, z: number) {
  sim.bless(x, z);
  beam.position.set(x, Math.max(0, sim.world.heightAt(x, z)) + 33, z);
  blessAnim = 1;
  music.chime();
}

let downX = 0, downY = 0, downAt = 0, moved = false;
let holdTimer = 0, blessed = false;
canvas.addEventListener('pointerdown', e => {
  downX = e.clientX; downY = e.clientY; downAt = performance.now();
  moved = false; blessed = false;
  window.clearTimeout(holdTimer);
  holdTimer = window.setTimeout(() => {
    if (moved) return;
    const hit = pickPoint(downX, downY);
    if (hit && 'ground' in hit) {
      blessed = true;
      blessAt(hit.ground.x, hit.ground.z);
    }
  }, 700);
});
canvas.addEventListener('pointermove', e => {
  if (Math.hypot(e.clientX - downX, e.clientY - downY) > 7) {
    moved = true;
    window.clearTimeout(holdTimer);
  }
});
canvas.addEventListener('pointerup', e => {
  window.clearTimeout(holdTimer);
  if (moved || blessed || performance.now() - downAt > 450) return;
  const hit = pickPoint(e.clientX, e.clientY);
  if (!hit) return;
  if ('agent' in hit) {
    director.followAgent(hit.agent);   // the frame loop notices, and raises her card
  } else if (sim.plantTree(hit.ground.x, hit.ground.z)) {
    music.chime();
  }
});

// P = photo mode (chrome off, camera yours), S = save a still
let photo = false;
let wantShot = false;
window.addEventListener('keydown', e => {
  if (e.key === 'p' || e.key === 'P') {
    photo = !photo;
    document.getElementById('app')!.classList.toggle('photo', photo);
    director.setPhoto(photo);
  } else if (e.key === 's' || e.key === 'S') {
    wantShot = true;
  }
});

// dev helpers: terrarium.speed(20), terrarium.wipe()
(window as unknown as Record<string, unknown>).terrarium = {
  sim,
  speed: (x: number) => { sim.speed = x; },
  wipe: () => { Sim.wipe(); location.reload(); },
};

// ---- frame loop ---------------------------------------------------------------

// open in the weather we saved in. Easing these up from zero means a reload in
// the middle of a storm starts on a clear blue sky and darkens over ten seconds.
let gloom = sim.weather === 'storm' ? 1 : sim.weather === 'rain' ? 0.55 : 0;
let drought = sim.weather === 'drought' ? 1 : 0;
let wet = (sim.weather === 'rain' || sim.weather === 'storm') && sim.season !== 3 ? 1 : 0;
let snowEase = sim.season === 3 ? 1 : 0;
let trodden = -1;   // standing-structure count; a change re-treads the path web
let followedNow = -1;

// Mist is the mood knob. It rises off the ground in the hour around sunrise, a
// little again at dusk, and lingers after rain and through winter.
const bell = (x: number, c: number, w: number) => Math.exp(-((x - c) ** 2) / (2 * w * w));
function mistAt(dayPhase: number, wetK: number, gloomK: number, winterK: number): number {
  return Math.min(1,
    0.62 * bell(dayPhase, 0.27, 0.05) +
    0.34 * bell(dayPhase, 0.76, 0.055) +
    0.30 * wetK + 0.26 * gloomK + 0.20 * winterK);
}
let mistK = qs.has('mist')
  ? Number(qs.get('mist'))
  : mistAt(sim.dayPhase, wet, gloom, sim.season === 3 ? 1 : 0);
const mistPinned = qs.has('mist');
const mistTint = new THREE.Color();

let last = performance.now();
let time = 0;
const sunScreen = new THREE.Vector3();
const focusScreen = new THREE.Vector3();

function frame(now: number) {
  requestAnimationFrame(frame);
  let dt = (now - last) / 1000;
  last = now;
  if (dt < 0) dt = 0;                          // virtual/suspended clocks can step back
  if (dt > 2) { sim.catchUp(dt); dt = 0.1; }   // tab was hidden
  dt = Math.min(dt, 0.1);
  time += dt;

  sim.update(dt);

  // weather moods ease in and out
  const gloomTarget = sim.weather === 'storm' ? 1 : sim.weather === 'rain' ? 0.55 : 0;
  gloom += (gloomTarget - gloom) * Math.min(1, dt * 0.5);
  drought += ((sim.weather === 'drought' ? 1 : 0) - drought) * Math.min(1, dt * 0.25);

  const skySample = skyAt(sim.dayPhase);
  const night = skySample.stars;
  const winter = sim.season === 3 ? 1 : 0;
  const raining = sim.weather === 'rain' || sim.weather === 'storm';

  // ground stays dark and rain-soaked for a while after the clouds pass
  wet = raining && !winter ? Math.min(1, wet + dt * 0.2) : Math.max(0, wet - dt / 100);
  snowEase += (winter - snowEase) * Math.min(1, dt * 0.06);

  sky.lightningFlash = Math.max(0, Math.min(1, sim.lightningT * 1.6));
  skyfx.update(dt, night, gloom, sim.eraIndex === 7);
  sky.update(sim.dayPhase, gloom, time, skyfx.auroraVis);
  terrain.setSeason(sim.season, Math.round(drought * 5) / 5, Math.round(wet * 5) / 5);
  terrain.update(dt);
  // How lit the world actually is, sun plus ambient, storm clouds included — the
  // water shader has no light rig of its own and has to be shaded against this.
  // Both terms are normalised against their noon peak: raw sunI runs to 2.6, so
  // an unnormalised sum clamps to 1 and every daylit hour looks identical.
  const sunLit = (skySample.sunI * (1 - gloom * 0.75)) / 2.6;
  const ambLit = (skySample.hemiI * (1 - gloom * 0.3)) / 0.85;
  const lightLevel = Math.max(0, Math.min(1, sunLit * 0.75 + ambLit * 0.25));
  water.update({
    time, winter, sunColor: skySample.sun, sunI: skySample.sunI * (1 - gloom), fog: sky.fog,
    light: lightLevel, night, gloom,
    rain: raining && sim.season !== 3 ? 1 : 0,
    sunDir: sky.sun.position,
    camPos: director.camera.position,
  });

  if (!mistPinned) {
    const target = mistAt(sim.dayPhase, wet, gloom, winter);
    mistK += (target - mistK) * Math.min(1, dt * 0.12);
  }
  // The mist scatters the same light the fog does, but a shade brighter — it sits
  // between the lens and the island, not behind it. How much brighter depends on
  // how much light there is to scatter: a fixed lift turned a storm and a
  // midnight into a pale grey wash.
  mistTint.copy(sky.fog.color)
    .lerp(new THREE.Color(0xccd9de), 0.12 + 0.30 * lightLevel);
  mist.update(time, mistK, mistTint, sky.fog.far);

  vegetation.setSeason(sim.season);
  vegetation.setTownRadius(buildings.townRadius(sim));
  vegetation.syncPlanted(sim.planted);
  vegetation.update(dt, time);

  buildings.sync(sim, sim.season);
  buildings.setSnow(snowEase);
  buildings.update(dt, time, night);

  // Every finished structure hooks itself into the town plan: a lane out to the
  // nearest place people already go, a doorstep of whatever the age paves with,
  // and a shoulder of dirt worn into the grass around it.
  let standing = 0;
  for (const b of sim.buildings) if (b.phase !== 'hidden' && b.phase !== 'scaffold') standing++;
  if (standing !== trodden) {
    trodden = standing;
    const lots: Lot[] = [];
    const farms: { x: number; z: number; rot: number }[] = [];
    for (const b of sim.buildings) {
      if (b.phase === 'hidden' || b.phase === 'scaffold') continue;
      const s = sim.world.slots[b.slotIdx];
      lots.push({ x: s.x, z: s.z, kind: s.kind, rot: s.rot, slotIdx: b.slotIdx });
      if (s.kind === 'farm') farms.push({ x: s.x, z: s.z, rot: s.rot });
    }
    const fresh = plan.add(lots);
    const plazaR = plan.plazaRadius(sim.eraIndex);
    terrain.stain(fresh, plazaR);
    ground.setFarms(farms);
    cover.carve(fresh, { x: plan.townX, z: plan.townZ, r: plazaR }, lots);
  }
  // seasonPhase runs 0..1 across the year; growth is where we are inside this season
  ground.sync(plan, sim.eraIndex, sim.season, (sim.seasonPhase * 4) % 1);
  ground.update(night, sim.eraIndex);
  cover.setSeason(sim.season);
  cover.update(time);

  agents.update(sim, time);

  clouds.update(dt, time, gloom);
  birds.update(dt, time, sim.dayPhase, gloom, sim.world.pois.forest, sim.world.pois.shore,
    sim.world.townX, sim.world.townZ);
  critters.update(dt, time, sim.agents, sim.season, !sim.isNight, raining);
  boats.update(dt, time, sim.eraIndex);

  // hearth: the era-1 wonder keeps an eternal flame
  let hearth: { x: number; y: number; z: number; on: boolean } | null = null;
  for (const b of sim.buildings) {
    const s = sim.world.slots[b.slotIdx];
    if (s.kind === 'wonder' && s.wonderEra === 1 && b.phase === 'built') {
      hearth = { x: s.x, y: s.y, z: s.z, on: true };
      break;
    }
  }

  particles.rainAmount = raining && sim.season !== 3 ? (sim.weather === 'storm' ? 1 : 0.6) : 0;
  particles.rainSlant = sim.weather === 'storm' ? 22 : raining ? 8 : 3;
  particles.snowAmount = sim.season === 3 ? (raining ? 1 : 0.35) : 0;
  particles.fliesAmount =
    (sim.season === 1 && night > 0.6 && !raining) || sim.festival ? 1 : 0;
  // blossom in spring, leaf fall in autumn — but not in a downpour, where it just
  // reads as debris
  particles.petalAmount = sim.weather === 'storm' ? 0
    : sim.season === 0 ? 0.75 : sim.season === 2 ? 0.9 : 0;
  // an autumn leaf has to be redder than the golden hillside it falls against, or
  // it simply disappears into it
  particles.petalTint.set(sim.season === 2 ? 0xe2673a : 0xffc9dc);
  particles.update(dt, time, director.focus, (x, z) => sim.world.heightAt(x, z),
    buildings.smokeEmitters, buildings.fireSites, hearth, night);

  if (blessAnim > 0) {
    blessAnim = Math.max(0, blessAnim - dt / 3);
    beamMat.opacity = Math.sin(Math.PI * blessAnim) * 0.26;
    beam.visible = blessAnim > 0;
    beam.rotation.y += dt * 0.3;
  }

  // what the lens hears: shore surf, high wind, the hearth crackle
  const focusGround = Math.max(0, sim.world.heightAt(director.focus.x, director.focus.z));
  const camH = director.camera.position.y;
  let fire = 0;
  if (hearth) {
    const d = Math.hypot(hearth.x - director.focus.x, hearth.z - director.focus.z);
    fire = Math.max(0, 1 - d / 30) * 0.9;
  }
  for (const f of buildings.fireSites) {
    const d = Math.hypot(f.x - director.focus.x, f.z - director.focus.z);
    fire = Math.max(fire, Math.min(1, 1.2 - d / 45));
  }
  ambience.update(dt, {
    wind: Math.min(1, 0.25 + camH / 240 + (sim.weather === 'storm' ? 0.5 : 0)),
    waves: Math.max(0.15, 1 - focusGround / 10) * (camH < 170 ? 1 : 0.55),
    rain: particles.rainAmount,
    storm: sim.weather === 'storm' ? 1 : 0,
    birds: !sim.isNight && !raining && sim.season !== 3 ? 1 : 0,
    crickets: sim.season === 1 && night > 0.6 && !raining ? 1 : 0,
    fire,
  });
  music.era = sim.eraIndex;
  music.festival = sim.festival;
  music.update(dt, night);

  director.update(dt, time);
  const wideness = Math.min(1, director.camera.position.distanceTo(director.focus) / 260);

  // god rays only when the sun rides low over the horizon
  sunScreen.copy(sky.sun.position).project(director.camera);
  const sunEl = Math.sin((sim.dayPhase - 0.25) * Math.PI * 2);
  const rayStrength = sunScreen.z < 1
    ? smoothstep(0.015, 0.06, sunEl) * (1 - smoothstep(0.10, 0.28, sunEl)) * (1 - gloom)
    : 0;

  // the focus plane rides the subject, not the middle of the frame
  focusScreen.copy(director.focus).project(director.camera);
  const focusV = focusScreen.z < 1 ? (focusScreen.y + 1) / 2 : 0.5;

  // golden hour is warm, the blue hour and the night are not, and noon sits in
  // between — the grade needs to know which one it is looking at
  const golden = smoothstep(-0.05, 0.10, sunEl) * (1 - smoothstep(0.12, 0.45, sunEl));
  const warmth = Math.max(0.12, Math.min(1,
    0.5 * smoothstep(0, 0.35, sunEl) + golden));

  post.tune({
    night, wideness, sunX: (sunScreen.x + 1) / 2, sunY: (sunScreen.y + 1) / 2,
    rayStrength, focusV, warmth, time,
  });
  post.render(dt);

  if (wantShot) {
    wantShot = false;
    const a = document.createElement('a');
    a.href = canvas.toDataURL('image/png');
    a.download = `terrarium-${Date.now()}.png`;
    a.click();
  }

  // the card belongs to the shot, not to the click: when the director moves on to
  // the next view of the island, the villager it was following stops being the
  // subject, and the card has to go with her
  if (director.followedAgent !== followedNow) {
    followedNow = director.followedAgent;
    hud.follow(followedNow);
  }
  hud.update(dt, director.manual);
}

requestAnimationFrame(frame);
