// Cockpit evidence runner. Serves the repository on an OS-assigned loopback port, opens the isolated scene harness in a
// throwaway Edge profile and runs the scenarios below. It never touches the owner's HUD (port 7777), tasks or hooks.
//
//   node src/web/cockpit/harness/run-evidence.mjs [--only=name,name] [--native] [--out=<dir>]
//   Native orbit defaults to 1920×1200 at DPR 1. Override with --width=1440 --height=900 --dpr=1.25.
//
// Default flags ask Edge for software WebGL (SwiftShader). `--native --only=nativeOrbit` requests Direct3D 11
// and gates the dense orbit on native Iris Xe. Both modes record the actual renderer.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../../..');
const args = Object.fromEntries(process.argv.slice(2).map(a => { const [k, v] = a.replace(/^--/, '').split('='); return [k, v ?? true]; }));
const outDir = path.resolve(args.out || path.join(repo, '.hud-tmp/cockpit-evidence'));
const only = args.only ? String(args.only).split(',') : null;
const native = !!args.native;
mkdirSync(outDir, { recursive: true });

const edge = process.env.EDGE || ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
if (!edge) { console.error('Edge not found; set EDGE'); process.exit(2); }

// ---- static server (repository root, loopback, dotfiles and anything outside the root refused) -------------------
const TYPES = { '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png' };
const requests = [];
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const rel = decodeURIComponent(url.pathname);
  const file = path.resolve(repo, '.' + rel);
  requests.push({ path: rel, at: Date.now() });
  const inside = path.relative(repo, file);
  if (inside.startsWith('..') || path.isAbsolute(inside) || inside.split(path.sep).some(p => p.startsWith('.')) || !existsSync(file)) { res.writeHead(404).end('not found'); requests[requests.length - 1].status = 404; return; }
  try {
    const body = readFileSync(file);
    requests[requests.length - 1].status = 200;
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' }).end(body);
  } catch { res.writeHead(404).end('not found'); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

// ---- Edge over the DevTools protocol ----------------------------------------------------------------------------------
const profile = mkdtempSync(path.join(tmpdir(), 'p2-edge-'));
const flags = ['--headless=new', '--hide-scrollbars', '--no-first-run', '--disable-extensions', '--disable-sync', '--no-default-browser-check',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
  '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--ignore-gpu-blocklist',
  ...(native ? ['--use-angle=d3d11', '--enable-gpu-rasterization'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']), 'about:blank'];
const proc = spawn(edge, flags, { stdio: 'ignore', windowsHide: true });
const exited = new Promise(resolve => {
  proc.once('exit', () => resolve(true));
  proc.once('error', () => resolve(true));
});
let ws;
async function attach() {
  const portFile = path.join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 150; i++) {
    if (existsSync(portFile)) {
      const port = Number(readFileSync(portFile, 'utf8').split('\n')[0]);
      if (port) {
        const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3000) })).json();
        ws = new WebSocket(pages.find(p => p.type === 'page').webSocketDebuggerUrl);
        await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
        return;
      }
    }
    if (await Promise.race([exited, pause(100, false)])) break;
  }
  throw new Error('Edge debugging endpoint did not start');
}

async function closeBrowser() {
  if (ws?.readyState === WebSocket.OPEN) {
    try { await Promise.race([call('Browser.close'), pause(1500)]); } catch { /* closing */ }
  }
  ws?.close();
  if (!(await Promise.race([exited, pause(2500, false)])) && proc.pid) {
    if (process.platform === 'win32') {
      const kill = spawn('taskkill.exe', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      await new Promise(resolve => { kill.once('exit', resolve); kill.once('error', resolve); });
    } else proc.kill('SIGKILL');
    await Promise.race([exited, pause(3000)]);
  }
  server.close();
  if (path.dirname(path.resolve(profile)) === path.resolve(tmpdir()) && path.basename(profile).startsWith('p2-edge-')) {
    try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }); } catch { /* profile may be held briefly on shutdown */ }
  }
}

let nextId = 0; const waiting = new Map(); const consoleLines = []; let loadResolve = null;
function onMessage(event) {
  const m = JSON.parse(event.data);
  if (m.method === 'Page.loadEventFired' && loadResolve) loadResolve();
  if (m.method === 'Runtime.consoleAPICalled') consoleLines.push(`${m.params.type}: ${m.params.args.map(a => a.value ?? a.description ?? '').join(' ')}`.slice(0, 300));
  if (m.method === 'Runtime.exceptionThrown') consoleLines.push('exception: ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text).slice(0, 300));
  const p = waiting.get(m.id);
  if (p) { waiting.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); }
}
const call = (method, params = {}) => new Promise((res, rej) => {
  const id = ++nextId;
  const timer = setTimeout(() => { waiting.delete(id); rej(new Error(`CDP command timed out: ${method}`)); }, 30_000);
  timer.unref();
  waiting.set(id, { res: value => { clearTimeout(timer); res(value); }, rej: error => { clearTimeout(timer); rej(error); } });
  try { ws.send(JSON.stringify({ id, method, params })); }
  catch (error) { waiting.get(id).rej(error); waiting.delete(id); }
});

