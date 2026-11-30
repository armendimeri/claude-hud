import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createLiveRuntime } from '../src/app/live.mjs';
import { readConfig } from '../src/config.mjs';
import { createHttpServer } from '../src/http/server.mjs';
import { operatorCommand, SESSION_TTL_MS, writeTicket } from '../src/operator/access.mjs';
import { decodeKey } from '../src/operator/routes.mjs';
import { createOperatorClient } from '../src/web/inspector/client.mjs';
import { createInspectorController, keyOf } from '../src/web/inspector/state.mjs';
import { pause } from './helpers.mjs';

const SCRATCH = fileURLToPath(new URL('../.hud-tmp/operator-cockpit/p7-01/', import.meta.url));
const PARENT = { sessionId: 'p701-coast', agentId: null };
const SIBLING = { sessionId: 'p701-harbor', agentId: null };
const CHILD = { sessionId: PARENT.sessionId, agentId: 'a701e01' };
const TITLE = 'Review the coastal survey export';
const PARENT_MARKER = 'COAST-SURVEY parent note';
const SIBLING_MARKER = 'HARBOR-SURVEY sibling note';
const CHILD_MARKER = 'COAST-SURVEY child finding';
const APPEND = 'The signed coastline report is ready. Québec 🧭';
const HTML = '<img src="/history-image-trap" onerror="window.historyInjection=true">';
const SECRET = 'sk-flow-hidden-canary';
const TOOL_RESULT = 'PRIVATE-RAW-TOOL-RESULT';
const THINKING = 'PRIVATE-INTERNAL-REASONING';
const line = record => JSON.stringify(record) + '\n';
const contains = (controller, text) => controller.history().rows.some(row => row.text.includes(text));

function nativeRecords(dir, started) {
  const value = (selection, type, id, content, age = 0) => ({
    type, sessionId: selection.sessionId, uuid: id, cwd: dir, timestamp: new Date(started + age).toISOString(),
    ...(selection.agentId && { isSidechain: true, agentId: selection.agentId }),
    message: { role: type, ...(type === 'assistant' && { id: `msg_${id}`, model: 'claude-sonnet-4-6' }), content },
  });
  return {
    user: (selection, id, content, age) => value(selection, 'user', id, content, age),
    assistant: (selection, id, content, age) => value(selection, 'assistant', id,
      typeof content === 'string' ? [{ type: 'text', text: content }] : content, age),
  };
}

async function waitFor(check, message, ms = 12000) {
  const deadline = Date.now() + ms;
  do {
    const found = await check();
    if (found) return found;
    await pause(60);
  } while (Date.now() < deadline);
  assert.fail(message);
}

