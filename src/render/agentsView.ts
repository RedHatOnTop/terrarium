// The people. Head, torso, two arms, two legs — one InstancedMesh per part, so
// the limbs can swing independently while the whole crowd still costs seven draw
// calls. They were a single capsule before, which is to say a coloured pill.
//
// Every part's world matrix is root · joint: `root` carries the agent's position,
// facing and lean, `joint` carries the limb's offset and its swing about the hip
// or the shoulder. Local +Z is forward (the sim's heading is atan2-on-xz, and the
// yaw is -heading + PI/2), so a limb swings about local X and a forward lean is a
// positive rotation about the same axis.

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Sim, Agent } from '../sim/sim';
import { AGENT_CAP } from '../sim/sim';
import { WARDROBE, SKIN, HAIR } from './palette';

const HIP_Y = 0.62;
const SHOULDER_Y = 1.16;
const HEAD_Y = 1.38;

// What each pair of hands is holding. The town's whole economy is legible from the
// air the moment the people carry the thing they are working with: a line of
// woodcutters walking home under logs *is* the timber supply, and it costs one
// instanced mesh per implement to say so.
type PropKind = 'hoe' | 'log' | 'plank' | 'rod' | 'basket' | 'bucket' | 'scroll';

const PROP_OF: Partial<Record<Agent['task'], PropKind>> = {
  farm: 'hoe', tend: 'hoe',
  haul: 'log',
  build: 'plank',
  fish: 'rod',
  forage: 'basket',
  douse: 'bucket',
  study: 'scroll',
};

// Flint, flint, copper, bronze, iron, steel, alloy, light.
const EDGE: number[] = [
  0x8d8a86, 0x8d8a86, 0xb2793f, 0xb08d4a, 0x6e7278, 0x8a8f96, 0x9aa0a6, 0x9fe6ea,
];
const WOOD = 0x8a6a45;
const STRAW = 0xc0a065;

function part(geo: THREE.BufferGeometry, cast: boolean, vertexColors = false): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(
    geo,
    new THREE.MeshStandardMaterial({ flatShading: true, roughness: 0.88, metalness: 0, vertexColors }),
    AGENT_CAP,
  );
  mesh.castShadow = cast;
  mesh.count = 0;
  mesh.frustumCulled = false;
  return mesh;
}

/** A flat vertex-color weight, so one instanced part can hold two tones. The
 *  shader multiplies vColor by instanceColor, which is how the boots come out
 *  darker than the leg without costing a second draw call. */
function shade(geo: THREE.BufferGeometry, k: number): THREE.BufferGeometry {
  const n = geo.getAttribute('position').count;
  geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3).fill(k), 3));
  return geo;
}

/** Tasks where the hands are busy in front of the body rather than swinging. */
function handsBusy(task: Agent['task']): boolean {
  return task === 'build' || task === 'farm' || task === 'tend'
    || task === 'douse' || task === 'forage' || task === 'fish' || task === 'haul';
}

/** Colour a geometry flat, so several can be merged into one vertex-coloured tool. */
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.getAttribute('position').count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

/** The implements, cut for the age that is holding them. */
function toolGeo(kind: PropKind, era: number): THREE.BufferGeometry {
  const edge = EDGE[Math.min(era, EDGE.length - 1)];
  switch (kind) {
    case 'hoe': {
      const shaft = tint(new THREE.CylinderGeometry(0.035, 0.035, 1.25, 5), WOOD);
      const head = tint(new THREE.BoxGeometry(0.30, 0.055, 0.13), edge);
      head.translate(0, -0.62, 0.06);
      return mergeGeometries([shaft, head])!;
    }
    case 'log': {
      const g = tint(new THREE.CylinderGeometry(0.15, 0.17, 1.9, 6), 0x7a5a3c);
      g.rotateZ(Math.PI / 2);
      return g;
    }
    case 'plank':
      return tint(new THREE.BoxGeometry(1.5, 0.07, 0.26), 0xa5825a);
    case 'rod': {
      const g = tint(new THREE.CylinderGeometry(0.012, 0.03, 1.8, 4), 0x9a7d54);
      g.translate(0, 0.9, 0);
      return g;
    }
    case 'basket': {
      const g = tint(new THREE.CylinderGeometry(0.19, 0.14, 0.26, 7, 1, true), STRAW);
      return g;
    }
    case 'bucket': {
      const body = tint(new THREE.CylinderGeometry(0.13, 0.10, 0.24, 7, 1, true), era >= 4 ? 0x7d8288 : 0x6e5638);
      const hoop = tint(new THREE.TorusGeometry(0.135, 0.014, 3, 8), era >= 4 ? 0x9aa0a6 : 0x4d3d28);
      hoop.rotateX(Math.PI / 2);
      hoop.translate(0, 0.10, 0);
      return mergeGeometries([body, hoop])!;
    }
    case 'scroll': {
      // clay tablet, then vellum, then paper, then a slab of light
      if (era >= 6) return tint(new THREE.BoxGeometry(0.30, 0.20, 0.012), 0xa9e6ee);
      if (era <= 2) return tint(new THREE.BoxGeometry(0.22, 0.26, 0.045), 0xbf9d72);
      const g = tint(new THREE.CylinderGeometry(0.045, 0.045, 0.34, 6), 0xe6dcc0);
      g.rotateZ(Math.PI / 2);
      return g;
    }
  }
}

