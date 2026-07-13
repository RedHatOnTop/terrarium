// Ground mist. Stacked cards that are *laid over the terrain* rather than hung
// at fixed heights — each vertex is pushed up to the ground beneath it plus a
// fixed offset, so the sheets follow the island instead of slicing through it.
//
// Hanging them flat is the obvious thing and it does not work: the town sits ten
// to thirty metres above sea level, so every card below that height ends up
// buried inside the hill and clipped away, and all that survives is a haze band
// out over the water.
//
// The ground height comes from a heightfield baked into a texture at startup;
// world.heightAt() is not something a vertex shader can call.

import * as THREE from 'three';
import { World, WORLD_SIZE } from '../sim/world';

const MAP = 128;          // heightfield texture resolution
const EXTENT = 280;       // half-width the heightfield covers, in world units
const H_MIN = -12, H_MAX = 62;
const RANGE = (H_MAX - H_MIN).toFixed(1);

const VERT = /* glsl */`
  uniform sampler2D uHeight;
  uniform float uOffset;
  varying vec3 vWorld;
  varying float vGround;
  varying float vViewDepth;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vec2 huv = (wp.xz + ${EXTENT}.0) / ${EXTENT * 2}.0;
    // the sea reads as ground level: mist lies on the water, it does not sink to
    // the sea floor
    float g = max(texture2D(uHeight, huv).r * ${RANGE} + ${H_MIN.toFixed(1)}, 0.0);
    vGround = g;
    wp.y = g + uOffset;
    vWorld = wp.xyz;
    vec4 mv = viewMatrix * wp;
    vViewDepth = -mv.z;
    gl_Position = projectionMatrix * mv;
  }
`;

const FRAG = /* glsl */`
  uniform vec3 uColor;
  uniform float uTime;
  uniform float uDensity;
  uniform float uWeight;
  uniform float uSeed;
  uniform float uFogFar;
  varying vec3 vWorld;
  varying float vGround;
  varying float vViewDepth;

  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float vnoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x),
               mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
  }

  void main() {
    if (uDensity < 0.004) discard;

    // mist is heavy: it settles in the low ground and drains off the ridges, and
    // it lies a little thicker still on the water
    float low = smoothstep(26.0, 1.0, vGround);
    float sea = smoothstep(1.2, 0.0, vGround) * 0.25;
    // ...but only near the coast. Carried out across the whole ocean it stops
    // being mist and becomes a grey wall where the sea used to be.
    float coast = 1.0 - smoothstep(150.0, 250.0, length(vWorld.xz));
    float lie = clamp(low + sea, 0.0, 1.0) * coast;
    if (lie < 0.02) discard;

    vec2 drift = vec2(uTime * 0.9, uTime * 0.45) + uSeed;
    float n = vnoise(vWorld.xz * 0.008 + drift * 0.01);
    n = n * 0.65 + vnoise(vWorld.xz * 0.023 - drift * 0.018) * 0.35;
    // deliberately full of holes: an even blanket is a whiteout, and a whiteout
    // erases the thing you came here to watch
    float body = smoothstep(0.38, 0.84, n);

    // a sheet seen edge-on is a razor line through the lens: fade the near metres
    float near = smoothstep(4.0, 26.0, vViewDepth);
    // and let it dissolve before the fog does, or the two stack into a wall
    float far = 1.0 - smoothstep(uFogFar * 0.45, uFogFar * 0.95, vViewDepth);

    float a = uDensity * uWeight * lie * body * near * far;
    gl_FragColor = vec4(uColor, clamp(a, 0.0, 1.0));
  }
`;

// Height above the ground, and how much of the total density each sheet carries.
// Six sheets stack their alpha, so the weights have to be far lower than they
// look: at the values that seemed right for one sheet the island vanished under
// a solid white sea.
const LAYERS: [offset: number, weight: number][] = [
  [1.6, 0.30], [3.0, 0.25], [4.8, 0.20], [7.2, 0.15], [10.5, 0.10], [14.5, 0.06],
];

export class Mist {
  readonly group = new THREE.Group();
  private mats: THREE.ShaderMaterial[] = [];

  constructor(world: World) {
    const tex = bakeHeight(world);
    // enough tessellation to actually follow the hills; a flat quad cannot be
    // displaced onto anything
    const geo = new THREE.PlaneGeometry(WORLD_SIZE * 2.2, WORLD_SIZE * 2.2, 160, 160);
    geo.rotateX(-Math.PI / 2);

    for (const [offset, weight] of LAYERS) {
      const mat = new THREE.ShaderMaterial({
        vertexShader: VERT,
        fragmentShader: FRAG,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        uniforms: {
          uHeight: { value: tex },
          uOffset: { value: offset },
          uColor: { value: new THREE.Color(0xdfe7ea) },
          uTime: { value: 0 },
          uDensity: { value: 0 },
          uWeight: { value: weight },
          uSeed: { value: offset * 37.7 },
          uFogFar: { value: 900 },
        },
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.renderOrder = 2;   // over the sea (1)
      mesh.frustumCulled = false;
      this.group.add(mesh);
      this.mats.push(mat);
    }
  }

  /** @param density 0..1  @param tint the color the mist scatters — the fog color, lifted */
  update(time: number, density: number, tint: THREE.Color, fogFar: number) {
    for (const m of this.mats) {
      m.uniforms.uTime.value = time;
      m.uniforms.uDensity.value = density;
      m.uniforms.uFogFar.value = fogFar;
      (m.uniforms.uColor.value as THREE.Color).copy(tint);
    }
  }
}

function bakeHeight(world: World): THREE.DataTexture {
  const data = new Uint8Array(MAP * MAP);
  for (let j = 0; j < MAP; j++) {
    for (let i = 0; i < MAP; i++) {
      const x = (i / (MAP - 1)) * EXTENT * 2 - EXTENT;
      const z = (j / (MAP - 1)) * EXTENT * 2 - EXTENT;
      const t = (world.heightAt(x, z) - H_MIN) / (H_MAX - H_MIN);
      data[j * MAP + i] = Math.max(0, Math.min(255, Math.round(t * 255)));
    }
  }
  const tex = new THREE.DataTexture(data, MAP, MAP, THREE.RedFormat, THREE.UnsignedByteType);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}
