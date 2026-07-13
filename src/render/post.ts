// Post chain: render → soft bloom → god rays → tilt-shift blur → output
// (ACES + sRGB) → grade.
//
// The tilt-shift is what sells the miniature: a sharp band across the screen,
// gaussian blur growing above and below it. The band is not fixed to the middle
// of the frame — it rides the subject the camera is actually looking at, which
// is the difference between a lens and a screen-door effect.
//
// The grade runs last, after OutputPass, and so works on display-referred sRGB —
// which is exactly where a colorist works. It is the pass that makes the frame
// look photographed rather than rendered.

import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

// cheap crepuscular rays: march each pixel toward the sun's screen position,
// accumulating whatever bright sky it passes — terrain silhouettes carve the
// shafts out for free. Only meaningful when the sun sits near the horizon.
const GodRayShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uSun: { value: new THREE.Vector2(0.5, 0.5) },
    uStrength: { value: 0 },
  },
  vertexShader: /* glsl */`
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */`
    uniform sampler2D tDiffuse;
    uniform vec2 uSun;
    uniform float uStrength;
    varying vec2 vUv;
    void main() {
      vec4 base = texture2D(tDiffuse, vUv);
      if (uStrength < 0.005) { gl_FragColor = base; return; }
      vec2 delta = (uSun - vUv) * (1.0 / 22.0) * 0.9;
      vec2 p = vUv;
      float illum = 0.0;
      float decay = 1.0;
      for (int i = 0; i < 22; i++) {
        p += delta;
        vec3 s = texture2D(tDiffuse, p).rgb;
        illum += max(0.0, dot(s, vec3(0.299, 0.587, 0.114)) - 0.68) * decay;
        decay *= 0.93;
      }
      vec3 shaft = vec3(1.0, 0.84, 0.58) * illum * uStrength * 0.085;
      gl_FragColor = vec4(base.rgb + shaft, base.a);
    }
  `,
};

const TiltShiftShader = (horizontal: boolean) => ({
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uTexel: { value: new THREE.Vector2(1 / 1024, 1 / 1024) },
    uFocus: { value: 0.52 },     // screen-v of the sharp band
    uBand: { value: 0.16 },      // half-height of the sharp band
    uStrength: { value: 3.0 },   // max blur radius in texels
  },
  vertexShader: /* glsl */`
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */`
    uniform sampler2D tDiffuse;
    uniform vec2 uTexel;
    uniform float uFocus;
    uniform float uBand;
    uniform float uStrength;
    varying vec2 vUv;
    void main() {
      float d = abs(vUv.y - uFocus);
      float amt = smoothstep(uBand, uBand * 3.2, d) * uStrength;
      vec2 step = ${horizontal ? 'vec2(uTexel.x, 0.0)' : 'vec2(0.0, uTexel.y)'} * amt;
      vec4 sum = texture2D(tDiffuse, vUv) * 0.227027;
      sum += texture2D(tDiffuse, vUv + step * 1.3846) * 0.3162162;
      sum += texture2D(tDiffuse, vUv - step * 1.3846) * 0.3162162;
      sum += texture2D(tDiffuse, vUv + step * 3.2308) * 0.0702703;
      sum += texture2D(tDiffuse, vUv - step * 3.2308) * 0.0702703;
      gl_FragColor = sum;
    }
  `,
});