/** Where the tool sits on the body, and how it moves while it is being used. */
function toolPose(kind: PropKind, joint: THREE.Object3D, swing: number, moving: boolean) {
  switch (kind) {
    case 'hoe':
      joint.position.set(0.16, 0.98, 0.30);
      joint.rotation.set(-0.9 - swing * 0.9, 0.25, 0.35);
      break;
    case 'log':
      // over the shoulder, and it rides the stride
      joint.position.set(-0.06, 1.30 + (moving ? swing * 0.02 : 0), -0.02);
      joint.rotation.set(0, 0.22, 0.10 + (moving ? swing * 0.03 : 0));
      break;
    case 'plank':
      joint.position.set(0, 1.00, 0.36);
      joint.rotation.set(0, 0.15, -0.06 - swing * 0.25);
      break;
    case 'rod':
      joint.position.set(0.26, 0.92, 0.24);
      joint.rotation.set(-1.15 - swing * 0.10, 0, 0.30);
      break;
    case 'basket':
      joint.position.set(0, 0.78, 0.34);
      joint.rotation.set(0.12, 0, 0);
      break;
    case 'bucket':
      joint.position.set(0.30, 0.74 - swing * 0.12, 0.16);
      joint.rotation.set(0, 0, 0.2);
      break;
    case 'scroll':
      joint.position.set(0.10, 1.02, 0.32);
      joint.rotation.set(-0.55, 0.2, 0.15 + swing * 0.2);
      break;
  }
}

export class AgentsView {
  readonly group = new THREE.Group();
  /** Invisible capsule around the whole figure — the click target. Raycasting a
   *  0.2 m head is a fight; raycasting the silhouette is not. */
  readonly pick: THREE.InstancedMesh;

  private torso: THREE.InstancedMesh;
  private head: THREE.InstancedMesh;
  private hair: THREE.InstancedMesh;
  private arms: [THREE.InstancedMesh, THREE.InstancedMesh];
  private legs: [THREE.InstancedMesh, THREE.InstancedMesh];
  private all: THREE.InstancedMesh[];
  private tools: Record<PropKind, THREE.InstancedMesh>;
  private toolN: Record<PropKind, number>;

  private root = new THREE.Object3D();
  private joint = new THREE.Object3D();
  private mat = new THREE.Matrix4();
  private era = -1;

