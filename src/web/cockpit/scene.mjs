// Cockpit 3D scene. `mountScene(host, {store, actions, motion, signal}) => close`, lazy-loaded by the shell.
//
// - The store projection (projection.mjs) and the keyed layout (layout.mjs) are pure; this module only draws them.
// - Three.js is imported on demand from ../vendor/three/, never statically, so a missing or broken vendor file leaves
//   the HTML list, selection and exit working (fallback mode with an explicit Retry).
// - Labels, the list and the status banner are HTML text nodes. The canvas is aria-hidden; the list is the keyboard
//   and screen reader path and calls the same selection callback as a pointer pick.
// - Ambient motion runs at a lower cadence while visible. Opening and camera motion use display frames.
// - Every GPU resource and callback goes on a disposal stack, so closing (or losing the context, or a failed start)
//   releases exactly what was created.
import { h, setAttr, show, txt } from '../components/dom.mjs';
import { fmtDur } from '../components/format.mjs';
import { glyph, icon } from '../components/status.mjs';
import { ORBIT, createLayout, estimateLabelWidth, placeLabels, platformRadius, slotCapacity, slotOffset } from './layout.mjs';
import { LIMIT_WARN_PCT, STATE, shownState, accessibleName, diffModels, entityKey, projectSnapshot, projectVitals, resetText } from './projection.mjs';
import { createPost } from './post.mjs';

export const VENDOR_URL = '../vendor/three/three.module.min.js';
const defaultLoader = () => import('../vendor/three/three.module.min.js');

const TAU = Math.PI * 2;
const HEX = { arc: 0x29e6ff, amber: 0xffb547, alert: 0xff4d5e, ok: 0x4dffa6, agent: 0xb28cff, dim: 0x6d8296, ink: 0xd6f3ff };
const OPENING = 2.4;                       // seconds; V2 allows 2.5
const HOME = { elev: 52, az: 0 };
const FOV = 30;
const ELEV = { min: 20, max: 80 }, AZ_LIMIT = 80, ZOOM = { min: 0.55, max: 3.2 };
const MAX_DPR = 1.25;                      // measured in round 1: 1.5 sits on the 33 ms line on the Iris Xe
const HUB_SCALE = 0.34;                    // round 2: the hub at a third of its round-1 size (outer ring 6.3 -> 2.1)
const PAD_Y = 0.06;                        // platform surface
const ease = k => 1 - (1 - clamp(k, 0, 1)) ** 3;
const easeInOut = k => { k = clamp(k, 0, 1); return k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2; };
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
  'sub-asleep': { c: 'dim', k: 0.45, r: 0.66, cs: 0.75 },
  'sub-stopped': { c: 'dim', k: 0.45, r: 0.66, cs: 0.75 },
  'sub-failed': { c: 'alert', k: 0.65, r: 0.66, cs: 0.75 },
  sat: { c: 'arc', k: 0.55, r: 0.85, cs: 0 },
};
// Link styles: width in CSS px, style 0 solid / 1 dashed double rail.
const LINK = {
  hub: { w: 5, style: 0 }, member: { w: 3.2, style: 0 }, chip: { w: 2.2, style: 1 },
  delegation: { w: 2.4, style: 0 }, shell: { w: 3.4, style: 1 },
};

const DRAG_PX = 6, DRAG_TOUCH_PX = 10, HIT_RADIUS = 22;
const MAX_LABELS = 80;
const ORBIT_BUDGET_MS = 33;
const AMBIENT_FRAME_MS = 1000 / 24;
const AMBIENT_BUDGET_MS = 1000 / 16;
const ORBIT_SETTLE_MS = 120;
// The hub's instruments (P2-04, V8): two floor gauges and the satellites, all inside ORBIT.hubClear (5.2).
const GAUGE = { five: { r: 2.85, w: 0.13 }, week: { r: 3.4, w: 0.09 } };
const GAUGE_SEG = 120;
const GAUGE_START = -Math.PI / 2;          // the far side of the hub: 12 o'clock from the home camera, filling clockwise
const SAT = { r: 4.45, y: 0.75, max: 6, spread: 0.62, clear: 0.42 };
const HUB_FOCUS_DIST = 30;                 // camera distance when the Vitals button focuses the hub
const HUB_FOCUS_SHIFT = 4.5;               // look right of the hub, so the hub sits left of centre and the readout fits beside it

