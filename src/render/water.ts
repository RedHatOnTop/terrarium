// Stylized water: gentle vertex swell, depth-tinted color, animated foam ring
// along the shore. Depth per vertex is precomputed from the island heightfield.

import * as THREE from 'three';
import { World, WORLD_SIZE, WATER_LEVEL } from '../sim/world';
import { WATER } from './palette';

const VERT = /* glsl */`
  uniform float uTime;
  attribute float aDepth;
  varying float vDepth;
  varying vec3 vWorld;
  varying float vViewDepth;
  void main() {
    vDepth = aDepth;
    vec3 p = position;
    float w = sin(p.x * 0.07 + uTime * 0.9) * 0.5 + sin(p.z * 0.09 + uTime * 0.7) * 0.5;
    p.y += w * 0.35 * clamp(aDepth * 0.4, 0.15, 1.0);
    vec4 wp = modelMatrix * vec4(p, 1.0);
    vWorld = wp.xyz;
    vec4 mv = viewMatrix * wp;
    vViewDepth = -mv.z;
    gl_Position = projectionMatrix * mv;
  }
`;

const FRAG = /* glsl */`
  uniform float uTime;
  uniform vec3 uShallow;
  uniform vec3 uDeep;
  uniform vec3 uFoam;
  uniform vec3 uSunColor;
  uniform float uSunI;
  uniform vec3 uFogColor;
  uniform float uFogNear;
  uniform float uFogFar;
  uniform float uLight;      // 0 pitch dark → 1 full noon
  uniform float uNight;      // 0 day → 1 night
  uniform float uGloom;      // 0 clear → 1 storm
  uniform float uRain;       // 0 dry → 1 downpour
  uniform vec3 uSunDir;      // toward the sun (or the moon at night)
  uniform vec3 uCamPos;
  varying float vDepth;
  varying vec3 vWorld;
  varying float vViewDepth;

  // cheap animated value noise for the foam edge
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float vnoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x),
               mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
  }

  // expanding rings, one per grid cell, each starting at its own moment
  float ripple(vec2 p, float t) {
    vec2 cell = floor(p);
    float ph = hash(cell);
    float life = fract(t * 0.8 + ph);
    float r = length(fract(p) - 0.5);
    return sin((r - life * 0.55) * 46.0) * exp(-r * 7.0) * (1.0 - life) * step(0.12, life);
  }

  void main() {
    float d = clamp(vDepth / 9.0, 0.0, 1.0);
    vec3 col = mix(uShallow, uDeep, sqrt(d));

    // shoreline foam: two drifting noise bands where the water is shallow
    float n = vnoise(vWorld.xz * 0.35 + vec2(uTime * 0.25, -uTime * 0.2));
    float band = smoothstep(0.9, 0.0, vDepth) * smoothstep(0.35, 0.75, n);
    float lap = smoothstep(0.5, 0.0, abs(vDepth - (0.6 + 0.45 * sin(uTime * 0.8 + vWorld.x * 0.15 + vWorld.z * 0.12))));
    col = mix(col, uFoam, clamp(band + lap * 0.5 * smoothstep(2.2, 0.4, vDepth), 0.0, 0.85));

    // the surface normal, rebuilt from the same swell the vertex shader rides,
    // plus a fine chop — flat water has no glitter and reads as painted glass
    float chop = vnoise(vWorld.xz * 0.55 + vec2(uTime * 0.35, uTime * 0.28)) - 0.5;
    vec3 N = normalize(vec3(
      -cos(vWorld.x * 0.07 + uTime * 0.9) * 0.024 - chop * 0.10,
      1.0,
      -cos(vWorld.z * 0.09 + uTime * 0.7) * 0.030 - chop * 0.10
    ));

    // rain stipples the whole surface with rings
    if (uRain > 0.01) {
      float rp = ripple(vWorld.xz * 0.75, uTime);
      N.xz += rp * 0.35 * uRain;
      N = normalize(N);
      col = mix(col, uFoam, max(0.0, rp) * 0.16 * uRain);
    }

    // the sea is an unlit flat color, so it takes no light from the rig: dim it
    // by hand and pull it toward the sky it reflects. Keying this off the night
    // score alone is not enough — at dusk the score is still 0 while everything
    // else has gone dark, and the water stays a daylight teal slab.
    col *= mix(0.08, 1.0, uLight) * (1.0 - uGloom * 0.35);
    col = mix(col, uFogColor * mix(0.55, 1.0, uLight), (1.0 - uLight) * 0.72);

    // starlight carries no color of its own: without this the near water keeps
    // its daylight teal saturation and glows against a navy sky
    float lum = dot(col, vec3(0.30, 0.52, 0.18));
    col = mix(col, vec3(lum) * vec3(0.62, 0.78, 1.15), uNight * 0.75);

    // The glitter path. A real specular lobe against the wave normals, which
    // means it lays a road of light from the horizon straight to the lens —
    // widening and reddening as the sun drops. The sparkle noise alone never did
    // this: it scattered highlights evenly and told you nothing about where the
    // sun was.
    vec3 V = normalize(uCamPos - vWorld);
    vec3 H = normalize(V + uSunDir);
    float spec = pow(max(dot(N, H), 0.0), 64.0);
    float glitter = smoothstep(0.62, 0.98, vnoise(vWorld.xz * 1.3 + vec2(uTime * 0.8, uTime * 0.6)));
    float open = smoothstep(0.8, 4.0, vDepth) * (1.0 - uGloom * 0.7);
    col += uSunColor * spec * (0.35 + 0.65 * glitter) * uSunI * 2.6 * open;

    // and the same road under the moon, which rides opposite the sun
    vec3 Hm = normalize(V - uSunDir);
    float specM = pow(max(dot(N, Hm), 0.0), 64.0);
    col += vec3(0.62, 0.74, 1.0) * specM * (0.30 + 0.70 * glitter) * uNight * 0.9 * open;

    // opaque once it's deep: the terrain plane ends before the water does, and
    // any translucency out there shows that edge as a seam on the open sea
    float alpha = mix(0.75, 1.0, smoothstep(0.0, 0.10, d));

    // hand-rolled linear fog: the sea has to dissolve into the horizon or the
    // far edge of the plane reads as a hard rectangle
    float fogAmt = smoothstep(uFogNear, uFogFar, vViewDepth);
    col = mix(col, uFogColor, fogAmt);
    alpha = mix(alpha, 1.0, fogAmt);

    // no colorspace_fragment here: this renders into the composer's linear
    // target and OutputPass does the tone-map + sRGB encode. Converting twice
    // is what turned the night sea into neon cyan.
    gl_FragColor = vec4(col, alpha);
  }
`;

