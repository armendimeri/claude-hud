import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRuntime } from '../src/app/runtime.mjs';
import { createHttpServer } from '../src/http/server.mjs';
import { SESSION_TTL_MS, writeTicket } from '../src/operator/access.mjs';
import { createOperatorClient } from '../src/web/inspector/client.mjs';
import { createInspectorController } from '../src/web/inspector/state.mjs';
import { pause } from './helpers.mjs';

const A = { sessionId: 'fixture-a', agentId: null };
const B = { sessionId: 'fixture-b', agentId: null };
const C = { sessionId: 'codex:fixture-c', agentId: null };
const api = '/api/operator';
const makePrompt = (caps, text = 'synthetic private action') => ({
  actionId: randomUUID(), epoch: caps.epoch, revision: caps.revision, actionWindow: caps.actionWindow,
  kind: 'prompt', turnId: null, requestId: null, payload: { text },
});
const deferred = () => Promise.withResolvers();

async function setup(t, overrides = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hud-control-'));
  const operatorDir = path.join(dir, 'operator');
  const verifyAcl = async () => null;
  let offset = 0;
  const clock = () => Date.now() + offset;
  const sessions = new Map();
  const views = [];
  for (const selection of [A, B, C]) {
    const id = selection.sessionId;
    const agent = selection === C ? 'codex' : 'claude';
    const provider = selection === C ? 'openai' : selection === B ? 'bedrock' : 'anthropic';
    const file = path.join(dir, id.replace(':', '-') + '.jsonl');
    await fs.writeFile(file, '');
    const entry = { id, agent, tail: { file } };
    entry.tail.owner = { session: entry };
    sessions.set(id, entry);
    views.push({ id, agent, provider, subagents: [] });
  }
  const runtime = createRuntime(() => ({
    start() {},
    update: () => ({ sessions: views, totals: { sessions: views.length }, version: 'fixture' }),
    operator: { kind: 'live', operatorDir, findSession: id => sessions.get(id), roots: { claude: [dir], codex: [dir] },
      summarizeTool: name => name },
  }), { operator: { clock, verifyAcl, ...overrides } });
  const config = { host: '127.0.0.1', hostname: '127.0.0.1', port: 0, lan: false };
  const server = createHttpServer({ config, source: runtime.source, writer: runtime.writer, operator: runtime.operator });
  t.after(async () => {
    await Promise.all([server.close(), runtime.close()]);
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const { port } = await server.start();
  runtime.start();
  const origin = `http://127.0.0.1:${port}`;
  let cookie = '';
  const requests = [];
  const slots = new Map();
  const storage = { getItem: key => slots.get(key), setItem: (key, value) => slots.set(key, value) };
  const createClient = () => createOperatorClient({ storage, async fetch(route, options) {
    const method = options.method || 'GET';
    requests.push({ method, route });
    const headers = { ...options.headers, ...(cookie && { cookie }), ...(method === 'POST' && { origin }) };
    const res = await fetch(origin + route, { ...options, headers });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    return res;
  } });
  return {
    dir, origin, runtime, sessions, requests, slots, createClient, expire: () => { offset += SESSION_TTL_MS + 1; },
    async pair(client) {
      const res = await fetch(origin + api + '/instance', { headers: { 'X-HUD-Operator': '1' } });
      const { instance } = await res.json();
      const { code } = await writeTicket(operatorDir, { port, instance, clock, verifyAcl });
      await client.pair(code);
    },
  };
}

test('default runtime stays lazy and serves observed-only Claude, Bedrock and Codex', async t => {
  const hud = await setup(t);
  assert.equal((await fetch(hud.origin + '/api/state')).status, 200);
  assert.equal(hud.runtime.operator.loaded, false);
  const client = hud.createClient();
  await assert.rejects(client.capabilities(A), { code: 'not_paired' });
  await hud.pair(client);
  for (const selection of [A, B, C]) {
    const caps = await client.capabilities(selection);
    assert.deepEqual(caps.available, ['history']);
    assert.deepEqual([caps.actionWindow, caps.pending, caps.reason], [null, [], 'observed_only']);
    assert.deepEqual((await client.history(selection)).entries, []);
    await assert.rejects(client.submit(selection, { ...makePrompt(caps), actionWindow: 'forged' }),
      { code: 'actions_unavailable', status: 503 });
  }
  await fs.unlink(hud.sessions.get(A.sessionId).tail.file);
  assert.deepEqual((await client.capabilities(A)).available, []);
  await assert.rejects(client.history(A), { code: 'unavailable' });
});

test('paired browser uses a server window, scopes receipts, and checks status after reload', async t => {
  let rev = 'one', connected = true;
  const entered = deferred(), reply = deferred(), calls = [];
  const cap = () => ({ available: ['prompt'], pending: [], revision: rev,
    activeTurnId: null, reason: null, actionWindow: 'adapter-supplied-window-must-not-be-used' });
  const adapter = {
    async capabilities() { return cap(); },
    async dispatch(target, action) {
      calls.push([target, action]);
      entered.resolve();
      await reply.promise;
      return { actionId: action.actionId, status: 'pending' };
    },
    async reconcile(target, receipt) {
      assert.equal(target.nativeSessionId, A.sessionId);
      return { ...receipt, status: 'acknowledged' };
    },
  };
  const hud = await setup(t, {
    resolveAdapter: () => adapter,
    resolveConnection: () => connected ? 'fixture-connection' : null,
  });
  t.after(() => reply.resolve());
  const client = hud.createClient();
  await hud.pair(client);
  const first = await client.capabilities(A);
  assert.notEqual(first.actionWindow, cap().actionWindow);
  assert.match(first.actionWindow, /^\d+\.[\w-]+$/);
  await assert.rejects(client.submit(B, makePrompt(first)), { code: 'stale_window' });
  rev = 'two';
  await assert.rejects(client.submit(A, makePrompt(first)), { code: 'stale_request' });
  assert.equal(calls.length, 0);

  const inspector = createInspectorController({ client });
  t.after(() => inspector.close());
  inspector.select(A);
  await inspector.open();
  const prompt = makePrompt(inspector.caps().data);
  const sending = inspector.submit(prompt);
  await entered.promise;
  inspector.select(B);
  reply.resolve();
  assert.equal((await sending).status, 'pending');
  assert.equal(inspector.deliveries().length, 0);
  assert.equal(calls[0][0].nativeSessionId, A.sessionId);
  assert.equal(await client.receipt(B, prompt.actionId).catch(error => error.code), 'unknown_action');
  assert.deepEqual(client.pendingReceipts(A), [prompt.actionId]);
  assert.deepEqual(client.pendingReceipts(B), []);
  assert.ok(!JSON.stringify([...hud.slots]).includes(prompt.payload.text));

  const reloaded = createInspectorController({ client: hud.createClient() });
  t.after(() => reloaded.close());
  reloaded.select(A);
  await reloaded.open();
  for (let attempt = 0; attempt < 100 && reloaded.deliveries()[0]?.status !== 'acknowledged'; attempt++) await pause(10);
  assert.equal(reloaded.deliveries()[0]?.status, 'acknowledged');
  assert.deepEqual(client.pendingReceipts(A), []);

  connected = false;
  assert.equal((await client.capabilities(A)).actionWindow, null);
  assert.equal((await client.receipt(A, prompt.actionId)).status, 'acknowledged');
  connected = true;
  const next = await client.capabilities(A);
  hud.expire();
  const countPosts = () => hud.requests.filter(request => request.method === 'POST' && request.route.endsWith('/actions')).length;
  const before = countPosts();
  await assert.rejects(client.submit(A, makePrompt(next)), { code: 'pairing_expired' });
  assert.equal(countPosts(), before + 1);
  await hud.pair(client);
  await client.capabilities(A);
  assert.equal(countPosts(), before + 1, 'pairing never replays a write');
  assert.equal(calls.length, 1);
});