// The colorist. Split-toning (cool shadows, warm highlights) is what gives a
// frame a time of day beyond the light rig; the vignette and the faint radial
// chromatic fringe give it a lens; the grain gives it film. All of it is meant
// to sit just under the threshold of being noticed.
const GradeShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uTime: { value: 0 },
    uShadowTint: { value: new THREE.Color(0x2a3a5c) },
    uHighTint: { value: new THREE.Color(0xffd9a8) },
    uToning: { value: 0.10 },
    uSat: { value: 1.08 },
    uLift: { value: 0.0 },
    uVignette: { value: 0.30 },
    uGrain: { value: 0.030 },
    uAberration: { value: 0.0016 },
    uAspect: { value: 1.777 },
  },
  vertexShader: /* glsl */`
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */`
    uniform sampler2D tDiffuse;
    uniform float uTime;
    uniform vec3 uShadowTint;
    uniform vec3 uHighTint;
    uniform float uToning;
    uniform float uSat;
    uniform float uLift;
    uniform float uVignette;
    uniform float uGrain;
    uniform float uAberration;
    uniform float uAspect;
    varying vec2 vUv;

    float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

    void main() {
      vec2 c = vUv - 0.5;
      float r2 = dot(c, c) * 4.0;

      // real glass does not focus every wavelength on the same point, and the
      // error grows toward the edge of the frame
      vec2 off = c * r2 * uAberration;
      vec3 col = vec3(
        texture2D(tDiffuse, vUv + off).r,
        texture2D(tDiffuse, vUv).g,
        texture2D(tDiffuse, vUv - off).b
      );

      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));

      // split-tone: push the shadows one way and the highlights the other, and
      // keep it multiplicative so nothing is ever tinted into clipping
      vec3 tint = mix(uShadowTint * 2.0, uHighTint, smoothstep(0.15, 0.75, luma));
      col = mix(col, col * tint, uToning);

      col = mix(vec3(luma), col, uSat);
      // a milk-glass lift in the blacks — the film look, and it stops the night
      // from crushing to a dead flat void
      col += uLift * (1.0 - smoothstep(0.0, 0.35, luma)) * vec3(0.9, 0.95, 1.15);

      vec2 v = c * vec2(uAspect, 1.0);
      float vig = 1.0 - uVignette * pow(clamp(dot(v, v) * 1.15, 0.0, 1.0), 1.4);
      col *= vig;

      // grain lives in the shadows, where film grain lives
      float g = hash(vUv * vec2(1024.0, 599.0) + fract(uTime) * 91.7) - 0.5;
      col += g * uGrain * (1.0 - luma * 0.75);

      gl_FragColor = vec4(max(col, 0.0), 1.0);
    }
  `,
};

export class Post {
  readonly composer: EffectComposer;
  private bloom: UnrealBloomPass;
  private rays: ShaderPass;
  private tiltH: ShaderPass;
  private tiltV: ShaderPass;
  private grade: ShaderPass;
  private focus = 0.52;
  private primed = false;

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, w: number, h: number) {
    this.composer = new EffectComposer(renderer);
    this.composer.addPass(new RenderPass(scene, camera));

    this.bloom = new UnrealBloomPass(new THREE.Vector2(w, h), 0.32, 0.6, 0.82);
    this.composer.addPass(this.bloom);

    this.rays = new ShaderPass(GodRayShader);
    this.composer.addPass(this.rays);

    this.tiltH = new ShaderPass(TiltShiftShader(true));
    this.tiltV = new ShaderPass(TiltShiftShader(false));
    this.composer.addPass(this.tiltH);
    this.composer.addPass(this.tiltV);

    this.composer.addPass(new OutputPass());

    this.grade = new ShaderPass(GradeShader);
    this.composer.addPass(this.grade);
    this.setSize(w, h);
  }

  setSize(w: number, h: number) {
    this.composer.setSize(w, h);
    for (const p of [this.tiltH, this.tiltV]) {
      (p.uniforms.uTexel.value as THREE.Vector2).set(1 / w, 1 / h);
    }
    this.grade.uniforms.uAspect.value = w / h;
  }

  /**
   * @param wideness 0 close, 1 a distant vista — wide shots ease the tilt-shift off
   * @param focusV   screen-v of the subject; the sharp band rides it
   * @param warmth   0 blue hour, 1 golden hour — drives the split-tone
   */
  tune(t: {
    night: number; wideness: number; sunX: number; sunY: number;
    rayStrength: number; focusV: number; warmth: number; time: number;
  }) {
    this.bloom.strength = 0.30 + t.night * 0.35;

    const strength = 3.4 * (1 - t.wideness * 0.65);
    // easing the band toward the subject rather than snapping it: a hard cut in
    // the focus plane on every shot change reads as a glitch, not as a lens. The
    // first frame is the exception — a page that opens out of focus and racks in
    // over three seconds is not a lens either.
    const want = Math.max(0.2, Math.min(0.8, t.focusV));
    if (!this.primed) { this.primed = true; this.focus = want; }
    this.focus += (want - this.focus) * 0.04;
    for (const p of [this.tiltH, this.tiltV]) {
      p.uniforms.uStrength.value = strength;
      p.uniforms.uFocus.value = this.focus;
      // a close shot has a shallow depth of field; a vista is sharp front to back
      p.uniforms.uBand.value = 0.13 + t.wideness * 0.22;
    }

    (this.rays.uniforms.uSun.value as THREE.Vector2).set(t.sunX, t.sunY);
    this.rays.uniforms.uStrength.value = t.rayStrength;

    const g = this.grade.uniforms;
    g.uTime.value = t.time;
    (g.uShadowTint.value as THREE.Color).setRGB(
      0.16 + 0.10 * t.warmth, 0.22 + 0.10 * t.warmth, 0.38 - 0.06 * t.warmth);
    (g.uHighTint.value as THREE.Color).setRGB(
      1.0, 0.92 - 0.06 * (1 - t.warmth), 0.74 + 0.20 * (1 - t.warmth));
    // the toning bites hardest at the golden and blue hours and backs off at noon,
    // when the eye already knows what color the light is
    g.uToning.value = 0.07 + 0.13 * Math.abs(t.warmth - 0.5) * 2;
    g.uSat.value = 1.10 - t.night * 0.20;
    g.uLift.value = 0.010 + t.night * 0.030;
    g.uVignette.value = 0.26 + t.night * 0.16 + t.wideness * 0.06;
    g.uGrain.value = 0.022 + t.night * 0.026;
  }

  render(dt: number) { this.composer.render(dt); }
}