export class Water {
  readonly mesh: THREE.Mesh;
  private mat: THREE.ShaderMaterial;

  constructor(world: World) {
    const SEG = 140;
    // far wider than the fog can see, so the plane never shows its own edge
    const geo = new THREE.PlaneGeometry(WORLD_SIZE * 7, WORLD_SIZE * 7, SEG, SEG);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    const depth = new Float32Array(pos.count);
    for (let i = 0; i < pos.count; i++) {
      const h = world.heightAt(pos.getX(i), pos.getZ(i));
      depth[i] = Math.max(0, WATER_LEVEL - h);
    }
    geo.setAttribute('aDepth', new THREE.BufferAttribute(depth, 1));

    this.mat = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: { value: 0 },
        uShallow: { value: WATER.shallow.clone() },
        uDeep: { value: WATER.deep.clone() },
        uFoam: { value: WATER.foam.clone() },
        uSunColor: { value: new THREE.Color(0xfff2dc) },
        uSunI: { value: 1 },
        uFogColor: { value: new THREE.Color(0xe4f0ef) },
        uFogNear: { value: 250 },
        uFogFar: { value: 900 },
        uLight: { value: 1 },
        uNight: { value: 0 },
        uGloom: { value: 0 },
        uRain: { value: 0 },
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uCamPos: { value: new THREE.Vector3() },
      },
    });
    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.position.y = WATER_LEVEL;
    this.mesh.renderOrder = 1;
  }

  update(o: {
    time: number; winter: number; sunColor: THREE.Color; sunI: number; fog: THREE.Fog;
    light: number; night: number; gloom: number; rain: number;
    sunDir: THREE.Vector3; camPos: THREE.Vector3;
  }) {
    const u = this.mat.uniforms;
    u.uTime.value = o.time;
    u.uLight.value = o.light;
    u.uNight.value = o.night;
    u.uGloom.value = o.gloom;
    u.uRain.value = o.rain;
    (u.uSunDir.value as THREE.Vector3).copy(o.sunDir).normalize();
    (u.uCamPos.value as THREE.Vector3).copy(o.camPos);
    (u.uShallow.value as THREE.Color).copy(WATER.shallow).lerp(WATER.shallowWinter, o.winter);
    (u.uDeep.value as THREE.Color).copy(WATER.deep).lerp(WATER.deepWinter, o.winter);
    (u.uSunColor.value as THREE.Color).copy(o.sunColor);
    u.uSunI.value = Math.min(1.2, o.sunI * 0.5);
    (u.uFogColor.value as THREE.Color).copy(o.fog.color);
    u.uFogNear.value = o.fog.near;
    u.uFogFar.value = o.fog.far;
  }
}