/** LIFO stack of cleanups. `run()` is safe to call twice and keeps going when one cleanup throws. */
export function createDisposer() {
  const stack = [];
  let ran = false;
  return {
    add(fn) { if (ran) { try { fn(); } catch { /* already closed */ } return fn; } stack.push(fn); return fn; },
    run() {
      ran = true;
      const errors = [];
      while (stack.length) { try { stack.pop()(); } catch (error) { errors.push(error); } }
      return errors;
    },
    get size() { return stack.length; },
    get done() { return ran; },
  };
}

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
  // The floor keeps a calm disc only; no ring marks the orbit radius (P2-03).
  float band = smoothstep(uOrbit, 0.0, r) * 0.012;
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
in vec3 aPrev; in vec3 aNext; in vec3 aColor; in vec3 aStyle;
in float aSide; in float aU; in float aProgress;
in vec4 aAppearance; in vec4 aShift;
uniform vec2 uRes; uniform float uDpr;
out float vU; out float vSide;
flat out vec3 vColor; flat out vec3 vStyle; flat out vec4 vAppearance;
void main() {
  mat4 mvp = projectionMatrix * modelViewMatrix;
  vec2 delta = mix(aShift.xy, aShift.zw, aProgress);
  vec3 shift = vec3(delta.x, 0.0, delta.y);
  vec4 c = mvp * vec4(position + shift, 1.0);
  vec4 p = mvp * vec4(aPrev + shift, 1.0), n = mvp * vec4(aNext + shift, 1.0);
  vec2 d = (n.xy / n.w - p.xy / p.w) * uRes;
  if (dot(d, d) < 1e-8) d = vec2(1.0, 0.0);
  d = normalize(d);
  c.xy += vec2(-d.y, d.x) * aSide * aAppearance.y * uDpr / uRes * c.w;
  vU = aU; vSide = aSide;
  vColor = aColor; vStyle = aStyle; vAppearance = aAppearance;
  gl_Position = c;
}`;
const FAT_FRAG = /* glsl */`
precision highp float;
in float vU; in float vSide; out vec4 outColor;
flat in vec3 vColor; flat in vec3 vStyle; flat in vec4 vAppearance;
uniform float uTime;
void main() {
  if (vU > vAppearance.w) discard;
  float distance = vU * vStyle.x, flow = vAppearance.z;
  float s = abs(vSide);
  float a;
  if (vStyle.z > 0.5) {
    // Dashed double rail: shell links and folded chips.
    float rail = smoothstep(0.3, 0.45, s) * (1.0 - smoothstep(0.78, 1.0, s));
    float dash = step(0.42, fract(distance / 0.9 - uTime * 0.4 * flow));
    a = rail * dash;
  } else {
    float core = 1.0 - s;
    a = (0.3 + 0.7 * core * core) * (1.0 - smoothstep(0.8, 1.0, s));
  }
  float pulse = flow * pow(smoothstep(0.7, 1.0, fract(distance / 3.0 - uTime * vStyle.y)), 2.0);
  float ends = smoothstep(0.0, 0.03, vU) * smoothstep(1.0, 0.97, vU);
  outColor = vec4(vColor * a * (0.6 + 1.7 * pulse) * vAppearance.x * (0.4 + 0.6 * ends), 1.0);
}`;

function summarize(list) {
  if (!list.length) return null;
  const sorted = list.slice().sort((a, b) => a - b), at = q => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  return { n: sorted.length, p50: +at(0.5).toFixed(2), p95: +at(0.95).toFixed(2), max: +sorted[sorted.length - 1].toFixed(2) };
}
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const rad = deg => deg * Math.PI / 180;
let sceneSeq = 0;

export function mountScene(host, options = {}) {
  const { store, actions = {}, motion = null, signal = null, loadThree = defaultLoader } = options;
  const uid = 'cs' + (++sceneSeq);
  const life = createDisposer();
  let gfx = createDisposer();
  let closed = false;

  // ---- state ----------------------------------------------------------------------------------------------------
  let mode = 'loading';            // loading | 3d | fallback
  let generation = 0;              // bumped by every graphics start attempt, close and retry
  const expanded = new Set();
  const layout = createLayout();
  let model = null, world = null;
  let project = null;
  let selected = null;             // {sessionId, agentId} | null (kept when the entity expires)
  let focusKey = null;
  let discreet = false;
  let vitals = null, vitalsSig = '', hubFocus = false;
  const hubListeners = new Set();
  let pending = 0;
  let localAtSnapshot = Date.now();
  let lastOrderSig = '', lastProjectSig = '';
  const stats = { frames: 0, requested: 0, hiddenSkips: 0, starts: 0, failures: 0, contextLoss: 0, selects: 0, dataEvents: 0, quietEvents: 0 };
  let lastGfx = null;              // numbers captured when the graphics side was disposed
  const aliases = { session: new Map(), agent: new Map(), project: new Map() };

  // ---- DOM ------------------------------------------------------------------------------------------------------
  const canvasHost = h('div', { class: 'cs-canvas', 'aria-hidden': 'true' });
  const labelLayer = h('div', { class: 'cs-labels', 'aria-hidden': 'true' });
  const status = h('div', { class: 'cs-status', role: 'status' });
  const statusText = h('span', { class: 'cs-status-text' });
  const retryButton = h('button', { class: 'cs-btn', type: 'button', hidden: true, text: 'Retry 3D' });
  status.append(statusText, retryButton);
  const resetButton = h('button', { class: 'cs-btn cs-reset', type: 'button', text: 'Reset view', hidden: true, 'aria-label': 'Reset the view' });
  const replayButton = h('button', { class: 'cs-btn cs-replay', type: 'button', text: 'Replay opening', hidden: true });
  const controls = h('div', { class: 'cs-controls' }, replayButton, resetButton);
  const note = h('div', { class: 'cs-note label', hidden: true, 'aria-hidden': 'true' });
  const empty = h('div', { class: 'cs-empty', hidden: true }, h('span', { class: 'label', text: 'No active sessions' }), h('span', { text: ' · systems nominal' }));
  const list = h('div', { class: 'cs-list', role: 'listbox', tabindex: '0', 'aria-label': 'Sessions and subagents. Arrow keys move, Enter selects, Home and End jump.' });
  // The hub readout (P2-04): HTML text anchored to the hub, outside the aria-hidden label layer so it is read aloud.
  const roRow = (key, label) => {
    const v = h('span', { class: 'ro-v mono' }), sub = h('span', { class: 'ro-sub mono' });
    return { el: h('div', { class: 'ro-row', 'data-k': key }, h('dt', { class: 'ro-l', text: label }), h('dd', { class: 'ro-d' }, v, sub)), v, sub };
  };
  const ro = { name: h('span', { class: 'ro-name', text: 'THIS PC' }), word: h('span', { class: 'ro-word' }),
    tokens: roRow('tokens', 'Tokens today'), plans: roRow('plans', 'Plans'), five: roRow('five', '5-hour'), week: roRow('week', 'Weekly'),
    extList: h('ul', { class: 'ro-ext-list' }), extError: h('p', { class: 'ro-ext-err', hidden: true }) };
  ro.ext = h('div', { class: 'ro-ext', hidden: true }, h('div', { class: 'ro-ext-h', text: 'Outside Claude Code' }), ro.extList, ro.extError);
  // Closed, the readout is only the bare caption, a button that opens the card. Open, the same button heads the card, which
  // adds a close button. The card's text stays out of the page (hidden) until it is opened.
  ro.hub = h('button', { class: 'ro-hub', type: 'button', 'aria-expanded': 'false', 'aria-controls': `${uid}-card` }, ro.name, ro.word);
  ro.close = h('button', { class: 'ro-close', type: 'button', 'aria-label': 'Close', title: 'Close', hidden: true }, icon('close'));
  ro.card = h('div', { class: 'ro-card', id: `${uid}-card`, hidden: true },
    h('dl', { class: 'ro-rows' }, ro.tokens.el, ro.plans.el, ro.five.el, ro.week.el), ro.ext);
  const readout = h('section', { class: 'cs-readout', id: `${uid}-readout`, 'aria-label': 'This PC vitals', 'data-expanded': 'false', hidden: true },
    ro.hub, ro.close, ro.card);
  const root = h('div', { class: 'cockpit-scene', 'data-mode': 'loading', 'data-connection': 'live' },
    canvasHost, labelLayer, readout, empty, note, controls, status, list);
  host.append(root);
  life.add(() => root.remove());

  const rows = new Map();          // key -> row record

  function setMode(next, message = '') {
    mode = next;
    root.dataset.mode = next;
    txt(statusText, message);
    status.hidden = !message;
    retryButton.hidden = next !== 'fallback';
    resetButton.hidden = next !== '3d';
    if (next !== '3d') { readout.hidden = true; setHubFocus(false); }
    replayButton.hidden = next !== '3d' || motion?.fx === false || (motion?.rm ?? matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  // ---- text helpers ---------------------------------------------------------------------------------------------
  function alias(kind, key, prefix) {
    const map = aliases[kind];
    if (!map.has(key)) map.set(key, map.size + 1);
    return `${prefix} ${map.get(key)}`;
  }
  function textFor(e) {
    if (!discreet) return { title: e.title, tool: e.tool, reason: e.reason, group: e.project, name: accessibleName(e) };
    const group = alias('project', e.groupKey, 'Project');
    const entity = e.kind === 'sat' ? `${e.count} ${e.folds === 'idle' ? 'idle sessions' : 'finished subagents'}`
      : e.kind === 'sub' ? alias('agent', e.key, 'Agent') : alias('session', e.key, 'Session');
    return { title: entity, tool: null, reason: e.state === 'needs-you' ? 'Waiting for you' : null, group,
      name: e.kind === 'sat' ? `${group}, ${entity}, folded. Press Enter to expand` : accessibleName(e, { group, entity }) };
  }
  const serverNow = () => (store?.getServerTime?.() ?? Date.now()) + (Date.now() - localAtSnapshot);
  function timerOf(e) {
    const from = e.state === 'done' || e.state === 'sub-done' ? e.endedAt : e.since;
    return from ? fmtDur(Math.max(0, serverNow() - from)) : '';
  }

  // ---- the hub readout: this PC's vitals (P2-04) -------------------------------------------------------------------
  // Values come from projection.projectVitals, formatted as the Vitals drawer formats them. Reset times use the store's
  // clock, as the drawer does. Discreet removes the outside sources (names of apps and models) from the DOM.
  const vitalsNow = () => store?.getServerTime?.() ?? Date.now();
  let readoutSize = null;          // measured {w, h}; cleared whenever the content changes shape
  function renderLimit(row, limit) {
    show(row.el, !!limit);
    if (!limit) return;
    txt(row.v, limit.value);
    row.el.dataset.warn = limit.warn ? '1' : '';
    txt(row.sub, resetText(limit, vitalsNow()));
  }
  function renderReadout() {
    const v = vitals;
    if (!v) return;
    const full = hubFocus;
    readout.dataset.expanded = String(full);
    show(ro.card, full);
    show(ro.close, full);
    setAttr(ro.hub, 'aria-expanded', String(full));
    txt(ro.tokens.v, v.tokens);
    txt(ro.tokens.sub, full ? `${v.tokensDetail} · ${v.cacheRead}` : '');
    txt(ro.plans.v, v.plans);
    txt(ro.plans.sub, full ? v.plansDetail : '');
    renderLimit(ro.five, v.five);
    renderLimit(ro.week, v.week);
    const outside = full && !discreet && (v.externals.length > 0 || !!v.externalError);
    show(ro.ext, outside);
    if (!outside) ro.extList.replaceChildren();
    else ro.extList.replaceChildren(...v.externals.map(x => h('li', { class: 'ro-ext-row', 'data-delayed': x.delayed ? '1' : '' },
      h('span', { class: 'ro-ext-n', text: x.name }), h('span', { class: 'ro-ext-k mono', text: x.tokens }),
      h('span', { class: 'ro-ext-d', text: [x.source, x.model, x.delayed ? 'Delayed' : ''].filter(Boolean).join(' · ') }))));
    txt(ro.extError, outside ? v.externalError || '' : '');
    show(ro.extError, outside && !!v.externalError);
    readoutSize = null;
  }
  /** Reproject the vitals; true when anything the readout, gauges or satellites show has changed. */
  function updateVitals(snapshot) {
    const next = projectVitals(snapshot);
    const sig = JSON.stringify(next);
    if (sig === vitalsSig) return false;
    vitalsSig = sig;
    vitals = next;
    renderReadout();
    return true;
  }
  function tickReadout() {
    if (!vitals || readout.hidden) return;
    if (vitals.five) txt(ro.five.sub, resetText(vitals.five, vitalsNow()));
    if (vitals.week) txt(ro.week.sub, resetText(vitals.week, vitalsNow()));
  }
  /** V9: the hub (a click on it, or its caption), or the Vitals button, eases the camera to the hub and opens the card; off
   *  closes it and restores the fitted view. Closing from inside the card puts focus back on the hub's caption. */
  function setHubFocus(on) {
    const next = !!on && mode === '3d';
    if (next === hubFocus) return hubFocus;
    const hadFocus = !next && readout.contains(document.activeElement);
    hubFocus = next;
    renderReadout();
    if (hadFocus) ro.hub.focus({ preventScroll: true });
    gfxApi.focusHub?.(next);
    for (const listener of [...hubListeners]) { try { listener(next); } catch { /* a listener must not break the scene */ } }
    return hubFocus;
  }
  function resetView() { setHubFocus(false); gfxApi.reset(); }
  ro.hub.addEventListener('click', () => setHubFocus(!hubFocus));
  ro.close.addEventListener('click', () => setHubFocus(false));
  // Escape closes the card from anywhere in the scene; the page's own Escape handling then leaves the project alone.
  root.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || !hubFocus) return;
    event.preventDefault();
    event.stopPropagation();
    setHubFocus(false);
  });

  // ---- list rows (keyboard, screen reader and the visible fallback) ---------------------------------------------
  function buildRow(e) {
    const el = h('div', { class: 'cs-row', role: 'option', id: `${uid}-${rows.size}-${Math.random().toString(36).slice(2, 7)}`, 'aria-selected': 'false' });
    const rec = { el, glyphName: null, state: h('span', { class: 'label cs-row-state' }), title: h('span', { class: 'cs-row-title trunc' }),
      tool: h('span', { class: 'cs-row-tool mono trunc' }), time: h('span', { class: 'cs-row-time mono' }), icon: h('span', { class: 'cs-row-icon' }) };
    el.append(rec.icon, rec.state, rec.title, rec.tool, rec.time);
    el.addEventListener('click', () => { focusKey = e.key; activate(e.key); });
    return rec;
  }
  function updateRow(rec, e) {
    const t = textFor(e), st = STATE[shownState(e)] || STATE.idle;
    if (rec.glyphName !== st.glyph) { rec.glyphName = st.glyph; rec.icon.replaceChildren(glyph(st.glyph)); }
    rec.el.dataset.s = e.state;
    rec.el.dataset.c = st.color;
    rec.el.dataset.kind = e.kind;
    txt(rec.state, e.kind === 'sat' ? `+${e.count}` : st.word);
    txt(rec.title, t.title);
    txt(rec.tool, e.kind === 'sat' ? 'expand' : t.reason && e.state === 'needs-you' ? t.reason : t.tool || '');
    txt(rec.time, timerOf(e));
    setAttr(rec.el, 'aria-label', t.name);
    if (discreet) rec.el.removeAttribute('title'); else rec.el.title = t.title;
    rec.el.style.paddingLeft = e.kind === 'sub' ? '28px' : '';
  }
  function syncList() {
    const keep = new Set(model.visible);
    for (const [key, rec] of rows) if (!keep.has(key)) { rec.el.remove(); rows.delete(key); }
    const wanted = [];
    let currentGroup = null;
    for (const key of model.visible) {
      const e = model.byKey.get(key);
      if (!rows.has(key)) rows.set(key, buildRow(e));
      updateRow(rows.get(key), e);
      if (e.groupKey !== currentGroup) {
        currentGroup = e.groupKey;
        const header = headerFor(e);
        wanted.push(header);
      }
      wanted.push(rows.get(key).el);
    }
    const sig = wanted.map(el => el.id || el.dataset.h).join('|');
    if (sig !== lastOrderSig) { list.replaceChildren(...wanted); lastOrderSig = sig; }
    refreshSelectionState();
  }
  const headers = new Map();
  function headerFor(e) {
    let el = headers.get(e.groupKey);
    if (!el) { el = h('div', { class: 'cs-row-head label', role: 'presentation', 'aria-hidden': 'true' }); el.dataset.h = 'h' + headers.size; headers.set(e.groupKey, el); }
    const g = model.groups.find(x => x.key === e.groupKey);
    const name = discreet ? alias('project', e.groupKey, 'Project') : e.groupKey;
    txt(el, g ? `${name} · ${g.sessions} ${g.sessions === 1 ? 'session' : 'sessions'}${g.waiting ? ` · ${g.waiting} needs you` : ''}` : name);
    return el;
  }

  // ---- selection and focus --------------------------------------------------------------------------------------
  const selectedKey = () => selected ? entityKey(selected.sessionId, selected.agentId) : null;
  function refreshSelectionState() {
    const key = selectedKey();
    for (const [k, rec] of rows) {
      setAttr(rec.el, 'aria-selected', String(k === key));
      rec.el.classList.toggle('is-selected', k === key);
      rec.el.classList.toggle('is-focus', k === focusKey && document.activeElement === list);
    }
    const row = focusKey && rows.get(focusKey);
    if (row) { list.setAttribute('aria-activedescendant', row.el.id); if (mode === 'fallback') row.el.scrollIntoView?.({ block: 'nearest' }); }
    else list.removeAttribute('aria-activedescendant');
  }
  function setSelectionValue(next) {
    const same = (selected?.sessionId ?? null) === (next?.sessionId ?? null) && (selected?.agentId ?? null) === (next?.agentId ?? null);
    selected = next ? { sessionId: next.sessionId, agentId: next.agentId ?? null } : null;
    if (same) return;
    if (selected) focusKey = selectedKey();
    refreshSelectionState();
    gfxApi.selectionChanged();
  }
  function activate(key) {
    const e = model?.byKey.get(key);
    if (!e) return;
    if (e.kind === 'sat') {
      const satKey = e.folds === 'idle' ? 'project:' + e.groupKey : e.key;
      expanded.has(satKey) ? expanded.delete(satKey) : expanded.add(satKey);
      refresh(true);
      return;
    }
    stats.selects++;
    if (!actions.getSelection) setSelectionValue(e.selection);
    actions.select?.({ sessionId: e.selection.sessionId, agentId: e.selection.agentId });
  }
  function moveFocus(step, to = null) {
    const keys = model?.visible || [];
    if (!keys.length) return;
    let index = to != null ? to : keys.indexOf(focusKey) + step;
    if (to == null && keys.indexOf(focusKey) < 0) index = step > 0 ? 0 : keys.length - 1;
    focusKey = keys[clamp(index, 0, keys.length - 1)];
    refreshSelectionState();
    gfxApi.selectionChanged();
  }
  list.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    const keys = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
    if (event.key in keys) { event.preventDefault(); moveFocus(keys[event.key]); }
    else if (event.key === 'Home') { event.preventDefault(); moveFocus(0, 0); }
    else if (event.key === 'End') { event.preventDefault(); moveFocus(0, (model?.visible.length || 1) - 1); }
    else if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); if (focusKey) activate(focusKey); }
    else if (event.key === '+' || event.key === '=') { event.preventDefault(); gfxApi.zoomBy(1.2); }
    else if (event.key === '-') { event.preventDefault(); gfxApi.zoomBy(1 / 1.2); }
    else if (event.key === '0') { event.preventDefault(); resetView(); }
  });
  list.addEventListener('focus', () => { if (!focusKey || !model?.byKey.has(focusKey)) focusKey = selectedKey() && model?.byKey.has(selectedKey()) ? selectedKey() : model?.visible[0] || null; refreshSelectionState(); gfxApi.selectionChanged(); });
  list.addEventListener('blur', () => { refreshSelectionState(); gfxApi.selectionChanged(); });

  // ---- data -----------------------------------------------------------------------------------------------------
  function readProject() { return actions.getProject?.() || null; }
  function readDiscreet() { return !!actions.getDiscreet?.(); }
  /** Rebuild the projection; schedule a draw only when something meaningful changed. */
  function refresh(force = false) {
    if (closed) return;
    const snapshot = store?.getSnapshot?.() || null;
    const nextProject = readProject();
    const nextDiscreet = readDiscreet();
    const projectChanged = nextProject !== project, discreetChanged = nextDiscreet !== discreet;
    project = nextProject;
    discreet = nextDiscreet;
    const vitalsChanged = updateVitals(snapshot);
    if (discreetChanged && !vitalsChanged) renderReadout();
    const next = projectSnapshot(snapshot, { expanded, project, now: store?.getServerTime?.() ?? snapshot?.now ?? 0 });
    const previous = model;
    const diff = diffModels(previous, next);
    if (!force && !projectChanged && !discreetChanged && model && !diff.changed) {
      // Only the vitals moved: redraw the gauges and satellites, keep the projection.
      if (vitalsChanged) { stats.dataEvents++; gfxApi.vitalsChanged?.(); } else stats.quietEvents++;
      return;
    }
    stats.dataEvents++;
    if (diff.layout || !world) {
      const visible = next.visible.map(key => next.byKey.get(key));
      world = layout.update({ groups: next.groups, entities: visible });
    }
    model = next;
    if (!selected && actions.getSelection) selected = actions.getSelection() || null;
    if (focusKey && !model.byKey.has(focusKey)) focusKey = null;
    syncList();
    empty.hidden = model.entities.length > 0;
    root.dataset.empty = String(!model.entities.length);
    gfxApi.dataChanged({ previous, project: projectChanged });
  }
  const onStoreEvent = event => {
    if (event?.type === 'connection') { updateConnection(); return; }
    if (event?.type === 'snapshot') { localAtSnapshot = Date.now(); refresh(); }
  };
  function updateConnection() {
    const state = store?.getConnection?.()?.status === 'live' || !store?.getConnection ? 'live' : 'reconnecting';
    if (root.dataset.connection !== state) root.dataset.connection = state;
  }

  // ---- graphics side --------------------------------------------------------------------------------------------
  // `gfxApi` is a stable facade; its methods do nothing until graphics are up, so the HTML side never checks.
  let gfxApi = makeIdleGfx();
  function makeIdleGfx() {
    return { dataChanged() {}, selectionChanged() {}, zoomBy() {}, reset() {}, screenOf: () => null };
  }

  function invalidate() {
    if (closed || mode !== '3d') return;
    stats.requested++;
    if (document.hidden) { stats.hiddenSkips++; return; }
    if (!pending) gfxApi.schedule?.();
  }

  async function startGraphics() {
    const mine = ++generation;
    stats.starts++;
    setMode('loading', 'Loading 3D view…');
    let THREE;
    try {
      THREE = await loadThree();
    } catch (error) {
      if (mine === generation && !closed) failGraphics('3D view unavailable · Showing the project list. Selecting, inspecting and exiting still work.', error);
      return;
    }
    // The import can resolve after the page left, after another start, or with the host detached.
    if (closed || mine !== generation || signal?.aborted || !host.isConnected) return;
    const local = createDisposer();
    try {
      gfx = local;
      gfxApi = buildGraphics(THREE, local, mine);
      setMode('3d');
      gfxApi.dataChanged({ project: true });
      gfxApi.playOpening();
      updateConnection();
    } catch (error) {
      // A partially constructed renderer: release whatever was created, then show the list.
      local.run();
      gfx = createDisposer();
      gfxApi = makeIdleGfx();
      failGraphics('3D view unavailable · Showing the project list. Selecting, inspecting and exiting still work.', error);
    }
  }
  function failGraphics(message, error) {
    stats.failures++;
    lastError = error ? String(error.message || error).slice(0, 160) : null;
    teardownGraphics();
    setMode('fallback', message);
    refreshSelectionState();
  }
  let lastError = null;
  function teardownGraphics() {
    generation++;
    pending = 0;
    gfxApi.beforeDispose?.();
    const errors = gfx.run();
    if (errors.length) lastError = String(errors[0].message || errors[0]).slice(0, 160);
    gfx = createDisposer();
    gfxApi = makeIdleGfx();
    labelLayer.replaceChildren();
    note.hidden = true;
    readout.hidden = true;
  }
  retryButton.addEventListener('click', () => { if (mode === 'fallback') { teardownGraphics(); startGraphics(); } });
  resetButton.addEventListener('click', resetView);
  replayButton.addEventListener('click', () => gfxApi.playOpening?.());

  function buildGraphics(THREE, disposer, mine) {
    let renderer = null, canvas = null;
    let frameCounter = 0;
    const own = resource => { disposer.add(() => resource.dispose()); return resource; };

    const record = { before: null, afterResources: null, afterRenderer: null };
    const counts = () => renderer ? { geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures, programs: renderer.info.programs?.length ?? 0 } : null;
    // Registered first so it runs last, once the renderer is disposed and its context released.
    disposer.add(() => {
      let contextLost = null;
      try { contextLost = renderer.getContext().isContextLost(); } catch { /* no context */ }
      lastGfx = { ...record, afterRenderer: { ...counts(), contextLost } };
    });
    canvas = document.createElement('canvas');
    canvas.className = 'cs-gl';
    disposer.add(() => canvas.remove());
    // A failed context is released through the extension, because the renderer never finished constructing.
    disposer.add(() => { if (renderer) return; try { const gl = canvas.getContext('webgl2') || canvas.getContext('webgl'); gl?.getExtension('WEBGL_lose_context')?.loseContext(); } catch { /* nothing to lose */ } });
    renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: 'default' });
    disposer.add(() => { try { if (!renderer.getContext().isContextLost()) renderer.forceContextLoss(); } catch { /* already lost */ } });
    disposer.add(() => renderer.dispose());
    // LIFO: this runs after every resource added below is disposed and before the renderer itself is.
    disposer.add(() => { record.afterResources = counts(); });
    renderer.setClearColor(0x000000, 1);
    renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    renderer.toneMapping = THREE.NoToneMapping;
    canvasHost.append(canvas);

    const ac = new AbortController();
    disposer.add(() => ac.abort());
    const listen = (target, type, fn, opts) => target.addEventListener(type, fn, { ...opts, signal: ac.signal });
    listen(canvas, 'webglcontextlost', event => { event.preventDefault(); stats.contextLoss++; failGraphics('3D view lost its graphics context · Showing the project list. Retry to draw it again.', null); });


    const post = own(createPost(THREE, renderer));
    const scene = new THREE.Scene();
    disposer.add(() => scene.clear());
    const camera = new THREE.PerspectiveCamera(FOV, 1, 0.5, 2400);
    const labels = labelLayer;
    const overlay = document.createElement('canvas');
    overlay.className = 'cs-leaders';
    labels.append(overlay);
    const ctx2d = overlay.getContext('2d');
    const gl = renderer.getContext();
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    const glRenderer = gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
    const ambientOn = () => !(motion?.rm ?? reduce.matches) && motion?.fx !== false;
    // The additive passes use the prototype's display-space colors.
    const lightColor = hex => new THREE.Color().setHex(hex, THREE.LinearSRGBColorSpace);
    // ---- shared resources ----------------------------------------------------------------------------------------
    const glowTex = own(makeGlowTexture(THREE));
    const colorOf = name => lightColor(HEX[name] ?? HEX.arc);
    let spriteGeometry;
    function makeSprite(material) {
      const sprite = new THREE.Sprite(material);
      spriteGeometry ??= own(sprite.geometry.clone());
      sprite.geometry = spriteGeometry;
      return sprite;
    }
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
        uniforms: { uColor: { value: lightColor(color) }, uOpacity: { value: opacity }, uTime: { value: 0 }, uBands: { value: bands }, uUp: { value: up } } });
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
    const crystalFaceGeo = cached('crystalFace', () => new THREE.OctahedronGeometry(1, 0).scale(0.42, 0.78, 0.42));
    const crystalGeo = cached('crystal', () => new THREE.EdgesGeometry(crystalFaceGeo));
    const tetherGeo = cached('tether', () => segGeo([0, 0, 0, 0, 1, 0]));
    const planeGeo = cached('plane', () => new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2));
    const unitRing = cached('unitRing', () => bandGeo(0.97, 0.06, 0, TAU, 64));

    // ---- floor ------------------------------------------------------------------------------------------------------
    const floorMat = own(new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: FLOOR_VERT, fragmentShader: FLOOR_FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { uTime: { value: 0 }, uReveal: { value: 400 }, uEdge: { value: 0 }, uSweep: { value: 0 }, uSweepOn: { value: 1 }, uScanZ: { value: 0 }, uScanOn: { value: 0 },
        uIntensity: { value: 1 }, uOrbit: { value: 12 }, uColor: { value: colorOf('arc') }, uScanColor: { value: lightColor(0x9ff4ff) },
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
      uniforms: { uTime: { value: 0 }, uScale: { value: 120 }, uMove: { value: 1 }, uColor: { value: lightColor(0x7fefff) }, uOpacity: { value: 0.4 } } }));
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
      const ico = addLine(own(new THREE.EdgesGeometry(own(new THREE.IcosahedronGeometry(0.62, 0)))), m(lineMat(arc.clone().multiplyScalar(1.6), 0.9)), core);
      const heartMat = m(new THREE.SpriteMaterial({ map: glowTex, color: lightColor(0xbff8ff).multiplyScalar(1.15), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
      heartMat.userData.base = 1;
      const heart = makeSprite(heartMat); heart.scale.setScalar(1.8); core.add(heart);
      const auraMat = m(new THREE.SpriteMaterial({ map: glowTex, color: arc.clone(), transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false }));
      auraMat.userData.base = 0.5;
      const aura = makeSprite(auraMat); aura.scale.setScalar(8); core.add(aura);
      const halo = add(planeGeo, m(lightMat(arc, 0.35, { map: glowTex }))); halo.scale.setScalar(13); halo.position.y = 0.02;
      return { group: g, floorG, arcsA, arcsB, core, coil, gimbalA, gimbalB, ico, heart, aura, coilMat, mats };
    }

    // ---- the hub's instruments (P2-04): limit gauges on the floor and satellites for outside sources ----------------
    // Gauges: the inner ring is the 5-hour limit and the outer is Weekly. Each has a faint full backing, a fill drawn
    // clockwise from 12 o'clock by used % (a draw range over one band), and a tick at the amber threshold.
    const gaugeG = new THREE.Group();
    gaugeG.position.y = 0.09;
    scene.add(gaugeG);
    const gauges = Object.fromEntries(Object.entries(GAUGE).map(([name, spec]) => {
      const arc = colorOf('arc');
      const g = new THREE.Group();
      const backMat = own(lightMat(arc, 0.12)), fillMat = own(lightMat(arc.clone(), 0.85)), tickMat = own(lineMat(arc, 0.55));
      const fillGeo = own(bandGeo(spec.r, spec.w, GAUGE_START, GAUGE_START + TAU, GAUGE_SEG));
      fillGeo.setDrawRange(0, 0);
      const a = GAUGE_START + TAU * LIMIT_WARN_PCT / 100, c = Math.cos(a), sn = Math.sin(a);
      const r0 = spec.r - spec.w / 2 - 0.06, r1 = spec.r + spec.w / 2 + 0.14;
      g.add(new THREE.Mesh(ringGeo(spec.r, spec.w, GAUGE_SEG), backMat), new THREE.Mesh(fillGeo, fillMat),
        new THREE.LineSegments(cached(`gaugeTick${name}`, () => segGeo([c * r0, 0, sn * r0, c * r1, 0, sn * r1])), tickMat));
      g.visible = false;
      gaugeG.add(g);
      return [name, { name, group: g, fillGeo, fillMat, mats: [backMat, fillMat, tickMat], target: 0, segments: 0, warn: false, pct: null }];
    }));
    function setGauge(gauge, limit, reveal) {
      gauge.group.visible = !!limit;
      gauge.pct = limit ? limit.pct : null;
      gauge.target = limit ? limit.fill : 0;
      gauge.warn = !!limit?.warn;
      const segments = Math.round(GAUGE_SEG * gauge.target * reveal);
      if (segments !== gauge.segments) { gauge.segments = segments; gauge.fillGeo.setDrawRange(0, segments * 6); }
    }

    // Satellites: one small dim node per "Outside Claude Code" source, on the far side of the hub, clear of the
    // hub -> project links. Hidden in discreet and the first thing dropped when quality steps down (V11).
    const satG = new THREE.Group();
    scene.add(satG);
    const satellites = new Map();        // external key -> satellite record
    const unitX = cached('unitX', () => segGeo([0, 0, 0, 1, 0, 0]));
    const angleGap = (a, b) => { const d = Math.abs(((a - b) % TAU + TAU) % TAU); return Math.min(d, TAU - d); };
    function satAngles(n) {
      const avoid = [...platforms.values()].map(p => p.angle), out = [];
      for (let k = 0; out.length < n && k < 24; k++) {
        const a = GAUGE_START + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * SAT.spread;
        if (avoid.every(b => angleGap(a, b) > SAT.clear)) out.push(a);
      }
      while (out.length < n) out.push(GAUGE_START + out.length * SAT.spread);
      return out;
    }
    function buildSat(key) {
      const arc = colorOf('arc');
      const rec = { key, group: new THREE.Group(), mats: [], x: 0, z: 0, angle: 0, delayed: null };
      const m = mat => { rec.mats.push(mat); return mat; };
      rec.ring = new THREE.LineSegments(hexLineGeo(0.42, false), m(lineMat(arc, 0.6)));
      rec.ring.position.y = SAT.y;
      rec.core = makeSprite(m(new THREE.SpriteMaterial({ map: glowTex, color: arc.clone(), transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false })));
      rec.core.material.userData.base = 0.5;
      rec.core.scale.setScalar(1.15);
      rec.core.position.y = SAT.y;
      rec.stem = new THREE.LineSegments(tetherGeo, m(lineMat(arc, 0.28)));
      rec.stem.scale.set(1, SAT.y, 1);
      rec.foot = new THREE.LineSegments(hexLineGeo(0.3, true), m(lineMat(arc, 0.3)));
      rec.foot.position.y = 0.05;
      rec.group.add(rec.ring, rec.core, rec.stem, rec.foot);
      rec.link = new THREE.LineSegments(unitX, m(lineMat(arc, 0.2)));
      rec.label = el('div', 'cs-sat');
      rec.labelName = el('div', 'cs-sat-n');
      rec.labelMeta = el('div', 'cs-sat-d');
      rec.label.append(rec.labelName, rec.labelMeta);
      rec.label.hidden = true;
      labels.append(rec.label);
      satG.add(rec.group, rec.link);
      return rec;
    }
    function dropSat(rec) { satG.remove(rec.group, rec.link); rec.mats.forEach(x => x.dispose()); rec.label.remove(); }
    let satSig = '';
    function syncVitals() {
      const v = vitals;
      const list = v ? v.externals.slice(0, SAT.max) : [];
      const keep = new Set(list.map(x => x.key));
      for (const [key, rec] of satellites) if (!keep.has(key)) { dropSat(rec); satellites.delete(key); }
      const angles = satAngles(list.length);
      list.forEach((x, i) => {
        let rec = satellites.get(x.key);
        if (!rec) { rec = buildSat(x.key); satellites.set(x.key, rec); }
        const a = angles[i], c = Math.cos(a), sn = Math.sin(a);
        rec.angle = a; rec.x = c * SAT.r; rec.z = sn * SAT.r;
        rec.group.position.set(rec.x, 0, rec.z);
        rec.link.position.set(c * 2.35, 0.05, sn * 2.35);
        rec.link.rotation.y = -a;
        rec.link.scale.x = SAT.r - 0.3 - 2.35;
        if (rec.delayed !== x.delayed) {
          rec.delayed = x.delayed;
          const col = colorOf(x.delayed ? 'amber' : 'arc');
          for (const mat of rec.mats) mat.color.copy(col);
        }
        rec.name = x.name;
        rec.meta = [x.source, x.model, x.delayed ? 'Delayed' : ''].filter(Boolean).join(' · ');
        rec.labelW = Math.min(196, Math.max(rec.name.length * 7.5, rec.meta.length * 6.6) + 22);
        rec.label.dataset.delayed = x.delayed ? '1' : '';
      });
      const sig = list.map(x => x.key).join('|');
      if (sig !== satSig) { satSig = sig; if (!userMoved) needsFit = true; }
    }
    disposer.add(() => { for (const rec of satellites.values()) dropSat(rec); satellites.clear(); });

    // Gate for P2-03: meshes and lines centred on the hub with a run of vertices at world.orbit.radius. Always 0.
    // (Platform rings also touch that radius, but they are centred on their platform, not on the hub.)
    function orbitObjectCount() {
      const R = world?.orbit?.radius || 0; if (!R) return 0;
      let n = 0; const v = new THREE.Vector3();
      scene.updateMatrixWorld(true);
      scene.traverse(o => {
        if (!(o.isMesh || o.isLine || o.isLineSegments) || !o.geometry?.attributes?.position) return;
        // The links share one buffer placed at the origin; member links start at platform centres, which sit at the orbit
        // radius, so with enough sessions they hit the test without being a ring (P2-04 found 1 on the dense demo).
        if (o === linkMesh) return;
        o.getWorldPosition(v); if (Math.hypot(v.x, v.z) > 0.5) return;
        const pos = o.geometry.attributes.position; let hits = 0;
        for (let i = 0; i < pos.count && hits < 8; i++) { v.fromBufferAttribute(pos, i).multiply(o.scale); if (Math.abs(Math.hypot(v.x, v.z) - R) < 0.15 && Math.abs(v.y) < 0.3) hits++; }
        if (hits >= 8) n++;
      });
      return n;
    }

    // ---- reconciled objects --------------------------------------------------------------------------------------
    const platforms = new Map();  // groupKey -> platform record
    const nodes = new Map();      // entity key -> node record
    const links = new Map();      // link key -> link record
    const effects = [];
    let lastSetSig = '';
    let hoverKey = null, lineage = null, lineageKey;
    let rect = { x: 0, y: 0, w: 1, h: 1 };
    let W = 0, H = 0, dpr = 1;
    let quality = 0;
    const t0 = performance.now();
    let now = 0, openingAt = null, openingT = OPENING, openingTimer = 0;

    function buildPlatform(key) {
      const g = new THREE.Group();
      const arc = colorOf('arc');
      const mats = [];
      const m = mat => { mats.push(mat); return mat; };
      const rec = { key, group: g, mats, R: 0, x: 0, z: 0, angle: 0 };
      rec.top = new THREE.Mesh(ringGeo(1, 0.012, 160), m(lightMat(arc, 0.95)));
      rec.edgeMat = m(lightMat(arc, 0)); rec.edgeMat.userData.base = 0;
      rec.edge = new THREE.Mesh(ringGeo(1, 0.05, 160), rec.edgeMat);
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
      const eg = makeSprite(m(new THREE.SpriteMaterial({ map: glowTex, color: arc.clone(), transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false })));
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
      rec.R = R; rec.angle = p.angle;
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
          dashPts((platformRadius(k) - ORBIT.platformPad), 48 + k * 24, 0.5, PAD_Y, 0, 0, slotPts);
          for (let j = 0; j < slotCapacity(k); j++) {
            const slot = start + j;
            if (members.used.has(slot)) continue;
            const o = members.offset(slot);
            hexPts(0.9, true, o.x, PAD_Y, o.z, socketPts);
          }
          start += slotCapacity(k);
        }
        if (members.tier) dashPts(p.radius - ORBIT.platformPad + 1.2, 64, 0.35, ORBIT.tierY[1] - 0.5, 0, 0, tierPts);
        rec.extra = [new THREE.LineSegments(segGeo(slotPts), rec.slotMat), new THREE.LineSegments(segGeo(socketPts), rec.socketMat), new THREE.LineSegments(segGeo(tierPts), rec.tierMat)];
        for (const o of rec.extra) rec.group.add(o);
      }
    }
    function dropPlatform(rec) { scene.remove(rec.group); for (const o of rec.extra || []) o.geometry.dispose(); rec.mats.forEach(x => x.dispose()); }

    function buildNode(e) {
      const g = new THREE.Group();
      const rec = { key: e.key, group: g, state: null, mats: [], x: 0, z: 0, tx: 0, tz: 0, flash: 0, appear: 0, spin: Math.random() * TAU };
      const m = mat => { rec.mats.push(mat); return mat; };
      rec.pad = new THREE.Mesh(hexBandGeo, m(lightMat(HEX.arc, 0.95)));
      rec.padInner = new THREE.LineSegments(hexLineGeo(0.7, false), m(lineMat(HEX.arc, 0.4)));
      rec.dashed = new THREE.LineSegments(hexLineGeo(1, true), m(lineMat(HEX.arc, 0.85)));
      rec.pool = new THREE.Mesh(planeGeo, m(lightMat(HEX.arc, 0.3, { map: glowTex })));
      rec.tether = new THREE.LineSegments(tetherGeo, m(lineMat(HEX.arc, 0.45)));
      rec.crystal = new THREE.LineSegments(crystalGeo, m(lineMat(HEX.arc, 1)));
      rec.face = new THREE.Mesh(crystalFaceGeo, m(lightMat(HEX.arc, 0.08)));
      rec.glow = makeSprite(m(new THREE.SpriteMaterial({ map: glowTex, color: lightColor(HEX.arc), transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false })));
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
      const look = LOOK[shownState(e)] || LOOK.idle;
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
    const linkUniforms = { uRes: { value: new THREE.Vector2(1, 1) }, uDpr: { value: 1 }, uTime: { value: 0 } };
    const linkMaterial = own(new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: FAT_VERT, fragmentShader: FAT_FRAG, uniforms: linkUniforms,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, forceSinglePass: true,
    }));
    const linkMesh = new THREE.Mesh(new THREE.BufferGeometry(), linkMaterial);
    linkMesh.frustumCulled = false;
    linkMesh.visible = false;
    scene.add(linkMesh);
    disposer.add(() => linkMesh.geometry.dispose());

    function setLink(key, kind, from, to, start, end, color, extra = {}) {
      let link = links.get(key);
      if (!link) { link = { key }; links.set(key, link); }
      Object.assign(link, { kind, from, to, color, seen: true, pts: linkPoints(kind, start, end) }, extra);
    }

    function rebuildLinks() {
      // Every relationship shares one draw call. Geometry and color change with the model.
      // Visibility, width, flow, and endpoint offsets change together in two dynamic buffers.
      const positions = [], previous = [], next = [], colors = [], styles = [], sides = [], along = [], progress = [], indices = [];
      for (const link of links.values()) {
        const { pts, kind, state } = link;
        const color = lightColor(link.color);
        const distances = [0];
        for (let i = 1; i < pts.length; i++) distances.push(distances[i - 1] + pts[i].distanceTo(pts[i - 1]));
        const length = distances.at(-1) || 1;
        link.first = sides.length;
        link.last = link.first + pts.length * 2;
        for (let i = 0; i < pts.length; i++) {
          const p = pts[i], a = pts[Math.max(0, i - 1)], b = pts[Math.min(i + 1, pts.length - 1)];
          const index = sides.length;
          for (const side of [-1, 1]) {
            positions.push(p.x, p.y, p.z);
            previous.push(a.x, a.y, a.z);
            next.push(b.x, b.y, b.z);
            colors.push(color.r, color.g, color.b);
            styles.push(length, state === 'needs-you' ? 0.9 : 0.55, LINK[kind].style);
            sides.push(side);
            along.push(distances[i] / length);
            progress.push(i / (pts.length - 1));
          }
          if (i < pts.length - 1) indices.push(index, index + 1, index + 2, index + 1, index + 3, index + 2);
        }
      }
      const geometry = new THREE.BufferGeometry();
      for (const [name, data, size] of [
        ['position', positions, 3], ['aPrev', previous, 3], ['aNext', next, 3], ['aColor', colors, 3],
        ['aStyle', styles, 3], ['aSide', sides, 1], ['aU', along, 1], ['aProgress', progress, 1],
      ]) geometry.setAttribute(name, new THREE.Float32BufferAttribute(data, size));
      for (const name of ['aAppearance', 'aShift']) {
        geometry.setAttribute(name, new THREE.BufferAttribute(new Float32Array(sides.length * 4), 4).setUsage(THREE.DynamicDrawUsage));
      }
      geometry.setIndex(indices);
      linkMesh.geometry.dispose();
      linkMesh.geometry = geometry;
      linkMesh.visible = links.size > 0;
      const newest = [...links.values()].filter(link => link.kind === 'delegation' && link.state === 'sub')
        .sort((a, b) => b.startedAt - a.startedAt).slice(0, 3);
      for (const link of links.values()) link.flowing = newest.includes(link);
    }

    function linkEndpoint(key) {
      return key.startsWith('g:') ? platforms.get(key.slice(2)) : nodes.get(key);
    }

    function updateLinks(op, ambient) {
      if (!linkMesh.visible) return;
      linkUniforms.uRes.value.set(W * dpr, H * dpr);
      linkUniforms.uDpr.value = dpr;
      linkUniforms.uTime.value = now;
      const { aAppearance, aShift } = linkMesh.geometry.attributes;
      for (const link of links.values()) {
        const { kind, state } = link;
        const from = linkEndpoint(link.from), to = linkEndpoint(link.to);
        const lit = lineage && lineage.has(link.from) && lineage.has(link.to);
        const wait = state === 'needs-you';
        const dim = lineage ? (lit ? 1.25 : wait ? 1 : 0.14) : 1;
        let active, opacity, grow = 1;
        switch (kind) {
          case 'hub': {
            active = to.working || to.waiting;
            opacity = 0.85 * span(op, 0.5, 1.1);
            const delay = Math.min(to.order ?? 0, 5) * 0.09;
            grow = ease(span(op, 0.5 + delay, 1.05 + delay));
            break;
          }
          case 'member':
            active = state === 'working' || state === 'agents' || wait;
            opacity = state === 'idle' ? 0.75 : state === 'ended' ? 0.35 : 1;
            break;
          case 'delegation':
            active = link.flowing;
            opacity = state === 'sub-done' ? 0.5 : 0.9;
            break;
          case 'shell':
            active = true;
            opacity = 0.7;
            break;
          default:
            opacity = 0.6;
        }
        const width = LINK[kind].w * (lit ? 1.45 : 1);
        const appearance = opacity * dim * (to?.appear ?? 1);
        const fromX = from ? from.x - from.tx : 0, fromZ = from ? from.z - from.tz : 0;
        const toX = to ? to.x - to.tx : 0, toZ = to ? to.z - to.tz : 0;
        for (let i = link.first; i < link.last; i++) {
          aAppearance.setXYZW(i, appearance, width, ambient && active ? 1 : 0, grow);
          aShift.setXYZW(i, fromX, fromZ, toX, toZ);
        }
      }
      aAppearance.needsUpdate = true;
      aShift.needsUpdate = true;
    }
    function pointOn(rec, t) {
      const pts = rec.pts, f = clamp(t, 0, 1) * (pts.length - 1), i = Math.min(pts.length - 2, Math.floor(f));
      return pts[i].clone().lerp(pts[i + 1], f - i);
    }

    // ---- data in -------------------------------------------------------------------------------------------------
    function syncObjects() {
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
      // Links: hub -> platform, platform -> member, parent -> child, shell.
      for (const l of links.values()) l.seen = false;
      for (const [key, p] of platforms) {
        const c = Math.cos(p.angle), s = Math.sin(p.angle);
        setLink('hub:' + key, 'hub', 'hub', 'g:' + key, new THREE.Vector3(c * 2.4, 0.08, s * 2.4), new THREE.Vector3(p.tx - c * (p.R + 0.15), 0.08, p.tz - s * (p.R + 0.15)), HEX.arc);
      }
      for (const key of model.visible) {
        const e = model.byKey.get(key), n = nodes.get(key), place = world.nodes.get(key);
        if (!n || !place) continue;
        const look = LOOK[shownState(e)] || LOOK.idle;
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
        const color = to.kind === 'sat' ? HEX.arc : to.state === 'sub-done' ? HEX[LOOK[shownState(to)].c] : HEX.agent;
        setLink('d:' + l.key, kind, l.from, l.to, new THREE.Vector3(a.tx, a.coreY + (a.raised ? 0.3 : 0.55), a.tz), new THREE.Vector3(b.tx, b.coreY - (b.kind === 'sat' ? 0 : 0.5), b.tz), color, { state: to.state, startedAt: to.sortKey });
      }
      for (const [key, link] of links) if (!link.seen) links.delete(key);
      rebuildLinks();
      const setSig = [...platforms.keys()].join('|') + '#' + [...nodes.keys()].join('|');
      if (setSig !== lastSetSig) { lastSetSig = setSig; if (!userMoved) needsFit = true; }
      lineageKey = undefined;
    }

    // ---- lineage: hub -> project -> session -> subagents ---------------------------------------------------------
    function computeLineage() {
      const target = hoverKey || selectedKey();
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
        for (let k = target; k && !set.has(k); k = world.nodes.get(k)?.parentKey) set.add(k);
        const add = k => { for (const x of model.entities) if (x.parentKey === k && !set.has(x.key)) { set.add(x.key); add(x.key); } };
        add(target);
      }
      lineage = set;
    }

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
        mat = new THREE.SpriteMaterial({ map: glowTex, color: lightColor(color).multiplyScalar(2), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
        obj = makeSprite(mat); obj.scale.setScalar(1.8);
      } else { mat = lightMat(color, 1); obj = new THREE.Mesh(unitRing, mat); }
      effects.push({ kind, target, obj, mat, t0: now, dur });
      scene.add(obj);
    }

    // ---- camera ---------------------------------------------------------------------------------------------------
    const view = { az: HOME.az, elev: HOME.elev, zoom: 1, cx: 0, cz: 0, fit: 60 };
    let userMoved = false, needsFit = true, sizeChanged = false, fitted = false, tween = null;
    const drift = { az: 0, elev: 0, dist: 0 }, parallax = { x: 0, y: 0, tx: 0, ty: 0 };
    const v3 = new THREE.Vector3();
    let hubSpot = null;              // the hub on screen: {x, y, r}, for pointer hits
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
      // The hub's instruments: the outer gauge and the satellites stay in frame too.
      if (Object.values(gauges).some(g => g.group.visible)) { const r = GAUGE.week.r + 0.2; pts.push([0, 0, -r], [0, 0, r], [-r, 0, 0], [r, 0, 0]); }
      for (const rec of satellites.values()) pts.push([rec.x, SAT.y + 0.6, rec.z]);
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
      if (animate && ambientOn()) tween = { from: { ...view }, to: target, t0: now, dur: 0.6 };
      else Object.assign(view, target);
    }
    function stepTween() {
      if (!tween) return;
      tween.t0 ??= now;
      const k = easeInOut((now - tween.t0) / tween.dur);
      for (const key of ['cx', 'cz', 'az', 'elev', 'zoom', 'fit']) view[key] = tween.from[key] + (tween.to[key] - tween.from[key]) * k;
      if (k >= 1) tween = null;
    }

    // ---- size --------------------------------------------------------------------------------------------------
    let sizeDirty = true;
    function resize() {
      const want = Math.min(window.devicePixelRatio || 1, quality >= 2 ? 1 : MAX_DPR);
      if (!sizeDirty && want === dpr) return false;
      let w = W, h = H;
      if (sizeDirty) {
        const bounds = host.getBoundingClientRect();
        w = Math.round(bounds.width);
        h = Math.round(bounds.height);
        sizeDirty = false;
      }
      if (w === W && h === H && want === dpr) return false;
      sizeChanged ||= w !== W || h !== H;
      W = w; H = h; dpr = want;
      rect = { x: 0, y: 0, w: W, h: Math.max(1, H - 55) };
      renderer.setPixelRatio(dpr);
      renderer.setSize(W, H, false);
      canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
      overlay.width = Math.round(W * dpr); overlay.height = Math.round(H * dpr);
      overlay.style.width = W + 'px'; overlay.style.height = H + 'px';
      post.setSize(canvas.width, canvas.height);
      dustMat.uniforms.uScale.value = 120 * dpr * (H / 900);
      return true;
    }
    // ---- opening ---------------------------------------------------------------------------------------------------
    const opening = () => openingAt !== null && openingT < OPENING;
    function playOpening() {
      if (!ambientOn()) return;
      clearTimeout(openingTimer);
      openingAt = (performance.now() - t0) / 1000;
      openingT = 0;
      root.dataset.opening = 'true';
      bootBanner.hidden = true;
      openingTimer = setTimeout(() => { skipOpening(); invalidate(); }, OPENING * 1000);
      invalidate();
    }
    function skipOpening() {
      if (openingAt === null) return;
      clearTimeout(openingTimer);
      openingTimer = 0;
      openingAt = null;
      openingT = OPENING;
      delete root.dataset.opening;
      bootBanner.hidden = true;
    }

    // ---- labels (HTML) -------------------------------------------------------------------------------------------
    const labelEls = new Map(), groupEls = new Map(), badgeEls = new Map();
    let lastLayout = { placed: 0, hidden: 0, forced: 0 };
    const bootBanner = el('div', 'cs-online');
    bootBanner.hidden = true;
    labels.append(bootBanner);
    const reticle = el('div', 'h-reticle');
    for (let i = 0; i < 4; i++) reticle.append(document.createElement('i'));
    labels.append(reticle);
    const focusRing = el('div', 'h-focus');
    labels.append(focusRing);
    function el(tag, cls) { const x = document.createElement(tag); x.className = cls; return x; }
    function labelFor(key) {
      let rec = labelEls.get(key);
      if (rec) return rec;
      const root = el('div', 'cs-label hl');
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
      const t = textFor(e), st = STATE[shownState(e)] || STATE.idle, look = LOOK[shownState(e)] || LOOK.idle;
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
      const root = el('div', 'cs-group hg'), name = el('div', 'hg-name'), counts = el('div', 'hg-counts');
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
    /** Place the hub readout: the open card beside the hub's gauges, else (closed) the bare caption near the hub. */
    function placeReadout(hub, hubRadius, clear, fitBox, reserve) {
      if (hub.behind || !vitals) { readout.hidden = true; return null; }
      readout.hidden = false;
      const gap = 10;
      let box = null;
      if (hubFocus) {
        delete readout.dataset.fit;
        if (!readoutSize) readoutSize = { w: readout.offsetWidth || 300, h: readout.offsetHeight || 160 };   // measured once per content change, never per frame, at full size
        // Keep clear of the gauges, so the card never hides the hub's own instruments.
        const instR = Object.values(gauges).some(g => g.group.visible) ? GAUGE.week.r + GAUGE.week.w : 2.1;
        const edge = toScreen(instR * Math.cos(rad(view.az)), 0.1, -instR * Math.sin(rad(view.az)));
        const rx = Math.max(hubRadius, Math.abs(edge.x - hub.x));
        const { w, h: hh } = readoutSize;
        // Open: always beside the gauges, right if it fits on screen, else left. Labels give way to it.
        box = fitBox(hub.x + rx + gap + w <= rect.w - 4 ? hub.x + rx + gap : hub.x - rx - w - gap, hub.y - hh / 2, w, hh);
      } else {
        // Closed: the bare caption, THIS PC and the agents line, below, above, right or left of the hub.
        const spots = [[hub.x - 72, hub.y + hubRadius * 0.85 + gap], [hub.x - 72, hub.y - hubRadius - 28 - gap], [hub.x + hubRadius + gap, hub.y - 14], [hub.x - hubRadius - 144 - gap, hub.y - 14]]
          .map(([x, y]) => fitBox(x, y, 144, 28));
        box = spots.find(clear) || null;
        if (box) readout.dataset.fit = 'min';
        else {
          // No free room: the caption stays a keyboard control but is not drawn until it has focus.
          readout.dataset.fit = 'none';
          readout.style.transform = `translate(${spots[0].x.toFixed(1)}px,${spots[0].y.toFixed(1)}px)`;
          return null;
        }
      }
      reserve(box);
      readout.style.transform = `translate(${box.x.toFixed(1)}px,${box.y.toFixed(1)}px)`;
      return box;
    }
    /** Satellite captions: source and model beside each node; hidden with the satellites. */
    function placeSatellites(hub, clear, fitBox, reserve, taken) {
      const on = satG.visible && !hub.behind;
      for (const rec of satellites.values()) {
        rec.box = null;
        if (!on) { rec.label.hidden = true; if (rec.labelName.textContent || rec.labelMeta.textContent) rec.labelName.textContent = rec.labelMeta.textContent = ''; continue; }
        const p = toScreen(rec.x, SAT.y, rec.z);
        rec.spot = { x: p.x, y: p.y, r: 8 };
        if (p.behind) { rec.label.hidden = true; continue; }
        taken.push({ x: p.x - 8, y: p.y - 8, w: 16, h: 16 });
        const w = rec.labelW, hh = 30;
        const box = [[p.x + 12, p.y - hh / 2], [p.x - w - 12, p.y - hh / 2], [p.x - w / 2, p.y - hh - 12], [p.x - w / 2, p.y + 12]]
          .map(([x, y]) => fitBox(x, y, w, hh)).find(clear);
        rec.label.hidden = !box;
        if (!box) continue;
        if (rec.labelName.textContent !== rec.name || rec.labelMeta.textContent !== rec.meta) { rec.labelName.textContent = rec.name; rec.labelMeta.textContent = rec.meta; }
        rec.box = box;
        reserve(box);
        rec.label.style.transform = `translate(${box.x.toFixed(1)}px,${box.y.toFixed(1)}px)`;
        rec.label.style.width = w + 'px';
      }
    }
    function placeAll() {
      const blocks = [];
      const taken = [];
      const overlaps = (a, b) => a.x < b.x + b.w + 4 && b.x < a.x + a.w + 4
        && a.y < b.y + b.h + 4 && b.y < a.y + a.h + 4;
      for (const [key, spot] of screen) {
        if (spot.behind) continue;
        const chip = model.byKey.get(key)?.kind === 'sat';
        const x = chip ? spot.bx : spot.x, y = chip ? spot.by : spot.y;
        const rx = chip ? 32 : spot.r, ry = chip ? 10 : spot.r;
        taken.push({ x: x - rx, y: y - ry, w: 2 * rx, h: 2 * ry });
      }
      const fitBox = (x, y, w, h) => ({
        x: clamp(x, 4, Math.max(4, rect.w - w - 4)), y: clamp(y, 4, Math.max(4, rect.h - h - 4)), w, h,
      });
      const clear = box => !taken.some(other => overlaps(box, other));
      const reserve = box => { blocks.push(box); taken.push(box); };
      const hub = toScreen(0, 0.7, 0);
      const hubEdge = toScreen(2.1 * Math.cos(rad(view.az)), 0.7, -2.1 * Math.sin(rad(view.az)));
      const hubRadius = Math.max(13, Math.abs(hubEdge.x - hub.x));
      hubSpot = hub.behind ? null : { x: hub.x, y: hub.y, r: hubRadius };
      const hubBox = placeReadout(hub, hubRadius, clear, fitBox, reserve);
      if (!hub.behind) blocks.push({ x: hub.x - hubRadius, y: hub.y - hubRadius, w: 2 * hubRadius, h: 2 * hubRadius });
      placeSatellites(hub, clear, fitBox, reserve, taken);
      const wantedGroups = new Set();
      // Project names outside each platform, on the side away from the hub.
      const ordered = [...platforms.entries()].sort(([, a], [, b]) => (b.waiting || 0) - (a.waiting || 0) || a.angle - b.angle);
      for (const [key, p] of ordered) {
        wantedGroups.add(key);
        const rec = groupFor(key), meta = model.groups.find(x => x.key === key);
        const name = discreet ? alias('project', key, 'Project') : key;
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
        const short = Math.min(240, Math.max(72, name.length * 10 + 24));
        const full = Math.min(rect.w - 8, Math.max(short, counts.length * 7 + 16));
        const boxAt = (w, hh, shift = 0) => {
          let x, y;
          if (Math.abs(dy) >= Math.abs(dx) * 0.7) { x = anchor.x - w / 2; y = dy > 0 ? anchor.y + 2 : anchor.y - hh - 2; }
          else { y = anchor.y - hh / 2; x = dx > 0 ? anchor.x + 4 : anchor.x - w - 4; }
          return fitBox(x + dx * shift, y + dy * shift, w, hh);
        };
        const fullBox = [boxAt(full, 30), boxAt(full, 30, 18)].find(clear);
        const compact = !fullBox;
        const pick = fullBox || [boxAt(short, 16), boxAt(short, 16, 18)].find(clear);
        rec.box = pick;
        rec.root.hidden = anchor.behind || !pick;
        if (rec.root.hidden) continue;
        rec.counts.hidden = compact;
        rec.root.style.transform = `translate(${pick.x.toFixed(1)}px,${pick.y.toFixed(1)}px)`;
        rec.root.style.width = pick.w + 'px';
        const appear = platformAppear(p);
        rec.root.style.opacity = appear < 1 ? appear.toFixed(2) : '';
        reserve(pick);
      }
      for (const [key, rec] of groupEls) if (!wantedGroups.has(key)) { rec.root.remove(); groupEls.delete(key); }
      // Node labels: the shared placement from layout.mjs, in scene-rectangle coordinates.
      const items = [];
      for (const key of model.visible) {
        const s = screen.get(key), e = model.byKey.get(key), rec = nodes.get(key);
        if (!s || !rec || s.behind) continue;
        const prio = key === selectedKey() ? 0 : e.state === 'needs-you' ? 1 : e.tool && e.state === 'working' ? 2 : STATE[e.state]?.prio ?? 6;
        const t = textFor(e);
        items.push({ key, x: s.x - rect.x, y: s.y - rect.y, r: s.r, w: Math.min(204, Math.round(estimateLabelWidth(t.title, shownState(e)) * 1.16)), prio,
          must: e.state === 'needs-you', selected: key === selectedKey(), label: e.kind !== 'sat' && rec.appear > 0.6 });
      }
      const ranked = items.filter(item => item.label).sort((a, b) => a.prio - b.prio);
      for (const item of ranked.slice(MAX_LABELS)) if (!item.must && !item.selected) item.label = false;
      const result = placeLabels(items, rect, blocks);
      for (const key of result.forced) {
        const box = result.placed.get(key);
        for (const group of groupEls.values()) {
          if (group.box && overlaps(box, group.box)) group.root.hidden = true;
        }
        if (hubBox && !hubFocus && overlaps(box, hubBox)) readout.dataset.fit = 'none';
      }
      lastLayout = { placed: result.placed.size, hidden: result.hidden.length + ranked.filter(item => !item.label).length, forced: result.forced.length };
      note.hidden = lastLayout.hidden === 0;
      if (!note.hidden) txt(note, lastLayout.hidden + (lastLayout.hidden === 1 ? ' label hidden' : ' labels hidden'));
      const keep = new Set(result.placed.keys());
      for (const [key, rec] of labelEls) if (!keep.has(key)) rec.root.hidden = true;
      ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx2d.clearRect(0, 0, W, H);
      for (const rec of satellites.values()) if (rec.box && !rec.label.hidden) drawLeader(rec.spot, { ...rec.box, h: 14 }, rec.delayed ? 'amber' : 'arc', 0.6, false);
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
        rec.root.classList.toggle('is-sel', key === selectedKey());
        rec.root.classList.toggle('is-hover', key === hoverKey);
        rec.root.classList.toggle('is-dim', dim);
        rec.root.classList.toggle('is-lit', !!lineage && lineage.has(key) && key !== selectedKey());
        txt(rec.time, typed >= 1 ? labelTime(e) : '');
        drawLeader(s, { x, y, w: box.w, h: 38 }, LOOK[shownState(e)]?.c || 'arc', typed, dim);
      }
      for (const key of [...labelEls.keys()]) if (!nodes.has(key)) { labelEls.get(key).root.remove(); labelEls.delete(key); }
      // Folded groups: a "+n" chip on the dashed pad, at the end of its link.
      const sats = new Set();
      for (const key of model.visible) {
        const e = model.byKey.get(key), s = screen.get(key);
        if (e.kind !== 'sat' || !s) continue;
        sats.add(key);
        let b = badgeEls.get(key);
        if (!b) { b = el('div', 'cs-badge h-badge'); labels.append(b); badgeEls.set(key, b); }
        const txt = e.folds === 'idle' ? `+${e.count} IDLE` : `+${e.count} DONE`;
        if (b.textContent !== txt) b.textContent = txt;
        b.dataset.f = e.folds;
        b.style.transform = `translate(${s.bx.toFixed(1)}px,${s.by.toFixed(1)}px) translate(-50%,-50%)`;
        b.style.opacity = String(nodes.get(key).appear * (lineage && !lineage.has(key) ? 0.35 : 1));
        b.classList.toggle('is-hover', key === hoverKey);
      }
      for (const [key, b] of badgeEls) if (!sats.has(key)) { b.remove(); badgeEls.delete(key); }
      const sel = screen.get(selectedKey());
      reticle.hidden = !sel;
      if (sel) { const size = Math.max(36, sel.r * 2.6); reticle.style.transform = `translate(${sel.x.toFixed(1)}px,${sel.y.toFixed(1)}px) translate(-50%,-50%)`; reticle.style.width = reticle.style.height = size + 'px'; }
      const foc = document.activeElement === list && screen.get(focusKey);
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

    const palette = Object.fromEntries(Object.entries(HEX).map(([name, hex]) => [name, lightColor(hex)]));
    const platformAppear = p => {
      const delay = Math.min(p.order ?? 0, 5) * 0.09;
      return opening() ? ease(span(openingT, 0.55 + delay, 1.15 + delay)) : 1;
    };
    let rafId = 0, ambientTimer = 0, ambientDeadline = 0, lastFrame = 0, fastCadence = false, orbitUntil = 0;
    let needSync = true, previousModel = null, vitalsDirty = true;
    const samples = { draw: [], interval: [] }, qualityChanges = [];
    let qualityStart = 0;
    function schedule() {
      if (rafId || closed || document.hidden) return;
      if (ambientTimer) {
        clearTimeout(ambientTimer);
        ambientTimer = ambientDeadline = 0;
      }
      pending = 1;
      rafId = requestAnimationFrame(time => {
        try { frame(time); }
        catch (error) { failGraphics('3D view unavailable · Showing the project list. Retry to draw it again.', error); }
      });
    }
    function scheduleAmbient(time) {
      // Keep phase across refreshes so 24 fps can alternate two and three refreshes at 60 Hz.
      const next = ambientDeadline + AMBIENT_FRAME_MS;
      ambientDeadline = ambientDeadline && next > time ? next : time + AMBIENT_FRAME_MS;
      ambientTimer = setTimeout(() => {
        ambientTimer = 0;
        schedule();
      }, Math.max(0, ambientDeadline - performance.now() - 4));
    }
    function stopFrames() {
      clearTimeout(ambientTimer);
      if (rafId) cancelAnimationFrame(rafId);
      ambientTimer = ambientDeadline = rafId = pending = lastFrame = orbitUntil = 0;
    }
    function autoQuality(time, fast) {
      if (opening() || quality >= 3) return;
      if (!qualityStart) qualityStart = time;
      if (time - qualityStart < 1500 || samples.interval.length < 35) return;
      qualityStart = time;
      const recent = samples.interval.slice(-60);
      // Ambient frames can span different numbers of refreshes. Judge their sustained throughput.
      if (!fast && recent.reduce((sum, interval) => sum + interval, 0) <= AMBIENT_BUDGET_MS * recent.length) return;
      const { p95 } = summarize(recent);
      if (fast && p95 <= ORBIT_BUDGET_MS) return;
      qualityChanges.push({ from: quality, to: ++quality, p95 });
      post.setQuality(Math.min(2, quality));
      samples.interval.length = 0;
    }
    function labelTime(e) {
      if (!e) return '';
      const recentFinish = (e.state === 'done' || e.state === 'sub-done') && e.endedAt && serverNow() - e.endedAt < 900_000;
      return e.state === 'needs-you' || recentFinish ? timerOf(e) : '';
    }
    const observer = new ResizeObserver(() => { sizeDirty = true; invalidate(); });
    observer.observe(host, { box: 'border-box' });
    disposer.add(() => observer.disconnect());
    listen(window, 'resize', () => invalidate());
    disposer.add(() => {
      stopFrames();
      for (const rec of nodes.values()) dropNode(rec);
      for (const rec of platforms.values()) dropPlatform(rec);
      for (const fx of effects) fx.mat.dispose();
      labels.replaceChildren();
      skipOpening();
    });
    const skipOnInput = () => { if (opening()) { skipOpening(); invalidate(); } };
    listen(window, 'pointerdown', skipOnInput, { capture: true });
    listen(window, 'click', skipOnInput, { capture: true });
    listen(window, 'keydown', skipOnInput, { capture: true });
    if (!motion) listen(reduce, 'change', () => gfxApi.motionChanged());
    function frame(time) {
      rafId = 0;
      pending = 0;
      if (closed || document.hidden || mine !== generation) return;
      const started = performance.now();
      const ambient = ambientOn();
      const fast = ambient && Boolean(opening() || tween || time < orbitUntil);
      if (fast !== fastCadence) {
        fastCadence = fast;
        ambientDeadline = lastFrame = qualityStart = 0;
        samples.interval.length = 0;
      }
      if (lastFrame && (ambient || time - lastFrame < 250)) samples.interval.push(time - lastFrame);
      lastFrame = time;
      const prevNow = now;
      now = (performance.now() - t0) / 1000;
      const dt = Math.min(0.1, now - prevNow);
      if (openingAt !== null) {
        openingT = now - openingAt;
        if (openingT >= OPENING) skipOpening();
      }
      resize();
      if (!W || !H || !model) { lastFrame = 0; return; }
      if (needSync) {
        syncObjects();
        if (ambientOn() && previousModel) {
          for (const [key, node] of nodes) {
            const before = previousModel.byKey.get(key), after = node.e;
            if (!before) continue;
            if (before.state !== after.state && (after.state === 'done' || after.state === 'sub-done')) pulse(key);
            else if (after.tool && before.tool !== after.tool) packet(key);
          }
        }
        needSync = false;
        previousModel = null;
      }
      if (vitalsDirty) { syncVitals(); vitalsDirty = false; }
      if (needsFit || sizeChanged) {
        if (!userMoved) refit(fitted && !opening());
        else if (sizeChanged && !hubFocus) view.fit = fitDistance().fit;
        needsFit = sizeChanged = false;
      }
      stepTween();
      computeLineage();
      const at = ambient ? now : 0;
      const op = opening() ? openingT : OPENING;

      parallax.x += (parallax.tx - parallax.x) * Math.min(1, dt * 2.5);
      parallax.y += (parallax.ty - parallax.y) * Math.min(1, dt * 2.5);
      if (ambient && !userMoved) { drift.az = Math.sin(at * TAU / 48) * 5 + parallax.x * 2.2; drift.elev = Math.sin(at * TAU / 33) * 2 - parallax.y * 1.4; drift.dist = Math.sin(at * TAU / 27) * 0.015; }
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
      dust.visible = quality < 3;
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
      const breathe = anyWait && ambient ? 0.5 + 0.5 * Math.sin(now * TAU / 1.6) : anyWait ? 1 : 0;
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
      // The hub's instruments: gauges sweep up during the opening; satellites fade in after the reactor ignites.
      const reveal = opening() ? ease(span(op, 0.8, 1.7)) : 1;
      for (const [name, gauge] of Object.entries(gauges)) {
        setGauge(gauge, vitals?.[name] || null, reveal);
        gauge.fillMat.color.copy(palette[gauge.warn ? 'amber' : 'arc']);
        for (const mat of gauge.mats) mat.opacity = (mat.userData.base ?? 1) * ease(ignite);
      }
      satG.visible = !discreet && quality < 1 && satellites.size > 0;
      if (satG.visible) {
        const fade = opening() ? ease(span(op, 1.2, 1.8)) : 1;
        for (const rec of satellites.values()) {
          for (const mat of rec.mats) mat.opacity = (mat.userData.base ?? 1) * fade;
          rec.ring.rotation.y += (ambient ? 1 : 0) * dt * 0.4;
        }
      }

      // Platforms.
      let order = 0;
      for (const p of [...platforms.values()].sort((a, c) => (world.groups.get(a.key)?.index ?? 0) - (world.groups.get(c.key)?.index ?? 0))) {
        p.order = order++;
        p.x += (p.tx - p.x) * (ambient ? Math.min(1, dt * 8) : 1); p.z += (p.tz - p.z) * Math.min(1, dt * 5);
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
        rec.x += (rec.tx - rec.x) * (ambient ? Math.min(1, dt * 8) : 1);
        rec.z += (rec.tz - rec.z) * (ambient ? Math.min(1, dt * 8) : 1);
        rec.group.position.set(rec.x, 0, rec.z);
        const e = rec.e, look = rec.look;
        let appear;
        if (opening()) appear = openingT < 1.0 ? 0 : span(scanZ, rec.z - 1.5, rec.z + 2.5) * (rec.raised ? span(op, 1.45, 1.9) : 1);
        else appear = 1;
        const flicker = appear > 0 && appear < 1 ? (Math.sin(now * 90 + idx) > 0 ? 1 : 0.35) : 1;
        rec.appear = appear;
        rec.typeDelay = Math.min(0.3, idx * 0.012);
        idx++;
        const wait = e.state === 'needs-you';
        const dim = !lineage || lineage.has(key) ? 1 : wait ? 1 : 0.22;
        const sweepPing = ambient ? sweepHit(rec.x, rec.z, now) : 0;
        rec.flash = Math.max(0, rec.flash - dt / 1.4);
        const breatheN = wait ? (!ambient ? 1 : 0.55 + 0.45 * Math.sin(now * TAU / 1.6)) : 1;
        const k = look.k * appear * flicker * dim * (wait ? 0.75 + 0.5 * breatheN : 1) * (1 + sweepPing * 0.5 + rec.flash * 1.2) * (key === hoverKey ? 1.3 : 1) * (key === selectedKey() ? 1.25 : 1);
        for (const mat of rec.mats) {
          const base = mat.userData.base ?? 1;
          if (mat.uniforms?.uOpacity) mat.uniforms.uOpacity.value = base * k;
          else mat.opacity = Math.min(1, base * k);
        }
        if (rec.glow.visible) rec.glow.material.color.copy(palette[look.c]).lerp(palette.ok, rec.flash);
        rec.group.scale.setScalar(1);
        const grow = 0.6 + 0.4 * ease(appear);
        for (const o of [rec.crystal, rec.face]) o.scale.setScalar(look.cs * grow);
        rec.crystal.rotation.y = rec.face.rotation.y = (rec.spin += dt * (ambient ? 0.6 : 0));
        const bob = ambient ? Math.sin(now * 1.3 + idx * 1.7) * 0.06 : 0;
        rec.crystal.position.y = rec.face.position.y = rec.glow.position.y = rec.coreY + bob;
        if (rec.spinner.visible) rec.spinner.rotation.y -= dt * (!ambient ? 0 : 3.2);
        if (wait) {
          rec.beamMat.uniforms.uTime.value = now;
          const cyc = !ambient ? 0.35 : (now % 1.6) / 1.6, cyc2 = !ambient ? 0.7 : ((now + 0.8) % 1.6) / 1.6;
          rec.ping.scale.setScalar(rec.r * (1.15 + cyc * 1.9)); rec.ping.material.opacity = (1 - cyc) * 0.85 * appear * dim;
          rec.ping2.scale.setScalar(rec.r * (1.15 + cyc2 * 1.9)); rec.ping2.material.opacity = (1 - cyc2) * 0.85 * appear * dim;
        }
      }

      updateLinks(op, ambient);
      updateEffects();

      const bloomFlash = opening() ? Math.max(0, 1 - Math.abs(op - 0.4) / 0.25) * 0.1 : 0;
      post.render(scene, camera, { time: at, strength: 1.2, flash: bloomFlash, effects: ambient });
      frameCounter++; stats.frames++;

      computeScreen();
      placeAll();
      const count = model.entities.filter(e => e.state === 'working' || e.state === 'needs-you' || e.state === 'sub').length;
      const c = opening() ? Math.round(count * ease(span(op, 0.6, 1.6))) : count;
      txt(ro.word, `${c} ${c === 1 ? 'AGENT' : 'AGENTS'} WORKING`);
      readout.dataset.wait = anyWait ? '1' : '';
      readout.style.opacity = String(ease(span(op, 0.5, 1.2)));
      const bannerProgress = span(op, 1.72, 2.18);
      bootBanner.hidden = !opening() || !bannerProgress;
      if (!bootBanner.hidden) txt(bootBanner, 'COCKPIT ONLINE'.slice(0, Math.ceil(14 * bannerProgress)));
      samples.draw.push(performance.now() - started);
      for (const times of Object.values(samples)) if (times.length > 240) times.shift();
      if (ambient) autoQuality(time, fast);
      if (fast || tween) schedule();
      else if (ambient) scheduleAmbient(time);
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
    // ---- pointer: orbit with threshold, nearest-node pick within 44 px, wheel and pinch zoom ----
    const pointers = new Map();
    let drag = null, pinch = null;
    const local = event => { const r = canvasHost.getBoundingClientRect(); return { x: event.clientX - r.left, y: event.clientY - r.top }; };
    function pick(x, y) {
      let best = null, bestD = Infinity;
      for (const [key, s] of screen) {
        if (s.behind) continue;
        const d = model.byKey.get(key)?.kind === 'sat' ? Math.hypot(s.bx - x, s.by - y) : Math.hypot(s.x - x, s.y - y);
        // A 44 px circle at least; nearest wins, so two close circles are cut at their midpoint.
        if (d <= (s.platform ? 16 : Math.max(HIT_RADIUS, s.r)) && d < bestD) { best = key; bestD = d; }
      }
      return best;
    }
    /** The hub itself: a click on it opens the card, and a click on it again closes it. */
    const onHub = (x, y) => !!hubSpot && Math.hypot(x - hubSpot.x, y - hubSpot.y) <= Math.max(hubSpot.r, HIT_RADIUS);
    listen(root, 'pointerdown', event => {
      if (mode !== '3d' || event.button > 0 || event.target.closest('button')) return;
      pointers.set(event.pointerId, { ...local(event), t: event.pointerType });
      try { root.setPointerCapture(event.pointerId); } catch { /* capture is optional */ }
      if (pointers.size === 1) drag = { id: event.pointerId, sx: event.clientX, sy: event.clientY, lx: event.clientX, ly: event.clientY, moved: false, touch: event.pointerType !== 'mouse' };
      else if (pointers.size === 2) { drag = null; const [a, b] = [...pointers.values()]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), zoom: view.zoom }; }
    });
    listen(root, 'pointermove', event => {
      if (mode !== '3d') return;
      if (ambientOn()) {
        const p = local(event);
        parallax.tx = clamp(p.x / Math.max(1, W) * 2 - 1, -1, 1);
        parallax.ty = clamp(p.y / Math.max(1, H) * 2 - 1, -1, 1);
      }
      if (pointers.has(event.pointerId)) pointers.set(event.pointerId, { ...local(event), t: event.pointerType });
      if (pinch && pointers.size >= 2) {
        const [a, b] = [...pointers.values()];
        setZoom(pinch.zoom * Math.hypot(a.x - b.x, a.y - b.y) / Math.max(1, pinch.d));
        return;
      }
      if (drag && drag.id === event.pointerId) {
        const dx = event.clientX - drag.lx, dy = event.clientY - drag.ly;
        if (!drag.moved && Math.hypot(event.clientX - drag.sx, event.clientY - drag.sy) >= (drag.touch ? DRAG_TOUCH_PX : DRAG_PX)) drag.moved = true;
        if (drag.moved) {
          tween = null; userMoved = true;
          view.az = clamp(view.az - dx * 0.35, -AZ_LIMIT, AZ_LIMIT);
          view.elev = clamp(view.elev + dy * 0.3, ELEV.min, ELEV.max);
          invalidateOrbit();
        }
        drag.lx = event.clientX; drag.ly = event.clientY;
      } else if (event.pointerType === 'mouse' && !event.buttons) {
        const l = local(event), key = pick(l.x, l.y), hot = !key && onHub(l.x, l.y);
        if (key !== hoverKey || hot !== (root.dataset.hover === 'hub')) { hoverKey = key; root.dataset.hover = key ? '1' : hot ? 'hub' : ''; invalidate(); }
      }
    });
    function endPointer(event, cancelled) {
      if (!pointers.has(event.pointerId)) return;
      const was = drag && drag.id === event.pointerId ? drag : null;
      pointers.delete(event.pointerId);
      try { root.releasePointerCapture(event.pointerId); } catch { /* already released */ }
      if (pointers.size < 2) pinch = null;
      if (was) {
        drag = null;
        if (!was.moved && !cancelled) {
          const l = local(event), key = pick(l.x, l.y);
          if (key && model.byKey.has(key)) { focusKey = key; list.focus({ preventScroll: true }); activate(key); }
          else if (!key && onHub(l.x, l.y)) setHubFocus(!hubFocus);
        }
      }
    }
    listen(root, 'pointerup', event => endPointer(event, false));
    listen(root, 'pointercancel', event => endPointer(event, true));
    listen(root, 'lostpointercapture', event => endPointer(event, true));
    listen(root, 'wheel', event => {
      if (mode !== '3d') return;
      event.preventDefault();
      setZoom(view.zoom * Math.exp(-event.deltaY * 0.0015));
    }, { passive: false });
    function invalidateOrbit() {
      orbitUntil = performance.now() + ORBIT_SETTLE_MS;
      invalidate();
    }
    function setZoom(zoom) { const next = clamp(zoom, ZOOM.min, ZOOM.max); if (next === view.zoom) return; tween = null; userMoved = true; view.zoom = next; invalidateOrbit(); }

    listen(root, 'pointerleave', () => { hoverKey = null; delete root.dataset.hover; parallax.tx = parallax.ty = 0; invalidate(); });
    // ---- visibility: nothing is drawn while hidden, one frame on return ----
    listen(document, 'visibilitychange', () => {
      if (document.hidden) { stopFrames(); return; }
      sizeDirty = true;
      localAtSnapshot = Date.now();
      refresh(true);
      needSync = true;
      invalidate();
    });
    listen(window, 'pageshow', event => { if (event.persisted) { refresh(true); needSync = true; invalidate(); } });

    return {
      schedule,
      playOpening,
      dataChanged({ previous, project: projectChanged }) {
        if (!needSync) previousModel = previous;
        needSync = true;
        vitalsDirty = true;
        // Discreet takes the outside names off the page now, not at the next drawn frame (which a hidden tab never draws).
        if (discreet) for (const rec of satellites.values()) { rec.label.hidden = true; rec.labelName.textContent = rec.labelMeta.textContent = ''; }
        if (projectChanged) { userMoved = false; needsFit = true; hoverKey = null; }
        invalidate();
      },
      selectionChanged: invalidate,
      vitalsChanged() { vitalsDirty = true; invalidate(); },
      focusHub(on) {
        if (on) {
          userMoved = true;
          const target = { cx: HUB_FOCUS_SHIFT, cz: 0, az: 0, elev: 56, zoom: 1, fit: HUB_FOCUS_DIST };
          if (ambientOn()) tween = { from: { ...view }, to: target, t0: null, dur: 0.7 };
          else { tween = null; Object.assign(view, target); }
        } else { userMoved = false; needsFit = true; }
        readoutSize = null;
        invalidate();
      },
      updateTimers() {
        if (opening()) return;
        for (const [key, rec] of labelEls) if (!rec.root.hidden) txt(rec.time, labelTime(model.byKey.get(key)));
      },
      zoomBy(factor) { setZoom(view.zoom * factor); },
      reset() { userMoved = false; tween = null; needsFit = true; invalidate(); },
      screenOf: key => screen.get(key) || null,
      hubSpot: () => hubSpot && { ...hubSpot },
      info: () => ({
        frames: frameCounter, rendererFrames: renderer.info.render.frame, calls: renderer.info.render.calls,
        triangles: renderer.info.render.triangles, ...counts(), dpr, objects: scene.children.length, orbitRadius: world?.orbit?.radius || 0,
        canvases: canvasHost.querySelectorAll('.cs-gl').length, label: lastLayout, view: { ...view },
        glRenderer, tween: !!tween, drawMs: summarize(samples.draw), intervalMs: summarize(samples.interval),
        quality, qualityChanges: [...qualityChanges], post: post.info(), opening: opening(), links: links.size,
        gauges: Object.fromEntries(Object.entries(gauges).map(([name, g]) => [name, { visible: g.group.visible, pct: g.pct, fill: +(g.segments / GAUGE_SEG).toFixed(4), color: g.warn ? 'amber' : 'arc' }])),
        satellites: { count: satellites.size, visible: satG.visible, delayed: [...satellites.values()].filter(rec => rec.delayed).length, labels: [...satellites.values()].filter(rec => !rec.label.hidden).length },
        hubFocus,
      }),
      orbitObjects: orbitObjectCount,
      beforeDispose() { record.before = counts(); },
      motionChanged() {
        replayButton.hidden = !ambientOn();
        if (!ambientOn()) {
          stopFrames();
          skipOpening();
          qualityStart = 0;
          if (tween) Object.assign(view, tween.to);
          tween = null;
          for (const fx of effects) { scene.remove(fx.obj); fx.mat.dispose(); }
          effects.length = 0;
          for (const node of nodes.values()) node.flash = 0;
        }
        invalidate();
      },
    };
  }

  // ---- mount ----------------------------------------------------------------------------------------------------
  function close() {
    if (closed) return;
    closed = true;
    generation++;
    pending = 0;
    gfxApi.beforeDispose?.();
    const errors = [...gfx.run(), ...life.run()];
    lastGfx = { ...(lastGfx || {}), errors: errors.length };
    gfxApi = makeIdleGfx();
    rows.clear(); headers.clear();
    hubListeners.clear();
  }
  const detach = () => close();
  if (signal) {
    if (signal.aborted) { close(); return close; }
    signal.addEventListener('abort', detach, { once: true });
    life.add(() => signal.removeEventListener('abort', detach));
  }
  // Register cleanup before subscribing, then read the current state.
  const unsubscribers = [];
  life.add(() => { for (const off of unsubscribers.splice(0)) off(); });
  unsubscribers.push(store?.subscribe?.(onStoreEvent) || (() => {}));
  unsubscribers.push(actions.subscribeProject?.(() => refresh(true)) || (() => {}));
  unsubscribers.push(actions.subscribeDiscreet?.(() => refresh(true)) || (() => {}));
  unsubscribers.push(actions.subscribeSelection?.(next => setSelectionValue(next ?? actions.getSelection?.() ?? null)) || (() => {}));
  if (motion?.on) unsubscribers.push(motion.on(() => gfxApi.motionChanged?.()));
  updateConnection();
  refresh(true);
  if (actions.getSelection) setSelectionValue(actions.getSelection() || null);
  // Elapsed times are text only: once a second, never while hidden. No frame is drawn for them.
  const timer = setInterval(() => {
    if (document.hidden || !model) return;
    tickReadout();
    if (mode !== '3d') for (const [key, rec] of rows) txt(rec.time, timerOf(model.byKey.get(key)));
    else gfxApi.updateTimers?.();
  }, 1000);
  life.add(() => clearInterval(timer));
  startGraphics();

  function api() {
    return {
      /** Set the selection outline (an optional alternative to `actions.getSelection`). */
      setSelection: next => { if (!closed) setSelectionValue(next); },
      reset: resetView,
      /** V9: ease the camera to the hub and expand the readout (true), or restore the fitted view (false). Toggles without an argument. 3D only; returns the new state. */
      focusHub: on => closed ? false : setHubFocus(on === undefined ? !hubFocus : on),
      hubFocused: () => hubFocus,
      /** Called with true or false whenever the hub focus changes, including Reset view and a fall back to the list. */
      onHubFocus(listener) { hubListeners.add(listener); return () => hubListeners.delete(listener); },
      /** The readout as shown: the same strings a person reads. `card` and `close` say whether the open card and its close button are showing. */
      vitals: () => {
        const row = r => r.el.hidden ? null : { value: r.v.textContent, sub: r.sub.textContent, warn: r.el.dataset.warn === '1' };
        return { shown: !readout.hidden, expanded: readout.dataset.expanded === 'true', card: !ro.card.hidden, close: !ro.close.hidden, fit: readout.dataset.fit || 'full', text: readout.textContent,
          tokens: row(ro.tokens), plans: row(ro.plans), five: row(ro.five), week: row(ro.week),
          externals: [...ro.extList.children].map(li => li.textContent), outside: !ro.ext.hidden };
      },
      retry: () => { if (!closed && mode === 'fallback') { teardownGraphics(); startGraphics(); } },
      /** Re-read the project, discreet flag and store, for callers that cannot subscribe. */
      refresh: () => refresh(true),
      screenOf: key => gfxApi.screenOf(key),
      /** The hub on screen as {x, y, r} in canvas pixels (a click inside opens the card), or null. */
      hubSpot: () => gfxApi.hubSpot?.() ?? null,
      /** Meshes and lines centred on the hub at world.orbit.radius. P2-03 keeps this at 0. Walks the scene, so not per frame. */
      orbitObjects: () => gfxApi.orbitObjects?.() ?? 0,
      worldOf: key => { const n = world?.nodes.get(key); return n ? { x: n.x, z: n.z } : null; },
      keyOf: entityKey,
      stats: () => ({ ...stats, mode, closed, nodes: model?.entities.length ?? 0, rows: rows.size, pendingFrame: !!pending, hidden: document.hidden,
        lastError, gfx: gfxApi.info?.() || null, finalGfx: lastGfx, listeners: { disposer: gfx.size } }),
      getMode: () => mode,
      root,
    };
  }
  return Object.assign(close, api());
}

export default mountScene;

function makeGlowTexture(THREE) {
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