async function fixture(t, { port = 0 } = {}) {
  await fs.mkdir(SCRATCH, { recursive: true });
  const dir = await fs.mkdtemp(path.join(SCRATCH, 'synthetic-'));
  let server, runtime;
  t.after(async () => {
    await Promise.all([server?.close(), runtime?.close()]);
    assert.equal(path.dirname(dir), path.resolve(SCRATCH));
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  const claude = path.join(dir, 'claude'), codex = path.join(dir, 'codex'), operatorDir = path.join(dir, 'operator');
  const cwd = path.join(dir, 'coastal-survey');
  const project = path.join(claude, 'projects', cwd.replace(/[^A-Z0-9]/gi, '-'));
  const subagents = path.join(project, PARENT.sessionId, 'subagents');
  const parentFile = path.join(project, PARENT.sessionId + '.jsonl');
  const childFile = path.join(subagents, `agent-${CHILD.agentId}.jsonl`);
  const registry = path.join(claude, 'sessions');
  for (const folder of [subagents, registry, path.join(codex, 'sessions'), path.join(cwd, '.git')]) await fs.mkdir(folder, { recursive: true });
  const { user, assistant } = nativeRecords(cwd, Date.now() - 3000);
  const publicTool = 'toolu_p701_child';
  const dialogue = [
    ['Can you check the point naming in the coastal survey?', 'The points now match the source register.'],
    ['Keep the offshore stations grouped by transect.', 'The station table groups them by transect and retains the station numbers.'],
    ['Are there gaps in the monitoring dates?', 'Two currents were measured a day later. I marked each measurement date in the export.'],
    ['Please keep a detailed note of the coordinate conversions.', 'I added the two coordinate reference systems and their conversion parameters to the notes.'],
  ];
  const older = Array.from({ length: 212 }, (_, n) => {
    const pair = dialogue[Math.floor(n / 2) % dialogue.length];
    const text = `${pair[n % 2]} (Survey pass ${Math.floor(n / 8) + 1})`;
    return n % 2 === 0 ? user(PARENT, `old-${n}`, text, n) : assistant(PARENT, `old-${n}`, text, n);
  });
  const last = [
    assistant(PARENT, 'thought', [{ type: 'thinking', thinking: THINKING }], 222),
    assistant(PARENT, 'tool', [{ type: 'tool_use', id: 'toolu_p701_read', name: 'Bash', input: { command: `check-survey --token ${SECRET}` } }], 223),
    user(PARENT, 'result', [{ type: 'tool_result', tool_use_id: 'toolu_p701_read', content: TOOL_RESULT }], 224),
    assistant(PARENT, 'agent', [{ type: 'tool_use', id: publicTool, name: 'Agent', input: {
      subagent_type: 'Explore', description: 'Review the station reference table', prompt: 'Check the station IDs.',
    } }], 225),
    assistant(PARENT, 'latest', `${PARENT_MARKER}. The stations and dates match the report. ${HTML}`, 226),
  ];
  const title = (selection, aiTitle) => ({ type: 'ai-title', sessionId: selection.sessionId, aiTitle });
  await fs.writeFile(parentFile, [title(PARENT, TITLE), user(PARENT, 'request', TITLE), ...older, ...last].map(line).join(''));
  await fs.writeFile(path.join(project, SIBLING.sessionId + '.jsonl'), [title(SIBLING, port ? 'Review the harbour sample' : TITLE), user(SIBLING, 'request', TITLE),
    assistant(SIBLING, 'latest', SIBLING_MARKER, 230)].map(line).join(''));
  await fs.writeFile(childFile, [user(CHILD, 'child-prompt', 'Check the station IDs.', 226),
    assistant(CHILD, 'child-reply', CHILD_MARKER, 228),
    assistant(CHILD, 'child-tool', [{ type: 'tool_use', id: 'toolu_p701_station', name: 'Read', input: { file_path: 'coastal-stations.csv' } }], 229)].map(line).join(''));
  await fs.writeFile(path.join(subagents, `agent-${CHILD.agentId}.meta.json`), JSON.stringify({ toolUseId: publicTool,
    agentType: 'Explore', description: 'Review the station reference table', spawnDepth: 1 }));
  await fs.writeFile(path.join(registry, '1.json'), JSON.stringify({ sessionId: PARENT.sessionId, pid: process.pid, cwd, status: 'idle' }));
  await fs.writeFile(path.join(registry, '2.json'), JSON.stringify({ sessionId: SIBLING.sessionId, pid: process.pid, cwd, status: 'idle' }));

  let clockOffset = 0, disconnected = false, held = null;
  const clock = () => Date.now() + clockOffset;
  const config = { ...readConfig({ argv: [], home: dir, hostname: 'fixture-review', env: {
    CLAUDE_CONFIG_DIR: claude, CODEX_HOME: codex, HUD_OPERATOR_DIR: operatorDir, HUD_NO_AUTOINSTALL: '1',
  } }), port };
  runtime = createLiveRuntime(config, { operator: {
    clock,
    resolveAdapter: () => disconnected ? { capabilities: async () => { throw new Error('PRIVATE-PROVIDER-ERROR'); } } : null,
    async open(file, flags) {
      const handle = await fs.open(file, flags);
      if (held && path.relative(file, parentFile) === '') {
        const gate = held;
        held = null;
        const read = handle.read.bind(handle);
        handle.read = async (...args) => {
          gate.signal();
          await gate.resumed;
          return read(...args);
        };
      }
      return handle;
    },
  } });
  server = createHttpServer({ config, ...runtime });
  const address = await server.start();
  const base = `http://127.0.0.1:${address.port}`;
  runtime.start();
  const snapshot = () => runtime.source.readSnapshot();
  const child = await waitFor(() => {
    const sessions = snapshot().sessions;
    return sessions.some(s => s.id === SIBLING.sessionId) && sessions.find(s => s.id === PARENT.sessionId)?.subagents
      .find(a => a.id === CHILD.agentId && a.state === 'running');
  }, 'both sessions and the busy child become published');
  return {
    base, snapshot, config, child, expire: () => { clockOffset += SESSION_TTL_MS + 1000; },
    disconnect: value => { disconnected = value; },
    async issue() {
      if (clockOffset) {
        const res = await fetch(`${base}/api/operator/instance`, { headers: { 'x-hud-operator': '1' } });
        assert.equal(res.status, 200);
        const { instance } = await res.json();
        return (await writeTicket(config.operatorDir, { port: address.port, instance, clock })).code;
      }
      let code;
      await operatorCommand(['pair', `--port=${address.port}`], config, { log: value => {
        // The test takes the printed code directly to the private browser field.
        const match = String(value).match(/^  ([A-Za-z0-9_-]{43})$/m);
        if (match) code = match[1];
      }, error: value => assert.fail(value) });
      assert.ok(code, 'operator CLI issued a one-time code');
      return code;
    },
    append: () => fs.appendFile(parentFile, line(assistant(PARENT, 'live-append', APPEND, 240))),
    holdNextRead() {
      let signal, release;
      const entered = new Promise(resolve => { signal = resolve; });
      const resumed = new Promise(resolve => { release = resolve; });
      held = { signal, resumed };
      return { entered, release };
    },
    async rotate({ truncate = false } = {}) {
      const replacement = parentFile + '.next';
      const records = [title(PARENT, TITLE), user(PARENT, 'new-request', TITLE), assistant(PARENT, 'rotated', 'New source generation.', 250)].map(line).join('');
      // Windows prevents renaming over the open reader. Compaction may also replace a transcript in place.
      await fs.writeFile(truncate ? parentFile : replacement, records);
      if (!truncate) await fs.rename(replacement, parentFile);
    },
  };
}

function routeKind(rawUrl) {
  const { pathname, searchParams } = new URL(rawUrl, 'http://127.0.0.1');
  if (!pathname.startsWith('/api/operator/')) return pathname;
  if (!pathname.endsWith('/history')) return pathname.split('/').at(-1);
  return searchParams.has('after') ? 'after' : searchParams.has('before') ? 'before' : 'history';
}

function httpTab(base) {
  let cookie;
  const requests = [];
  const client = createOperatorClient({ fetch: async (pathname, options) => {
    const kind = routeKind(pathname);
    requests.push(kind);
    assert.equal(options.mode, 'same-origin');
    assert.equal(options.credentials, 'same-origin');
    assert.equal(options.redirect, 'error');
    const res = await fetch(base + pathname, { ...options, headers: { ...options.headers, 'sec-fetch-site': 'same-origin',
      ...(options.method === 'POST' && { origin: base }), ...(cookie && { cookie }) } });
    assert.equal(res.headers.get('cache-control'), 'no-store');
    if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';', 1)[0];
    return res;
  } });
  return { client, requests };
}

test('real HTTP and native-shaped history stay private, page, append once, survive disconnect, and fail safely on rotation and expiry', async t => {
  const hud = await fixture(t);
  const { client, requests } = httpTab(hud.base);
  const controller = createInspectorController({ client });
  t.after(() => controller.close());
  controller.select(PARENT);
  await controller.refresh();
  assert.deepEqual(requests, []);
  await controller.open();
  assert.deepEqual(requests, ['bootstrap'], 'first private use gates both reads with one bootstrap');
  assert.equal(controller.pairing.expired, false);
  await controller.pair('invalid');
  assert.equal(controller.pairing.error.code, 'pairing_failed');
  await controller.pair(await hud.issue());
  assert.equal(controller.pairing, null);
  assert.equal(controller.history().rows.length, 40);
  assert.ok(contains(controller, PARENT_MARKER) && contains(controller, HTML));
  assert.ok(contains(controller, 'Bash · check-survey --token •••'));
  for (const privateText of [SECRET, TOOL_RESULT, THINKING, CHILD_MARKER, SIBLING_MARKER]) assert.ok(!contains(controller, privateText));
  assert.equal(controller.caps().data.reason, 'observed_only');
  assert.deepEqual(controller.caps().data.available, ['history']);
  await assert.rejects(client.submit(PARENT, {}), { code: 'actions_unavailable' });
  assert.equal(requests.includes('actions'), false);

  const anchor = controller.history().rows[0].id;
  const forward = controller.history().after;
  await controller.loadOlder();
  assert.equal(controller.history().rows[40].id, anchor);
  assert.equal(controller.history().after, forward, 'paging earlier keeps the forward cursor');
  await hud.append();
  const before = requests.filter(r => r === 'after').length;
  await Promise.all([controller.refresh(), controller.refresh(), controller.refresh()]);
  assert.equal(requests.filter(r => r === 'after').length, before + 1);
  await controller.refresh();
  assert.equal(controller.history().rows.filter(row => row.text === APPEND).length, 1);
  for (let i = 0; controller.history().before && i < 10; i++) await controller.loadOlder();
  assert.equal(controller.history().rows.length, 200);
  assert.equal(controller.history().before, null);
  assert.equal(controller.history().after, null, 'an earlier window never bridges rows it evicted');
  assert.equal(controller.history().detached, true);
  assert.ok(contains(controller, TITLE));
  assert.ok(!contains(controller, APPEND));
  await controller.reload();
  assert.ok(contains(controller, APPEND));

  controller.select(CHILD);
  await waitFor(() => contains(controller, CHILD_MARKER), 'busy child loads its separate native file');
  assert.equal(hud.child.state, 'running');
  assert.ok(!contains(controller, PARENT_MARKER) && !contains(controller, SIBLING_MARKER));
  controller.select(SIBLING);
  await waitFor(() => contains(controller, SIBLING_MARKER), 'same-title sibling loads only its selection');
  assert.ok(!contains(controller, CHILD_MARKER) && !contains(controller, PARENT_MARKER));
  await assert.rejects(client.history({ sessionId: SIBLING.sessionId, agentId: CHILD.agentId }), { code: 'unavailable' });

  controller.select(PARENT);
  await waitFor(() => contains(controller, APPEND), 'return to parent');
  hud.disconnect(true);
  await controller.refresh();
  assert.equal(controller.caps().error.code, 'provider_unavailable');
  assert.ok(contains(controller, APPEND), 'local history survives provider disconnect');
  assert.ok(!JSON.stringify(controller.caps()).includes('PRIVATE-PROVIDER-ERROR'));
  hud.disconnect(false);
  const held = hud.holdNextRead();
  const refreshing = controller.loadNewer();
  try {
    let entered = false;
    void held.entered.then(() => { entered = true; });
    await waitFor(() => entered, 'rotation starts during a real history read');
    await hud.rotate({ truncate: true });
  } finally { held.release(); }
  await refreshing;
  assert.ok(contains(controller, APPEND) && !contains(controller, 'New source generation.'), 'the in-flight read does not mix generations');
  assert.equal(controller.history().gap.stale, true);
  assert.equal(controller.history().after, null);
  await controller.reload();
  assert.ok(contains(controller, 'New source generation.') && !contains(controller, APPEND));
  await hud.rotate();
  await controller.loadNewer();
  assert.equal(controller.history().gap.stale, true, 'an atomic replacement between reads also invalidates the cursor');
  await controller.reload();

  hud.expire();
  await controller.refresh();
  assert.equal(controller.pairing.expired, true);
  assert.equal(controller.key, keyOf(PARENT));
  assert.equal(controller.history().rows.length, 0);
  assert.equal(controller.caps().data, null);
  await controller.pair(await hud.issue());
  assert.equal(controller.key, keyOf(PARENT));
  assert.ok(contains(controller, 'New source generation.'));
  const published = JSON.stringify(hud.snapshot());
  for (const hidden of [SECRET, TOOL_RESULT, THINKING, PARENT_MARKER, SIBLING_MARKER, CHILD_MARKER, APPEND]) assert.ok(!published.includes(hidden));
});

test('transport uses unambiguous UTF-8 tuple keys and rejects concurrent stale browser responses', async () => {
  const seen = [];
  let enter, release;
  const held = new Promise(resolve => { release = resolve; });
  const entered = new Promise(resolve => { enter = resolve; });
  const a = { sessionId: '測量:α', agentId: 'child/ß:🧭' };
  const b = { sessionId: '測量:α/child', agentId: 'ß:🧭' };
  const client = createOperatorClient({ fetch: async (pathname, { signal }) => {
    if (pathname.endsWith('bootstrap')) return Response.json({ token: 'test-token' });
    const key = pathname.split('/')[4];
    const selection = decodeKey(key);
    seen.push(selection);
    if (pathname.endsWith('capabilities')) return Response.json({ available: ['history'], pending: [] });
    if (keyOf(selection) === keyOf(a)) { enter(signal); await held; }
    return Response.json({ entries: [{ id: key, text: keyOf(selection) }] });
  } });
  const c = createInspectorController({ client });
  c.select(a);
  const slow = c.open();
  const signal = await entered;
  c.select(b);
  assert.equal(signal.aborted, true);
  await waitFor(() => contains(c, keyOf(b)), 'switched tuple loads');
  release(); await slow;
  assert.ok(!contains(c, keyOf(a)));
  assert.deepEqual(seen, [a, a, b, b]);
  c.close();
  assert.equal(c.history().rows.length, 0);
});

test('visible catch-up backs off, aborts on hide, resumes on visibility, and stops on close', async t => {
  let forward = 0, lateSignal, release;
  const pauseForward = new Promise(resolve => { release = resolve; });
  const c = createInspectorController({ catchUpMs: 30, client: {
    async history(_selection, { after, signal }) {
      if (!after) return { entries: [], after: 'current' };
      forward++;
      if (forward === 1) throw { code: 'transport', message: 'Retry shortly.' };
      if (forward === 2) { lateSignal = signal; await pauseForward; }
      return { entries: [{ id: 'same', text: 'updated' }], after: 'current' };
    },
    async capabilities() { return { available: ['history'], pending: [] }; },
  } });
  t.after(() => { c.close(); release(); });
  c.select(PARENT);
  await c.open();
  await c.loadNewer();
  await c.refresh();
  assert.equal(forward, 1, 'a hint is held during backoff');
  await waitFor(() => lateSignal, 'visible retry occurs after bounded delay');
  c.setVisible(false);
  assert.equal(lateSignal.aborted, true);
  release();
  await c.refresh(); await pause(110);
  assert.equal(forward, 2, 'hidden panel does not refresh or poll');
  assert.equal(c.history().rows.length, 0, 'late response ignored after hide');
  c.setVisible(true);
  await waitFor(() => contains(c, 'updated'), 'visibility return catches up');
  c.close();
  const closed = forward;
  await pause(110);
  assert.equal(forward, closed, 'closed panel does not poll');
});

// Opt-in because the standard history suite also runs on hosts without Edge. The standalone browser-smoke gate still
// runs separately. This exercises the actual Cards/Cockpit routes against the same live, isolated synthetic files.
if (process.env.HUD_HISTORY_EDGE === '1') {
  test('Edge pairs, pages and follows native-shaped history in Cards and Cockpit', async t => {
    const hud = await fixture(t, { port: 7795 });
    const evidence = path.join(SCRATCH, 'edge');
    await fs.mkdir(evidence, { recursive: true });
    const { call, evaluate, trace, paused, errors } = await openEdge(t, evidence, hud.base);
    const summary = {};
    const operator = start => trace.slice(start).filter(detail => detail.operator);
    const sse = start => trace.slice(start).filter(detail => detail.route === '/api/stream');
    const check = (expr, label) => waitFor(() => evaluate(expr), label);
    const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
    const visible = selector => `document.querySelector(${JSON.stringify(selector)})?.getClientRects().length`;
    const col = '.insp-log';
    const rowCount = n => `document.querySelectorAll('.insp-log > li').length === ${n}`;
    const latestCount = n => `[...document.querySelectorAll('.insp-text')].filter(el => el.textContent === ${JSON.stringify(APPEND)}).length === ${n}`;
    const cardsParent = `.card[data-id="${PARENT.sessionId}"] .inspect-btn`;
    const parentKey = keyOf(PARENT);
    const pair = async () => {
      await evaluate(`document.querySelector('.insp-pair-code').value = ${JSON.stringify(await hud.issue())}`);
      await click('.insp-pair-submit');
    };
    async function fresh(view, width, height) {
      const from = trace.length;
      await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 });
      await call('Page.navigate', { url: `${hud.base}/?view=${view}` });
      await check(visible(view === 'cards' ? cardsParent : '.cockpit .cs-row'), `${view} renders the public selections`);
      await waitFor(() => sse(from).length, `${view} opens an SSE request`);
      return from;
    }
    async function capture(name) {
      await check('!document.hidden', 'the captured tab is visible');
      const png = await call('Page.captureScreenshot', { format: 'png' });
      await fs.writeFile(path.join(evidence, `${name}.png`), Buffer.from(png.data, 'base64'));
    }
    const pool = `Array.from(document.querySelectorAll('${col} > li'))`;
    const anchor = id => evaluate(`(() => {
      const log = document.querySelector('${col}');
      const item = ${pool}.find(row => ${id ? `row.dataset.id === ${JSON.stringify(id)}` : 'row.offsetTop + row.offsetHeight > log.scrollTop'});
      return item && { id: item.dataset.id, offset: item.offsetTop - log.scrollTop };
    })()`);
    async function older(n) {
      await evaluate(`document.querySelector('${col}').scrollTop = 143`);
      const before = await anchor();
      await click('.insp-older');
      await check(rowCount(n), 'earlier messages were loaded');
      const after = await anchor(before.id);
      assert.ok(after && Math.abs(before.offset - after.offset) <= 1, 'earlier page holds the focused scroll region');
      return { rows: n, before: before.offset, after: after.offset };
    }
    async function selectCockpit() {
      await check(`document.querySelector('.cockpit').hudScene?.getMode() !== 'loading'`, 'cockpit scene settles');
      const mode = await evaluate(`document.querySelector('.cockpit').hudScene?.getMode()`);
      if (mode === '3d') {
        const position = await check(`(() => {
          const scene = document.querySelector('.cockpit').hudScene;
          const point = scene.screenOf(${JSON.stringify(parentKey)});
          if (!point || point.behind) return null;
          const bounds = scene.root.getBoundingClientRect();
          return { x: bounds.left + point.x, y: bounds.top + point.y };
        })()`, 'selected fixture has a visible 3D node');
        for (const type of ['mousePressed', 'mouseReleased']) {
          await call('Input.dispatchMouseEvent', { type, ...position, button: 'left', clickCount: 1 });
        }
      } else {
        await evaluate(`[...document.querySelectorAll('.cs-row[data-kind="session"]')].find(el => el.querySelector('.cs-row-title').textContent === ${JSON.stringify(TITLE)}).click()`);
      }
      await check(`document.querySelector('.cp-insp .insp')?.dataset.entityKey === ${JSON.stringify(parentKey)}`, 'the exact cockpit node opens the inspector');
      return mode;
    }

    const cold = await fresh('cards', 1440, 900);
    await pause(350);
    const lazy = trace.slice(cold).filter(({ route }) => /\/assets\/(?:.*inspector|.*cockpit|.*three)/.test(route));
    assert.deepEqual(lazy, []);
    assert.deepEqual(operator(cold), []);
    assert.equal(sse(cold).length, 1);
    summary.coldDashboard = { lazyRequests: lazy.length, privateRequests: operator(cold).length, sse: sse(cold).length };

    await click(cardsParent);
    await check(visible('.insp-open'), 'the public inspector renders before private use');
    assert.equal(operator(cold).length, 0);
    await click('.insp-open');
    await check(visible('.insp-pair'), 'first private use prompts to pair');
    assert.equal(await evaluate(`document.activeElement.matches('.insp-pair-code')`), true);
    assert.equal(await evaluate(`document.querySelector('.insp-pair-command').textContent.endsWith('--port=7795')`), true);
    assert.deepEqual(operator(cold).map(({ route }) => route), ['bootstrap']);
    await capture('cards-1440-first-use-pairing');
    await pair();
    await check(rowCount(40), 'the paired Cards inspector shows the latest page');
    await check(visible('.insp-reason'), 'observed-only controls render');
    assert.equal(await evaluate(`document.querySelector('.insp-reason').textContent.includes('observed only') && !document.querySelector('.insp-compose, .insp-send')`), true);
    assert.equal(await evaluate(`document.querySelector('${col}').textContent.includes(${JSON.stringify(HTML)}) && !document.querySelector('${col} img') && !window.historyInjection`), true);
    assert.ok(!trace.some(({ route }) => route === '/history-image-trap'));
    assert.equal(await evaluate(`document.querySelector('${col}').scrollHeight - document.querySelector('${col}').clientHeight - document.querySelector('${col}').scrollTop <= 4`), true);
    await capture('cards-1440-conversation');
    summary.cardsPaging = await older(80);
    await evaluate(`document.querySelector('${col}').scrollTop = 0`);
    await capture('cards-1440-earlier-page');

    // Use a second real browser target to hide the visible operator panel.
    const { targetId } = await call('Target.createTarget', { url: 'about:blank', background: false });
    await call('Target.activateTarget', { targetId });
    await check('document.hidden', 'switching browser targets hides the real panel');
    const hidden = trace.length;
    await hud.append();
    await pause(5400);
    assert.deepEqual(operator(hidden), []);
    summary.hiddenPanel = { durationMs: 5400, privateRequests: 0 };
    await call('Target.closeTarget', { targetId });
    await call('Page.bringToFront');
    await check('!document.hidden', 'the original target becomes visible');
    await check(latestCount(1), 'the appended native-shaped message appears once on return');
    await check(visible('.insp-latest'), 'off-screen live message offers a jump');
    await click('.insp-latest');
    await pause(5300);
    assert.equal(await evaluate(latestCount(1)), true);
    summary.append = { copies: 1, resumedWithForwardCursor: operator(hidden).some(detail => detail.route === 'after') };

    hud.expire();
    await check(`document.querySelector('.insp-pair-title').textContent === 'Pairing expired'`, 'session expiry reprovisions in place');
    assert.equal(await evaluate(`document.querySelector('.insp').dataset.entityKey === ${JSON.stringify(parentKey)} && document.querySelectorAll('.insp-row').length === 0`), true);
    await capture('cards-1440-pairing-expired');
    await pair();
    await check(latestCount(1), 're-pair loads the same conversation');
    await click('.insp-close');
    await check('!document.querySelector(".insp")', 'Cards inspector closes');
    const closed = trace.length;
    await pause(5400);
    assert.deepEqual(operator(closed), []);
    assert.equal(sse(cold).length, 1);
    summary.closedPanel = { durationMs: 5400, privateRequests: 0, sse: sse(cold).length };

    const cockpit = await fresh('cockpit', 1024, 768);
    const scene = await selectCockpit();
    assert.equal(scene, '3d', 'the 1024px capture uses the native 3D scene');
    assert.deepEqual(operator(cockpit), []);
    await click('.insp-open');
    await check(rowCount(40), 'Cockpit renders the same paired history');
    await check(latestCount(1), 'paired Cockpit has the appended reply');
    await pause(1000); // Let the approved 0.6 s camera reframe settle before the 1024 px captures.
    await capture('cockpit-1024-conversation');
    summary.cockpitPaging = await older(80);
    await evaluate(`document.querySelector('${col}').scrollTop = 0`);
    await capture('cockpit-1024-earlier-page');

    await call('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await check(`document.querySelector('.cp-main').dataset.insp === 'side'`, 'wide viewport lays the scene and inspector side by side');
    await evaluate(`document.querySelector('${col}').scrollTop = document.querySelector('${col}').scrollHeight`);
    await pause(1000);
    await capture('cockpit-1440-conversation');

    const held = trace.length;
    await call('Fetch.enable', { patterns: [{ urlPattern: '*/api/operator/sessions/*/history?after=*' }] });
    await waitFor(() => paused.length, 'a real forward request is in flight');
    await click('.cp-discreet');
    await check(`!document.querySelector('.insp') && !document.body.textContent.includes(${JSON.stringify(APPEND)})`, 'discreet closes and clears private data');
    await waitFor(() => operator(held).some(request => request.canceled), 'discreet aborts the held fetch');
    summary.discreet = { aborted: true, historyRemoved: true };
    await call('Fetch.disable');
    await click('.cp-discreet');

    const narrow = await fresh('cockpit', 390, 844);
    assert.equal(await selectCockpit(), 'fallback');
    await click('.insp-open');
    await check(latestCount(1), 'narrow sheet renders the paired reply');
    const sheet = await evaluate(`(() => {
      const root = document.querySelector('.insp');
      return { mode: root.dataset.mode, overflow: document.documentElement.scrollWidth - innerWidth,
        control: root.querySelector('.insp-older').getBoundingClientRect().height };
    })()`);
    assert.deepEqual(sheet, { mode: 'sheet', overflow: 0, control: 44 });
    assert.equal(sse(narrow).length, 1);
    await capture('cockpit-390-conversation');
    assert.deepEqual(errors, []);
    await fs.writeFile(path.join(evidence, 'network-and-paging.json'), JSON.stringify({ summary, trace }, null, 2) + '\n');
    t.diagnostic(JSON.stringify(summary));
  });
}

