// Sky dome, sun/moon, stars, and the light rig. One update(dayPhase) drives
// the whole mood: colors come from the sky score in palette.ts, weather
// darkens and fogs it, lightning overrides everything for a frame or two.

import * as THREE from 'three';
import { skyAt } from './palette';

const DOME_VERT = /* glsl */`
  varying vec3 vDir;
  void main() {
    vDir = normalize(position);
    vec4 wp = modelMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * viewMatrix * wp;
    gl_Position.z = gl_Position.w; // pin to far plane
  }
`;

const DOME_FRAG = /* glsl */`
  uniform vec3 uTop;
  uniform vec3 uHorizon;
  uniform vec3 uSunColor;
  uniform vec3 uSunDir;
  uniform float uSunGlow;
  uniform float uAurora;
  uniform float uTime;
  varying vec3 vDir;
  void main() {
    float h = clamp(vDir.y, 0.0, 1.0);
    vec3 col = mix(uHorizon, uTop, pow(h, 0.55));
    float s = clamp(dot(normalize(vDir), normalize(uSunDir)), 0.0, 1.0);
    col += uSunColor * (pow(s, 350.0) * 2.2 + pow(s, 24.0) * 0.35) * uSunGlow;

    // The aurora lives in the dome rather than on its own geometry. The camera
    // spends nearly all its time angled down at the island, so a curtain hung in
    // the world at any believable height is simply never inside the frustum —
    // painted on the sky it sits just above the horizon from every angle.
    if (uAurora > 0.001) {
      float az = atan(vDir.z, vDir.x);
      // a low band hugging the horizon. Any taller and it stops being a curtain
      // and becomes a milky haze over the whole sky.
      float band = smoothstep(0.010, 0.06, h) * smoothstep(0.34, 0.10, h);
      float b1 = sin(az * 34.0 + uTime * 0.20) * 0.5 + 0.5;
      float b2 = sin(az * 61.0 - uTime * 0.13) * 0.5 + 0.5;
      float rays = pow(b1, 2.5) * (0.30 + 0.70 * b2);
      // 'patch' is a reserved word in GLSL ES and silently kills the whole dome
      float swell = smoothstep(0.2, 0.8, sin(az * 2.0 + uTime * 0.05) * 0.5 + 0.5);
      vec3 ac = mix(vec3(0.30, 0.95, 0.60), vec3(0.55, 0.40, 0.95), smoothstep(0.02, 0.3, h));
      // bloom multiplies whatever lands here, so it stays deliberately faint
      col += ac * rays * swell * band * uAurora * 0.30;
    }
    // linear out — OutputPass owns the tone-map and the sRGB encode
    gl_FragColor = vec4(col, 1.0);
  }
`;