  constructor() {
    this.root.rotation.order = 'YXZ';   // yaw first, then lean about the body's own right axis

    const torsoGeo = new THREE.CylinderGeometry(0.25, 0.19, 0.56, 6);
    torsoGeo.scale(1, 1, 0.74);         // a slab, not a barrel
    torsoGeo.translate(0, 0.28, 0);     // pivot at the waist
    this.torso = part(torsoGeo, true);

    const headGeo = new THREE.IcosahedronGeometry(0.185, 0);
    headGeo.scale(0.92, 1.06, 0.92);
    this.head = part(headGeo, true);

    const hairGeo = new THREE.SphereGeometry(0.198, 7, 4, 0, Math.PI * 2, 0, Math.PI * 0.6);
    hairGeo.translate(0, 0.012, 0);
    this.hair = part(hairGeo, false);

    const armGeo = new THREE.BoxGeometry(0.105, 0.50, 0.115);
    armGeo.translate(0, -0.25, 0);      // pivot at the shoulder
    this.arms = [part(armGeo, true), part(armGeo.clone(), true)];

    const legGeo = mergeGeometries([
      shade(new THREE.BoxGeometry(0.145, 0.52, 0.165).translate(0, -0.26, 0), 1),
      shade(new THREE.BoxGeometry(0.16, 0.10, 0.245).translate(0, -0.57, 0.04), 0.52),
    ])!;                                // pivot at the hip; the boot is baked in
    this.legs = [part(legGeo, true, true), part(legGeo.clone(), true, true)];

    const pickGeo = new THREE.CapsuleGeometry(0.36, 0.9, 2, 6);
    pickGeo.translate(0, 0.82, 0);
    this.pick = new THREE.InstancedMesh(
      pickGeo, new THREE.MeshBasicMaterial(), AGENT_CAP,
    );
    this.pick.visible = false;          // three raycasts invisible objects; it never draws
    this.pick.count = 0;
    this.pick.frustumCulled = false;

    this.all = [this.torso, this.head, this.hair, ...this.arms, ...this.legs];

    const kinds: PropKind[] = ['hoe', 'log', 'plank', 'rod', 'basket', 'bucket', 'scroll'];
    this.tools = {} as Record<PropKind, THREE.InstancedMesh>;
    this.toolN = {} as Record<PropKind, number>;
    for (const k of kinds) {
      const m = new THREE.InstancedMesh(
        toolGeo(k, 0),
        new THREE.MeshStandardMaterial({
          vertexColors: true, flatShading: true, roughness: 0.8, metalness: 0.1,
          side: THREE.DoubleSide,   // baskets and buckets are open cylinders
        }),
        AGENT_CAP,
      );
      m.castShadow = true;
      m.count = 0;
      m.frustumCulled = false;
      this.tools[k] = m;
      this.toolN[k] = 0;
    }

    this.group.add(...this.all, ...kinds.map(k => this.tools[k]), this.pick);
  }

  /** The age reforges every tool in town: flint, then bronze, then steel, then light. */
  private reforge(era: number) {
    for (const k of Object.keys(this.tools) as PropKind[]) {
      const m = this.tools[k];
      m.geometry.dispose();
      m.geometry = toolGeo(k, era);
    }
  }

  private dress(era: number) {
    const cloth = WARDROBE[era];
    const bare = era <= 2;              // no sleeves before there is tailoring
    const c = new THREE.Color();
    const sleeve = new THREE.Color();
    for (let i = 0; i < AGENT_CAP; i++) {
      const garment = cloth[i % cloth.length];
      const skin = SKIN[(i * 3 + 1) % SKIN.length];
      this.torso.setColorAt(i, garment);
      this.head.setColorAt(i, skin);
      this.hair.setColorAt(i, HAIR[(i * 7 + 3) % HAIR.length]);
      c.copy(garment).offsetHSL(0, -0.04, -0.13);
      for (const leg of this.legs) leg.setColorAt(i, c);
      // a sleeve the exact colour of the coat leaves the arms invisible against
      // the torso, and the walk cycle with them
      sleeve.copy(garment).offsetHSL(0, 0.02, 0.07);
      for (const arm of this.arms) arm.setColorAt(i, bare ? skin : sleeve);
    }
    for (const m of this.all) m.instanceColor!.needsUpdate = true;
  }

  private place(mesh: THREE.InstancedMesh, i: number) {
    this.joint.updateMatrix();
    mesh.setMatrixAt(i, this.mat.multiplyMatrices(this.root.matrix, this.joint.matrix));
  }