async function openEdge(t, evidence, base) {
  const profile = await fs.mkdtemp(path.join(evidence, 'edge-profile-'));
  const edge = process.env.HUD_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
  const browser = spawn(edge, ['--headless=new', '--no-first-run', '--no-default-browser-check',
    '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  let ws, call, startupError;
  browser.on('error', error => { startupError = error; });
  t.after(async () => {
    if (call && ws?.readyState === WebSocket.OPEN) await call('Browser.close').catch(() => {});
    ws?.close();
    if (browser.pid && browser.exitCode === null && browser.signalCode === null) {
      await waitFor(() => browser.exitCode !== null || browser.signalCode !== null, 'Edge exited', 2000).catch(async () => {
        const exited = once(browser, 'exit'); browser.kill(); await exited;
      });
    }
    assert.equal(path.dirname(profile), evidence);
    await fs.rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  const devtools = await waitFor(async () => {
    if (startupError) throw startupError;
    return fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8').catch(() => null);
  }, 'headless Edge publishes its debugging port');
  const [port] = devtools.split('\n');
  const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  ws = new WebSocket(pages.find(page => page.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  const pending = new Map(), requests = new Map(), trace = [], paused = [], errors = [];
  let sequence = 0;
  ws.onmessage = ({ data }) => {
    const { id, method, params, error, result } = JSON.parse(data);
    const job = pending.get(id);
    if (job) {
      pending.delete(id);
      clearTimeout(job.timer);
      if (error) job.reject(new Error(error.message)); else job.resolve(result);
    }
    if (method === 'Network.requestWillBeSent' && params.request.url.startsWith(base + '/')) {
      const detail = { route: routeKind(params.request.url), operator: params.request.url.startsWith(base + '/api/operator/'),
        method: params.request.method };
      trace.push(detail); requests.set(params.requestId, detail);
    }
    if (method === 'Network.responseReceived' && requests.has(params.requestId)) requests.get(params.requestId).status = params.response.status;
    if (method === 'Network.loadingFailed' && requests.has(params.requestId)) requests.get(params.requestId).canceled = !!params.canceled;
    if (method === 'Fetch.requestPaused') paused.push(params.requestId);
    if (method === 'Runtime.exceptionThrown') errors.push(params.exceptionDetails.text);
  };
  call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout in ${method}`)); }, 8000);
    pending.set(id, { resolve, reject, timer });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => {
    const result = await call('Runtime.evaluate', { expression, returnByValue: true });
    assert.ok(!result.exceptionDetails, result.exceptionDetails?.exception?.description ?? result.exceptionDetails?.text);
    return result.result.value;
  };
  for (const domain of ['Runtime', 'Network', 'Page']) await call(`${domain}.enable`);
  await call('Network.setCacheDisabled', { cacheDisabled: true });
  await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  return { call, evaluate, trace, paused, errors };
}
