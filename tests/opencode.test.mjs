// OpenCode sessions (opencode-support): discovery from OpenCode's SQLite database, status, children, tokens, the
// Usage page, and the read-only allowlist that keeps the HUD away from the account and credential tables.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { NODE_FLAGS, startHud } from './helpers.mjs';
import { SECRET_MARKERS, createDb, message, part, session, sqlite, touchSession } from './fixtures/opencode/db.mjs';
import { opencodeProvider, opencodeTokens } from '../src/sources/transcript-rules.mjs';
import { codexTree } from '../src/domain/sessions.mjs';
import { OPENCODE_SQL } from '../src/sources/opencode-sessions.mjs';
import { OPENCODE_HISTORY_SQL } from '../src/sources/usage-history.mjs';
import { OPENCODE_CONVERSATION_SQL } from '../src/sources/history/opencode.mjs';

const dbFile = dir => path.join(dir, '.local', 'share', 'opencode', 'opencode.db');
const opencodeSessions = st => st.sessions.filter(s => s.agent === 'opencode');

test('OpenCode reads only allowlisted tables, read-only', async () => {
  // Every statement the HUD runs against an OpenCode database: only SELECTs, only these tables.
  for (const sql of [...Object.values(OPENCODE_SQL), OPENCODE_HISTORY_SQL, ...Object.values(OPENCODE_CONVERSATION_SQL)]) {
    assert.match(sql.trim(), /^SELECT /);
    const tables = [...sql.matchAll(/\b(?:FROM|JOIN)\s+(\w+)/gi)].map(m => m[1]);
    assert.ok(tables.length && tables.every(t => ['session', 'message', 'part', 'project'].includes(t)), sql);
  }
  for (const file of ['src/sources/opencode-sessions.mjs', 'src/sources/usage-history.mjs', 'src/sources/history/opencode.mjs']) {
    const src = await fs.readFile(new URL('../' + file, import.meta.url), 'utf8');
    const code = src.replace(/^\s*(\/\/|\*).*$/gm, '');
    for (const word of ['account', 'credential', 'control_account', 'session_share', 'session_input']) {
      assert.ok(!new RegExp(String.raw`\b${word}\b`).test(code), `${file} names ${word}`);
    }
    // Statements come only from the constants above, plus the read-only PRAGMAs.
    for (const m of code.matchAll(/\.(?:prepare|exec)\(\s*(['"`])([^'"`]*)/g)) assert.match(m[2], /^PRAGMA (?:query_only = 1|busy_timeout = \d+|data_version)/, file);
    assert.match(code, /readOnly: true/);
  }
});

test('OpenCode token and provider rules', () => {
  assert.deepEqual(opencodeTokens({ input: 10, output: 5, reasoning: 2, cache: { read: 100, write: 7 } }), { input: 10, output: 7, cacheRead: 100, cacheWrite: 7 });
  assert.deepEqual(opencodeTokens(null), { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
  assert.equal(opencodeProvider('anthropic'), 'anthropic');
  assert.equal(opencodeProvider('amazon-bedrock'), 'bedrock');
  assert.equal(opencodeProvider('qwen-local'), 'local');
  assert.equal(opencodeProvider('ollama'), 'local');
  assert.equal(opencodeProvider('openrouter'), 'unknown');
  // A child folds only under a parent of its own agent, and a cycle never attaches.
  const view = (id, agent) => ({ id, agent, status: 'idle', tokens: { input: 1, output: 0, cacheRead: 0, cacheWrite: 0 }, subagents: [], tokensTree: { input: 1, output: 0, cacheRead: 0, cacheWrite: 0 } });
  const records = new Map([
    ['opencode:a', { agent: 'opencode', opencodeParent: null }], ['opencode:b', { agent: 'opencode', opencodeParent: 'opencode:a', kind: 'general' }],
    ['opencode:c', { agent: 'opencode', opencodeParent: 'opencode:b' }], ['claude-x', { agent: 'claude' }],
    ['opencode:d', { agent: 'opencode', opencodeParent: 'claude-x' }],
    ['opencode:e', { agent: 'opencode', opencodeParent: 'opencode:f' }], ['opencode:f', { agent: 'opencode', opencodeParent: 'opencode:e' }],
  ]);
  const list = [...records].map(([id, r]) => view(id, r.agent));
  const out = codexTree(list, id => records.get(id));
  const root = out.find(s => s.id === 'opencode:a');
  assert.deepEqual(root.subagents.map(s => [s.id, s.depth, s.type]), [['opencode:b', 1, 'general'], ['opencode:c', 2, 'OpenCode']]);
  assert.deepEqual(out.map(s => s.id).sort(), ['claude-x', 'opencode:a', 'opencode:d', 'opencode:e', 'opencode:f']);
});

test('OpenCode sessions appear, follow turns and children, and count tokens once', { timeout: 90000 }, async t => {
  const hud = await startHud({ start: false });
  t.after(() => hud.close());
  const { dir, until } = hud;
  const file = dbFile(dir), project = path.join(dir, 'demo-proj');
  await fs.mkdir(project, { recursive: true });
  const now = Date.now(), s = 1000;
  const claude = { modelID: 'claude-sonnet-5-5', providerID: 'anthropic', cwd: project };
  const local = { modelID: 'qwen4', providerID: 'qwen-local', cwd: project };
  createDb(file);
  sqlite(file, [
    session({ id: 'ses_lead', directory: project, title: 'Fix login api_key=SECRETTITLE', model: { id: 'claude-sonnet-5-5', providerID: 'anthropic' }, created: now - 60 * s, updated: now - 39 * s }),
    message({ id: 'msg_u1', session: 'ses_lead', role: 'user', created: now - 50 * s, ...claude }),
    message({ id: 'msg_a1', session: 'ses_lead', role: 'assistant', created: now - 49 * s, completed: now - 40 * s, finish: 'tool-calls', ...claude,
      tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 1000, write: 50 } } }),
    part({ id: 'prt_t1', message: 'msg_a1', session: 'ses_lead', created: now - 45 * s, tool: 'bash', status: 'completed', input: { command: 'npm test --token SECRETTOOL' } }),
    part({ id: 'prt_x1', message: 'msg_a1', session: 'ses_lead', created: now - 44 * s, type: 'text', text: 'PRIVATE_TEXT' }),
    message({ id: 'msg_a2', session: 'ses_lead', role: 'assistant', created: now - 39 * s, ...claude, tokens: { input: 10, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } }),
    // A child on a local model: shown under its lead, kept out of "Tokens today".
    session({ id: 'ses_child', parent: 'ses_lead', agent: 'general', directory: project, title: 'Explore the repo', model: { id: 'qwen4', providerID: 'qwen-local' }, created: now - 45 * s, updated: now - 41 * s }),
    message({ id: 'msg_cu', session: 'ses_child', role: 'user', created: now - 45 * s, ...local }),
    message({ id: 'msg_ca', session: 'ses_child', role: 'assistant', created: now - 44 * s, completed: now - 41 * s, finish: 'stop', ...local,
      tokens: { input: 500, output: 50, reasoning: 0, cache: { read: 0, write: 0 } } }),
    session({ id: 'ses_archived', directory: project, model: { id: 'qwen4', providerID: 'qwen-local' }, created: now - 30 * s, archived: now - 20 * s }),
    session({ id: 'ses_old', directory: project, model: { id: 'qwen4', providerID: 'qwen-local' }, created: now - 3 * 86400 * s }),
  ]);
  await hud.restart();

  let st = await until(x => opencodeSessions(x).length === 1 && opencodeSessions(x)[0].subagents.length === 1);
  assert.deepEqual(st.opencode, { readable: true, error: null });
  let lead = opencodeSessions(st)[0];
  assert.equal(lead.id, 'opencode:ses_lead');
  assert.equal(lead.status, 'busy', 'a reply without a completion time is a turn in progress');
  assert.equal(lead.project, 'demo-proj');
  assert.equal(lead.provider, 'anthropic');
  assert.equal(lead.model, 'claude-sonnet-5-5');
  assert.equal(lead.entrypoint, 'opencode');
  assert.deepEqual(lead.tokens, { input: 110, output: 25, cacheRead: 1000, cacheWrite: 50 });
  assert.ok(lead.context, 'a known model gets a context figure');
  assert.equal(lead.tools, 1);
  const child = lead.subagents[0];
  assert.equal(child.id, 'opencode:ses_child');
  assert.equal(child.type, 'general');
  assert.equal(child.state, 'done');
  assert.equal(child.provider, 'local');
  assert.deepEqual(child.tokens, { input: 500, output: 50, cacheRead: 0, cacheWrite: 0 });
  assert.deepEqual(st.totals.tokensToday, { input: 110, output: 25, cacheRead: 1000, cacheWrite: 50 }, 'the local child adds nothing');
  const body = JSON.stringify(st);
  for (const marker of [...SECRET_MARKERS, 'PRIVATE_TEXT', 'PRIVATE_TOOL_OUTPUT', 'SECRETTITLE', 'SECRETTOOL', 'opencode.db', 'ses_archived', 'ses_old']) {
    assert.ok(!body.includes(marker), `state must not contain ${marker}`);
  }

  // The turn completes: idle, a feed line, and the message's final tokens counted once.
  const done = Date.now();
  sqlite(file, [
    message({ id: 'msg_a2', session: 'ses_lead', role: 'assistant', created: now - 39 * s, updated: done, completed: done, finish: 'stop', ...claude,
      tokens: { input: 10, output: 30, reasoning: 0, cache: { read: 0, write: 0 } } }),
    touchSession('ses_lead', done),
  ]);
  st = await until(x => opencodeSessions(x)[0]?.status === 'idle');
  lead = opencodeSessions(st)[0];
  assert.deepEqual(lead.tokens, { input: 110, output: 55, cacheRead: 1000, cacheWrite: 50 });
  assert.deepEqual(st.totals.tokensToday, lead.tokens);
  assert.ok(st.feed.some(l => l.sessionId === lead.id && l.text === 'OpenCode turn complete'), 'turn complete line');

  // A question for the user is "needs you" until it is answered.
  const ask = Date.now();
  sqlite(file, [
    message({ id: 'msg_u2', session: 'ses_lead', role: 'user', created: ask, ...claude }),
    message({ id: 'msg_a3', session: 'ses_lead', role: 'assistant', created: ask + 1, ...claude }),
    part({ id: 'prt_q', message: 'msg_a3', session: 'ses_lead', created: ask + 2, tool: 'question', status: 'running', input: { questions: [] } }),
    touchSession('ses_lead', ask + 2),
  ]);
  st = await until(x => opencodeSessions(x)[0]?.status === 'needs-you');
  assert.equal(opencodeSessions(st)[0].needsYou.kind, 'question');
  sqlite(file, [part({ id: 'prt_q', message: 'msg_a3', session: 'ses_lead', created: ask + 2, updated: Date.now(), tool: 'question', status: 'completed', input: {} })]);
  await until(x => opencodeSessions(x)[0]?.status === 'busy');

  // A session created after the HUD started appears without a restart.
  const later = Date.now();
  sqlite(file, [
    session({ id: 'ses_new', directory: project, model: { id: 'qwen4', providerID: 'qwen-local' }, created: later }),
    message({ id: 'msg_n1', session: 'ses_new', role: 'user', created: later, ...local }),
  ]);
  st = await until(x => opencodeSessions(x).some(s => s.id === 'opencode:ses_new'));

  // The Usage page counts the same rows as the live total: the cloud model only.
  const history = await (await fetch(hud.base + '/api/usage/history')).json();
  assert.deepEqual(history.sources.opencode, { files: 1, readable: true });
  const rows = history.models.filter(m => m.agent === 'opencode');
  assert.deepEqual(rows.map(m => m.key), ['anthropic:claude-sonnet-5-5']);
  assert.deepEqual(rows[0].tokens, { input: 110, output: 55, cacheRead: 1000, cacheWrite: 50 });
  assert.equal(rows[0].messages, 2);
  assert.ok(!JSON.stringify(history).includes(SECRET_MARKERS[0]));
});

test('A missing, broken or disabled OpenCode database leaves the HUD working', { timeout: 60000 }, async t => {
  const hud = await startHud({ start: false, env: dir => ({ HUD_OPENCODE_DBS: path.join(dir, 'broken.db') }) });
  t.after(() => hud.close());
  await fs.writeFile(path.join(hud.dir, 'broken.db'), 'this is not a database');
  await hud.restart();
  const st = await hud.until(x => x.opencode && x.opencode.error);
  assert.equal(st.opencode.readable, false);
  assert.match(st.opencode.error, /^OpenCode database: /);
  assert.equal(opencodeSessions(st).length, 0);
  const history = await (await fetch(hud.base + '/api/usage/history')).json();
  assert.equal(history.sources.opencode.readable, false);

  const off = await startHud({ env: { HUD_OPENCODE_DISABLED: '1' } });
  t.after(() => off.close());
  const quiet = await off.until(x => x.opencode);
  assert.deepEqual(quiet.opencode, { readable: false, error: null });
  const none = await (await fetch(off.base + '/api/usage/history')).json();
  assert.equal(none.sources.opencode, undefined, 'no database, no Usage note');
});

test('Paired OpenCode history shows visible text and tool summaries only, by its own cursors', { timeout: 60000 }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hud-opencode-history-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const db = path.join(dir, 'opencode.db'), other = path.join(dir, 'other.db');
  const at = Date.now() - 60_000, m = { modelID: 'claude-sonnet-5-5', providerID: 'anthropic' };
  const text = (id, msg, value, extra) => part({ id, message: msg, session: 'ses_lead', created: at, type: 'text', text: value, extra });
  createDb(db);
  createDb(other);
  sqlite(db, [
    session({ id: 'ses_lead', directory: dir, model: { id: 'claude-sonnet-5-5', providerID: 'anthropic' }, created: at }),
    message({ id: 'msg_u1', session: 'ses_lead', role: 'user', created: at, ...m }),
    text('prt_01', 'msg_u1', 'Please fix the login form'),
    text('prt_02', 'msg_u1', 'PRIVATE_SYNTHETIC injected file', { synthetic: true }),
    message({ id: 'msg_a1', session: 'ses_lead', role: 'assistant', created: at + 1, completed: at + 2, finish: 'stop', ...m }),
    part({ id: 'prt_03', message: 'msg_a1', session: 'ses_lead', created: at + 1, type: 'reasoning', text: 'PRIVATE_REASONING' }),
    part({ id: 'prt_04', message: 'msg_a1', session: 'ses_lead', created: at + 1, tool: 'bash', status: 'completed', input: { command: 'npm test --token SECRET' } }),
    text('prt_05', 'msg_a1', 'The form now validates the email field.'),
    message({ id: 'msg_u2', session: 'ses_lead', role: 'user', created: at + 3, ...m }),
    text('prt_06', 'msg_u2', 'Thanks, now the README'),
    text('prt_07', 'msg_u2', 'PRIVATE_IGNORED', { ignored: true }),
    message({ id: 'msg_a2', session: 'ses_lead', role: 'assistant', created: at + 4, completed: at + 5, finish: 'stop', ...m }),
    text('prt_08', 'msg_a2', 'README updated.'),
    session({ id: 'ses_child', parent: 'ses_lead', directory: dir, model: { id: 'qwen4', providerID: 'qwen-local' }, created: at }),
    message({ id: 'msg_c1', session: 'ses_child', role: 'assistant', created: at, completed: at + 1, finish: 'stop', ...m }),
    part({ id: 'prt_09', message: 'msg_c1', session: 'ses_child', created: at, type: 'text', text: 'CHILD_TEXT' }),
  ]);
  const probe = fileURLToPath(new URL('./fixtures/opencode/history-probe.mjs', import.meta.url));
  const run = spawnSync(process.execPath, [...NODE_FLAGS, probe, db, other], { encoding: 'utf8', windowsHide: true, timeout: 50_000 });
  assert.equal(run.status, 0, run.stderr || run.stdout);
  assert.match(run.stdout, /all checks passed/);
});
