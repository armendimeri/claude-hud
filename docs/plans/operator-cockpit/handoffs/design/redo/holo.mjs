// P2-01 look study, round 2: the scene drawn as light, on a structured "tactical map".
//
//   createHolo({host, labels, overlay, textFor, onPick, motion}) -> api
//
// Inputs: the unchanged projection (src/web/cockpit/projection.mjs) and the round-2 layout (orbit-layout.mjs).
// Structure you can read from the default camera:
//   hub (this PC, small) -> beam -> project platform on the orbit -> conduit -> session in its slot -> riser -> subagent
//   on the tier above. Every relationship is a drawn link with its own width and style; active links carry pulses in
//   the direction of delegation. Hover or select highlights the whole lineage and dims the rest.
// Everything is additive light; text stays HTML.
import * as THREE from '../../../../../../src/web/vendor/three/three.module.min.js';
import { estimateLabelWidth, placeLabels } from '../../../../../../src/web/cockpit/layout.mjs';
import { STATE } from '../../../../../../src/web/cockpit/projection.mjs';
import { glyph } from '../../../../../../src/web/components/status.mjs';
import { ORBIT, slotOffset } from './orbit-layout.mjs';
import { createPost } from './post.mjs';

THREE.ColorManagement.enabled = false;

const TAU = Math.PI * 2;
const OFF = new Set((new URLSearchParams(globalThis.location?.search || '').get('off') || '').split(',').filter(Boolean));   // profiling only
const HEX = { arc: 0x29e6ff, amber: 0xffb547, alert: 0xff4d5e, ok: 0x4dffa6, agent: 0xb28cff, dim: 0x6d8296, ink: 0xd6f3ff };
const OPENING = 2.4;                       // seconds; V2 allows 2.5
const HOME = { elev: 50, az: 0 };
const FOV = 30;
const ELEV = { min: 14, max: 82 }, AZ_LIMIT = 85, ZOOM = { min: 0.6, max: 3.2 };
const MAX_DPR = 1.25;                      // measured in round 1: 1.5 sits on the 33 ms line on the Iris Xe
const HUB_SCALE = 0.34;                    // round 2: the hub at a third of its round-1 size (outer ring 6.3 -> 2.1)
const PAD_Y = 0.06;                        // platform surface
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const ease = k => 1 - (1 - clamp(k, 0, 1)) ** 3;
const easeInOut = k => { k = clamp(k, 0, 1); return k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2; };
const rad = d => d * Math.PI / 180;
const span = (t, a, b) => clamp((t - a) / (b - a), 0, 1);

// Per state: colour, light level, pad radius, crystal scale.
const LOOK = {
  'needs-you': { c: 'alert', k: 1.25, r: 1.3, cs: 1.45 },
  working: { c: 'amber', k: 1.0, r: 1.15, cs: 1.25 },
  agents: { c: 'agent', k: 0.95, r: 1.15, cs: 1.25 },
  done: { c: 'ok', k: 0.95, r: 1.1, cs: 1.15 },
  idle: { c: 'arc', k: 0.7, r: 1.1, cs: 1.1 },
  ended: { c: 'dim', k: 0.4, r: 1.0, cs: 0.95 },
  sub: { c: 'agent', k: 1.0, r: 0.72, cs: 0.85 },
  'sub-done': { c: 'ok', k: 0.65, r: 0.66, cs: 0.75 },
  sat: { c: 'arc', k: 0.55, r: 0.85, cs: 0 },
};
// Link styles: width in CSS px, style 0 solid / 1 dashed double rail.
const LINK = {
  hub: { w: 5, style: 0 }, member: { w: 3.2, style: 0 }, chip: { w: 2.2, style: 1 },
  delegation: { w: 2.4, style: 0 }, shell: { w: 3.4, style: 1 },
};