function starSprite(): THREE.Texture {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 32;
  const ctx = cv.getContext('2d')!;
  const g = ctx.createRadialGradient(16, 16, 0, 16, 16, 16);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.35, 'rgba(255,255,255,0.55)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 32, 32);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class Sky {
  readonly group = new THREE.Group();
  readonly sun: THREE.DirectionalLight;
  readonly hemi: THREE.HemisphereLight;
  private moonLight!: THREE.DirectionalLight;
  readonly fog: THREE.Fog;
  lightningFlash = 0;   // set by weather layer, consumed here

  private dome: THREE.Mesh;
  private domeMat: THREE.ShaderMaterial;
  private stars: THREE.Points;
  private starsMat: THREE.PointsMaterial;
  private moon: THREE.Mesh;

  constructor(scene: THREE.Scene) {
    this.domeMat = new THREE.ShaderMaterial({
      vertexShader: DOME_VERT,
      fragmentShader: DOME_FRAG,
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uTop: { value: new THREE.Color() },
        uHorizon: { value: new THREE.Color() },
        uSunColor: { value: new THREE.Color() },
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uSunGlow: { value: 1 },
        uAurora: { value: 0 },
        uTime: { value: 0 },
      },
    });
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(900, 32, 16), this.domeMat);
    this.dome.frustumCulled = false;
    this.group.add(this.dome);

    // stars: random points on the upper hemisphere
    const N = 900;
    const sp = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) {
      const a = Math.random() * Math.PI * 2;
      const y = Math.random() * 0.85 + 0.08;
      const r = Math.sqrt(1 - y * y);
      sp[i * 3] = Math.cos(a) * r * 850;
      sp[i * 3 + 1] = y * 850;
      sp[i * 3 + 2] = Math.sin(a) * r * 850;
    }
    const sgeo = new THREE.BufferGeometry();
    sgeo.setAttribute('position', new THREE.BufferAttribute(sp, 3));
    // without a map a Point is a hard square, and under bloom the night sky came
    // out sprinkled with little glowing dice
    this.starsMat = new THREE.PointsMaterial({
      color: 0xd8e2ff, size: 2.6, sizeAttenuation: false, map: starSprite(),
      transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    this.stars = new THREE.Points(sgeo, this.starsMat);
    this.stars.frustumCulled = false;
    this.group.add(this.stars);

    this.moon = new THREE.Mesh(
      new THREE.SphereGeometry(14, 16, 12),
      new THREE.MeshBasicMaterial({ color: 0xf0ead2, fog: false }),
    );
    this.group.add(this.moon);

    this.moonLight = new THREE.DirectionalLight(0x8fa8ff, 0);
    this.group.add(this.moonLight, this.moonLight.target);

    this.sun = new THREE.DirectionalLight(0xffffff, 2);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const S = 210;
    this.sun.shadow.camera.left = -S; this.sun.shadow.camera.right = S;
    this.sun.shadow.camera.top = S; this.sun.shadow.camera.bottom = -S;
    this.sun.shadow.camera.near = 50; this.sun.shadow.camera.far = 900;
    this.sun.shadow.bias = -0.0015;
    this.sun.shadow.normalBias = 2.0;
    this.group.add(this.sun, this.sun.target);

    this.hemi = new THREE.HemisphereLight(0xbdd8ea, 0x7b7261, 0.85);
    this.group.add(this.hemi);

    this.fog = new THREE.Fog(0xe4f0ef, 250, 900);
    scene.fog = this.fog;
    scene.add(this.group);
  }

  /** @param gloom 0..1 how overcast (rain/storm)
   *  @param aurora 0..1 curtain strength, already eased by the caller */
  update(dayPhase: number, gloom: number, time: number, aurora = 0) {
    const s = skyAt(dayPhase);

    // sun rides a tilted circle; noon = high, midnight = below horizon
    const ang = (dayPhase - 0.25) * Math.PI * 2; // sunrise at 0.25
    const sunDir = new THREE.Vector3(Math.cos(ang), Math.sin(ang), 0.35).normalize();
    this.sun.position.copy(sunDir).multiplyScalar(450);
    this.sun.target.position.set(0, 0, 0);
    this.sun.color.copy(s.sun);
    this.sun.intensity = Math.max(0, s.sunI) * (1 - gloom * 0.75);
    // overcast has no sun to cast with: leaving shadows on under rain is what
    // made a downpour read as a bright afternoon
    this.sun.castShadow = s.sunI > 0.15 && gloom < 0.5;

    // moon opposite the sun, dim blue fill at night
    this.moon.position.copy(sunDir).multiplyScalar(-780);
    this.moon.position.y = Math.max(this.moon.position.y, -100);
    (this.moon.material as THREE.MeshBasicMaterial).opacity = 1;
    this.moon.visible = s.stars > 0.2;
    this.moonLight.position.copy(sunDir).multiplyScalar(-450);
    this.moonLight.position.y = Math.max(this.moonLight.position.y, 120);
    this.moonLight.target.position.set(0, 0, 0);
    // moonlight is the only thing shaping the island between dusk and dawn, and
    // a night you cannot read is not restful, it is just dark
    this.moonLight.intensity = s.stars * 0.6 * (1 - gloom * 0.5);

    // the ambient has to fall with the sun. Cutting the sun by 0.75 and the sky
    // fill by only 0.3 left the ground as a bright meadow under a black storm sky.
    this.hemi.color.copy(s.hemiSky).lerp(new THREE.Color(0x4a515c), gloom * 0.85);
    this.hemi.groundColor.copy(s.hemiGround);
    this.hemi.intensity = s.hemiI * (1 - gloom * 0.55) + this.lightningFlash * 2.5;

    // a storm sky has to be *heavy*. At 0x39404d and a 0.65 blend the overcast
    // came out a pale slate and a downpour read as a calm grey afternoon.
    const gloomTint = new THREE.Color(0x2b313c);
    const u = this.domeMat.uniforms;
    (u.uTop.value as THREE.Color).copy(s.top).lerp(gloomTint, gloom * 0.82);
    (u.uHorizon.value as THREE.Color).copy(s.horizon).lerp(gloomTint, gloom * 0.86);
    (u.uSunColor.value as THREE.Color).copy(s.sun);
    (u.uSunDir.value as THREE.Vector3).copy(sunDir);
    u.uSunGlow.value = (1 - gloom * 0.9);
    u.uAurora.value = aurora;
    u.uTime.value = time;
    if (this.lightningFlash > 0) {
      (u.uTop.value as THREE.Color).lerp(new THREE.Color(0xcdd8ff), this.lightningFlash * 0.8);
      (u.uHorizon.value as THREE.Color).lerp(new THREE.Color(0xe8eeff), this.lightningFlash * 0.8);
    }

    this.starsMat.opacity = s.stars * (1 - gloom) * (0.55 + 0.45 * Math.sin(time * 2.1));
    // the fog has to darken as hard as the dome does. Left at 0.7 against the
    // dome's 0.86 the sea dissolved into a fog *lighter* than the storm sky above
    // it, and the horizon came out as a glowing band.
    this.fog.color.copy(s.fog).lerp(gloomTint, gloom * 0.86);
    this.fog.near = 250 - gloom * 130;
    this.fog.far = 900 - gloom * 350;
  }
}