/** Evaluate a function in the page with JSON arguments and return its JSON result. */
async function ev(fn, ...fnArgs) {
  const expression = `(${fn.toString()})(...${JSON.stringify(fnArgs)})`;
  const r = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error('page: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text).split('\n')[0]);
  return r.result.value;
}
async function open(width, height, { reduced = false, dpr = 1 } = {}) {
  await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: dpr, mobile: false });
  await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }] });
  const loaded = new Promise(r => { loadResolve = r; });
  await call('Page.navigate', { url: `${base}/src/web/cockpit/harness/index.html` });
  await Promise.race([loaded, pause(15000)]);
  for (let i = 0; i < 100; i++) { if (await ev(() => !!window.harness?.ready)) return; await pause(100); }
  throw new Error('harness did not load');
}
const shot = async name => { writeFileSync(path.join(outDir, name), Buffer.from((await call('Page.captureScreenshot', { format: 'png' })).data, 'base64')); return name; };
const mouse = (type, x, y, extra = {}) => call('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...extra });
const click = async (x, y) => { await mouse('mouseMoved', x, y, { buttons: 0 }); await mouse('mousePressed', x, y); await mouse('mouseReleased', x, y); };
const key = async (k, code, vk) => { await call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk }); await call('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk }); };
const waitFor = async (fn, ms = 10000, ...a) => { const end = Date.now() + ms; while (Date.now() < end) { if (await ev(fn, ...a)) return true; await pause(50); } return false; };
const stats = () => ev(() => window.harness.handle?.stats() ?? null);
const mountAndWait = async (options = null) => {
  await ev(o => { window.harness.mount(o ? Object.assign({}, o) : {}); }, options);
  return waitFor(() => { const s = window.harness.handle?.stats(); return s?.mode === '3d' && s.frames > 0; }, 15000);
};
const openingActive = () => ev(() => window.harness.handle?.stats().gfx?.opening);

async function driveOrbit({ warmup, duration, delay = 0 }) {
  return ev(({ warmup, duration, delay }) => new Promise(resolve => {
    const h = window.harness, root = h.handle.root, box = root.getBoundingClientRect();
    const cx = box.width / 2, cy = box.height / 2;
    const fire = (type, x, y, buttons) => root.dispatchEvent(new PointerEvent(type, {
      pointerId: 1, pointerType: 'mouse', isPrimary: true, bubbles: true, cancelable: true,
      clientX: box.left + x, clientY: box.top + y, buttons, button: 0,
    }));
    let start, previous, framesAtSampleStart;
    const intervals = [];
    fire('pointerdown', cx, cy, 1);
    function tick(time) {
      start ??= time;
      const elapsed = time - start;
      if (elapsed >= warmup) {
        framesAtSampleStart ??= h.handle.stats().frames;
        if (previous !== undefined) intervals.push(time - previous);
        previous = time;
      }
      if (elapsed >= warmup + duration) {
        fire('pointerup', cx, cy, 0);
        const { frames, gfx } = h.handle.stats();
        return resolve({ frames: frames - framesAtSampleStart, intervals, gfx });
      }
      fire('pointermove', cx + 170 * Math.sin(elapsed / 700), cy + 105 * Math.sin(elapsed / 530), 1);
      if (delay) {
        const until = performance.now() + delay;
        while (performance.now() < until) { /* Simulate sustained frame pressure without changing scene settings. */ }
      }
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }), { warmup, duration, delay });
}

// ---- checks ------------------------------------------------------------------------------------------------------
const checks = [];
let scenario = '';
const check = (name, pass, detail = '') => { checks.push({ scenario, name, pass: !!pass, detail: typeof detail === 'string' ? detail : JSON.stringify(detail) }); console.log(`${pass ? 'PASS' : 'FAIL'}  [${scenario}] ${name}${detail ? '  ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''}`); };
const evidence = {};
const LEAKS = ['Ledger', 'Reports', 'Imports', 'Invoices', 'Export', 'Check totals', 'export.mjs', 'Review export', 'Synthetic', 'Which date', 'claude:', 'codex:', 'toolu_'];

const scenarios = {
  async cold() {
    await open(1440, 900, { dpr: 1.5 });
    const before = requests.filter(r => /\/vendor\/three\//.test(r.path)).length;
    check('no Three.js request before the scene mounts', before === 0, `${before} requests`);
    const ok = await mountAndWait();
    check('scene reaches 3d mode', ok);
    const s = await stats();
    const modules = requests.filter(r => /\/vendor\/three\//.test(r.path));
    check('Three.js modules were requested on mount and served', modules.length >= 2 && modules.every(r => r.status === 200), modules.map(r => `${path.basename(r.path)}:${r.status}`));
    const probe = await ev(() => window.harness.probe());
    check('exactly one WebGL canvas and one WebGL context', probe.webglCanvases === 1 && probe.contexts === 1, probe);
    check('a frame was drawn', s.frames >= 1 && s.gfx.rendererFrames >= 1, { frames: s.frames, rendererFrames: s.gfx.rendererFrames, calls: s.gfx.calls });
    check('no waiting label was forced into a conflict', s.gfx.label.forced === 0, s.gfx.label);
    evidence.renderer = s.gfx.glRenderer;
    evidence.dpr = s.gfx.dpr;
    check('DPR capped at 1.25 with a device scale factor of 1.5', s.gfx.dpr <= 1.25, s.gfx.dpr);
    await pause(400);
    await shot('sparse-1440.png');
    await ev(() => window.harness.close());
  },

  async idle() {
    await open(1440, 900);
    await mountAndWait();
    await pause(1500);
    const a = await ev(() => ({ s: window.harness.handle.stats(), p: window.harness.probe() }));
    await pause(5000);
    const b = await ev(() => ({ s: window.harness.handle.stats(), p: window.harness.probe() }));
    check('no frame drawn over 5 s of quiet (scene counter)', b.s.frames === a.s.frames, `${a.s.frames} -> ${b.s.frames}`);
    check('no frame drawn over 5 s of quiet (renderer.info.render.frame)', b.s.gfx.rendererFrames === a.s.gfx.rendererFrames, `${a.s.gfx.rendererFrames} -> ${b.s.gfx.rendererFrames}`);
    check('no animation frame requested over 5 s of quiet (page counter)', b.p.raf.requested === a.p.raf.requested, `${a.p.raf.requested} -> ${b.p.raf.requested}`);
    evidence.quiet = { seconds: 5, sceneFrames: b.s.frames - a.s.frames, rendererFrames: b.s.gfx.rendererFrames - a.s.gfx.rendererFrames, rafRequests: b.p.raf.requested - a.p.raf.requested };

    // A snapshot that differs only in its clock schedules nothing.
    await ev(() => { const { snapshots } = window.harness.fixtures; window.harness.set({ ...snapshots.sparse, now: snapshots.sparse.now + 5000, uptime: snapshots.sparse.uptime + 5000 }); });
    await pause(600);
    const c = await stats();
    check('a clock-only snapshot draws no frame', c.frames === b.s.frames, `${b.s.frames} -> ${c.frames}`);
    check('a clock-only snapshot is counted as a quiet event', c.quietEvents === b.s.quietEvents + 1, `${b.s.quietEvents} -> ${c.quietEvents}`);

    // A real change after the scene went idle draws.
    await ev(() => { const { snapshots } = window.harness.fixtures; const first = snapshots.sparse.sessions[0];
      window.harness.set({ ...snapshots.sparse, now: snapshots.sparse.now + 6000, sessions: [{ ...first, status: 'idle', needsYou: null }, ...snapshots.sparse.sessions.slice(1)] }); });
    await pause(700);
    const d = await stats();
    check('an event after idle draws a frame', d.frames > c.frames && d.frames - c.frames <= 3, `${c.frames} -> ${d.frames}`);
    await pause(1500);
    const e = await stats();
    check('and the scene goes idle again', e.frames === d.frames, `${d.frames} -> ${e.frames}`);
    evidence.wake = { framesForOneEvent: d.frames - c.frames };

    // Hidden tab: nothing is requested, one frame on return.
    await ev(() => { window.__hide = true; Object.defineProperty(document, 'hidden', { configurable: true, get: () => window.__hide }); document.dispatchEvent(new Event('visibilitychange')); });
    const h0 = await ev(() => ({ s: window.harness.handle.stats(), p: window.harness.probe() }));
    await ev(() => { const { snapshots } = window.harness.fixtures; window.harness.set({ ...snapshots.sparse, now: snapshots.sparse.now + 7000 }); });
    await pause(600);
    const h1 = await ev(() => ({ s: window.harness.handle.stats(), p: window.harness.probe() }));
    check('a change while hidden requests no animation frame', h1.p.raf.requested === h0.p.raf.requested && h1.s.frames === h0.s.frames, `rAF ${h0.p.raf.requested} -> ${h1.p.raf.requested}`);
    check('the hidden change is recorded, not drawn', h1.s.hiddenSkips > h0.s.hiddenSkips, `hiddenSkips ${h0.s.hiddenSkips} -> ${h1.s.hiddenSkips}`);
    await ev(() => { window.__hide = false; document.dispatchEvent(new Event('visibilitychange')); });
    await pause(700);
    const h2 = await stats();
    check('returning to visible draws exactly one revalidating frame', h2.frames - h1.s.frames === 1, `${h1.s.frames} -> ${h2.frames}`);
    await ev(() => window.harness.close());
  },

  async anchoring() {
    await open(1440, 900);
    await mountAndWait();
    await pause(500);
    const sample = () => ev(() => {
      const h = window.harness, s = h.handle.stats();
      const { width, height } = h.hostRect();
      const positions = h.fixtures.snapshots.sparse.sessions.map(session => h.handle.screenOf(h.handle.keyOf(session.id)));
      return { width, height, positions: positions.map(p => p && { u: p.x / width, v: p.y / height }), camera: s.gfx.view };
    });
    const wide = await sample();
    await ev(() => window.harness.setSize(976, 696));
    await pause(700);
    const narrow = await sample();
    await shot('sparse-1440-inspector-width.png');
    const framed = ({ positions }) => positions.every(p => p && p.u > 0.03 && p.u < 0.97 && p.v > 0.03 && p.v < 0.97)
      && Math.min(...positions.map(p => p.u)) < 0.5 && Math.max(...positions.map(p => p.u)) > 0.5;
    check('the map stays in frame and spans the scene centre after the inspector takes width', framed(wide) && framed(narrow), { wide, narrow });
    evidence.anchoring = { wide, narrow };
    await ev(() => window.harness.close());
  },

  async insertion() {
    // Pure layout: before and after an unrelated insertion (dense fixture).
    const { createLayout } = await import(pathToFileURL(path.join(repo, 'src/web/cockpit/layout.mjs')).href);
    const { projectSnapshot } = await import(pathToFileURL(path.join(repo, 'src/web/cockpit/projection.mjs')).href);
    const { snapshots } = await import(pathToFileURL(path.join(repo, 'tests/fixtures/cockpit/public.mjs')).href);
    const model = projectSnapshot(snapshots.dense, { expanded: new Set(['project:Ledger']) });
    const input = m => ({ groups: m.groups.map(({ key }) => ({ key })), entities: m.entities });
    const layout = createLayout();
    const before = layout.update(input(model));
    const extra = input(model);
    extra.groups.push({ key: 'Aardvark' });
    extra.entities.push({ key: 'new-session-1', groupKey: 'Aardvark', parentKey: null, sortKey: 1, kind: 'session' }, { key: 'new-agent-1', groupKey: 'Aardvark', parentKey: 'new-session-1', sortKey: 2, kind: 'sub' }, { key: 'new-session-2', groupKey: 'Ledger', parentKey: null, sortKey: -1, kind: 'session' });
    const after = layout.update(extra);
    const relative = (world, node) => {
      const platform = world.groups.get(node.groupKey);
      return [node.x - platform.x, node.z - platform.z, node.y].map(n => +n.toFixed(6));
    };
    const rows = [...before.nodes].map(([key, oldNode]) => {
      const newNode = after.nodes.get(key), e = model.byKey.get(key);
      return { entity: e.kind === 'sat' ? e.groupKey + ' +' + e.count : e.project + ' / ' + e.title, before: relative(before, oldNode), after: relative(after, newNode) };
    });
    const beforeOrder = [...before.groups.keys()], afterOrder = [...after.groups.keys()];
    check('layout: every surviving node keeps its position relative to its platform', rows.every(r => JSON.stringify(r.before) === JSON.stringify(r.after)), { nodes: rows.length });
    check('layout: a new project appends to the orbit and redistributes project angles', JSON.stringify(afterOrder) === JSON.stringify([...beforeOrder, 'Aardvark']) && beforeOrder.some(key => after.groups.get(key).angle !== before.groups.get(key).angle), { beforeOrder, afterOrder });
    evidence.insertion = { inserted: ['Aardvark/new-session-1 (+1 subagent, new project)', 'Ledger/new-session-2 (new member of an existing project)'], beforeOrder, afterOrder, rows };
    writeFileSync(path.join(outDir, 'layout-insertion.json'), JSON.stringify(evidence.insertion, null, 2) + '\n');

    // In the page: the same insertion on screen, with the camera untouched by the operator and after an orbit.
    await open(1440, 900);
    await ev(() => window.harness.useSnapshot(window.harness.fixtures.snapshots.dense));
    await mountAndWait();
    await pause(500);
    const grab = () => ev(() => { const { snapshots } = window.harness.fixtures, h = window.harness; const keys = snapshots.dense.sessions.map(s => h.handle.keyOf(s.id)); const out = {};
      keys.forEach((k, i) => { const w = h.handle.worldOf(k), sc = h.handle.screenOf(k); if (w && sc) out[i] = { w: [w.x, w.z], s: [Math.round(sc.x * 10) / 10, Math.round(sc.y * 10) / 10] }; }); return out; });
    const withNew = () => ev(() => { const { snapshots } = window.harness.fixtures; const base = snapshots.dense.sessions[3];
      window.harness.set({ ...snapshots.dense, now: snapshots.dense.now + 1000, sessions: [...snapshots.dense.sessions, { ...base, id: 'aardvark-1', project: 'Aardvark', title: 'Inserted work', status: 'busy', subagents: [], agentsRunning: 0 }] }); });
    const a = await grab(); await withNew(); await pause(900); const b = await grab();
    const worldMoved = Object.keys(a).filter(k => JSON.stringify(a[k].w) !== JSON.stringify(b[k]?.w)).length;
    const screenMoved = Object.keys(a).filter(k => JSON.stringify(a[k].s) !== JSON.stringify(b[k]?.s)).length;
    check('browser: existing sessions stay visible in the scene as the orbit redistributes', Object.keys(a).every(k => b[k]) && worldMoved > 0 && screenMoved > 0, { nodes: Object.keys(a).length, worldMoved, screenMoved });
    evidence.insertionScreen = { cameraUntouched: { nodes: Object.keys(a).length, worldMoved, screenMoved } };
    await ev(() => window.harness.close());
    await ev(() => window.harness.useSnapshot(window.harness.fixtures.snapshots.dense));
    await mountAndWait(); await pause(400);
    const { x: hx, y: hy } = await ev(() => window.harness.hostRect());
    await mouse('mouseMoved', hx + 12, hy + 12, { buttons: 0 }); await mouse('mousePressed', hx + 12, hy + 12);
    for (let i = 1; i <= 8; i++) await mouse('mouseMoved', hx + 12 + i * 8, hy + 12 + i * 3);
    await mouse('mouseReleased', hx + 76, hy + 36); await pause(300);
    const beforeOrbitChange = (await stats()).gfx.view;
    await withNew(); await pause(900);
    const afterOrbitChange = (await stats()).gfx.view;
    check('browser: an insertion preserves the manual orbit angles and zoom', ['az', 'elev', 'zoom'].every(key => beforeOrbitChange[key] === afterOrbitChange[key]), { beforeOrbitChange, afterOrbitChange });
    evidence.insertionScreen.afterOrbit = { beforeOrbitChange, afterOrbitChange };
    await ev(() => window.harness.close());
  },

  async interaction() {
    await open(1440, 900);
    await ev(() => window.harness.useSnapshot(window.harness.fixtures.snapshots.dense));
    await mountAndWait();
    await pause(600);
    const { x: hx, y: hy } = await ev(() => window.harness.hostRect());
    const pos = key => ev(k => window.harness.handle.screenOf(k), key);
    const keyOf = (id, agent = null) => ev((i, a) => window.harness.handle.keyOf(i, a), id, agent);
    const waitingKey = await keyOf('claude:export/α');
    const wp = await pos(waitingKey);
    await click(hx + wp.x, hy + wp.y);
    await pause(150);
    let state = await ev(() => ({ sel: window.harness.state.selections.slice(), stats: window.harness.handle.stats() }));
    check('a click on a node selects it through the shared callback', state.sel.length === 1 && state.sel[0].sessionId === 'claude:export/α' && state.sel[0].agentId === null, state.sel);
    check('the callback is the only channel: a click sends no action', await ev(() => !('submit' in window.harness.state) && Object.keys(window.harness.state).join() === 'project,discreet,selections'));
    check('the selection is mirrored in the accessible list', await ev(() => !!window.harness.handle.root.querySelector('[role=option][aria-selected=true]')));
    await pause(300);
    await shot('dense-1440-selected.png');

    // A drag past the threshold orbits and never selects.
    const before = await ev(() => ({ ...window.harness.handle.stats().gfx.view, sel: window.harness.state.selections.length }));
    const sx = hx + 12, sy = hy + 12;
    await mouse('mouseMoved', sx, sy, { buttons: 0 }); await mouse('mousePressed', sx, sy);
    for (let i = 1; i <= 12; i++) await mouse('mouseMoved', sx + i * 10, sy + i * 4);
    await mouse('mouseReleased', sx + 120, sy + 48);
    await pause(200);
    const after = await ev(() => ({ ...window.harness.handle.stats().gfx.view, sel: window.harness.state.selections.length }));
    check('a drag orbits the camera', Math.abs(after.az - before.az) > 5 && after.elev !== before.elev, { before: [before.az, before.elev], after: [after.az, after.elev] });
    check('a drag selects nothing', after.sel === before.sel);
    // A small movement is a click, not a drag.
    const tiny = await pos(waitingKey);
    await mouse('mouseMoved', hx + tiny.x, hy + tiny.y, { buttons: 0 }); await mouse('mousePressed', hx + tiny.x, hy + tiny.y);
    await mouse('mouseMoved', hx + tiny.x + 2, hy + tiny.y + 1); await mouse('mouseReleased', hx + tiny.x + 2, hy + tiny.y + 1);
    await pause(150);
    check('a 2 px wobble is still a click', await ev(() => window.harness.state.selections.length) === before.sel + 1);

    // Limits.
    for (let i = 0; i < 40; i++) await call('Input.dispatchMouseEvent', { type: 'mouseWheel', x: hx + 600, y: hy + 300, deltaX: 0, deltaY: -400 });
    await pause(200);
    const zin = (await ev(() => window.harness.handle.stats().gfx.view));
    for (let i = 0; i < 80; i++) await call('Input.dispatchMouseEvent', { type: 'mouseWheel', x: hx + 600, y: hy + 300, deltaX: 0, deltaY: 400 });
    await pause(200);
    const zout = (await ev(() => window.harness.handle.stats().gfx.view));
    check('zoom is limited at both ends', zin.zoom <= 3.2 + 1e-9 && zout.zoom >= 0.55 - 1e-9 && zin.zoom > 3 && zout.zoom < 0.6, { max: zin.zoom, min: zout.zoom });
    await mouse('mouseMoved', sx, sy, { buttons: 0 }); await mouse('mousePressed', sx, sy);
    for (let i = 1; i <= 30; i++) await mouse('mouseMoved', sx + i * 10, sy - i * 40);
    await mouse('mouseReleased', sx + 300, sy - 1200);
    await pause(200);
    const tilt = await ev(() => window.harness.handle.stats().gfx.view);
    check('tilt and azimuth are limited', tilt.elev >= 20 && tilt.elev <= 80 && Math.abs(tilt.az) <= 80, { elev: tilt.elev, az: tilt.az });
    // Reset.
    await ev(() => window.harness.handle.root.querySelector('.cs-reset').click());
    await pause(900);
    const reset = await ev(() => window.harness.handle.stats().gfx.view);
    check('Reset view restores the home camera', reset.zoom === 1 && reset.az === 0 && Math.abs(reset.elev - 52) < 1e-6, { zoom: reset.zoom, az: reset.az, elev: reset.elev });

    // Nearest node wins between two close circles.
    const near = await ev(() => { const h = window.harness, ids = h.handle.root.querySelectorAll('[role=option]').length; const keys = [];
      for (const e of h.fixtures.snapshots.dense.sessions) keys.push(h.handle.keyOf(e.id));
      for (const e of h.fixtures.snapshots.dense.sessions) for (const a of e.subagents || []) keys.push(h.handle.keyOf(e.id, a.id));
      let best = null; for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) { const a = h.handle.screenOf(keys[i]), b = h.handle.screenOf(keys[j]); if (!a || !b) continue; const d = Math.hypot(a.x - b.x, a.y - b.y); if (!best || d < best.d) best = { d, a: keys[i], b: keys[j], pa: a, pb: b }; }
      return best; });
    evidence.closestPair = { distancePx: +near.d.toFixed(1) };
    if (near.d < 44) {
      const at = f => ({ x: hx + near.pa.x + (near.pb.x - near.pa.x) * f, y: hy + near.pa.y + (near.pb.y - near.pa.y) * f });
      const pickKey = async f => { const p = at(f); const n = (await ev(() => window.harness.state.selections.length)); await click(p.x, p.y); await pause(120); return ev(m => { const s = window.harness.state.selections; return s.length > m ? s[s.length - 1] : null; }, n); };
      const nearA = await pickKey(0.3), nearB = await pickKey(0.7);
      check('between two circles closer than 44 px the nearer node wins', !!nearA && !!nearB && JSON.stringify(nearA) !== JSON.stringify(nearB), { distance: near.d.toFixed(1) });
    } else {
      check('closest node pair in the dense scene is at least 44 px apart (clipping not exercised)', true, `${near.d.toFixed(1)} px`);
    }

    // Keyboard through the list.
    await ev(() => { window.harness.state.selections.length = 0; window.harness.handle.root.querySelector('.cs-list').focus(); });
    await key('ArrowRight', 'ArrowRight', 39); await key('ArrowRight', 'ArrowRight', 39); await key('Enter', 'Enter', 13);
    await pause(150);
    const kb = await ev(() => ({ sel: window.harness.state.selections.slice(), order: [...window.harness.handle.root.querySelectorAll('[role=option]')].map(e => e.getAttribute('aria-label')), active: document.querySelector('.cs-list').getAttribute('aria-activedescendant') }));
    check('arrow keys and Enter select through the same callback', kb.sel.length === 1, kb.sel);
    check('the list exposes aria-activedescendant', !!kb.active);
    await key('End', 'End', 35); await key('Enter', 'Enter', 13); await pause(120);
    const last = await ev(() => window.harness.state.selections.slice(-1)[0]);
    await key('Home', 'Home', 36); await key('Enter', 'Enter', 13); await pause(120);
    const first = await ev(() => window.harness.state.selections.slice(-1)[0]);
    check('Home and End jump to the first and last node', JSON.stringify(first) !== JSON.stringify(last), { first, last });
    await ev(() => window.harness.close());
  },

  async lifecycle() {
    await open(1440, 900);
    await ev(() => window.harness.useSnapshot(window.harness.fixtures.snapshots.dense));
    const cycles = [];
    const heap = async () => { await call('HeapProfiler.collectGarbage'); return (await call('Runtime.getHeapUsage')).usedSize; };
    for (let i = 0; i < 12; i++) {
      await ev(() => window.harness.mount());
      await waitFor(() => window.harness.handle?.stats().mode === '3d', 15000);
      await pause(150);
      const live = await stats();
      await ev(() => window.harness.close());
      const done = await ev(() => { const probe = window.harness.probe(); return { probe, listeners: window.harness.listeners(), sceneNodes: document.querySelectorAll('.cockpit-scene').length, labels: document.querySelectorAll('.cs-label, .cs-group, .cs-badge').length }; });
      cycles.push({ before: live.gfx && { geometries: live.gfx.geometries, textures: live.gfx.textures, programs: live.gfx.programs, objects: live.gfx.objects }, done });
    }
    const final = await ev(() => { const closed = window.harness.handle; return { probe: window.harness.probe() }; });
    // Per-cycle disposal numbers come from the handle's closing record.
    const records = [];
    for (let i = 0; i < 3; i++) {
      await ev(() => window.harness.mount());
      await waitFor(() => window.harness.handle?.stats().mode === '3d', 15000);
      await pause(120);
      const h = await ev(() => { const handle = window.harness.handle; handle(); return handle.stats().finalGfx; });
      records.push(h);
    }
    await pause(300);
    const probe = await ev(() => window.harness.probe());
    check('every WebGL context created was released (context lost) after 15 mount/close cycles', probe.contexts === probe.lost && probe.contexts >= 15, probe);
    check('no canvas, scene root, label or listener is left in the page', probe.canvases === 0 && cycles.every(c => c.done.sceneNodes === 0 && c.done.labels === 0 && Object.values(c.done.listeners).every(n => n === 0)), cycles[cycles.length - 1].done);
    check('every requested animation frame either fired or was cancelled on close',
      probe.raf.pending === 0 && probe.raf.requested === probe.raf.fired + probe.raf.cancelled, probe.raf);
    check('renderer.info.memory returns to zero geometries, textures and programs once owned resources are disposed', records.every(r => r.afterResources && r.afterResources.geometries === 0 && r.afterResources.textures === 0 && r.afterResources.programs === 0), records);
    check('the context is lost after the renderer is disposed', records.every(r => r.afterRenderer?.contextLost === true), records.map(r => r.afterRenderer));
    check('disposal raised no error', records.every(r => r.errors === 0));
    const beforeCounts = cycles.map(c => c.before);
    const { geometries, objects, textures } = beforeCounts[0];
    check('live GPU object counts are identical on every cycle (no growth after warm-up)', ['geometries', 'objects', 'textures', 'programs'].every(key => new Set(beforeCounts.map(c => c[key])).size === 1), beforeCounts[0]);
    // JS heap after warm-up: 3 warm-up cycles, then 10 more.
    await ev(() => window.harness.mount()); await waitFor(() => window.harness.handle?.stats().mode === '3d', 15000); await ev(() => window.harness.close());
    const h0 = await heap();
    for (let i = 0; i < 10; i++) { await ev(() => window.harness.mount()); await waitFor(() => window.harness.handle?.stats().mode === '3d', 15000); await pause(100); await ev(() => window.harness.close()); }
    const h1 = await heap();
    check('JS heap after ten more cycles stays within 4 MB of the warm baseline', h1 - h0 < 4 * 1024 * 1024, `${((h1 - h0) / 1024).toFixed(0)} KiB growth (${(h0 / 1048576).toFixed(1)} -> ${(h1 / 1048576).toFixed(1)} MiB)`);
    evidence.lifecycle = { cycles: 25, contexts: probe.contexts, lost: probe.lost, disposal: records[0], liveObjects: { geometries, objects, textures }, heapKiB: Math.round((h1 - h0) / 1024) };
  },

  async races() {
    await open(1440, 900);
    const probe = () => ev(() => window.harness.probe());
    // Leave before the import resolves.
    await ev(() => { const h = window.harness; h.gate = []; const loader = () => new Promise((resolve, reject) => h.gate.push({ resolve, reject })).then(() => import('/src/web/vendor/three/three.module.min.js')); h.mount({ loadThree: loader }); });
    const closeFirst = await ev(() => { window.harness.close(); window.harness.gate[0].resolve(); return true; });
    await pause(600);
    let p = await probe();
    check('closing before the import resolves creates no renderer and no canvas', closeFirst && p.contexts === 0 && p.canvases === 0, p);
    // Enter, leave, enter before either import resolves: only the last mounts.
    await ev(() => { const h = window.harness; h.gate = []; const loader = () => new Promise(resolve => h.gate.push({ resolve })).then(() => import('/src/web/vendor/three/three.module.min.js'));
      h.mount({ loadThree: loader }); h.close(); h.mount({ loadThree: loader }); h.gate[1].resolve(); h.gate[0].resolve(); });
    await waitFor(() => window.harness.handle?.stats().mode === '3d', 15000);
    await pause(300);
    p = await probe();
    check('enter, leave, enter before the import resolves mounts only the last scene', p.contexts === 1 && p.webglCanvases === 1, p);
    await ev(() => window.harness.close());
    // The outer lifetime aborting closes synchronously, and closing twice is safe.
    await ev(() => { window.harness.mount(); window.harness.abortOuter(); });
    const twice = await ev(() => { const h = window.harness.handle; const r = []; try { h(); h(); r.push('ok'); } catch (e) { r.push(String(e)); } return { r, closed: h.stats().closed, scenes: document.querySelectorAll('.cockpit-scene').length }; });
    check('an aborted outer signal closes the scene and close() is safe twice', twice.closed && twice.scenes === 0 && twice.r[0] === 'ok', twice);
    await pause(400);
    p = await probe();
    check('no context or canvas survives an abort during loading', p.canvases === 0 && p.contexts === p.lost, p);
  },

  async fallback() {
    await open(1440, 900);
    await ev(() => window.harness.useSnapshot(window.harness.fixtures.snapshots.sparse));
    // Module failure.
    await ev(() => { const h = window.harness; h.flaky = { fail: true }; h.mount({ loadThree: () => h.flaky.fail ? Promise.reject(new Error('module missing')) : import('/src/web/vendor/three/three.module.min.js') }); });
    check('a rejected module import shows the fallback list', await waitFor(() => window.harness.handle?.stats().mode === 'fallback', 5000));
    let s = await ev(() => { const r = window.harness.handle.root; const list = r.querySelector('.cs-list'); const b = list.getBoundingClientRect(); return { rows: r.querySelectorAll('[role=option]').length, listH: b.height, status: r.querySelector('.cs-status-text').textContent, retry: !r.querySelector('.cs-status .cs-btn').hidden, canvases: document.querySelectorAll('canvas').length }; });
    check('the list is visible with a banner and an explicit Retry', s.rows === 4 && s.listH > 100 && /unavailable/.test(s.status) && s.retry && s.canvases === 0, s);
    await shot('fallback-1440.png');
    const { x: hx, y: hy } = await ev(() => window.harness.hostRect());
    const rowAt = await ev(() => { const r = [...window.harness.handle.root.querySelectorAll('[role=option]')].find(e => /Needs you/i.test(e.textContent)).getBoundingClientRect(); return { x: r.left + 120, y: r.top + 20 }; });
    await click(rowAt.x, rowAt.y);
    await pause(120);
    check('selecting a list row calls the same selection callback', (await ev(() => window.harness.state.selections.slice(-1)[0]))?.sessionId === 'claude:export/α');
    // Fix the module and press Retry: one canvas, selection kept.
    await ev(() => { window.harness.flaky.fail = false; window.harness.handle.root.querySelector('.cs-status .cs-btn').click(); });
    const fixed = await waitFor(() => window.harness.handle?.stats().mode === '3d', 15000);
    await pause(300);
    const retried = await ev(() => ({ probe: window.harness.probe(), selected: !!window.harness.handle.root.querySelector('[role=option][aria-selected=true]') }));
    check('Retry after the module recovers mounts one WebGL canvas and keeps the selection', fixed && retried.probe.webglCanvases === 1 && retried.selected && retried.probe.contexts === 1, retried);
    await ev(() => window.harness.close());
    // Renderer creation fails.
    await ev(() => { window.harness.mount({ loadThree: async () => { const T = await import('/src/web/vendor/three/three.module.min.js'); return { ...T, WebGLRenderer: class { constructor() { throw new Error('WebGL unavailable'); } } }; } }); });
    check('a renderer that cannot be created falls back and leaves no canvas', await waitFor(() => window.harness.handle?.stats().mode === 'fallback', 5000) && (await ev(() => document.querySelectorAll('canvas').length)) === 0);
    await ev(() => window.harness.close());
    // A renderer that gets a context and then throws is cleaned up.
    const before = await ev(() => window.harness.probe());
    await ev(() => { window.harness.mount({ loadThree: async () => { const T = await import('/src/web/vendor/three/three.module.min.js'); return { ...T, WebGLRenderer: class { constructor({ canvas }) { canvas.getContext('webgl2'); throw new Error('half built'); } } }; } }); });
    await waitFor(() => window.harness.handle?.stats().mode === 'fallback', 5000);
    await pause(200);
    const half = await ev(() => window.harness.probe());
    check('a partly constructed renderer releases its context and canvas', half.contexts === before.contexts + 1 && half.lost === before.lost + 1 && half.canvases === 0, { before, half });
    await ev(() => window.harness.close());

    // Context loss, selection kept, explicit retry with one canvas.
    await ev(() => window.harness.mount());
    await waitFor(() => window.harness.handle?.stats().mode === '3d', 15000);
    const wk = await ev(() => window.harness.handle.keyOf('claude:export/α'));
    const wp = await ev(k => window.harness.handle.screenOf(k), wk);
    await click(hx + wp.x, hy + wp.y);
    await pause(200);
    const lostCtx = await ev(() => window.harness.loseContext());
    check('the context loss was injected', lostCtx);
    await waitFor(() => window.harness.handle?.stats().mode === 'fallback', 5000);
    s = await ev(() => { const r = window.harness.handle.root; return { mode: window.harness.handle.stats().mode, selected: !!r.querySelector('[role=option][aria-selected=true]'), canvases: document.querySelectorAll('canvas').length, status: r.querySelector('.cs-status-text').textContent, contextLoss: window.harness.handle.stats().contextLoss }; });
    check('context loss shows the fallback, keeps the HTML selection and removes the canvas', s.mode === 'fallback' && s.selected && s.canvases === 0 && /context/.test(s.status) && s.contextLoss === 1, s);
    await ev(() => window.harness.handle.root.querySelector('.cs-status .cs-btn').click());
    const back = await waitFor(() => window.harness.handle?.stats().mode === '3d', 15000);
    await pause(300);
    const afterRetry = await ev(() => ({ probe: window.harness.probe(), selected: !!window.harness.handle.root.querySelector('[role=option][aria-selected=true]'), frames: window.harness.handle.stats().frames }));
    check('Retry draws again with exactly one WebGL canvas and the selection intact', back && afterRetry.probe.webglCanvases === 1 && afterRetry.selected && afterRetry.frames >= 1 && afterRetry.probe.contexts - afterRetry.probe.lost === 1, afterRetry);
    await shot('after-retry-1440.png');
    await ev(() => window.harness.close());
  },

  async discreet() {
    await open(1440, 900);
    await ev(() => window.harness.useSnapshot(window.harness.fixtures.snapshots.dense));
    await mountAndWait();
    await pause(400);
    const probe = () => ev(leaks => { const r = window.harness.handle.root; const html = r.outerHTML + ' ' + document.title; return leaks.filter(l => html.includes(l)); }, LEAKS);
    const named = await probe();
    check('control: the normal display does contain project and session names', named.length > 3, named);
    await ev(() => window.harness.setDiscreet(true));
    await pause(600);
    const hidden = await probe();
    const aliasRows = await ev(() => [...window.harness.handle.root.querySelectorAll('[role=option]')].slice(0, 3).map(e => e.getAttribute('aria-label')));
    check('discreet display removes names, tools and identifiers from text, attributes and accessible names', hidden.length === 0, { leaks: hidden, sample: aliasRows });
    await shot('discreet-1440.png');
    await ev(() => window.harness.setDiscreet(false));
    await pause(400);
    check('opting out restores the names', (await probe()).length > 3);
    await ev(() => window.harness.close());
  },

  async motion() {
    await open(1440, 900);
    await ev(() => window.harness.setEffects(true));
    await mountAndWait();
    await key('x', 'KeyX', 88);
    const drive = async rm => {
      await ev(v => window.harness.setReducedMotion(v), rm);
      await ev(() => window.harness.handle.root.querySelector('.cs-canvas').dispatchEvent(new WheelEvent('wheel', { deltaY: -300, bubbles: true, cancelable: true })));
      await pause(300);
      const a = await stats();
      await ev(() => window.harness.handle.root.querySelector('.cs-reset').click());
      const tweened = await waitFor(() => window.harness.handle.stats().gfx.tween, 350);
      await pause(900);
      const b = await stats();
      return { tweened, frames: b.frames - a.frames, settled: !b.gfx.tween && b.gfx.view.zoom === 1 };
    };
    const normal = await drive(false);
    const reduced = await drive(true);
    check('reset animates naturally and settles immediately with reduced motion', normal.tweened && normal.settled && !reduced.tweened && reduced.settled && reduced.frames <= 2, { normal, reduced });
    evidence.motion = { normal, reduced };
    await ev(() => window.harness.close());
  },

  async opening() {
    const mountOpening = async ({ reduced = false, effects = true, measure = false } = {}) => {
      await open(1440, 900, { reduced });
      await ev((on, measure) => {
        window.harness.setEffects(on);
        if (!measure) return;
        const times = window.openingTimes = {};
        const observer = new MutationObserver(records => {
          const root = records[0].target;
          if (root.hasAttribute('data-opening')) times.started = performance.now();
          else if (times.started !== undefined) { times.ended = performance.now(); observer.disconnect(); }
        });
        observer.observe(document.getElementById('host'), { subtree: true, attributes: true, attributeFilter: ['data-opening'] });
      }, effects, measure);
      return mountAndWait();
    };
    await mountOpening({ measure: true });
    const normal = await openingActive();
    const ended = await waitFor(() => window.openingTimes.ended !== undefined, 3000);
    const elapsed = await ev(() => Math.round(window.openingTimes.ended - window.openingTimes.started));
    check('opening runs on entry and completes within 2.5 s', normal && ended && elapsed > 2000 && elapsed <= 2500 && !(await openingActive()), elapsed);

    await mountOpening();
    const beforeKey = await openingActive();
    await key('x', 'KeyX', 88);
    const afterKey = await openingActive();
    check('a keyboard press skips the opening', beforeKey === true && afterKey === false, { beforeKey, afterKey });

    await mountOpening();
    const beforeClick = await openingActive();
    const { x, y } = await ev(() => window.harness.hostRect());
    await click(x + 24, y + 32);
    const afterClick = await openingActive();
    check('a pointer click skips the opening', beforeClick === true && afterClick === false, { beforeClick, afterClick });

    await mountOpening({ reduced: true });
    const reducedOpening = await openingActive();
    check('prefers-reduced-motion skips the opening', reducedOpening === false, reducedOpening);

    await mountOpening({ effects: false });
    const effectsOffOpening = await openingActive();
    check('EFFECTS off skips the opening', effectsOffOpening === false, effectsOffOpening);
    evidence.opening = { observedMs: elapsed, beforeKey, afterKey, beforeClick, afterClick, reducedOpening, effectsOffOpening };

    if (native) {
      await open(1440, 900);
      await ev(() => {
        window.harness.useSnapshot(window.harness.fixtures.snapshots.dense);
        window.harness.setEffects(true);
      });
      const stills = [];
      // Capture each delay on a fresh opening so a slow screenshot cannot delay the next sample.
      for (const ms of [450, 900, 1350, 1800]) {
        await mountAndWait();
        await pause(ms);
        if (await openingActive()) stills.push(await shot(`opening-after-first-frame-${ms}ms.png`));
      }
      evidence.opening.stills = stills;
      check('native browser captured four in-progress opening frames', stills.length === 4, stills);
    }
    await ev(() => window.harness.close());
  },

  async dense() {
    await open(1440, 900);
    await ev(() => window.harness.useSnapshot(window.harness.fixtures.snapshots.dense));
    await mountAndWait();
    await pause(500);
    const s0 = await stats();
    check('dense scene: waiting label kept, others suppressed by priority', s0.gfx.label.forced === 0 && s0.gfx.label.placed > 0, s0.gfx.label);
    evidence.denseLabels = s0.gfx.label;
    const orbitObjects = await ev(() => window.harness.handle.orbitObjects());
    check('no mesh or line at world.orbit.radius (the orbit track is gone, P2-03)', s0.gfx.orbitRadius > 0 && orbitObjects === 0, { orbitRadius: s0.gfx.orbitRadius, orbitObjects });
    // Orbit for ~2 s and sample draw cost and frame interval.
    const { x: hx, y: hy } = await ev(() => window.harness.hostRect());
    const sx = hx + 700, sy = hy + 300;
    await mouse('mouseMoved', sx, sy, { buttons: 0 }); await mouse('mousePressed', sx, sy);
    for (let i = 1; i <= 120; i++) { await mouse('mouseMoved', sx + 160 * Math.sin(i / 12), sy + 90 * Math.cos(i / 9)); await pause(16); }
    await mouse('mouseReleased', sx, sy);
    await pause(300);
    const s1 = await stats();
    evidence.orbit = { drawMs: s1.gfx.drawMs, intervalMs: s1.gfx.intervalMs, renderer: s1.gfx.glRenderer, note: 'software rendering unless --native was used' };
    check('orbit samples were captured (timing reported, not gated on software rendering)', !!s1.gfx.drawMs && s1.gfx.drawMs.n > 20, s1.gfx.drawMs);
    await shot('dense-1440-orbit.png');
    await ev(() => window.harness.close());
  },

  async vitals() {
    // P2-04: the hub readout, gauges and satellites against the drawer's own component, from one fixture.
    const OUTSIDE = ['Ledger sync', 'Reports bot'];
    await open(1440, 900);
    await ev(outside => {
      const h = window.harness, base = h.fixtures.snapshots.dense, now = base.now;
      const snapshot = { ...base,
        totals: { ...base.totals, tokensToday: { input: 1234567, output: 89012, cacheWrite: 3456, cacheRead: 999999 }, plansInProgress: 2 },
        plans: [...base.plans, { ...base.plans[0], slug: 'second' }, { ...base.plans[0], slug: 'third' }],
        account: { fiveHour: { pct: 42.4, resetsAt: now + (2 * 60 + 5) * 60_000 }, sevenDay: { pct: 75, resetsAt: now + (3 * 24 + 4) * 3_600_000 } },
        external: [
          { source: 'cloudwatch', provider: 'bedrock', model: 'claude-opus-5-5', modelRaw: 'claude-opus-5-5', app: outside[0], tokens: { input: 52000, output: 3100, cacheRead: 0 }, windowEnd: now, delayed: true },
          { source: 'ingest', provider: 'openai', model: 'gpt-test-codex', modelRaw: 'gpt-test-codex', app: outside[1], tokens: { input: 900, output: 80, cacheRead: 0 }, windowEnd: now, delayed: false },
        ] };
      window.vitalsFixture = snapshot;
      h.useSnapshot(snapshot);
    }, OUTSIDE);
    await mountAndWait();
    await pause(500);
    // The drawer: the real components/vitals.mjs component, fed the same snapshot and the same clock.
    const both = await ev(async () => {
      const { createVitalsComponents } = await import('/src/web/components/vitals.mjs');
      const odo = () => { const el = document.createElement('span'); return { el, set(v) { el.textContent = v; } }; };
      const h = window.harness, comp = createVitalsComponents({ now: () => h.store.getServerTime(), odo }).vitals();
      comp.update(h.store.getSnapshot());
      const cell = label => [...comp.el.querySelectorAll('.vital')].find(e => e.querySelector('.vital-l')?.textContent === label);
      const mv = [...comp.el.querySelectorAll('.acct .mv')].map(e => e.textContent), mn = [...comp.el.querySelectorAll('.acct .mn')].map(e => e.textContent);
      const drawer = { tokens: cell('Tokens today').querySelector('.vital-n').textContent, plans: cell('Plans').querySelector('.vital-n').textContent,
        five: mv[0], fiveReset: mn[0], week: mv[1], weekReset: mn[1] };
      const r = h.handle.vitals();
      const readout = { tokens: r.tokens?.value, plans: r.plans?.value, five: r.five?.value, fiveReset: r.five?.sub, week: r.week?.value, weekReset: r.week?.sub };
      return { drawer, readout, shown: r.shown, gfx: h.handle.stats().gfx, mode: h.handle.stats().mode, error: h.handle.stats().lastError };
    });
    check('the readout shows the same Tokens today, Plans, 5-hour and Weekly values as the drawer for one snapshot', JSON.stringify(both.readout) === JSON.stringify(both.drawer) && both.shown, { drawer: both.drawer, readout: both.readout, shown: both.shown, mode: both.mode, error: both.error });
    check('both gauges are drawn, the Weekly one amber at 75 %', both.gfx.gauges.five.visible && both.gfx.gauges.week.visible && both.gfx.gauges.five.color === 'arc' && both.gfx.gauges.week.color === 'amber', both.gfx.gauges);
    check('one satellite per outside source, the delayed one amber', both.gfx.satellites.count === 2 && both.gfx.satellites.visible && both.gfx.satellites.delayed === 1, both.gfx.satellites);
    const orbitObjects = await ev(() => window.harness.handle.orbitObjects());
    check('the gauges and satellites add no object at world.orbit.radius', orbitObjects === 0, { orbitObjects, orbitRadius: both.gfx.orbitRadius });
    await shot('vitals-dense-1440.png');

    // Gauge fill tracks pct.
    const sweep = [];
    for (const pct of [0, 50, 75, 100]) {
      await ev(p => { const h = window.harness, f = window.vitalsFixture;
        h.set({ ...f, account: { fiveHour: { pct: p, resetsAt: f.account.fiveHour.resetsAt }, sevenDay: { pct: p, resetsAt: f.account.sevenDay.resetsAt } } }); }, pct);
      await pause(250);
      sweep.push(await ev(p => { const g = window.harness.handle.stats().gfx.gauges, r = window.harness.handle.vitals(); return { pct: p, five: g.five, week: g.week, text: r.five?.value }; }, pct));
    }
    const tracks = sweep.every(x => [x.five, x.week].every(g => g.visible && Math.abs(g.fill - x.pct / 100) <= 0.5 / 120 + 1e-9 && g.color === (x.pct >= 70 ? 'amber' : 'arc')));
    check('gauge fill tracks pct at 0, 50, 75 and 100 % and is amber at 70 % or more', tracks, sweep.map(x => ({ pct: x.pct, fill: [x.five.fill, x.week.fill], color: [x.five.color, x.week.color], text: x.text })));
    await ev(() => window.harness.set(window.vitalsFixture));
    await pause(250);

    // The Vitals button path: focus the hub, expand the readout with the outside list, then restore.
    const fitBefore = (await stats()).gfx.view.fit;
    await ev(() => window.harness.handle.focusHub(true));
    await pause(400);
    const focused = await ev(() => ({ r: window.harness.handle.vitals(), g: window.harness.handle.stats().gfx }));
    check('focusing the hub eases the camera to it and expands the readout with the outside sources', focused.r.expanded && focused.r.outside && focused.r.externals.length === 2 && focused.g.hubFocus && focused.g.view.fit === 30 && focused.g.view.cz === 0 && focused.g.view.zoom === 1,
      { expanded: focused.r.expanded, externals: focused.r.externals, view: focused.g.view });
    await shot('vitals-hub-focus-1440.png');
    await ev(() => window.harness.handle.focusHub(false));
    await pause(400);
    const restored = await ev(() => ({ r: window.harness.handle.vitals(), g: window.harness.handle.stats().gfx }));
    check('pressing it again restores the fitted view and the compact readout', !restored.r.expanded && !restored.r.outside && !restored.g.hubFocus && Math.abs(restored.g.view.fit - fitBefore) < 0.5, { fitBefore, fit: restored.g.view.fit });
    await ev(() => window.harness.handle.focusHub(true));
    await pause(200);
    await ev(() => window.harness.handle.root.querySelector('.cs-reset').click());
    await pause(400);
    check('Reset view also leaves the hub focus', await ev(() => !window.harness.handle.hubFocused() && !window.harness.handle.vitals().expanded));

    // Discreet: satellites hidden, no outside name anywhere in the scene, even with the readout expanded.
    await ev(() => window.harness.setDiscreet(true));
    await ev(() => window.harness.handle.focusHub(true));
    await pause(500);
    const discreetState = await ev((outside, leaks) => {
      const h = window.harness, html = h.handle.root.outerHTML, r = h.handle.vitals();
      return { satellites: h.handle.stats().gfx.satellites, outside: r.outside, found: [...outside, ...leaks].filter(name => html.includes(name)), readoutFound: [...outside, ...leaks].filter(name => r.text.includes(name)) };
    }, OUTSIDE, LEAKS);
    check('discreet hides the satellites and the readout name scan finds nothing', !discreetState.satellites.visible && discreetState.satellites.labels === 0 && !discreetState.outside && discreetState.found.length === 0 && discreetState.readoutFound.length === 0, discreetState);
    await shot('vitals-discreet-1440.png');
    await ev(() => { window.harness.handle.focusHub(false); window.harness.setDiscreet(false); });
    await pause(400);
    check('opting out of discreet brings the satellites back', await ev(() => window.harness.handle.stats().gfx.satellites.visible));

    // The graphics side releases everything the instruments created.
    const final = await ev(() => { const handle = window.harness.handle; handle(); return handle.stats().finalGfx; });
    check('GPU resources return to zero on close with gauges and satellites drawn', final?.afterResources && final.afterResources.geometries === 0 && final.afterResources.textures === 0 && final.afterResources.programs === 0 && final.errors === 0, final);
    evidence.vitals = { drawer: both.drawer, readout: both.readout, sweep: sweep.map(x => ({ pct: x.pct, fill: x.five.fill, color: x.five.color })) };

    // Without 3D the readout is not shown and the hub cannot be focused (the page opens the drawer instead).
    await ev(() => window.harness.mount({ loadThree: () => Promise.reject(new Error('module missing')) }));
    await waitFor(() => window.harness.handle?.stats().mode === 'fallback', 5000);
    const fallback = await ev(() => ({ focused: window.harness.handle.focusHub(true), shown: window.harness.handle.vitals().shown }));
    check('in fallback mode the readout is hidden and focusHub refuses', fallback.focused === false && fallback.shown === false, fallback);
    await ev(() => window.harness.close());
  },

  async ambient() {
    evidence.ambient = {};
    const interval = 8000;
    for (const name of ['sparse', 'dense']) {
      await open(1440, 900);
      await ev(name => {
        window.harness.useSnapshot(window.harness.fixtures.snapshots[name]);
        window.harness.setEffects(true);
      }, name);
      if (!(await mountAndWait())) throw new Error('ambient scene did not render');
      if (!(await waitFor(() => !window.harness.handle.stats().gfx.opening, 5000))) throw new Error('opening did not settle');
      await pause(500);
      await call('Performance.enable');
      const sample = async () => {
        const { metrics } = await call('Performance.getMetrics');
        const values = Object.fromEntries(metrics.map(({ name, value }) => [name, value]));
        const { gfx, raf, point } = await ev(() => {
          const { handle, store } = window.harness;
          const { id } = store.getSnapshot().sessions[0];
          return { gfx: handle.stats().gfx, raf: window.harness.probe().raf, point: handle.screenOf(handle.keyOf(id, null)) };
        });
        return { frames: gfx.frames, passes: gfx.rendererFrames, raf: raf.requested, quality: gfx.quality, qualityChanges: gfx.qualityChanges,
          renderer: gfx.glRenderer, point,
          seconds: values.Timestamp, tasks: values.TaskDuration };
      };
      const start = await sample();
      await pause(interval);
      const end = await sample();
      const seconds = end.seconds - start.seconds;
      const frames = end.frames - start.frames;
      const fps = frames / seconds;
      const mainThreadPercent = (end.tasks - start.tasks) / seconds * 100;
      evidence.renderer ??= end.renderer;
      const result = evidence.ambient[name] = { seconds, frames, fps, raf: end.raf - start.raf,
        renderPasses: end.passes - start.passes, mainThreadPercent, quality: end.quality, qualityChanges: end.qualityChanges };
      check(`${name} visible ambient animation stays near 24 fps without display-rate frame requests`,
        fps >= (native ? 22 : 14) && fps <= 26 && result.raf <= frames + 2, result);
      check(`${name} ambient camera motion continues at full visual quality`,
        !!start.point && !!end.point && Math.hypot(end.point.x - start.point.x, end.point.y - start.point.y) > 1
        && end.quality === start.quality && end.quality === 0, result);
      await call('Performance.disable');
      if (name !== 'dense') { await ev(() => window.harness.close()); continue; }

      const liveUpdate = await ev(() => new Promise(resolve => {
        const h = window.harness, snapshot = h.store.getSnapshot();
        const [first, ...rest] = snapshot.sessions;
        const before = h.handle.stats();
        h.set({ ...snapshot, sessions: [
          { ...first, status: first.status === 'idle' ? 'busy' : 'idle', needsYou: null }, ...rest,
        ] });
        requestAnimationFrame(() => {
          const after = h.handle.stats();
          resolve(after.frames > before.frames && after.dataEvents > before.dataEvents);
        });
      }));
      check('a live change skips the ambient wait and draws on the next display frame', liveUpdate);

      await ev(() => {
        window.__hide = true;
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => window.__hide });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      const hidden = await stats();
      const requests = await ev(() => window.harness.probe().raf.requested);
      await pause(350);
      check('hiding an animated scene cancels its pending ambient work',
        (await stats()).frames === hidden.frames && await ev(() => window.harness.probe().raf.requested) === requests);
      await ev(() => { window.__hide = false; document.dispatchEvent(new Event('visibilitychange')); });
      check('showing the tab resumes Effects', await waitFor(frames => window.harness.handle.stats().frames >= frames + 3, 1000, hidden.frames));
      await ev(() => window.harness.close());
      const afterClose = await ev(() => window.harness.probe().raf.requested);
      await pause(200);
      check('closing an animated scene cancels its pending ambient work',
        await ev(() => window.harness.probe().raf.requested) === afterClose);
    }
  },

  async sustained() {
    // Give software rasterization time to collect enough real orbit draws, including presentation back-pressure.
    await open(1440, 900);
    await ev(() => window.harness.useSnapshot(window.harness.fixtures.snapshots.dense));
    await mountAndWait();
    await pause(500);
    const r = await driveOrbit({ warmup: 0, duration: 6000 });
    const seconds = r.intervals.reduce((sum, ms) => sum + ms, 0) / 1000;
    evidence.sustainedOrbit = { renderer: r.gfx.glRenderer, seconds: +seconds.toFixed(2), frames: r.frames, samples: r.intervals.length, fps: +(r.frames / seconds).toFixed(1), intervalMs: r.gfx.intervalMs, drawMs: r.gfx.drawMs };
    check('a sustained orbit draws throughout the software WebGL sample', r.frames >= r.intervals.length - 3 && r.frames > 30, evidence.sustainedOrbit);
    await ev(() => window.harness.close());
  },

  async nativeOrbit() {
    if (!native) throw new Error('nativeOrbit requires --native');
    const width = Number(args.width || 1920), height = Number(args.height || 1200), dpr = Number(args.dpr || 1);
    await open(width, height, { dpr });
    await ev((w, h) => {
      const fixture = window.harness.fixtures.snapshots.dense;
      const template = fixture.sessions[0].subagents[0];
      let remaining = 7;
      const sessions = fixture.sessions.map(session => {
        if (!remaining || session.status !== 'busy') return session;
        const count = Math.min(2, remaining);
        remaining -= count;
        return { ...session, agentsRunning: count, subagents: Array.from({ length: count }, (_, i) => ({
          ...template, id: `${session.id}-bench-${i}`, parentId: session.id, startedAt: template.startedAt + i * 100,
        })) };
      });
      // P2-04: the hub instruments are on: both limit gauges and three satellites (one delayed).
      const now = fixture.now, ext = (app, source, delayed) => ({ source, provider: 'bedrock', model: 'claude-sonnet-5-5', modelRaw: 'claude-sonnet-5-5', app, tokens: { input: 4000, output: 300, cacheRead: 0 }, windowEnd: now, delayed });
      window.harness.useSnapshot({ ...fixture, sessions, account: { fiveHour: { pct: 62, resetsAt: now + 7_200_000 }, sevenDay: { pct: 78, resetsAt: now + 260_000_000 } },
        external: [ext('bench-a', 'ingest', false), ext('bench-b', 'ingest', false), ext(null, 'cloudwatch', true)] });
      window.harness.setSize(w - 48, h - 200);
      window.harness.setEffects(true);
    }, width, height);
    if (!(await mountAndWait())) throw new Error('native scene did not render');
    await waitFor(() => window.harness.handle.stats().gfx.opening === false, 5000);
    const initial = (await stats()).gfx;
    const renderer = initial.glRenderer;
    check('the dense bench draws both gauges and three satellites', initial.gauges.five.visible && initial.gauges.week.visible && initial.satellites.count === 3 && initial.satellites.visible, { gauges: initial.gauges, satellites: initial.satellites });
    check('Edge uses the native Iris Xe Direct3D 11 renderer', /Intel.*Iris.+Xe.*(?:Direct3D11|D3D11)/i.test(renderer), renderer);

    const clean = await driveOrbit({ warmup: 6500, duration: 8000 });
    const sortedIntervals = clean.intervals.toSorted((a, b) => a - b);
    const percentile = p => sortedIntervals[Math.min(sortedIntervals.length - 1, Math.ceil(p * sortedIntervals.length) - 1)];
    const p95 = percentile(0.95);
    evidence.nativeOrbit = {
      renderer, viewport: { width, height, dpr }, renderDpr: clean.gfx.dpr, sampleSeconds: 8, samples: clean.intervals.length, frames: clean.frames,
      p50: percentile(0.5), p95, p99: percentile(0.99), max: sortedIntervals.at(-1), drawMs: clean.gfx.drawMs, sceneIntervalMs: clean.gfx.intervalMs,
      initialQuality: initial.quality, measuredQuality: clean.gfx.quality, post: clean.gfx.post,
    };
    check('dense orbit renders for 8 s at p95 of 33 ms or less', clean.frames >= clean.intervals.length - 2 && clean.frames >= 200 && p95 <= 33 && clean.gfx.intervalMs?.p95 <= 33, evidence.nativeOrbit);

    const before = clean.gfx;
    const after = before.quality > initial.quality
      ? before
      : (await driveOrbit({ warmup: 0, duration: 5500, delay: 40 })).gfx;
    const adaptation = {
      load: before.quality > initial.quality ? 'dense orbit' : '40 ms synthetic frame pressure after the clean sample',
      from: initial.quality, to: after.quality, before: initial.post, after: after.post,
    };
    evidence.nativeOrbit.adaptation = adaptation;
    check('poor frame intervals automatically lower bloom resolution or remove multisampling', after.quality > initial.quality
      && (after.post.startDiv > initial.post.startDiv || after.post.samples < initial.post.samples), adaptation);
    await ev(() => window.harness.close());
  },

  async sizes() {
    for (const [name, vw, vh, box] of [['sparse-1024.png', 1024, 768, [16, 136, 992, 564]], ['narrow-390.png', 390, 844, [12, 192, 366, 588]]]) {
      await open(vw, vh);
      await ev(b => { const host = document.getElementById('host'); Object.assign(host.style, { left: b[0] + 'px', top: b[1] + 'px', width: b[2] + 'px', height: b[3] + 'px' }); }, box);
      await ev(() => window.harness.useSnapshot(window.harness.fixtures.snapshots.dense));
      await mountAndWait();
      await pause(500);
      const s = await stats();
      check(`${name}: the waiting label stays placed at ${vw}x${vh}`, s.gfx.label.forced === 0, s.gfx.label);
      await shot(name);
      await ev(() => window.harness.close());
    }
  },


  async hubCard() {
    // Fix 2026-11-30: the THIS PC card is closed on load. The hub (or its caption) opens it; the hub again, the close button
    // or Escape close it; focus goes back to the caption.
    const SIZES = [['1440x900', 1440, 900, [24, 136, 1392, 696]], ['1024x768', 1024, 768, [16, 136, 992, 564]], ['390x844', 390, 844, [12, 192, 366, 588]]];
    const state = () => ev(() => { const h = window.harness.handle, v = h.vitals(), hub = h.root.querySelector('.ro-hub'), close = h.root.querySelector('.ro-close');
      return { shown: v.shown, expanded: v.expanded, card: v.card, close: v.close, fit: v.fit, aria: hub.getAttribute('aria-expanded'), focusOnHub: document.activeElement === hub,
        focusOnClose: document.activeElement === close, cardVisible: h.root.querySelector('.ro-card').getClientRects().length > 0, closeVisible: close.getClientRects().length > 0,
        closeLabel: close.getAttribute('aria-label'), closeSize: [close.offsetWidth, close.offsetHeight], focused: h.hubFocused() }; });
    const hubPoint = () => ev(() => { const h = window.harness, p = h.handle.hubSpot(), r = h.hostRect(); return p && { x: r.x + p.x, y: r.y + p.y }; });
    const press = async (k, code, vk, text) => { await call('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, ...(text ? { text } : {}) }); await call('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk }); };
    for (const [name, vw, vh, box] of SIZES) {
      await open(vw, vh);
      await ev(b => { const host = document.getElementById('host'); Object.assign(host.style, { left: b[0] + 'px', top: b[1] + 'px', width: b[2] + 'px', height: b[3] + 'px' }); }, box);
      await ev(() => window.harness.useSnapshot(window.harness.fixtures.snapshots.dense));
      await mountAndWait();
      await pause(600);
      const closed = await state();
      check(`${name}: on load the card is closed and only the bare caption shows`, closed.shown && !closed.expanded && !closed.card && !closed.close && !closed.cardVisible && closed.fit === 'min' && closed.aria === 'false', closed);
      await shot(`hubcard-${name}-closed.png`);
      const p = await hubPoint();
      await click(p.x, p.y);
      await pause(500);
      const opened = await state();
      check(`${name}: a click on the hub opens the full card with a close button`, opened.expanded && opened.card && opened.cardVisible && opened.closeVisible && opened.aria === 'true' && opened.fit === 'full' && opened.focused, opened);
      await shot(`hubcard-${name}-open.png`);
      if (name !== '1440x900') { await ev(() => window.harness.handle.focusHub(false)); await ev(() => window.harness.close()); continue; }
      check('the close button is an icon button named Close, 32 px', opened.closeLabel === 'Close' && opened.closeSize[0] === 32 && opened.closeSize[1] === 32, opened.closeSize);
      // The hub again closes it.
      const again = await hubPoint();
      await click(again.x, again.y);
      await pause(500);
      const closedAgain = await state();
      check('a click on the hub again closes the card', !closedAgain.expanded && !closedAgain.card && !closedAgain.cardVisible && !closedAgain.focused, closedAgain);
      // The close button, by pointer: focus returns to the caption.
      await ev(() => window.harness.handle.focusHub(true));
      await pause(400);
      const cb = await ev(() => { const r = window.harness.handle.root.querySelector('.ro-close').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
      await click(cb.x, cb.y);
      await pause(400);
      const byButton = await state();
      check('the close button closes the card and focus returns to the hub caption', !byButton.expanded && !byButton.cardVisible && byButton.focusOnHub, byButton);
      // Keyboard: the caption opens it, Escape closes it (focus on the caption), nothing else gets the key.
      await ev(() => { window.__esc = 0; document.addEventListener('keydown', e => { if (e.key === 'Escape') window.__esc++; }); window.harness.handle.root.querySelector('.ro-hub').focus(); });
      await press('Enter', 'Enter', 13, '\r');
      await pause(400);
      const byKeyOpen = await state();
      check('Enter on the caption opens the card and sets aria-expanded', byKeyOpen.expanded && byKeyOpen.cardVisible && byKeyOpen.aria === 'true' && byKeyOpen.focusOnHub, byKeyOpen);
      await press('Escape', 'Escape', 27);
      await pause(400);
      const byEscHub = await state();
      check('Escape with focus on the caption closes the card, keeps focus there and does not reach the page', !byEscHub.expanded && !byEscHub.cardVisible && byEscHub.focusOnHub && await ev(() => window.__esc === 0), byEscHub);
      // Escape with focus on the close button.
      await ev(() => window.harness.handle.focusHub(true));
      await pause(300);
      await ev(() => window.harness.handle.root.querySelector('.ro-close').focus());
      await press('Escape', 'Escape', 27);
      await pause(400);
      const byEscClose = await state();
      check('Escape with focus in the card closes it and focus returns to the hub caption', !byEscClose.expanded && byEscClose.focusOnHub && await ev(() => window.__esc === 0), byEscClose);
      // Closed, Escape is the page's again.
      await press('Escape', 'Escape', 27);
      check('with the card closed Escape still reaches the page', await ev(() => window.__esc === 1));
      // Reset view leaves the card closed.
      await ev(() => window.harness.handle.focusHub(true));
      await pause(200);
      await ev(() => window.harness.handle.root.querySelector('.cs-reset').click());
      await pause(300);
      check('Reset view closes the card', !(await state()).expanded);
      // Discreet keeps the outside sources out of the DOM, open or closed.
      await ev(() => window.harness.setDiscreet(true));
      await ev(() => window.harness.handle.focusHub(true));
      await pause(300);
      check('discreet: the open card shows no outside sources', await ev(() => { const v = window.harness.handle.vitals(); return v.expanded && !v.outside && !window.harness.handle.root.querySelector('.ro-ext-row'); }));
      await ev(() => { window.harness.handle.focusHub(false); window.harness.setDiscreet(false); });
      // A scene that fell back to the list shows no readout and the hub cannot open a card.
      await ev(() => window.harness.close());
      await ev(() => window.harness.mount({ loadThree: () => Promise.reject(new Error('module missing')) }));
      await waitFor(() => window.harness.handle?.stats().mode === 'fallback', 5000);
      const fb = await ev(() => { const h = window.harness.handle; return { shown: h.vitals().shown, card: h.vitals().card, open: h.focusHub(true) }; });
      check('fallback mode: no readout, no card, and the hub cannot be opened', !fb.shown && !fb.card && fb.open === false, fb);
      await ev(() => window.harness.close());
    }
  },
};

try {
  if (only?.some(name => !Object.hasOwn(scenarios, name))) throw new Error(`Unknown scenario: ${only.filter(name => !Object.hasOwn(scenarios, name)).join(', ')}`);
  await attach();
  ws.onmessage = onMessage;
  await call('Page.enable');
  await call('Runtime.enable');
  for (const [name, run] of Object.entries(scenarios)) {
    if (only && !only.includes(name)) continue;
    if (name === 'nativeOrbit' && !native && !only) continue;
    scenario = name;
    console.log(`\n== ${name}`);
    try { await run(); } catch (error) { check('scenario ran to the end', false, String(error.message || error).slice(0, 300)); }
  }
} finally {
  await closeBrowser();
}
const failures = checks.filter(c => !c.pass);
const report = { mode: native ? 'native (ANGLE D3D11 requested)' : 'software WebGL (SwiftShader)', renderer: evidence.renderer ?? evidence.nativeOrbit?.renderer ?? null, edge: 'headless', evidence, checks, consoleLines: consoleLines.slice(0, 40),
  requestsServed: requests.length, vendorRequests: requests.filter(r => /\/vendor\/three\//.test(r.path)).length };
writeFileSync(path.join(outDir, only ? `results-${only.join('+')}.json` : 'results.json'), JSON.stringify(report, null, 2) + '\n');
console.log(`\n${checks.length - failures.length}/${checks.length} checks passed (${report.mode}; renderer: ${report.renderer})`);
if (consoleLines.length) console.log('page console/exceptions:\n  ' + consoleLines.slice(0, 15).join('\n  '));
process.exit(failures.length ? 1 : 0);