// ---------------------------------------------------------------------------------------------------------------
// Shaders
// ---------------------------------------------------------------------------------------------------------------
const FLOOR_VERT = /* glsl */`
out vec3 vWorld;
void main() { vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;
const FLOOR_FRAG = /* glsl */`
precision highp float;
in vec3 vWorld; out vec4 outColor;
uniform float uTime, uReveal, uEdge, uSweep, uSweepOn, uScanZ, uScanOn, uIntensity, uOrbit;
uniform vec3 uColor, uScanColor;
uniform vec3 uFocus;   // xz centre of the scene, fade radius
uniform vec3 uSel;     // xz centre of the highlighted platform, radius (0 = none)
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
vec4 hexCoords(vec2 uv) {
  const vec2 s = vec2(1.0, 1.7320508);
  vec4 hC = floor(vec4(uv, uv - vec2(0.5, 1.0)) / s.xyxy) + 0.5;
  vec4 h = vec4(uv - hC.xy * s, uv - (hC.zw + 0.5) * s);
  return dot(h.xy, h.xy) < dot(h.zw, h.zw) ? vec4(h.xy, hC.xy) : vec4(h.zw, hC.zw + 0.5);
}
float hexEdge(vec2 p) { p = abs(p); return 0.5 - max(dot(p, vec2(0.5, 0.8660254)), p.x); }
void main() {
  vec2 p = vWorld.xz;
  float r = length(p);
  vec2 hp = p / 1.5;
  vec4 hc = hexCoords(hp);
  float e = hexEdge(hc.xy);
  float fw = length(fwidth(hp)) * 0.9;
  float line = 1.0 - smoothstep(0.0, fw, e);
  line *= 1.0 - smoothstep(0.08, 0.32, fw);
  float d = length(p - uFocus.xy);
  float fade = smoothstep(uFocus.z, uFocus.z * 0.1, d);
  float hcell = hash(hc.zw);
  float cell = step(0.99, hcell) * (0.5 + 0.5 * sin(uTime * (0.4 + hcell * 1.5) + hcell * 50.0)) * smoothstep(0.0, 0.42, e) * (1.0 - smoothstep(0.42, 0.5, e));
  float ang = atan(p.y, p.x);
  float behind = mod(uSweep - ang, 6.2831853);
  float sweep = uSweepOn * (exp(-behind * 3.0) * 0.7 + exp(-behind * 40.0) * 0.9) * smoothstep(uOrbit * 2.2 + 10.0, 2.0, r) * step(2.4, r);
  float sel = uSel.z > 0.0 ? smoothstep(uSel.z * 1.02, uSel.z * 0.6, length(p - uSel.xy)) : 0.0;
  // The structure on the floor: a soft band along the orbit, a calm disc inside it.
  float band = exp(-pow((r - uOrbit) / 1.6, 2.0)) * 0.05 + smoothstep(uOrbit, 0.0, r) * 0.012;
  float a = line * (0.05 + 0.18 * sweep + 0.18 * sel) + cell * 0.05 + sweep * 0.01 + band;
  a += exp(-r * r / 18.0) * 0.06;
  float rev = smoothstep(uReveal + 0.5, uReveal - 2.0, r);
  float edge = uEdge * exp(-pow((r - uReveal) / 1.4, 2.0)) * (0.25 + line * 1.6);
  float scan = uScanOn * exp(-pow((p.y - uScanZ) / 0.35, 2.0)) * smoothstep(90.0, 10.0, r);
  float scanTrail = uScanOn * step(p.y, uScanZ) * exp((p.y - uScanZ) / 3.0) * line * 0.6;
  vec3 col = uColor * (a * rev + edge) * fade + uScanColor * (scan * 0.9 + scanTrail) * fade;
  outColor = vec4(col * uIntensity, 1.0);
}`;

const BEAM_VERT = /* glsl */`
out float vF; out float vY;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vec3 n = normalize(mat3(modelMatrix) * normal);
  vec3 v = normalize(cameraPosition - wp.xyz);
  vF = clamp(1.0 - abs(dot(n, v)), 0.0, 1.0); vY = clamp(uv.y, 0.0, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;
const BEAM_FRAG = /* glsl */`
precision highp float;
in float vF; in float vY; out vec4 outColor;
uniform vec3 uColor; uniform float uOpacity; uniform float uTime; uniform float uBands; uniform float uUp;
void main() {
  float along = mix(1.0 - vY, vY, uUp);
  float bands = 1.0 - uBands * 0.5 * (0.5 + 0.5 * sin(vY * 38.0 - uTime * 4.0));
  float a = (pow(vF, 2.2) * 0.85 + 0.15) * pow(along, 1.4) * bands;
  outColor = vec4(uColor * a * uOpacity, 1.0);
}`;

const DUST_VERT = /* glsl */`
uniform float uTime; uniform float uScale; uniform float uMove;
in vec4 seed;
out float vA;
void main() {
  vec3 p = position;
  float t = uTime * uMove;
  p.y = mod(p.y + t * (0.15 + seed.x * 0.35), 16.0) + 0.3;
  p.x += sin(t * 0.21 + seed.y * 6.28) * 1.4;
  p.z += cos(t * 0.17 + seed.z * 6.28) * 1.4;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = (1.0 + seed.w * 2.2) * uScale / -mv.z;
  float edge = smoothstep(16.3, 13.5, p.y) * smoothstep(0.3, 2.0, p.y);
  vA = edge * (0.35 + 0.65 * (0.5 + 0.5 * sin(uTime * (0.7 + seed.y) + seed.x * 30.0)));
}`;
const DUST_FRAG = /* glsl */`
precision highp float;
in float vA; out vec4 outColor;
uniform vec3 uColor; uniform float uOpacity;
void main() { vec2 c = gl_PointCoord - 0.5; float d = dot(c, c); float a = smoothstep(0.25, 0.0, d); outColor = vec4(uColor * a * vA * uOpacity, 1.0); }`;

const UV_VERT = /* glsl */`out vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const FILL_FRAG = /* glsl */`
precision highp float;
in vec2 vUv; out vec4 outColor;
uniform vec3 uColor; uniform float uOpacity;
void main() {
  float r = length(vUv - 0.5) * 2.0;
  float a = 0.18 + smoothstep(0.3, 0.98, r) * 0.6 + smoothstep(0.9, 0.995, r) * (1.0 - smoothstep(0.995, 1.0, r)) * 0.6;
  a *= step(r, 1.0);
  outColor = vec4(uColor * a * uOpacity, 1.0);
}`;

// Fat lines: a strip expanded to a constant width in screen pixels, so links stay legible at any zoom and never
// shrink into hairlines lost in the bloom. `vU` runs 0..1 from parent to child, so pulses flow in that direction.
const FAT_VERT = /* glsl */`
in vec3 aPrev; in vec3 aNext; in float aSide; in float aU;
uniform vec2 uRes; uniform float uWidth;
out float vU; out float vSide;
void main() {
  mat4 mvp = projectionMatrix * modelViewMatrix;
  vec4 c = mvp * vec4(position, 1.0), p = mvp * vec4(aPrev, 1.0), n = mvp * vec4(aNext, 1.0);
  vec2 d = (n.xy / n.w - p.xy / p.w) * uRes;
  if (dot(d, d) < 1e-8) d = vec2(1.0, 0.0);
  d = normalize(d);
  c.xy += vec2(-d.y, d.x) * aSide * uWidth / uRes * c.w;
  vU = aU; vSide = aSide;
  gl_Position = c;
}`;
const FAT_FRAG = /* glsl */`
precision highp float;
in float vU; in float vSide; out vec4 outColor;
uniform vec3 uColor; uniform float uOpacity, uTime, uLen, uFlow, uSpeed, uStyle, uGrow;
void main() {
  if (vU > uGrow) discard;
  float s = abs(vSide);
  float a;
  if (uStyle > 0.5) {
    // Dashed double rail: shell links and folded chips.
    float rail = smoothstep(0.3, 0.45, s) * (1.0 - smoothstep(0.78, 1.0, s));
    float dash = step(0.42, fract(vU * uLen / 0.9 - uTime * 0.4 * uFlow));
    a = rail * dash;
  } else {
    float core = 1.0 - s;
    a = (0.3 + 0.7 * core * core) * (1.0 - smoothstep(0.8, 1.0, s));
  }
  float x = vU * uLen;
  float pulse = uFlow * pow(smoothstep(0.7, 1.0, fract(x / 3.0 - uTime * uSpeed)), 2.0);
  float ends = smoothstep(0.0, 0.03, vU) * smoothstep(1.0, 0.97, vU);
  outColor = vec4(uColor * a * (0.6 + 1.7 * pulse) * uOpacity * (0.4 + 0.6 * ends), 1.0);
}`;

// ---------------------------------------------------------------------------------------------------------------
export function createHolo({ host, labels, overlay, textFor, onPick, motion }) {
  const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: false, powerPreference: 'high-performance', preserveDrawingBuffer: false });
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  const canvas = renderer.domElement;
  canvas.className = 'holo-gl';
  host.append(canvas);
  const post = createPost(THREE, renderer);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(FOV, 1, 0.5, 900);
  const ctx2d = overlay.getContext('2d');
  const disposables = [];
  const own = x => { disposables.push(x); return x; };

  // ---- shared resources ----------------------------------------------------------------------------------------
  const glowTex = own(makeGlowTexture());
  const colorOf = name => new THREE.Color(HEX[name] ?? HEX.arc);
  function lightMat(color, opacity, extra = {}) {
    const m = new THREE.MeshBasicMaterial({ color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true, ...extra });
    m.userData.base = opacity;
    return m;
  }
  function lineMat(color, opacity) {
    const m = new THREE.LineBasicMaterial({ color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false });
    m.userData.base = opacity;
    return m;
  }
  function beamMat(color, opacity, { bands = 0, up = 0 } = {}) {
    const m = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: BEAM_VERT, fragmentShader: BEAM_FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, forceSinglePass: true,
      uniforms: { uColor: { value: new THREE.Color(color) }, uOpacity: { value: opacity }, uTime: { value: 0 }, uBands: { value: bands }, uUp: { value: up } } });
    m.userData.base = opacity;
    return m;
  }
  const geoCache = new Map();
  const cached = (key, make) => { if (!geoCache.has(key)) geoCache.set(key, own(make())); return geoCache.get(key); };
  /** A flat band (ring or arc) in the xz plane, angles in world terms (x = cos a, z = sin a). */
  function bandGeo(r, w, a0 = 0, a1 = TAU, seg = 128) {
    const pos = [], idx = [];
    for (let i = 0; i <= seg; i++) {
      const a = a0 + (a1 - a0) * i / seg, c = Math.cos(a), s = Math.sin(a);
      pos.push(c * (r - w / 2), 0, s * (r - w / 2), c * (r + w / 2), 0, s * (r + w / 2));
      if (i < seg) idx.push(2 * i, 2 * i + 1, 2 * i + 2, 2 * i + 1, 2 * i + 3, 2 * i + 2);
    }
    return new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)).setIndex(idx);
  }
  const ringGeo = (r, w, seg = 128) => cached(`ring${r}:${w}:${seg}`, () => bandGeo(r, w, 0, TAU, seg));
  const arcGeo = (r, w, a0, len) => cached(`arc${r}:${w}:${a0}:${len}`, () => bandGeo(r, w, a0, a0 + len, 48));
  function segGeo(pts) { return new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pts, 3)); }
  const ticksGeo = (r, len, n, majorEvery = 0, majorLen = 0) => cached(`ticks${r}:${len}:${n}:${majorEvery}:${majorLen}`, () => {
    const pts = [];
    for (let i = 0; i < n; i++) {
      const a = i / n * TAU, l = majorEvery && i % majorEvery === 0 ? majorLen : len, c = Math.cos(a), s = Math.sin(a);
      pts.push(c * r, 0, s * r, c * (r + l), 0, s * (r + l));
    }
    return segGeo(pts);
  });
  function dashPts(r, n, duty, y = 0, cx = 0, cz = 0, out = []) {
    for (let i = 0; i < n; i++) {
      const a0 = i / n * TAU, a1 = (i + duty) / n * TAU;
      for (let k = 0; k < 3; k++) {
        const u = a0 + (a1 - a0) * k / 3, v = a0 + (a1 - a0) * (k + 1) / 3;
        out.push(cx + Math.cos(u) * r, y, cz + Math.sin(u) * r, cx + Math.cos(v) * r, y, cz + Math.sin(v) * r);
      }
    }
    return out;
  }
  const dashGeo = (r, n, duty) => cached(`dash${r}:${n}:${duty}`, () => segGeo(dashPts(r, n, duty)));
  function hexPts(r, dashed, cx = 0, y = 0, cz = 0, out = []) {
    const corner = i => [cx + Math.cos(i / 6 * TAU + Math.PI / 6) * r, cz + Math.sin(i / 6 * TAU + Math.PI / 6) * r];
    for (let i = 0; i < 6; i++) {
      const [x0, z0] = corner(i), [x1, z1] = corner(i + 1);
      for (const [a, b] of dashed ? [[0, 0.3], [0.45, 0.55], [0.7, 1]] : [[0, 1]]) out.push(x0 + (x1 - x0) * a, y, z0 + (z1 - z0) * a, x0 + (x1 - x0) * b, y, z0 + (z1 - z0) * b);
    }
    return out;
  }
  const hexLineGeo = (r, dashed) => cached(`hex${r}:${dashed}`, () => segGeo(hexPts(r, dashed)));
  const hexBandGeo = cached('hexBand', () => { const g = new THREE.RingGeometry(0.88, 1, 6, 1, Math.PI / 6).rotateX(-Math.PI / 2); return g; });
  const crystalGeo = cached('crystal', () => { const g = new THREE.EdgesGeometry(new THREE.OctahedronGeometry(1, 0)); g.scale(0.42, 0.78, 0.42); return g; });
  const crystalFaceGeo = cached('crystalFace', () => new THREE.OctahedronGeometry(1, 0).scale(0.42, 0.78, 0.42));
  const tetherGeo = cached('tether', () => segGeo([0, 0, 0, 0, 1, 0]));
  const planeGeo = cached('plane', () => new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2));
  const unitRing = cached('unitRing', () => bandGeo(0.97, 0.06, 0, TAU, 64));

  // ---- fat lines -------------------------------------------------------------------------------------------------
  const fatMats = new Set();
  function fatMat(color, width, style) {
    const m = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: FAT_VERT, fragmentShader: FAT_FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, forceSinglePass: true,
      uniforms: { uColor: { value: new THREE.Color(color) }, uOpacity: { value: 1 }, uTime: { value: 0 }, uLen: { value: 1 }, uFlow: { value: 0 }, uSpeed: { value: 0.6 }, uStyle: { value: style },
        uGrow: { value: 1 }, uRes: { value: new THREE.Vector2(1, 1) }, uWidth: { value: width } } });
    m.userData.width = width;
    fatMats.add(m);
    return m;
  }
  function fatGeo(points) {
    const n = points.length, pos = [], prev = [], next = [], side = [], u = [], idx = [];
    let total = 0; const acc = [0];
    for (let i = 1; i < n; i++) { total += points[i].distanceTo(points[i - 1]); acc.push(total); }
    for (let i = 0; i < n; i++) {
      const p = points[i], a = points[Math.max(0, i - 1)], b = points[Math.min(n - 1, i + 1)];
      for (const sd of [-1, 1]) { pos.push(p.x, p.y, p.z); prev.push(a.x, a.y, a.z); next.push(b.x, b.y, b.z); side.push(sd); u.push(total ? acc[i] / total : 0); }
      if (i < n - 1) idx.push(2 * i, 2 * i + 1, 2 * i + 2, 2 * i + 1, 2 * i + 3, 2 * i + 2);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('aPrev', new THREE.Float32BufferAttribute(prev, 3));
    g.setAttribute('aNext', new THREE.Float32BufferAttribute(next, 3));
    g.setAttribute('aSide', new THREE.Float32BufferAttribute(side, 1));
    g.setAttribute('aU', new THREE.Float32BufferAttribute(u, 1));
    g.setIndex(idx);
    g.userData.length = total;
    return g;
  }

  // ---- floor ------------------------------------------------------------------------------------------------------
  const floorMat = own(new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, vertexShader: FLOOR_VERT, fragmentShader: FLOOR_FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { uTime: { value: 0 }, uReveal: { value: 400 }, uEdge: { value: 0 }, uSweep: { value: 0 }, uSweepOn: { value: 1 }, uScanZ: { value: 0 }, uScanOn: { value: 0 },
      uIntensity: { value: 1 }, uOrbit: { value: 12 }, uColor: { value: colorOf('arc') }, uScanColor: { value: new THREE.Color(0x9ff4ff) },
      uFocus: { value: new THREE.Vector3(0, 0, 120) }, uSel: { value: new THREE.Vector3(0, 0, 0) } },
  }));
  const floor = new THREE.Mesh(own(new THREE.PlaneGeometry(420, 420).rotateX(-Math.PI / 2)), floorMat);
  floor.renderOrder = -10;
  scene.add(floor);

  // ---- dust ------------------------------------------------------------------------------------------------------
  const DUST = 700;
  const dustGeo = own(new THREE.BufferGeometry());
  {
    const pos = new Float32Array(DUST * 3), seed = new Float32Array(DUST * 4);
    let s = 7;
    const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < DUST; i++) {
      const a = rnd() * TAU, r = Math.sqrt(rnd()) * 60;
      pos.set([Math.cos(a) * r, rnd() * 16, Math.sin(a) * r], i * 3);
      seed.set([rnd(), rnd(), rnd(), rnd() ** 3], i * 4);
    }
    dustGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    dustGeo.setAttribute('seed', new THREE.BufferAttribute(seed, 4));
  }
  const dustMat = own(new THREE.ShaderMaterial({ vertexShader: DUST_VERT, fragmentShader: DUST_FRAG, glslVersion: THREE.GLSL3, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { uTime: { value: 0 }, uScale: { value: 120 }, uMove: { value: 1 }, uColor: { value: new THREE.Color(0x7fefff) }, uOpacity: { value: 0.4 } } }));
  const dust = new THREE.Points(dustGeo, dustMat);
  dust.frustumCulled = false;
  scene.add(dust);

  // ---- the hub: this PC, a small arc reactor -------------------------------------------------------------------
  const reactor = buildReactor();
  reactor.group.scale.setScalar(HUB_SCALE);
  scene.add(reactor.group);
  function buildReactor() {
    const g = new THREE.Group();
    const arc = colorOf('arc');
    const mats = [];
    const m = mat => { mats.push(mat); return own(mat); };
    const add = (geo, mat, parent = g) => { const o = new THREE.Mesh(geo, mat); parent.add(o); return o; };
    const addLine = (geo, mat, parent = g) => { const o = new THREE.LineSegments(geo, mat); parent.add(o); return o; };
    const floorG = new THREE.Group(); floorG.position.y = 0.1; g.add(floorG);
    add(ringGeo(2.6, 0.12), m(lightMat(arc, 0.95)), floorG);
    add(ringGeo(3.4, 0.05), m(lightMat(arc, 0.6)), floorG);
    addLine(ticksGeo(3.9, 0.3, 60, 5, 0.6), m(lineMat(arc, 0.6)), floorG);
    add(ringGeo(5.3, 0.06), m(lightMat(arc, 0.5)), floorG);
    addLine(dashGeo(6.3, 48, 0.45), m(lineMat(arc, 0.4)), floorG);
    const arcsA = new THREE.Group(); floorG.add(arcsA);
    for (const [s, l] of [[0, 0.7], [2.6, 1.1], [4.3, 0.25]]) add(arcGeo(4.75, 0.3, s, l), m(lightMat(arc, 0.8)), arcsA);
    const arcsB = new THREE.Group(); floorG.add(arcsB);
    for (const [s, l] of [[1.2, 0.5], [4.9, 0.8]]) add(arcGeo(5.8, 0.12, s, l), m(lightMat(arc, 0.6)), arcsB);
    const coneMat = m(beamMat(arc, 0.32, { bands: 0.6, up: 0 }));
    const cone = add(own(new THREE.CylinderGeometry(1.25, 2.6, 2.2, 48, 1, true)), coneMat); cone.position.y = 1.1;
    const columnMat = m(beamMat(arc, 0.45, { bands: 0.3 }));
    const column = add(own(new THREE.CylinderGeometry(0.2, 0.2, 9, 12, 1, true)), columnMat); column.position.y = 4.5;
    const core = new THREE.Group(); core.position.y = 2.6; g.add(core);
    const coil = new THREE.Group(); core.add(coil);
    const coilMat = m(lightMat(arc.clone(), 0.9));
    for (let i = 0; i < 10; i++) add(arcGeo(1.18, 0.34, i / 10 * TAU + 0.05, TAU / 10 - 0.1), coilMat, coil);
    add(ringGeo(1.48, 0.06, 96), m(lightMat(arc, 0.9)), coil);
    const gimbalA = new THREE.Group(); gimbalA.rotation.x = rad(72); core.add(gimbalA);
    add(ringGeo(1.95, 0.07, 96), m(lightMat(arc, 0.7)), gimbalA);
    const gimbalB = new THREE.Group(); gimbalB.rotation.z = rad(64); core.add(gimbalB);
    for (const [s, l] of [[0.3, 1.4], [3.4, 0.9]]) add(arcGeo(2.45, 0.12, s, l), m(lightMat(arc, 0.7)), gimbalB);
    const ico = addLine(own(new THREE.EdgesGeometry(new THREE.IcosahedronGeometry(0.62, 0))), m(lineMat(arc.clone().multiplyScalar(1.6), 0.9)), core);
    const heartMat = m(new THREE.SpriteMaterial({ map: glowTex, color: new THREE.Color(0xbff8ff).multiplyScalar(1.15), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    heartMat.userData.base = 1;
    const heart = new THREE.Sprite(heartMat); heart.scale.setScalar(1.8); core.add(heart);
    const auraMat = m(new THREE.SpriteMaterial({ map: glowTex, color: arc.clone(), transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false }));
    auraMat.userData.base = 0.5;
    const aura = new THREE.Sprite(auraMat); aura.scale.setScalar(8); core.add(aura);
    const halo = add(planeGeo, m(lightMat(arc, 0.35, { map: glowTex }))); halo.scale.setScalar(13); halo.position.y = 0.02;
    return { group: g, floorG, arcsA, arcsB, core, coil, gimbalA, gimbalB, ico, heart, aura, coilMat, mats };
  }

  // ---- the orbit track and radial guides (rebuilt when the orbit changes) -----------------------------------------
  const orbitG = new THREE.Group();
  scene.add(orbitG);
  const orbitMats = { track: own(lightMat(HEX.arc, 0.55)), ticks: own(lineMat(HEX.arc, 0.4)), guide: own(lineMat(HEX.arc, 0.22)) };
  let orbitSig = '';
  const orbitGeos = [];
  function buildOrbit() {
    const plats = [...platforms.values()];
    const R = world?.orbit?.radius || 0;
    const sig = R.toFixed(2) + '|' + plats.map(p => p.angle.toFixed(3) + ':' + p.R.toFixed(2)).join(',');
    if (sig === orbitSig) return;
    orbitSig = sig;
    orbitG.clear(); orbitGeos.splice(0).forEach(g => g.dispose());
    if (!R) return;
    // The track is drawn in the gaps between platforms only, so it never runs through a platform.
    const holes = plats.map(p => ({ a: p.angle, half: Math.asin(Math.min(0.99, (p.R + 0.6) / (2 * R))) * 2 })).sort((a, b) => a.a - b.a);
    const arcs = [];
    if (!holes.length) arcs.push([0, TAU]);
    for (let i = 0; i < holes.length; i++) {
      const h = holes[i], nx = holes[(i + 1) % holes.length];
      let a0 = h.a + h.half, a1 = (i + 1 < holes.length ? nx.a : nx.a + TAU) - nx.half;
      if (holes.length === 1) a1 = h.a + TAU - h.half;
      if (a1 > a0) arcs.push([a0, a1]);
    }
    const ticks = [];
    for (const [a0, a1] of arcs) {
      const g = bandGeo(R, 0.08, a0, a1, Math.max(8, Math.round((a1 - a0) * 40)));
      orbitGeos.push(g); orbitG.add(new THREE.Mesh(g, orbitMats.track));
      for (let a = a0; a <= a1; a += TAU / 180) { const major = Math.abs((a * 180 / Math.PI) % 10) < 1.01; const l = major ? 0.7 : 0.3; ticks.push(Math.cos(a) * (R + 0.25), 0, Math.sin(a) * (R + 0.25), Math.cos(a) * (R + 0.25 + l), 0, Math.sin(a) * (R + 0.25 + l)); }
    }
    const tg = segGeo(ticks); orbitGeos.push(tg); orbitG.add(new THREE.LineSegments(tg, orbitMats.ticks));
    // Radial guides from the hub out through each platform and past it.
    const guide = [];
    for (const p of plats) {
      const c = Math.cos(p.angle), s = Math.sin(p.angle), far = R + p.R + 4.5;
      for (let d = R + p.R + 0.6; d < far; d += 0.9) guide.push(c * d, 0, s * d, c * (d + 0.45), 0, s * (d + 0.45));
    }
    const gg = segGeo(guide); orbitGeos.push(gg); orbitG.add(new THREE.LineSegments(gg, orbitMats.guide));
    orbitG.position.y = 0.03;
  }

  // ---- reconciled objects --------------------------------------------------------------------------------------
  const platforms = new Map();  // groupKey -> platform record
  const nodes = new Map();      // entity key -> node record
  const links = new Map();      // link key -> link record
  const effects = [];
  let model = null, world = null, lastSetSig = '';
  let selectedKey = null, hoverKey = null, lineage = null, lineageKey = undefined;
  let discreet = false;
  let rect = { x: 0, y: 0, w: 1, h: 1 };
  let W = 0, H = 0, dpr = 1;
  let effectsOn = true;
  let quality = 0, qualityMode = 'auto';
  let t0 = performance.now(), now = 0;
  let openingAt = null, openingT = OPENING, openingFrozen = null;

  function buildPlatform(key) {
    const g = new THREE.Group();
    const arc = colorOf('arc');
    const mats = [];
    const m = mat => { mats.push(mat); return mat; };
    const rec = { key, group: g, mats, R: 0, x: 0, z: 0, angle: 0, born: now, geos: [] };
    rec.top = new THREE.Mesh(ringGeo(1, 0.012, 160), m(lightMat(arc, 0.95)));
    rec.edgeMat = m(lightMat(arc, 0)); rec.edgeMat.userData.base = 0;
    rec.edge = new THREE.Mesh(ringGeo(1, 0.05, 160), rec.edgeMat);
    rec.lower = new THREE.Mesh(ringGeo(1, 0.008, 160), m(lightMat(arc, 0.25)));
    rec.lower.position.y = -0.7;
    rec.struts = new THREE.LineSegments(cached('struts12', () => { const p = []; for (let i = 0; i < 12; i++) { const a = i / 12 * TAU + Math.PI / 12; p.push(Math.cos(a), 0, Math.sin(a), Math.cos(a), -0.7, Math.sin(a)); } return segGeo(p); }), m(lineMat(arc, 0.14)));
    rec.fill = new THREE.Mesh(planeGeo, m(new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: UV_VERT, fragmentShader: FILL_FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { uColor: { value: arc.clone() }, uOpacity: { value: 0.09 } } })));
    rec.fill.material.userData.base = 0.09;
    rec.ticks = new THREE.LineSegments(ticksGeo(1.015, 0.03, 120, 10, 0.07), m(lineMat(arc, 0.55)));
    rec.arcs = new THREE.Group();
    for (const [s, l] of [[0.4, 0.9], [3.6, 0.35]]) rec.arcs.add(new THREE.Mesh(arcGeo(1.12, 0.014, s, l), m(lightMat(arc, 0.7))));
    // Centre emitter: the project's own node, where its session conduits start.
    rec.emitter = new THREE.Group();
    rec.emitter.add(new THREE.Mesh(hexBandGeo, m(lightMat(arc, 1))));
    rec.emitter.children[0].scale.setScalar(0.75);
    const eg = new THREE.Sprite(m(new THREE.SpriteMaterial({ map: glowTex, color: arc.clone(), transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false })));
    eg.material.userData.base = 0.8; eg.scale.setScalar(2.2); eg.position.y = 0.2; rec.emitter.add(eg);
    rec.emitterTicks = new THREE.LineSegments(ticksGeo(1.05, 0.18, 24, 0, 0), m(lineMat(arc, 0.6)));
    rec.emitter.add(rec.emitterTicks);
    rec.emitter.position.y = PAD_Y;
    // Slot rings, empty sockets and the subagent tier ring are rebuilt with the layout.
    rec.slotMat = m(lineMat(arc, 0.28));
    rec.socketMat = m(lineMat(arc, 0.2));
    rec.tierMat = m(lineMat(HEX.agent, 0.3));
    for (const o of [rec.top, rec.edge, rec.fill, rec.ticks, rec.arcs, rec.emitter]) g.add(o);
    scene.add(g);
    return rec;
  }
  function placePlatform(rec, p, members) {
    const R = p.radius;
    rec.R = R; rec.angle = p.angle; rec.ring = p.ring;
    rec.tx = p.x; rec.tz = p.z;
    for (const o of [rec.top, rec.edge, rec.ticks, rec.arcs]) o.scale.setScalar(R);
    rec.fill.scale.set(R * 2, 1, R * 2);
    // Slot rings and empty sockets (consistent slots, visible even before they fill).
    const sig = `${p.ring}|${[...members.used].sort((a, b) => a - b).join(',')}|${members.tier}`;
    if (sig !== rec.slotSig) {
      rec.slotSig = sig;
      for (const o of rec.extra || []) { rec.group.remove(o); o.geometry.dispose(); }
      const slotPts = [], socketPts = [], tierPts = [];
      let start = 0;
      for (let k = 0; k <= p.ring; k++) {
        dashPts(ORBIT.slotRing[k], 48 + k * 24, 0.5, PAD_Y, 0, 0, slotPts);
        for (let j = 0; j < ORBIT.slotCap[k]; j++) {
          const slot = start + j;
          if (members.used.has(slot)) continue;
          const o = members.offset(slot);
          hexPts(0.9, true, o.x, PAD_Y, o.z, socketPts);
        }
        start += ORBIT.slotCap[k];
      }
      if (members.tier) dashPts(ORBIT.slotRing[p.ring] + 1.2, 64, 0.35, ORBIT.tierY[1] - 0.5, 0, 0, tierPts);
      rec.extra = [new THREE.LineSegments(segGeo(slotPts), rec.slotMat), new THREE.LineSegments(segGeo(socketPts), rec.socketMat), new THREE.LineSegments(segGeo(tierPts), rec.tierMat)];
      for (const o of rec.extra) rec.group.add(o);
    }
  }
  function dropPlatform(rec) { scene.remove(rec.group); for (const o of rec.extra || []) o.geometry.dispose(); rec.mats.forEach(x => x.dispose()); }

  function buildNode(e) {
    const g = new THREE.Group();
    const rec = { key: e.key, group: g, state: null, mats: [], born: now, x: 0, y: 0, z: 0, tx: 0, ty: 0, tz: 0, flash: 0, appear: 0, spin: Math.random() * TAU };
    const m = mat => { rec.mats.push(mat); return mat; };
    rec.pad = new THREE.Mesh(hexBandGeo, m(lightMat(HEX.arc, 0.95)));
    rec.padInner = new THREE.LineSegments(hexLineGeo(0.7, false), m(lineMat(HEX.arc, 0.4)));
    rec.dashed = new THREE.LineSegments(hexLineGeo(1, true), m(lineMat(HEX.arc, 0.85)));
    rec.pool = new THREE.Mesh(planeGeo, m(lightMat(HEX.arc, 0.3, { map: glowTex })));
    rec.tether = new THREE.LineSegments(tetherGeo, m(lineMat(HEX.arc, 0.45)));
    rec.crystal = new THREE.LineSegments(crystalGeo, m(lineMat(HEX.arc, 1)));
    rec.face = new THREE.Mesh(crystalFaceGeo, m(lightMat(HEX.arc, 0.08)));
    rec.glow = new THREE.Sprite(m(new THREE.SpriteMaterial({ map: glowTex, color: new THREE.Color(HEX.arc), transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false })));
    rec.glow.material.userData.base = 0.9;
    rec.spinner = new THREE.Group();
    rec.spinMat = m(lightMat(HEX.amber, 0.95));
    rec.spinner.add(new THREE.Mesh(arcGeo(1.3, 0.1, 0, TAU * 0.28), rec.spinMat), new THREE.Mesh(arcGeo(1.3, 0.1, Math.PI, TAU * 0.08), rec.spinMat));
    rec.beamMat = m(beamMat(HEX.alert, 0.4, { bands: 0.5 }));
    rec.beam = new THREE.Mesh(cached('beamGeo2', () => new THREE.CylinderGeometry(0.16, 0.16, 4.2, 12, 1, true).translate(0, 2.1, 0)), rec.beamMat);
    rec.ping = new THREE.Mesh(unitRing, m(lightMat(HEX.alert, 0.8)));
    rec.ping2 = new THREE.Mesh(unitRing, m(lightMat(HEX.alert, 0.8)));
    g.add(rec.pad, rec.padInner, rec.dashed, rec.pool, rec.tether, rec.crystal, rec.face, rec.glow, rec.spinner, rec.beam, rec.ping, rec.ping2);
    scene.add(g);
    return rec;
  }
  function styleNode(rec, e, place) {
    const look = LOOK[e.state] || LOOK.idle;
    rec.look = look; rec.state = e.state; rec.kind = e.kind;
    const col = colorOf(look.c);
    for (const mat of rec.mats) if (mat !== rec.beamMat && mat !== rec.ping.material && mat !== rec.ping2.material) (mat.color || mat.uniforms?.uColor?.value)?.copy(col);
    const r = look.r, sat = e.kind === 'sat', ended = e.state === 'ended', raised = place.depth > 0;
    rec.r = r; rec.raised = raised;
    // Heights: a session's pad sits on the platform and its crystal floats above; a subagent's pad floats on its tier.
    rec.padY = raised ? place.y - (sat ? 0.1 : 0.6) : PAD_Y;
    rec.coreY = sat ? rec.padY : place.y;
    for (const o of [rec.pad, rec.padInner, rec.dashed, rec.spinner, rec.ping, rec.ping2]) { o.position.y = rec.padY - (o === rec.pad ? 0 : -0.01); o.scale.setScalar(r); }
    rec.padInner.scale.setScalar(r);
    rec.pool.position.y = raised ? rec.padY - 0.02 : 0.02;
    rec.pool.scale.setScalar(r * (raised ? 2.6 : 3.6));
    rec.tether.position.y = rec.padY;
    rec.tether.scale.set(1, Math.max(0.1, rec.coreY - rec.padY - 0.45), 1);
    const cs = look.cs;
    rec.crystal.scale.setScalar(cs); rec.face.scale.setScalar(cs);
    rec.glow.scale.setScalar((raised ? 1.8 : 2.6) * (e.state === 'needs-you' ? 1.3 : 1));
    rec.pad.visible = !sat && !ended;
    rec.dashed.visible = sat || ended;
    rec.padInner.visible = !sat;
    rec.crystal.visible = rec.face.visible = !sat;
    rec.glow.visible = !ended;
    rec.tether.visible = !sat;
    rec.spinner.visible = e.state === 'working' || e.state === 'sub' || e.state === 'agents';
    rec.beam.visible = rec.ping.visible = rec.ping2.visible = e.state === 'needs-you';
    rec.beam.position.y = rec.coreY;
  }
  function dropNode(rec) { scene.remove(rec.group); rec.mats.forEach(x => x.dispose()); }

  // ---- links -------------------------------------------------------------------------------------------------------
  function linkPoints(kind, a, b) {
    const V = (x, y, z) => new THREE.Vector3(x, y, z);
    if (kind === 'hub' || kind === 'member' || kind === 'chip') return [a, b];
    // Risers and shell arcs: a soft curve.
    const p1 = a.clone().lerp(b, 0.5);
    p1.y = kind === 'shell' ? Math.max(a.y, b.y) + 1.4 : (a.y + b.y) / 2 + 0.5;
    const curve = new THREE.QuadraticBezierCurve3(a, p1, b);
    return curve.getPoints(20);
  }
  function setLink(key, kind, from, to, pa, pb, color, extra = {}) {
    const sig = `${kind}|${pa.x.toFixed(2)},${pa.y.toFixed(2)},${pa.z.toFixed(2)}|${pb.x.toFixed(2)},${pb.y.toFixed(2)},${pb.z.toFixed(2)}`;
    let rec = links.get(key);
    if (rec && rec.sig !== sig) { scene.remove(rec.mesh); rec.mesh.geometry.dispose(); rec.mesh.geometry = null; }
    if (!rec || rec.sig !== sig) {
      const pts = linkPoints(kind, pa, pb);
      const geo = fatGeo(pts);
      if (!rec) {
        const st = LINK[kind];
        const mat = fatMat(color, st.w, st.style);
        rec = { key, kind, mat, mesh: new THREE.Mesh(geo, mat) };
        rec.mesh.frustumCulled = false;
        links.set(key, rec);
      } else rec.mesh.geometry = geo;
      rec.pts = pts;
      rec.sig = sig;
      rec.mat.uniforms.uLen.value = geo.userData.length;
      scene.add(rec.mesh);
    }
    Object.assign(rec, { from, to, color }, extra);
    rec.mat.uniforms.uColor.value.set(color);
    rec.seen = true;
    return rec;
  }
  function pointOn(rec, t) {
    const pts = rec.pts, f = clamp(t, 0, 1) * (pts.length - 1), i = Math.min(pts.length - 2, Math.floor(f));
    return pts[i].clone().lerp(pts[i + 1], f - i);
  }

  // ---- data in -------------------------------------------------------------------------------------------------
  function setModel(nextModel, nextWorld) {
    model = nextModel; world = nextWorld;
    const visible = new Set(model.visible);
    const groupsShown = new Set(model.visible.map(k => model.byKey.get(k).groupKey));
    for (const [key, rec] of platforms) if (!groupsShown.has(key)) { dropPlatform(rec); platforms.delete(key); }
    // Nodes first (platform sockets need the occupied slots).
    for (const [key, rec] of nodes) if (!visible.has(key)) { dropNode(rec); nodes.delete(key); }
    const used = new Map(), tiers = new Set();
    for (const key of model.visible) {
      const e = model.byKey.get(key), place = world.nodes.get(key);
      if (!place) continue;
      let rec = nodes.get(key);
      if (!rec) { rec = buildNode(e); nodes.set(key, rec); rec.x = place.x; rec.z = place.z; }
      rec.tx = place.x; rec.tz = place.z; rec.depth = place.depth;
      rec.e = e;
      if (rec.state !== e.state || rec.kind !== e.kind || rec.placeY !== place.y) { styleNode(rec, e, place); rec.placeY = place.y; }
      if (place.slot != null) { if (!used.has(e.groupKey)) used.set(e.groupKey, new Set()); used.get(e.groupKey).add(place.slot); }
      if (place.depth > 0) tiers.add(e.groupKey);
    }
    for (const key of groupsShown) {
      const p = world.groups.get(key); if (!p) continue;
      let rec = platforms.get(key);
      if (!rec) { rec = buildPlatform(key); platforms.set(key, rec); rec.x = p.x; rec.z = p.z; rec.group.position.set(p.x, 0, p.z); }
      const meta = model.groups.find(x => x.key === key);
      rec.working = meta ? meta.working : 0;
      rec.waiting = meta ? meta.waiting : 0;
      placePlatform(rec, p, { used: used.get(key) || new Set(), tier: tiers.has(key), offset: slotOffset });
    }
    buildOrbit();
    // Links: hub -> platform, platform -> member, parent -> child, shell.
    for (const l of links.values()) l.seen = false;
    for (const [key, p] of platforms) {
      const c = Math.cos(p.angle), s = Math.sin(p.angle);
      setLink('hub:' + key, 'hub', 'hub', 'g:' + key, new THREE.Vector3(c * 2.4, 0.08, s * 2.4), new THREE.Vector3(p.tx - c * (p.R + 0.15), 0.08, p.tz - s * (p.R + 0.15)), HEX.arc);
    }
    for (const key of model.visible) {
      const e = model.byKey.get(key), n = nodes.get(key), place = world.nodes.get(key);
      if (!n || !place) continue;
      const look = LOOK[e.state] || LOOK.idle;
      if (place.depth === 0) {
        const p = platforms.get(e.groupKey);
        const dx = place.x - p.tx, dz = place.z - p.tz, len = Math.hypot(dx, dz) || 1;
        const kind = e.kind === 'sat' ? 'chip' : 'member';
        setLink('m:' + key, kind, 'g:' + e.groupKey, key, new THREE.Vector3(p.tx + dx / len * 0.95, PAD_Y + 0.02, p.tz + dz / len * 0.95),
          new THREE.Vector3(place.x - dx / len * (n.r + 0.05), PAD_Y + 0.02, place.z - dz / len * (n.r + 0.05)), HEX[look.c], { state: e.state });
      }
    }
    for (const l of model.links) {
      const a = nodes.get(l.from), b = nodes.get(l.to);
      if (!a || !b) continue;
      const to = model.byKey.get(l.to);
      if (l.kind === 'shell') { setLink('s:' + l.key, 'shell', l.from, l.to, new THREE.Vector3(a.tx, PAD_Y + 0.1, a.tz), new THREE.Vector3(b.tx, PAD_Y + 0.1, b.tz), HEX.ink); continue; }
      const kind = to.kind === 'sat' ? 'chip' : 'delegation';
      const color = to.kind === 'sat' ? HEX.arc : to.state === 'sub-done' ? HEX.ok : HEX.agent;
      setLink('d:' + l.key, kind, l.from, l.to, new THREE.Vector3(a.tx, a.coreY + (a.raised ? 0.3 : 0.55), a.tz), new THREE.Vector3(b.tx, b.coreY - (b.kind === 'sat' ? 0 : 0.5), b.tz), color, { state: to.state, startedAt: to.sortKey });
    }
    for (const [key, l] of links) if (!l.seen) { scene.remove(l.mesh); l.mesh.geometry.dispose(); l.mat.dispose(); fatMats.delete(l.mat); links.delete(key); }
    const setSig = [...platforms.keys()].join('|') + '#' + [...nodes.keys()].join('|');
    if (setSig !== lastSetSig) { lastSetSig = setSig; if (!userMoved) needsFit = true; }
    lineageKey = undefined;
  }

  // ---- lineage: hub -> project -> session -> subagents ---------------------------------------------------------
  function computeLineage() {
    const target = hoverKey || selectedKey;
    if (target === lineageKey) return;
    lineageKey = target;
    if (!target || !model) { lineage = null; return; }
    const set = new Set(['hub']);
    if (target.startsWith('g:')) {
      set.add(target);
      for (const e of model.entities) if ('g:' + e.groupKey === target) set.add(e.key);
    } else {
      const e = model.byKey.get(target);
      if (!e) { lineage = null; return; }
      set.add('g:' + e.groupKey);
      for (let k = target; k; k = model.byKey.get(k)?.parentKey) set.add(k);
      const add = k => { for (const x of model.entities) if (x.parentKey === k && !set.has(x.key)) { set.add(x.key); add(x.key); } };
      add(target);
    }
    lineage = set;
  }
  const inLineage = key => !lineage || lineage.has(key);

  /** A subagent or session finished: green ring at the node, a pulse travelling back to the parent. */
  function pulse(key) {
    const rec = nodes.get(key);
    if (!rec) return;
    rec.flash = 1;
    addEffect('ring', rec, HEX.ok, 1.3);
    const link = links.get([...links.keys()].find(k => k.startsWith('d:') && links.get(k).to === key));
    if (link) addEffect('return', link, HEX.ok, 0.75);
  }
  function packet(key) {
    const rec = nodes.get(key);
    if (rec) addEffect('ripple', rec, HEX[rec.look?.c] ?? HEX.amber, 0.7);
  }
  function addEffect(kind, target, color, dur) {
    if (effects.length > 24) return;
    let obj, mat;
    if (kind === 'return') {
      mat = new THREE.SpriteMaterial({ map: glowTex, color: new THREE.Color(color).multiplyScalar(2), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
      obj = new THREE.Sprite(mat); obj.scale.setScalar(1.8);
    } else { mat = lightMat(color, 1); obj = new THREE.Mesh(unitRing, mat); }
    effects.push({ kind, target, obj, mat, t0: now, dur });
    scene.add(obj);
  }

  // ---- camera ---------------------------------------------------------------------------------------------------
  const view = { az: HOME.az, elev: HOME.elev, zoom: 1, cx: 0, cz: 0, fit: 60 };
  let userMoved = false, needsFit = true, fitted = false, tween = null;
  const drift = { az: 0, elev: 0, dist: 0 }, parallax = { x: 0, y: 0, tx: 0, ty: 0 };
  const v3 = new THREE.Vector3();
  function applyCamera(distance, az = view.az, elev = view.elev) {
    const e = rad(clamp(elev, 5, 88)), a = rad(az);
    camera.position.set(view.cx + distance * Math.cos(e) * Math.sin(a), distance * Math.sin(e), view.cz + distance * Math.cos(e) * Math.cos(a));
    camera.lookAt(view.cx, 0, view.cz);
    camera.aspect = W / Math.max(1, H);
    camera.setViewOffset(W, H, W / 2 - (rect.x + rect.w / 2), H / 2 - (rect.y + rect.h / 2), W, H);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
  }
  function toScreen(x, y, z) {
    v3.set(x, y, z).project(camera);
    return { x: (v3.x + 1) / 2 * W, y: (1 - v3.y) / 2 * H, behind: v3.z > 1 };
  }
  function fitPoints() {
    const pts = [[0, 0, -3], [0, 0, 3], [-3, 0, 0], [3, 0, 0], [0, 3.6, 0]];
    for (const p of platforms.values()) {
      const c = Math.cos(p.angle), s = Math.sin(p.angle);
      for (let i = 0; i < 8; i++) { const a = i / 8 * TAU; pts.push([p.tx + Math.cos(a) * p.R, 0, p.tz + Math.sin(a) * p.R]); }
      pts.push([p.tx + c * (p.R + 3.4), 0, p.tz + s * (p.R + 3.4)]);   // the project label outside the rim
    }
    for (const n of nodes.values()) pts.push([n.tx, n.coreY + 0.9, n.tz]);
    return pts;
  }
  function fitDistance() {
    const pts = fitPoints();
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const [x, , z] of pts) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z); }
    const save = { az: view.az, elev: view.elev, cx: view.cx, cz: view.cz };
    view.az = HOME.az; view.elev = HOME.elev; view.cx = (minX + maxX) / 2; view.cz = (minZ + maxZ) / 2;
    const target = { cx: view.cx, cz: view.cz };
    const mx = 26, mt = 22, mb = 16;
    const fits = d => {
      applyCamera(d);
      for (const [x, y, z] of pts) {
        const p = toScreen(x, y, z);
        if (p.behind || p.x < rect.x + mx || p.x > rect.x + rect.w - mx || p.y < rect.y + mt || p.y > rect.y + rect.h - mb) return false;
      }
      return true;
    };
    let lo = 6, hi = 1500;
    for (let i = 0; i < 30 && hi - lo > 0.05; i++) { const mid = (lo + hi) / 2; if (fits(mid)) hi = mid; else lo = mid; }
    Object.assign(view, save);
    return { fit: hi, ...target };
  }
  function refit(animate) {
    if (!W || !H) return;
    const { fit, cx, cz } = fitDistance();
    const target = { cx, cz, az: HOME.az, elev: HOME.elev, zoom: 1, fit };
    needsFit = false; fitted = true;
    if (animate && !motion.rm) tween = { from: { ...view }, to: target, t0: now, dur: 0.6 };
    else Object.assign(view, target);
  }
  function stepTween() {
    if (!tween) return;
    const k = easeInOut((now - tween.t0) / tween.dur);
    for (const key of ['cx', 'cz', 'az', 'elev', 'zoom', 'fit']) view[key] = tween.from[key] + (tween.to[key] - tween.from[key]) * k;
    if (k >= 1) tween = null;
  }

  // ---- size --------------------------------------------------------------------------------------------------
  function resize() {
    const r = host.getBoundingClientRect();
    const w = Math.round(r.width), h = Math.round(r.height);
    const want = quality >= 2 ? 1 : Math.min(window.devicePixelRatio || 1, MAX_DPR);
    if (w === W && h === H && want === dpr) return false;
    W = w; H = h; dpr = want;
    renderer.setPixelRatio(dpr);
    renderer.setSize(W, H, false);
    canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
    overlay.width = Math.round(W * dpr); overlay.height = Math.round(H * dpr);
    overlay.style.width = W + 'px'; overlay.style.height = H + 'px';
    post.setSize(canvas.width, canvas.height);
    dustMat.uniforms.uScale.value = 120 * dpr * (H / 900);
    needsFit = true;
    return true;
  }
  let sizeTick = 0;
  function setRect(next) {
    const changed = Math.abs(next.x - rect.x) + Math.abs(next.y - rect.y) + Math.abs(next.w - rect.w) + Math.abs(next.h - rect.h) > 0.5;
    rect = next;
    if (changed) { if (userMoved) { const keep = { ...view }; refit(false); Object.assign(view, { az: keep.az, elev: keep.elev, zoom: keep.zoom }); } else refit(fitted && !opening()); }
  }

  // ---- opening ---------------------------------------------------------------------------------------------------
  const opening = () => openingAt !== null && openingT < OPENING;
  function playOpening() {
    if (motion.rm || !effectsOn) { openingAt = null; openingT = OPENING; return false; }
    openingAt = now; openingT = 0; openingFrozen = null;
    return true;
  }
  function skipOpening() { if (opening()) { openingT = OPENING; openingAt = null; } }

  // ---- labels (HTML) -------------------------------------------------------------------------------------------
  const labelEls = new Map(), groupEls = new Map(), badgeEls = new Map();
  let hiddenCount = 0;
  const hubLabel = el('div', 'hr-core');
  const hubName = el('div', 'hr-name'), hubCount = el('div', 'hr-word');
  hubLabel.append(hubName, hubCount);
  labels.append(hubLabel);
  const reticle = el('div', 'h-reticle');
  reticle.innerHTML = '<i></i><i></i><i></i><i></i>';
  labels.append(reticle);
  const focusRing = el('div', 'h-focus');
  labels.append(focusRing);
  function el(tag, cls) { const x = document.createElement(tag); x.className = cls; return x; }
  function labelFor(key) {
    let rec = labelEls.get(key);
    if (rec) return rec;
    const root = el('div', 'hl');
    const title = el('div', 'hl-title'), row = el('div', 'hl-row');
    const icon = el('span', 'hl-icon'), word = el('span', 'hl-word'), time = el('span', 'hl-time');
    row.append(icon, word, time);
    root.append(title, row);
    labels.append(root);
    rec = { root, title, icon, word, time, glyph: null, text: '', last: '' };
    labelEls.set(key, rec);
    return rec;
  }
  function fillLabel(rec, e, typed = 1) {
    const t = textFor(e), st = STATE[e.state] || STATE.idle, look = LOOK[e.state] || LOOK.idle;
    const full = t.title || '';
    const shown = typed >= 1 ? full : full.slice(0, Math.ceil(full.length * typed)) + (typed > 0 ? '▍' : '');
    const sig = `${shown}|${st.word}|${look.c}|${typed >= 1}`;
    if (sig === rec.text) return;
    rec.text = sig;
    rec.root.dataset.c = look.c;
    rec.root.dataset.s = e.state;
    rec.root.dataset.tier = e.kind === 'sub' ? '1' : '';
    if (rec.glyph !== st.glyph) { rec.glyph = st.glyph; rec.icon.replaceChildren(glyph(st.glyph)); }
    rec.title.textContent = shown;
    rec.word.textContent = typed >= 1 ? st.word : '';
  }
  function groupFor(key) {
    let rec = groupEls.get(key);
    if (rec) return rec;
    const root = el('div', 'hg'), name = el('div', 'hg-name'), counts = el('div', 'hg-counts');
    root.append(name, counts);
    labels.append(root);
    rec = { root, name, counts, last: '' };
    groupEls.set(key, rec);
    return rec;
  }
  const screen = new Map();
  function computeScreen() {
    screen.clear();
    const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
    for (const [key, rec] of nodes) {
      const p = toScreen(rec.x, rec.coreY, rec.z);
      const q = toScreen(rec.x + right.x * rec.r * 1.15, rec.coreY, rec.z + right.z * rec.r * 1.15);
      const base = toScreen(rec.x, rec.padY, rec.z);
      screen.set(key, { x: p.x, y: p.y, r: Math.max(9, Math.hypot(q.x - p.x, q.y - p.y)), bx: base.x, by: base.y, behind: p.behind });
    }
    for (const [key, p] of platforms) { const s = toScreen(p.x, PAD_Y, p.z); screen.set('g:' + key, { x: s.x, y: s.y, r: 14, bx: s.x, by: s.y, platform: true }); }
  }
  function placeAll(fmtTime) {
    const blocks = [];
    // Hub label under the hub.
    const hp = toScreen(0, 0, 2.8), hc = toScreen(0, 0, 0);
    const hubBox = { x: hp.x - 52, y: hp.y, w: 104, h: 30 };
    hubLabel.style.transform = `translate(${hp.x.toFixed(1)}px,${hp.y.toFixed(1)}px) translate(-50%,0)`;
    hubLabel.classList.toggle('is-dim', !!lineage && false);
    const taken = [{ ...hubBox }];
    const hits = b => taken.some(o => b.x < o.x + o.w + 6 && o.x < b.x + b.w + 6 && b.y < o.y + o.h + 4 && o.y < b.y + b.h + 4);
    const wantedGroups = new Set();
    // Project names outside each platform, on the side away from the hub.
    const ordered = [...platforms.entries()].sort(([, a], [, b]) => (b.waiting || 0) - (a.waiting || 0) || a.angle - b.angle);
    for (const [key, p] of ordered) {
      wantedGroups.add(key);
      const rec = groupFor(key), meta = model.groups.find(x => x.key === key);
      const name = discreet ? textFor({ kind: 'group', groupKey: key }).group : key;
      const total = meta ? meta.sessions + meta.idleFolded : 0;
      const counts = meta ? [`${total} ${total === 1 ? 'session' : 'sessions'}`, meta.waiting ? `${meta.waiting} needs you` : '', meta.working ? `${meta.working} working` : '', meta.idleFolded ? `${meta.idleFolded} idle` : ''].filter(Boolean).join(' · ') : '';
      const sig = name + '|' + counts;
      if (rec.last !== sig) { rec.name.textContent = name; rec.counts.textContent = counts; rec.last = sig; }
      const lit = lineage && lineage.has('g:' + key);
      rec.root.classList.toggle('is-sel', !!lit);
      rec.root.classList.toggle('is-dim', !!lineage && !lit && !p.waiting);
      rec.root.dataset.wait = p.waiting ? '1' : '';
      const c = Math.cos(p.angle), s = Math.sin(p.angle);
      const anchor = toScreen(p.x + c * (p.R + 1.9), 0, p.z + s * (p.R + 1.9)), centre = toScreen(p.x, 0, p.z);
      let dx = anchor.x - centre.x, dy = anchor.y - centre.y; const dl = Math.hypot(dx, dy) || 1; dx /= dl; dy /= dl;
      const full = Math.max(name.length * 10 + 24, counts.length * 6.6 + 16), short = name.length * 10 + 24;
      const boxAt = (w, hh) => {
        let x, y;
        if (Math.abs(dy) >= Math.abs(dx) * 0.7) { x = anchor.x - w / 2; y = dy > 0 ? anchor.y + 2 : anchor.y - hh - 2; }
        else { y = anchor.y - hh / 2; x = dx > 0 ? anchor.x + 4 : anchor.x - w - 4; }
        return { x: clamp(x, rect.x + 4, rect.x + rect.w - w - 4), y: clamp(y, rect.y + 4, rect.y + rect.h - hh - 4), w, h: hh };
      };
      let pick = boxAt(full, 34), compact = false;
      if (hits(pick)) { compact = true; pick = boxAt(short, 16); }
      taken.push(pick);
      rec.counts.hidden = compact;
      rec.root.style.transform = `translate(${pick.x.toFixed(1)}px,${pick.y.toFixed(1)}px)`;
      rec.root.style.width = pick.w + 'px';
      rec.root.style.textAlign = '';
      const appear = platformAppear(p);
      rec.root.style.opacity = appear < 1 ? appear.toFixed(2) : '';
      blocks.push({ x: pick.x - rect.x, y: pick.y - rect.y, w: pick.w, h: pick.h });
    }
    for (const [key, rec] of groupEls) if (!wantedGroups.has(key)) { rec.root.remove(); groupEls.delete(key); }
    blocks.push({ x: hubBox.x - rect.x, y: hubBox.y - rect.y, w: hubBox.w, h: hubBox.h });
    void hc;
    // Node labels: the shared placement from layout.mjs, in scene-rectangle coordinates.
    const items = [];
    for (const key of model.visible) {
      const s = screen.get(key), e = model.byKey.get(key), rec = nodes.get(key);
      if (!s || !rec || s.behind) continue;
      const prio = key === selectedKey ? 0 : e.state === 'needs-you' ? 1 : e.tool && e.state === 'working' ? 2 : STATE[e.state]?.prio ?? 6;
      const t = textFor(e);
      items.push({ key, x: s.x - rect.x, y: s.y - rect.y, r: s.r, w: Math.min(204, Math.round(estimateLabelWidth(t.title, e.state) * 1.16)), prio,
        must: e.state === 'needs-you', selected: key === selectedKey, label: e.kind !== 'sat' && rec.appear > 0.6 });
    }
    const result = placeLabels(items, { w: rect.w, h: rect.h }, blocks);
    hiddenCount = result.hidden.length;
    const keep = new Set(result.placed.keys());
    for (const [key, rec] of labelEls) if (!keep.has(key)) rec.root.hidden = true;
    ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx2d.clearRect(0, 0, W, H);
    for (const [key, box] of result.placed) {
      const e = model.byKey.get(key), rec = labelFor(key), node = nodes.get(key), s = screen.get(key);
      const typed = opening() ? span(openingT, 1.55 + (node.typeDelay || 0), 2.15 + (node.typeDelay || 0)) : 1;
      fillLabel(rec, e, typed);
      rec.root.hidden = false;
      const op8 = typed > 0 ? 1 : 0;
      if (rec.op !== op8) { rec.root.style.opacity = op8 === 1 ? '' : '0'; rec.op = op8; }
      const x = box.x + rect.x, y = box.y + rect.y;
      const tr = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px)`;
      if (rec.last !== tr) { rec.root.style.transform = tr; rec.last = tr; }
      rec.root.style.width = box.w + 'px';
      rec.root.dataset.side = box.side;
      const dim = !!lineage && !lineage.has(key) && e.state !== 'needs-you';
      rec.root.classList.toggle('is-sel', key === selectedKey);
      rec.root.classList.toggle('is-hover', key === hoverKey);
      rec.root.classList.toggle('is-dim', dim);
      rec.root.classList.toggle('is-lit', !!lineage && lineage.has(key) && key !== selectedKey);
      const time = fmtTime(e);
      const recent = e.endedAt && (Date.now() - e.endedAt) < 15 * 60_000;
      const shownTime = typed >= 1 && (e.state === 'needs-you' || ((e.state === 'done' || e.state === 'sub-done') && recent)) ? time : '';
      if (rec.time.textContent !== shownTime) rec.time.textContent = shownTime;
      drawLeader(s, { x, y, w: box.w, h: 38 }, LOOK[e.state]?.c || 'arc', typed, dim);
    }
    for (const key of [...labelEls.keys()]) if (!nodes.has(key)) { labelEls.get(key).root.remove(); labelEls.delete(key); }
    // Folded groups: a "+n" chip on the dashed pad, at the end of its link.
    const sats = new Set();
    for (const key of model.visible) {
      const e = model.byKey.get(key), s = screen.get(key);
      if (e.kind !== 'sat' || !s) continue;
      sats.add(key);
      let b = badgeEls.get(key);
      if (!b) { b = el('div', 'h-badge'); labels.append(b); badgeEls.set(key, b); }
      const txt = e.folds === 'idle' ? `+${e.count} IDLE` : `+${e.count} DONE`;
      if (b.textContent !== txt) b.textContent = txt;
      b.dataset.f = e.folds;
      b.style.transform = `translate(${s.bx.toFixed(1)}px,${s.by.toFixed(1)}px) translate(-50%,-50%)`;
      b.style.opacity = String(nodes.get(key).appear * (lineage && !lineage.has(key) ? 0.35 : 1));
      b.classList.toggle('is-hover', key === hoverKey);
    }
    for (const [key, b] of badgeEls) if (!sats.has(key)) { b.remove(); badgeEls.delete(key); }
    const sel = selectedKey && screen.get(selectedKey);
    reticle.hidden = !sel;
    if (sel) { const size = Math.max(36, sel.r * 2.6); reticle.style.transform = `translate(${sel.x.toFixed(1)}px,${sel.y.toFixed(1)}px) translate(-50%,-50%)`; reticle.style.width = reticle.style.height = size + 'px'; }
    const foc = focusKey && screen.get(focusKey);
    focusRing.hidden = !foc;
    if (foc) { const size = Math.max(30, foc.r * 2.2); focusRing.style.transform = `translate(${foc.x.toFixed(1)}px,${foc.y.toFixed(1)}px) translate(-50%,-50%)`; focusRing.style.width = focusRing.style.height = size + 'px'; }
  }
  const CSS_COL = { arc: '41,230,255', amber: '255,181,71', alert: '255,77,94', ok: '77,255,166', agent: '178,140,255', dim: '109,130,150' };
  function drawLeader(s, box, c, typed, dim) {
    const inside = s.x >= box.x && s.x <= box.x + box.w;
    const anchorX = s.x < box.x ? box.x : s.x > box.x + box.w ? box.x + box.w : s.x;
    const anchorY = inside ? (s.y < box.y ? box.y : box.y + box.h) : box.y + 13;
    const dx = anchorX - s.x, dy = anchorY - s.y, d = Math.hypot(dx, dy);
    if (d < s.r * 0.9 + 4) return;
    const sx = s.x + dx / d * (s.r * 0.55), sy = s.y + dy / d * (s.r * 0.55);
    ctx2d.strokeStyle = `rgba(${CSS_COL[c]},${(dim ? 0.15 : 0.55) * typed})`;
    ctx2d.lineWidth = 1;
    ctx2d.beginPath();
    ctx2d.moveTo(sx, sy);
    const ex = anchorX - Math.sign(dx || 1) * Math.min(10, Math.abs(dx) * 0.4);
    ctx2d.lineTo(ex, anchorY);
    ctx2d.lineTo(anchorX, anchorY);
    ctx2d.stroke();
    ctx2d.fillStyle = `rgba(${CSS_COL[c]},${(dim ? 0.25 : 0.9) * typed})`;
    ctx2d.fillRect(sx - 1.5, sy - 1.5, 3, 3);
  }

  // ---- frame ---------------------------------------------------------------------------------------------------
  let rafId = 0, running = true, frames = 0, lastFrame = 0;
  let focusKey = null;
  const samples = [];
  const seg = { update: [], render: [], labels: [] };
  const cpu = [];
  let recording = null;
  let fmtTime = () => '';
  let onFrame = null;
  const platformAppear = p => opening() ? ease(span(openingT, 0.55 + (p.order || 0) * 0.09, 1.15 + (p.order || 0) * 0.09)) : 1;

  function frame(time) {
    rafId = 0;
    if (!running || document.hidden) return;
    const started = performance.now();
    if (lastFrame) { const dt = time - lastFrame; samples.push(dt); if (samples.length > 240) samples.shift(); if (recording) recording.intervals.push(dt); }
    lastFrame = time;
    const prevNow = now;
    now = (performance.now() - t0) / 1000;
    const dt = Math.min(0.1, now - prevNow);
    if (openingAt !== null) {
      openingT = openingFrozen ?? (now - openingAt);
      if (openingT >= OPENING && openingFrozen === null) { openingAt = null; openingT = OPENING; }
    }
    resize();
    if (!W || !H || !model) { schedule(); return; }
    if (needsFit && !userMoved) refit(fitted && !opening());
    stepTween();
    computeLineage();
    const ambient = effectsOn && !motion.rm;
    const at = ambient ? now : 0;
    const op = opening() ? openingT : OPENING;

    parallax.x += (parallax.tx - parallax.x) * Math.min(1, dt * 2.5);
    parallax.y += (parallax.ty - parallax.y) * Math.min(1, dt * 2.5);
    if (ambient && !recording?.manual) { drift.az = Math.sin(at * TAU / 48) * 5 + parallax.x * 2.2; drift.elev = Math.sin(at * TAU / 33) * 2 - parallax.y * 1.4; drift.dist = Math.sin(at * TAU / 27) * 0.015; }
    else { drift.az = drift.elev = drift.dist = 0; }
    const fly = 1 - easeInOut(span(op, 0, OPENING));
    const az = view.az + drift.az + (userMoved ? 0 : -30 * fly);
    const elev = view.elev + drift.elev + (userMoved ? 0 : 24 * fly);
    const dist = view.fit / view.zoom * (1 + drift.dist + 0.55 * fly);
    applyCamera(dist, az, elev);

    const fu = floorMat.uniforms;
    fu.uTime.value = at;
    fu.uSweep.value = ambient ? (now * TAU / 8) % TAU : 0;
    fu.uSweepOn.value = ambient ? (opening() ? span(op, 1.9, OPENING) : 1) : 0;
    fu.uOrbit.value = world?.orbit?.radius || 10;
    fu.uReveal.value = opening() ? ease(span(op, 0, 1.1)) * 110 : 400;
    fu.uEdge.value = opening() ? (1 - span(op, 0.9, 1.4)) : 0;
    const b = world?.bounds || { minX: -10, maxX: 10, minZ: -10, maxZ: 10 };
    fu.uFocus.value.set((b.minX + b.maxX) / 2, (b.minZ + b.maxZ) / 2, Math.max(50, (b.maxX - b.minX) * 1.3));
    const scanK = span(op, 0.95, 1.85);
    const scanZ = b.minZ - 6 + (b.maxZ - b.minZ + 12) * easeInOut(scanK);
    fu.uScanOn.value = opening() && scanK > 0 && scanK < 1 ? Math.sin(scanK * Math.PI) : 0;
    fu.uScanZ.value = scanZ;
    const litGroup = lineage ? [...platforms.keys()].find(k => lineage.has('g:' + k)) : null;
    const lp = litGroup && platforms.get(litGroup);
    fu.uSel.value.set(lp ? lp.x : 0, lp ? lp.z : 0, lp ? lp.R : 0);

    dustMat.uniforms.uTime.value = now;
    dustMat.uniforms.uMove.value = ambient ? 1 : 0;
    dust.visible = quality < 3 && !OFF.has('dust');
    dustMat.uniforms.uOpacity.value = 0.4 * (opening() ? span(op, 0.4, 1.6) : 1);

    // Hub.
    const anyWait = model.entities.some(e => e.state === 'needs-you');
    const ignite = opening() ? span(op, 0.12, 0.7) : 1;
    const spinBoost = opening() ? 1 + 14 * (1 - ease(span(op, 0.15, 1.6))) : 1;
    const rs = (ambient || opening() ? 1 : 0) * dt * spinBoost;
    reactor.arcsA.rotation.y += rs * 0.18;
    reactor.arcsB.rotation.y -= rs * 0.11;
    reactor.coil.rotation.y += rs * 0.45;
    reactor.gimbalA.rotation.y -= rs * 0.3;
    reactor.gimbalB.rotation.x += rs * 0.22;
    reactor.ico.rotation.y += rs * 0.5; reactor.ico.rotation.x += rs * 0.2;
    const heartbeat = ambient ? Math.max(0, Math.sin(now * TAU / 5)) ** 12 * 0.35 : 0;
    const breathe = anyWait && !motion.rm ? 0.5 + 0.5 * Math.sin(now * TAU / 1.6) : anyWait ? 1 : 0;
    reactor.coilMat.color.set(anyWait ? HEX.alert : HEX.arc).multiplyScalar(anyWait ? 0.8 + 0.6 * breathe : 1.0);
    const flare = opening() ? Math.max(0, 1 - Math.abs(op - 0.42) / 0.3) : 0;
    reactor.heart.scale.setScalar(1.8 * (0.2 + 0.8 * ease(ignite)) * (1 + heartbeat + flare * 1.6));
    reactor.aura.scale.setScalar(8 * (0.3 + 0.7 * ease(ignite)) * (1 + flare * 0.8));
    reactor.core.scale.setScalar(0.4 + 0.6 * ease(ignite));
    reactor.floorG.scale.setScalar(0.3 + 0.7 * ease(span(op, 0.05, 0.6)));
    for (const mat of reactor.mats) {
      const base = mat.userData.base ?? 1;
      if (mat.uniforms?.uOpacity) { mat.uniforms.uOpacity.value = base * ease(ignite); mat.uniforms.uTime.value = now; }
      else mat.opacity = base * ease(ignite);
    }
    const orbitK = opening() ? span(op, 0.4, 1.0) : 1;
    orbitMats.track.opacity = 0.55 * orbitK; orbitMats.ticks.opacity = 0.4 * orbitK; orbitMats.guide.opacity = 0.22 * orbitK * (lineage ? 0.5 : 1);
    orbitG.scale.setScalar(0.8 + 0.2 * ease(orbitK));

    // Platforms.
    let order = 0;
    for (const p of [...platforms.values()].sort((a, c) => (world.groups.get(a.key)?.index ?? 0) - (world.groups.get(c.key)?.index ?? 0))) {
      p.order = order++;
      p.x += (p.tx - p.x) * Math.min(1, dt * 5); p.z += (p.tz - p.z) * Math.min(1, dt * 5);
      p.group.position.set(p.x, 0, p.z);
      const appear = platformAppear(p);
      const lit = lineage && lineage.has('g:' + p.key), dim = lineage && !lit ? 0.35 : 1;
      p.group.scale.setScalar(0.8 + 0.2 * appear);
      p.arcs.rotation.y += (ambient || opening() ? 1 : 0) * dt * (lit ? 0.45 : 0.12) * (opening() ? 1 + 10 * (1 - appear) : 1);
      p.emitterTicks.rotation.y -= (ambient ? 1 : 0) * dt * 0.6;
      for (const mat of p.mats) {
        const base = mat.userData.base ?? 1;
        const v = base * appear * dim * (lit ? 1.6 : 1);
        if (mat.uniforms?.uOpacity) mat.uniforms.uOpacity.value = v; else mat.opacity = Math.min(1, v);
      }
      p.edgeMat.opacity = lit ? 0.6 * appear : 0;
      p.tierMat.opacity = 0.3 * appear * dim * (opening() ? span(op, 1.5, 2.0) : 1);
    }

    // Nodes.
    let idx = 0;
    for (const [key, rec] of nodes) {
      rec.x += (rec.tx - rec.x) * Math.min(1, dt * 6);
      rec.z += (rec.tz - rec.z) * Math.min(1, dt * 6);
      rec.group.position.set(rec.x, 0, rec.z);
      const e = rec.e, look = rec.look;
      let appear;
      if (opening()) appear = openingT < 1.0 ? 0 : span(scanZ, rec.z - 1.5, rec.z + 2.5) * (rec.raised ? span(op, 1.45, 1.9) : 1);
      else appear = span(now, rec.born, rec.born + 0.5);
      const flicker = appear > 0 && appear < 1 ? (Math.sin(now * 90 + idx) > 0 ? 1 : 0.35) : 1;
      rec.appear = appear;
      rec.typeDelay = Math.min(0.3, idx * 0.012);
      idx++;
      const wait = e.state === 'needs-you';
      const dim = !lineage || lineage.has(key) ? 1 : wait ? 0.7 : 0.22;
      const sweepPing = ambient ? sweepHit(rec.x, rec.z, now) : 0;
      rec.flash = Math.max(0, rec.flash - dt / 1.4);
      const breatheN = wait ? (motion.rm ? 1 : 0.55 + 0.45 * Math.sin(now * TAU / 1.6)) : 1;
      const k = look.k * appear * flicker * dim * (wait ? 0.75 + 0.5 * breatheN : 1) * (1 + sweepPing * 0.5 + rec.flash * 1.2) * (key === hoverKey ? 1.3 : 1) * (key === selectedKey ? 1.25 : 1);
      for (const mat of rec.mats) {
        const base = mat.userData.base ?? 1;
        if (mat.uniforms?.uOpacity) mat.uniforms.uOpacity.value = base * k;
        else mat.opacity = Math.min(1, base * k);
      }
      if (rec.flash > 0) rec.glow.material.color.copy(colorOf(look.c)).lerp(colorOf('ok'), rec.flash);
      rec.group.scale.setScalar(1);
      const grow = 0.6 + 0.4 * ease(appear);
      for (const o of [rec.crystal, rec.face]) o.scale.setScalar(look.cs * grow);
      rec.crystal.rotation.y = rec.face.rotation.y = (rec.spin += dt * (ambient ? 0.6 : 0));
      const bob = ambient ? Math.sin(now * 1.3 + idx * 1.7) * 0.06 : 0;
      rec.crystal.position.y = rec.face.position.y = rec.glow.position.y = rec.coreY + bob;
      if (rec.spinner.visible) rec.spinner.rotation.y -= dt * (motion.rm ? 0 : 3.2);
      if (wait) {
        rec.beamMat.uniforms.uTime.value = now;
        const cyc = motion.rm ? 0.35 : (now % 1.6) / 1.6, cyc2 = motion.rm ? 0.7 : ((now + 0.8) % 1.6) / 1.6;
        rec.ping.scale.setScalar(rec.r * (1.15 + cyc * 1.9)); rec.ping.material.opacity = (1 - cyc) * 0.85 * appear * dim;
        rec.ping2.scale.setScalar(rec.r * (1.15 + cyc2 * 1.9)); rec.ping2.material.opacity = (1 - cyc2) * 0.85 * appear * dim;
      }
    }

    // Links: widths in screen px, pulses on active links, the lineage lit and the rest dimmed.
    const res = { x: W * dpr, y: H * dpr };
    for (const l of links.values()) {
      const u = l.mat.uniforms;
      u.uRes.value.set(res.x, res.y);
      u.uTime.value = now;
      const inLin = !lineage || (lineage.has(l.from) && lineage.has(l.to));
      const toNode = nodes.get(l.to);
      const st = l.state;
      let active = false, base = 0.75;
      if (l.kind === 'hub') { const p = platforms.get(l.to.slice(2)); active = !!(p && (p.working || p.waiting)); base = 0.85; }
      else if (l.kind === 'member') { active = st === 'working' || st === 'needs-you' || st === 'agents'; base = st === 'idle' ? 0.75 : st === 'ended' ? 0.35 : 1; }
      else if (l.kind === 'delegation') { active = st === 'sub'; base = st === 'sub-done' ? 0.5 : 0.9; }
      else if (l.kind === 'chip') { base = 0.6; }
      else if (l.kind === 'shell') { active = true; base = 0.7; }
      u.uFlow.value = active && !motion.rm ? 1 : 0;
      u.uSpeed.value = st === 'needs-you' ? 0.9 : 0.55;
      const lit = lineage && inLin;
      const appear = l.kind === 'hub' ? (opening() ? span(op, 0.5, 1.1) : 1) : (toNode ? toNode.appear : 1);
      u.uGrow.value = l.kind === 'hub' && opening() ? ease(span(op, 0.5 + (platforms.get(l.to.slice(2))?.order || 0) * 0.09, 1.05 + (platforms.get(l.to.slice(2))?.order || 0) * 0.09)) : 1;
      u.uOpacity.value = base * appear * (lineage ? (inLin ? 1.25 : (st === 'needs-you' ? 0.6 : 0.14)) : 1);
      u.uWidth.value = l.mat.userData.width * dpr * (lit ? 1.45 : 1);
    }
    updateEffects();

    const tA = performance.now();
    if (OFF.size) { floor.visible = !OFF.has('floor'); for (const r of nodes.values()) r.pool.visible = !OFF.has('pools'); for (const p of platforms.values()) p.fill.visible = !OFF.has('fill'); }
    const bloomFlash = opening() ? Math.max(0, 1 - Math.abs(op - 0.4) / 0.25) * 0.1 : 0;
    post.render(scene, camera, { time: now, strength: 1.2, flash: bloomFlash, effects: ambient });
    frames++;
    const tB = performance.now();

    computeScreen();
    placeAll(fmtTime);
    const count = model.entities.filter(e => e.state === 'working' || e.state === 'needs-you' || e.state === 'sub').length;
    hubName.textContent = 'THIS PC';
    const c = opening() ? Math.round(count * ease(span(op, 0.6, 1.6))) : count;
    hubCount.textContent = `${c} AGENTS WORKING`;
    hubLabel.dataset.wait = anyWait ? '1' : '';
    hubLabel.style.opacity = String(ease(span(op, 0.5, 1.2)));
    const tC = performance.now();
    seg.update.push(tA - started); seg.render.push(tB - tA); seg.labels.push(tC - tB);
    for (const l of Object.values(seg)) if (l.length > 240) l.shift();
    cpu.push(tC - started); if (cpu.length > 240) cpu.shift();
    if (recording) recording.cpu.push(tC - started);
    autoQuality();
    if (onFrame) onFrame({ opening: opening(), t: openingT });
    schedule();
  }
  function updateEffects() {
    for (let i = effects.length - 1; i >= 0; i--) {
      const fx = effects[i], k = (now - fx.t0) / fx.dur;
      const gone = fx.kind === 'return' ? !links.has(fx.target.key) : !nodes.has(fx.target.key);
      if (k >= 1 || gone) {
        scene.remove(fx.obj); fx.mat.dispose(); effects.splice(i, 1);
        if (fx.kind === 'return' && k >= 1) { const parent = nodes.get(fx.target.from); if (parent) { parent.flash = 0.8; addEffect('ring', parent, HEX.ok, 0.9); } }
        continue;
      }
      if (fx.kind === 'return') { fx.obj.position.copy(pointOn(fx.target, 1 - ease(k))); fx.mat.opacity = 1; }
      else {
        const n = fx.target;
        fx.obj.position.set(n.x, n.padY + 0.02, n.z);
        fx.obj.scale.setScalar(n.r * (fx.kind === 'ring' ? 1 + ease(k) * 3.2 : 1 + ease(k) * 1.4));
        fx.mat.opacity = (1 - k) * (fx.kind === 'ring' ? 1 : 0.6);
      }
    }
  }
  function sweepHit(x, z, t) {
    const sweep = (t * TAU / 8) % TAU;
    let a = Math.atan2(z, x); if (a < 0) a += TAU;
    const behind = ((sweep - a) % TAU + TAU) % TAU;
    return behind < 0.5 ? (1 - behind / 0.5) : 0;
  }
  function schedule() { if (!rafId && running) rafId = requestAnimationFrame(frame); }

  let qualityCheckAt = 0;
  function autoQuality() {
    if (qualityMode !== 'auto' || recording || opening() || now < 3) return;
    if (now - qualityCheckAt < 2) return;
    qualityCheckAt = now;
    const p = pct(samples.slice(-90), 0.95);
    if (p > 34 && quality < 3) setQuality(quality + 1);   // the 33 ms budget, past the 2-vsync line
  }
  function setQuality(level) { quality = clamp(level, 0, 3); post.setQuality(Math.min(2, quality)); resize(); }

  // ---- pointer -----------------------------------------------------------------------------------------------------
  const pointers = new Map();
  let drag = null;
  const ac = new AbortController();
  const on = (t, type, fn, o) => t.addEventListener(type, fn, { ...o, signal: ac.signal });
  const localPt = ev => { const r = host.getBoundingClientRect(); return { x: ev.clientX - r.left, y: ev.clientY - r.top }; };
  function pick(x, y) {
    let best = null, bestD = Infinity;
    for (const [key, s] of screen) {
      const d = Math.min(Math.hypot(s.x - x, s.y - y), Math.hypot(s.bx - x, s.by - y));
      const reach = s.platform ? 18 : Math.max(22, s.r * 1.3);
      if (d <= reach && d < bestD) { best = key; bestD = d; }
    }
    return best;
  }
  on(host, 'pointerdown', ev => {
    if (ev.button > 0) return;
    pointers.set(ev.pointerId, localPt(ev));
    try { host.setPointerCapture(ev.pointerId); } catch { /* optional */ }
    drag = { id: ev.pointerId, sx: ev.clientX, sy: ev.clientY, lx: ev.clientX, ly: ev.clientY, moved: false };
  });
  on(host, 'pointermove', ev => {
    const p = localPt(ev);
    parallax.tx = clamp((p.x - W / 2) / (W / 2), -1, 1); parallax.ty = clamp((p.y - H / 2) / (H / 2), -1, 1);
    if (drag && drag.id === ev.pointerId) {
      const dx = ev.clientX - drag.lx, dy = ev.clientY - drag.ly;
      if (!drag.moved && Math.hypot(ev.clientX - drag.sx, ev.clientY - drag.sy) >= 6) drag.moved = true;
      if (drag.moved) { tween = null; userMoved = true; view.az = clamp(view.az - dx * 0.3, -AZ_LIMIT, AZ_LIMIT); view.elev = clamp(view.elev + dy * 0.25, ELEV.min, ELEV.max); }
      drag.lx = ev.clientX; drag.ly = ev.clientY;
    } else if (ev.pointerType === 'mouse') {
      const k = pick(p.x, p.y);
      if (k !== hoverKey) { hoverKey = k; host.style.cursor = k ? 'pointer' : ''; }
    }
  });
  on(host, 'pointerleave', () => { hoverKey = null; });
  const end = (ev, cancelled) => {
    if (!pointers.has(ev.pointerId)) return;
    pointers.delete(ev.pointerId);
    const was = drag && drag.id === ev.pointerId ? drag : null;
    drag = null;
    if (was && !was.moved && !cancelled) { const p = localPt(ev); const k = pick(p.x, p.y); onPick(k && !k.startsWith('g:') ? k : null); }
  };
  on(host, 'pointerup', ev => end(ev, false));
  on(host, 'pointercancel', ev => end(ev, true));
  on(host, 'wheel', ev => { ev.preventDefault(); tween = null; userMoved = true; view.zoom = clamp(view.zoom * Math.exp(-ev.deltaY * 0.0015), ZOOM.min, ZOOM.max); }, { passive: false });
  on(document, 'visibilitychange', () => { if (!document.hidden) { lastFrame = 0; schedule(); } });
  on(canvas, 'webglcontextlost', ev => { ev.preventDefault(); running = false; });

  const pct = (list, q) => { if (!list.length) return 0; const s = list.slice().sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
  const summary = list => ({ n: list.length, over33: +(list.filter(x => x > 34).length / Math.max(1, list.length) * 100).toFixed(1), mean: +(list.reduce((a, b) => a + b, 0) / Math.max(1, list.length)).toFixed(2),
    p50: +pct(list, 0.5).toFixed(2), p95: +pct(list, 0.95).toFixed(2), p99: +pct(list, 0.99).toFixed(2), max: +Math.max(0, ...list).toFixed(2) });
  let rendererName = null;
  function glRenderer() {
    if (rendererName) return rendererName;
    try { const gl = renderer.getContext(), ext = gl.getExtension('WEBGL_debug_renderer_info'); rendererName = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER); return rendererName; } catch { return null; }
  }
  /** Screen size of the hub's outer ring (px), for the round-2 before/after note. */
  function hubFootprint() {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    const r = 6.3 * HUB_SCALE;
    for (let i = 0; i < 32; i++) { const a = i / 32 * TAU, p = toScreen(Math.cos(a) * r, 0, Math.sin(a) * r); minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y); }
    return { worldRadius: +r.toFixed(2), px: [Math.round(maxX - minX), Math.round(maxY - minY)], frameShare: +(((maxX - minX) * (maxY - minY)) / (rect.w * rect.h) * 100).toFixed(2) };
  }

  resize();
  schedule();

  return {
    setModel, pulse, packet, setRect, playOpening, skipOpening, opening,
    setOpeningTime(t) { openingAt = now; openingFrozen = t; openingT = t; },
    releaseOpening() { openingFrozen = null; openingAt = null; openingT = OPENING; },
    setSelected(key) { selectedKey = key; lineageKey = undefined; },
    setHover(key) { hoverKey = key; },
    setFocus(key) { focusKey = key; },
    setDiscreet(on) { discreet = on; for (const rec of labelEls.values()) rec.text = ''; for (const rec of groupEls.values()) rec.last = ''; },
    setEffects(on) { effectsOn = on; if (!on) skipOpening(); },
    setTimeFormatter(fn) { fmtTime = fn; },
    setQualityMode(mode) { qualityMode = mode; if (mode !== 'auto') setQuality(Number(mode)); },
    onFrame(fn) { onFrame = fn; },
    reset() { userMoved = false; tween = null; refit(true); },
    orbitBy(daz, delev) { tween = null; userMoved = true; view.az = clamp(view.az + daz, -AZ_LIMIT, AZ_LIMIT); view.elev = clamp(view.elev + delev, ELEV.min, ELEV.max); },
    zoomBy(f) { tween = null; userMoved = true; view.zoom = clamp(view.zoom * f, ZOOM.min, ZOOM.max); },
    screenOf: key => screen.get(key) || null,
    viewInfo: () => ({ view: { ...view }, interval: summary(samples), quality }),
    hubFootprint,
    async benchOrbit(seconds = 8) {
      const saved = { ...view, userMoved };
      recording = { intervals: [], cpu: [], manual: true };
      userMoved = true; tween = null;
      const start = performance.now();
      await new Promise(resolve => {
        const step = () => {
          const k = (performance.now() - start) / 1000;
          view.az = Math.sin(k * TAU / 4) * 55;
          view.elev = HOME.elev + Math.sin(k * TAU / 3) * 18;
          view.zoom = 1 + Math.sin(k * TAU / 5) * 0.25;
          if (k < seconds) requestAnimationFrame(step); else resolve();
        };
        requestAnimationFrame(step);
      });
      const out = { intervalMs: summary(recording.intervals.slice(5)), cpuMs: summary(recording.cpu.slice(5)) };
      recording = null;
      Object.assign(view, saved); userMoved = saved.userMoved;
      return out;
    },
    startRecording() { recording = { intervals: [], cpu: [], manual: false }; },
    stopRecording() { const r = recording; recording = null; return r ? { intervalMs: summary(r.intervals.slice(3)), cpuMs: summary(r.cpu.slice(3)) } : null; },
    stats: () => ({ frames, quality, qualityMode, dpr, size: [W, H], post: post.info(), renderer: glRenderer(), calls: renderer.info.render.calls, triangles: renderer.info.render.triangles,
      geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures, programs: renderer.info.programs?.length ?? 0,
      nodes: nodes.size, platforms: platforms.size, links: links.size, hiddenLabels: hiddenCount, opening: opening(), interval: summary(samples), cpu: summary(cpu),
      seg: { update: summary(seg.update), render: summary(seg.render), labels: summary(seg.labels) }, view: { ...view }, hub: hubFootprint(), orbit: world?.orbit }),
    dispose() {
      running = false; if (rafId) cancelAnimationFrame(rafId); ac.abort();
      for (const rec of nodes.values()) dropNode(rec);
      for (const rec of platforms.values()) dropPlatform(rec);
      for (const l of links.values()) { l.mesh.geometry.dispose(); l.mat.dispose(); }
      for (const fx of effects) fx.mat.dispose();
      orbitGeos.forEach(g => g.dispose());
      disposables.forEach(x => x.dispose?.());
      post.dispose(); renderer.dispose(); canvas.remove();
    },
  };
}

function makeGlowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.08, 'rgba(255,255,255,0.9)');
  grad.addColorStop(0.22, 'rgba(255,255,255,0.32)');
  grad.addColorStop(0.5, 'rgba(255,255,255,0.08)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}