  update(sim: Sim, time: number) {
    const agents = sim.agents;
    for (const m of this.all) m.count = agents.length;
    this.pick.count = agents.length;

    if (sim.eraIndex !== this.era) {
      this.era = sim.eraIndex;
      this.dress(sim.eraIndex);
      this.reforge(sim.eraIndex);
    }
    for (const k of Object.keys(this.tools) as PropKind[]) this.toolN[k] = 0;

    const hunch = Math.max(0, 0.55 - sim.eraIndex * 0.20);   // dawn apes stoop
    const { root, joint } = this;

    for (let i = 0; i < agents.length; i++) {
      const a = agents[i];
      const ground = Math.max(sim.world.heightAt(a.x, a.z), 0);
      const moving = Math.hypot(a.tx - a.x, a.tz - a.z) > 1.2;
      const dancing = !moving && a.task === 'celebrate' && sim.festival;
      const sitting = !moving && a.task === 'sitfire';
      const working = !moving && handsBusy(a.task);
      const arguing = !moving && a.task === 'study';

      // the stride drives everything: the limbs, the bob, the lean
      const phase = time * a.speed * 3.4 + i * 1.7;
      const stride = moving ? Math.sin(phase) : 0;
      const bob = moving ? Math.abs(Math.sin(phase)) * 0.055
        : dancing ? Math.abs(Math.sin(time * 5.5 + i * 1.7)) * 0.26
        : Math.sin(time * 1.3 + i) * 0.008;   // breathing

      const kid = i % 7 === 3;
      const s = (0.88 + (i % 5) * 0.045) * (kid ? 0.72 : 1);

      root.position.set(a.x, ground + bob - (sitting ? 0.30 * s : 0), a.z);
      root.rotation.set(hunch * (moving ? 0.5 : 0.25), -a.heading + Math.PI / 2, 0);
      root.scale.setScalar(s);
      root.updateMatrix();
      this.pick.setMatrixAt(i, root.matrix);

      const workSwing = Math.sin(time * 3.6 + i * 2.1);
      let swingL = stride * 0.85, swingR = -stride * 0.85;
      let armL = -stride * 0.65, armR = stride * 0.65;
      let splay = 0.06 + hunch * 0.12;

      if (sitting) {
        swingL = swingR = -1.45;                       // knees up, feet on the ground
        armL = armR = -0.55;
        splay = 0.30;
      } else if (dancing) {
        armL = armR = -2.5 + Math.sin(time * 5.5 + i) * 0.5;
        splay = 0.55;
        swingL = Math.sin(time * 5.5 + i) * 0.3;
        swingR = -swingL;
      } else if (working) {
        // a swung tool, a turned soil, a cast line — the hands work in front
        armL = armR = -1.15 + workSwing * 0.55;
        splay = 0.02;
      } else if (arguing) {
        // the town's entire knowledge economy is people standing in a square talking
        // with their hands, so the arms have to sell it: two shoulders out of phase,
        // slower than work and wider than idle
        armL = -0.85 + Math.sin(time * 2.1 + i * 1.3) * 0.5;
        armR = -0.4 + Math.sin(time * 1.6 + i * 2.7) * 0.35;
        splay = 0.24;
      }

      joint.scale.setScalar(1);

      joint.position.set(0, 0.58, 0);
      joint.rotation.set(0, 0, 0);
      this.place(this.torso, i);

      joint.position.set(0, HEAD_Y, 0);
      // a glance around while idle; head steady while walking
      joint.rotation.set(0, moving ? 0 : Math.sin(time * 0.5 + i * 2.3) * 0.35, 0);
      this.place(this.head, i);
      joint.position.set(0, HEAD_Y + 0.02, 0);
      this.place(this.hair, i);

      for (let k = 0; k < 2; k++) {
        const side = k === 0 ? -1 : 1;
        joint.position.set(side * 0.245, SHOULDER_Y, 0);
        joint.rotation.set(k === 0 ? armL : armR, 0, side * splay);
        this.place(this.arms[k], i);

        joint.position.set(side * 0.105, HIP_Y, 0);
        joint.rotation.set(k === 0 ? swingL : swingR, 0, 0);
        this.place(this.legs[k], i);
      }

      // and whatever she is carrying goes with her
      const prop = PROP_OF[a.task];
      if (prop && !sitting && !dancing) {
        const n = this.toolN[prop];
        if (n < AGENT_CAP) {
          this.toolN[prop] = n + 1;
          joint.scale.setScalar(1);
          toolPose(prop, joint, working ? workSwing : stride * 0.4, moving);
          this.place(this.tools[prop], n);
        }
      }
    }

    for (const m of this.all) m.instanceMatrix.needsUpdate = true;
    for (const k of Object.keys(this.tools) as PropKind[]) {
      this.tools[k].count = this.toolN[k];
      this.tools[k].instanceMatrix.needsUpdate = true;
    }
    this.pick.instanceMatrix.needsUpdate = true;
  }
}
