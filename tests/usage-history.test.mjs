// Token usage history (token-history P1): aggregation, cutoff, dedupe, Codex deltas, the live "Tokens today" rule,
// the route and its cache. Every fixture lives under a new OS temp folder.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHttpServer } from '../src/http/server.mjs';
import { createDemoRuntime } from '../src/demo/runtime.mjs';
import { createClaudeTranscripts } from '../src/sources/claude-transcripts.mjs';
import { createCodexRollouts } from '../src/sources/codex-rollouts.mjs';
import { createTailReader } from '../src/sources/tail-reader.mjs';
import { createTranscriptInfo } from '../src/domain/sessions.mjs';
import { dailyTokens } from '../src/domain/usage.mjs';
import { dayKey, startOfDay, zero } from '../src/domain/models.mjs';
import { HISTORY_DAYS, createUsageHistory, demoUsageHistory, historyWindow } from '../src/sources/usage-history.mjs';
import { startHud } from './helpers.mjs';

const HOUR = 3_600_000;
const NOW = new Date(2026, 10, 30, 12, 0, 0).getTime();     // local noon, 2026-11-30

async function tempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hud-usage-history-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

const iso = ts => new Date(ts).toISOString();
function claudeLine({ id, model, ts, tok = [0, 0, 0, 0], uuid }) {
  const [input, output, cacheRead, cacheWrite] = tok;
  const message = { id, role: 'assistant', usage: { input_tokens: input, output_tokens: output, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: cacheWrite } };
  if (model !== undefined) message.model = model;
  if (id === undefined) delete message.id;
  return JSON.stringify({ type: 'assistant', timestamp: iso(ts), uuid: uuid ?? `u-${Math.random()}`, message });
}
const userLine = ts => JSON.stringify({ type: 'user', timestamp: iso(ts), message: { role: 'user', content: 'hello "usage" here' } });
function codexLine(type, payload, ts) { return JSON.stringify({ timestamp: iso(ts), type, payload }); }
const codexTotal = (input, cached, output) => ({ input_tokens: input, cached_input_tokens: cached, output_tokens: output, total_tokens: input + output });

async function writeFile(file, lines, { mtime, tail = '' } = {}) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, lines.map(l => l + '\n').join('') + tail);
  if (mtime) await fs.utimes(file, new Date(mtime), new Date(mtime));
}

const tokens = (input, output, cacheRead, cacheWrite) => ({ input, output, cacheRead, cacheWrite });
function statusWithHost(port, route, host) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: route, headers: { host } }, res => { res.resume(); resolve(res.statusCode); }).on('error', reject);
  });
}
const byKey = res => Object.fromEntries(res.models.map(m => [m.key, m]));

test('the window is today and the 29 local days before it', () => {
  const w = historyWindow(NOW);
  assert.equal(w.dayKeys.length, HISTORY_DAYS);
  assert.equal(w.today, '2026-11-30');
  assert.equal(w.cutoffDay, '2026-11-01');
  assert.equal(w.cutoffStart, new Date(2026, 10, 1).getTime());
  assert.equal(new Set(w.dayKeys).size, 30);
  // Across a daylight saving change (Europe and US both change in March): still 30 distinct consecutive days.
  const spring = historyWindow(new Date(2026, 3, 5, 0, 30).getTime());
  assert.equal(spring.dayKeys.length, 30);
  assert.equal(spring.cutoffDay, '2026-03-07');
  assert.equal(new Set(spring.dayKeys).size, 30);
});

test('Claude: model per message, a repeated id once, synthetic ignored, unknown, subagents and Bedrock', async t => {
  const dir = await tempDir(t);
  const projects = path.join(dir, 'claude', 'projects'), bedrockProjects = path.join(dir, 'bedrock', 'projects');
  const project = path.join(projects, 'C--repo');
  const at = NOW - 2 * HOUR, yesterday = NOW - 24 * HOUR;
  const mtime = NOW - HOUR;
  await writeFile(path.join(project, 's1.jsonl'), [
    userLine(at),
    claudeLine({ id: 'msg_a', model: 'claude-opus-5-5-20261101', ts: at, tok: [100, 1, 1000, 50] }),
    claudeLine({ id: 'msg_a', model: 'claude-opus-5-5-20261101', ts: at, tok: [100, 10, 1000, 50] }),   // same message, later line wins
    claudeLine({ id: 'msg_b', model: 'claude-sonnet-5-5', ts: at + 1000, tok: [200, 20, 0, 0] }),        // /model switch mid-session
    claudeLine({ id: 'msg_c', model: '<synthetic>', ts: at + 2000, tok: [7, 7, 7, 7] }),
    claudeLine({ id: 'msg_d', ts: at + 3000, tok: [3, 3, 0, 0] }),                                       // no model
    claudeLine({ id: 'msg_e', model: 'claude-opus-5-5[1m]', ts: yesterday, tok: [1, 2, 3, 4] }),
    claudeLine({ id: 'msg_f', model: 'claude-opus-5-5', ts: 0, tok: [9, 9, 9, 9] }).replace(/"timestamp":"[^"]*",/, ''),
    '{"type":"file-history-snapshot","usage":{"input_tokens":999}}',
    'not json "usage"',
  ], { mtime, tail: claudeLine({ id: 'msg_g', model: 'claude-opus-5-5', ts: at, tok: [5000, 0, 0, 0] }) });   // no newline yet
  await writeFile(path.join(project, 's1', 'subagents', 'agent-x1.jsonl'), [
    claudeLine({ id: 'msg_h', model: 'claude-haiku-5-5', ts: at, tok: [11, 12, 13, 14] }),
  ], { mtime });
  await writeFile(path.join(project, 's1', 'subagents', 'nested', 'agent-x2.jsonl'), [
    claudeLine({ id: 'msg_i', model: 'claude-haiku-5-5', ts: at, tok: [1, 1, 1, 1] }),
  ], { mtime });
  await writeFile(path.join(project, 's2.jsonl'), [                                    // a Bedrock message id
    claudeLine({ id: 'msg_bdrk_01', model: 'claude-opus-5-5', ts: at, tok: [40, 4, 0, 0] }),
  ], { mtime });
  await writeFile(path.join(project, 's3.jsonl'), [                                    // a Bedrock request model, after the message
    claudeLine({ id: 'msg_j', model: 'claude-sonnet-5-5', ts: at, tok: [50, 5, 0, 0] }),
    JSON.stringify({ type: 'api-request', params: { model: 'us.anthropic.claude-sonnet-5-5-v1:0' } }),
  ], { mtime });
  await writeFile(path.join(bedrockProjects, 'C--other', 's4.jsonl'), [               // the folder's Bedrock flag
    claudeLine({ id: 'msg_k', model: 'claude-haiku-5-5', ts: at, tok: [60, 6, 0, 0] }),
  ], { mtime });
  const bedrockRoot = { projects: bedrockProjects, bedrock: false };
  const history = createUsageHistory({ roots: [{ projects }, bedrockRoot, { projects }], clock: () => NOW, ttlMs: 0 });
  let res = await history.read();
  let m = byKey(res);
  assert.deepEqual(Object.keys(m).sort(), ['anthropic:claude-haiku-5-5', 'anthropic:claude-opus-5-5', 'anthropic:claude-sonnet-5-5',
    'bedrock:claude-opus-5-5', 'bedrock:claude-sonnet-5-5', 'unknown:unknown']);
  assert.deepEqual(m['anthropic:claude-opus-5-5'].tokens, tokens(101, 12, 1003, 54));        // msg_a once (last line) + msg_e
  assert.equal(m['anthropic:claude-opus-5-5'].messages, 2);
  assert.deepEqual([m['anthropic:claude-opus-5-5'].firstAt, m['anthropic:claude-opus-5-5'].lastAt], [yesterday, at]);
  assert.deepEqual(m['anthropic:claude-sonnet-5-5'].tokens, tokens(200, 20, 0, 0));
  assert.deepEqual(m['unknown:unknown'].tokens, tokens(3, 3, 0, 0));
  assert.deepEqual(m['anthropic:claude-haiku-5-5'].tokens, tokens(72, 19, 14, 15));         // two subagent files + s4
  assert.deepEqual(m['bedrock:claude-opus-5-5'].tokens, tokens(40, 4, 0, 0));
  assert.deepEqual(m['bedrock:claude-sonnet-5-5'].tokens, tokens(50, 5, 0, 0));
  assert.ok(res.models.every(x => x.agent === 'claude'));
  assert.deepEqual(res.sources.claude, { files: 6, readable: true });                         // s1 counted once across two roots
  assert.equal(res.sources.codex.readable, false);
  const headlines = res.models.map(x => x.tokens.input + x.tokens.output + x.tokens.cacheWrite);
  assert.deepEqual(headlines, [...headlines].sort((x, y) => y - x), 'sorted by headline, highest first');
  assert.equal(res.models[0].key, 'anthropic:claude-sonnet-5-5');
  const today = res.daily.at(-1), prior = res.daily.at(-2);
  assert.equal(today.day, '2026-11-30');
  assert.deepEqual(prior, { day: '2026-11-29', tokens: tokens(1, 2, 3, 4), byModel: { 'anthropic:claude-opus-5-5': tokens(1, 2, 3, 4) } });
  assert.deepEqual(res.totals, res.daily.reduce((a, d) => ({ input: a.input + d.tokens.input, output: a.output + d.tokens.output,
    cacheRead: a.cacheRead + d.tokens.cacheRead, cacheWrite: a.cacheWrite + d.tokens.cacheWrite }), zero()));

  // The folder flag is read at assembly: no file is read again for it.
  bedrockRoot.bedrock = true;
  const opened = history.stats().filesOpened;
  res = await history.read();
  m = byKey(res);
  assert.deepEqual(m['bedrock:claude-haiku-5-5'].tokens, tokens(60, 6, 0, 0));
  assert.deepEqual(m['anthropic:claude-haiku-5-5'].tokens, tokens(12, 13, 14, 15));
  assert.equal(history.stats().filesOpened, opened);
});

test('model strings go through the redactor', async t => {
  const dir = await tempDir(t);
  const projects = path.join(dir, 'projects');
  const arn = 'arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/abc123';
  await writeFile(path.join(projects, 'p', 's.jsonl'), [claudeLine({ id: 'm1', model: arn, ts: NOW - HOUR, tok: [1, 1, 0, 0] })], { mtime: NOW - HOUR });
  const history = createUsageHistory({ roots: [{ projects }], clock: () => NOW, redact: s => s.replace(/\d{12}/g, '<account>') });
  const res = await history.read();
  assert.deepEqual(res.models.map(x => [x.key, x.model, x.provider]), [[
    'bedrock:arn:aws:bedrock:us-east-1:<account>:application-inference-profile/abc123',
    'arn:aws:bedrock:us-east-1:<account>:application-inference-profile/abc123', 'bedrock']]);
  assert.ok(!JSON.stringify(res).includes('123456789012'));
});

test('Codex: cumulative deltas, the model of each turn, and lines before session_meta ignored', async t => {
  const dir = await tempDir(t);
  const at = NOW - 3 * HOUR;
  await writeFile(path.join(dir, 'codex', 'sessions', '2026', '11', '30', 'rollout-a.jsonl'), [
    codexLine('event_msg', { type: 'token_count', info: { total_token_usage: codexTotal(999, 0, 999) } }, at - 1000),   // before session_meta
    codexLine('session_meta', { id: 'thread-1', model_provider: 'openai', cwd: 'C:\\repo' }, at),
    codexLine('turn_context', { model: 'gpt-5.5' }, at),
    codexLine('event_msg', { type: 'token_count', info: { total_token_usage: codexTotal(1000, 400, 50) } }, at + 1000),
    codexLine('event_msg', { type: 'token_count', info: { total_token_usage: codexTotal(1000, 400, 50) } }, at + 1001),  // repeated: no delta
    codexLine('response_item', { type: 'message', content: 'irrelevant' }, at + 1002),
    codexLine('turn_context', { model: 'gpt-5.5-codex' }, at + 2000),
    codexLine('token_usage_record', { thread_token_usage: codexTotal(1500, 600, 80) }, at + 3000),
  ], { mtime: NOW - HOUR });
  await writeFile(path.join(dir, 'codex', 'sessions', '2026', '11', '30', 'notes.jsonl'), [
    codexLine('session_meta', { id: 'x' }, at), codexLine('event_msg', { type: 'token_count', info: { total_token_usage: codexTotal(5, 0, 5) } }, at),
  ], { mtime: NOW - HOUR });
  const history = createUsageHistory({ codexRoots: [path.join(dir, 'codex')], clock: () => NOW });
  const res = await history.read();
  const m = byKey(res);
  assert.deepEqual(Object.keys(m).sort(), ['openai:gpt-5.5', 'openai:gpt-5.5-codex']);
  assert.deepEqual(m['openai:gpt-5.5'].tokens, tokens(600, 50, 400, 0));
  assert.equal(m['openai:gpt-5.5'].messages, 1);
  assert.deepEqual(m['openai:gpt-5.5-codex'].tokens, tokens(300, 30, 200, 0));
  assert.ok(res.models.every(x => x.agent === 'codex'));
  assert.deepEqual(res.sources.codex, { files: 1, readable: true });
});

test('the cutoff: day 31 excluded, day 30 included, an old file never opened, days zero-filled', async t => {
  const dir = await tempDir(t);
  const projects = path.join(dir, 'projects');
  const { cutoffStart } = historyWindow(NOW);
  await writeFile(path.join(projects, 'p', 'edge.jsonl'), [
    claudeLine({ id: 'old', model: 'claude-opus-5-5', ts: cutoffStart - 1000, tok: [1000, 0, 0, 0] }),     // 23:59:59 on day 31
    claudeLine({ id: 'first', model: 'claude-opus-5-5', ts: cutoffStart + 1000, tok: [7, 0, 0, 0] }),     // 00:00:01 on day 30
    claudeLine({ id: 'future', model: 'claude-opus-5-5', ts: NOW + 48 * HOUR, tok: [500, 0, 0, 0] }),     // clock skew: never shown
  ], { mtime: NOW - HOUR });
  // Its records are in the window, but the file was last written before the cutoff day: it is never opened.
  await writeFile(path.join(projects, 'p', 'stale.jsonl'), [
    claudeLine({ id: 'stale', model: 'claude-opus-5-5', ts: NOW - HOUR, tok: [100_000, 0, 0, 0] }),
  ], { mtime: cutoffStart - 1000 });
  const history = createUsageHistory({ roots: [{ projects }], clock: () => NOW });
  const res = await history.read();
  assert.equal(history.stats().filesOpened, 1);
  assert.deepEqual(res.sources.claude, { files: 1, readable: true });
  assert.equal(res.days, 30);
  assert.equal(res.daily.length, 30);
  assert.deepEqual([res.cutoffDay, res.today], ['2026-11-01', '2026-11-30']);
  assert.deepEqual(res.daily.map(d => d.day), historyWindow(NOW).dayKeys);
  assert.deepEqual(res.daily[0].tokens, tokens(7, 0, 0, 0));
  assert.deepEqual(res.totals, tokens(7, 0, 0, 0));
  for (const d of res.daily.slice(1)) assert.deepEqual(d, { day: d.day, tokens: zero(), byModel: {} });
});

test('the file cache rereads only changed files and drops deleted ones', async t => {
  const dir = await tempDir(t);
  const projects = path.join(dir, 'projects');
  const a = path.join(projects, 'p', 'a.jsonl'), b = path.join(projects, 'p', 'b.jsonl');
  await writeFile(a, [claudeLine({ id: 'a1', model: 'claude-opus-5-5', ts: NOW - HOUR, tok: [1, 0, 0, 0] })], { mtime: NOW - HOUR });
  await writeFile(b, [claudeLine({ id: 'b1', model: 'claude-opus-5-5', ts: NOW - HOUR, tok: [2, 0, 0, 0] })], { mtime: NOW - HOUR });
  const history = createUsageHistory({ roots: [{ projects }], clock: () => NOW, ttlMs: 0 });
  assert.equal((await history.read()).totals.input, 3);
  assert.equal(history.stats().filesOpened, 2);
  await fs.appendFile(b, claudeLine({ id: 'b2', model: 'claude-opus-5-5', ts: NOW - HOUR, tok: [4, 0, 0, 0] }) + '\n');
  assert.equal((await history.read()).totals.input, 7);
  assert.equal(history.stats().filesOpened, 3);
  await fs.rm(a);
  assert.equal((await history.read()).totals.input, 6);
  assert.deepEqual([history.stats().filesOpened, history.stats().cachedFiles], [3, 1]);
});

// The live engine's "Tokens today" rule over the same folders: the real tail reader and source adapters, as live.mjs
// wires them, with every session callback stubbed out.
async function liveTokensToday(roots, codexRoots, now) {
  return dailyTokens((await liveRead(roots, codexRoots)).values(), now);
}
async function liveRead(roots, codexRoots) {
  const lifetime = { task: fn => fn, signal: new AbortController().signal, watchDirectory() {} };
  const reader = createTailReader({ task: lifetime.task, signal: lifetime.signal, onChange() {}, createInfo: createTranscriptInfo });
  const noop = () => {};
  const claude = createClaudeTranscripts({ roots, lifetime, reader, summarizeTool: () => '', findSession: () => null,
    onRecentSession: noop, onActivity: noop, onTool: noop, collectPrompt: noop, onAgentCall: noop, onAgentResult: noop,
    onAttach: noop, onCwd: noop, onSubagentMeta: noop, findOrAssignSubagent: noop, closeSub: noop, closeFromRecord: noop, onAgentNotice: noop, onSubWork: noop, applyNotices: noop, onChange: noop });
  const codex = createCodexRollouts({ directories: codexRoots, lifetime, reader, redact: s => s, summarizeTool: () => '',
    onSession: (t, id) => ({ id }), onCwd: noop, onActivity: noop, onStatus: noop, onTool: noop, onToolDone: noop, onIdle: noop, onChange: noop });
  await claude.scanRecentTranscripts();
  await codex.scan(true);
  return reader;
}

test("today's history total equals the live Tokens-today rule on the same files", async t => {
  const dir = await tempDir(t);
  const now = Date.now();
  const at = Math.max(startOfDay(now), now - 10 * 60_000);
  const roots = [{ projects: path.join(dir, 'claude', 'projects') }];
  const codexRoots = [path.join(dir, 'codex')];
  const project = path.join(roots[0].projects, 'C--repo');
  await writeFile(path.join(project, 's1.jsonl'), [
    claudeLine({ id: 'y1', model: 'claude-opus-5-5', ts: startOfDay(now) - 60_000, tok: [900, 900, 900, 900] }),   // yesterday
    claudeLine({ id: 'a', model: 'claude-opus-5-5', ts: at, tok: [10, 1, 100, 5] }),
    claudeLine({ id: 'a', model: 'claude-opus-5-5', ts: at, tok: [10, 20, 100, 5] }),
    claudeLine({ id: 'b', model: 'claude-sonnet-5-5', ts: at, tok: [30, 3, 0, 7] }),
    claudeLine({ id: 's', model: '<synthetic>', ts: at, tok: [0, 0, 0, 0] }),
    claudeLine({ id: 'n', ts: at, tok: [2, 2, 2, 2] }),
  ]);
  await writeFile(path.join(project, 's1', 'subagents', 'agent-q.jsonl'), [
    claudeLine({ id: 'c', model: 'claude-haiku-5-5', ts: at, tok: [4, 4, 4, 4] }),
  ]);
  // Appending to an existing subagent transcript leaves its session directory's mtime unchanged.
  const oldSessionTime = new Date(now - 2 * 24 * HOUR);
  await fs.utimes(path.join(project, 's1'), oldSessionTime, oldSessionTime);
  await writeFile(path.join(codexRoots[0], 'sessions', '2026', '11', '30', 'rollout-b.jsonl'), [
    codexLine('session_meta', { id: 't1', model_provider: 'openai' }, at),
    codexLine('turn_context', { model: 'gpt-5.5' }, at),
    codexLine('event_msg', { type: 'token_count', info: { total_token_usage: codexTotal(100, 30, 10) } }, at),
    codexLine('event_msg', { type: 'token_count', info: { total_token_usage: codexTotal(100, 30, 10) } }, at),
    codexLine('token_usage_record', { thread_token_usage: codexTotal(160, 50, 25) }, at),
  ]);
  const live = await liveTokensToday(roots, codexRoots, now);
  const history = createUsageHistory({ roots, codexRoots, clock: () => now });
  const res = await history.read();
  const today = res.daily.at(-1);
  assert.equal(today.day, dayKey(now));
  assert.deepEqual(today.tokens, live);
  assert.deepEqual(live, tokens(10 + 30 + 2 + 4 + 110, 20 + 3 + 2 + 4 + 25, 100 + 0 + 2 + 4 + 50, 5 + 7 + 2 + 4));
});

// Session dedupe (token-history-followups D2). A forked subagent's transcript starts with a `fork-context-ref` record and
// a copy of the parent's last assistant line: the same message id and API request, sometimes with an earlier streaming
// snapshot of its usage. Within one session folder an id counts once: from the main transcript if it holds it, else from
// the subagent file with the smallest path. The live tails and the history must agree whatever order files are read in.
const forkRef = ts => JSON.stringify({ type: 'fork-context-ref', timestamp: iso(ts) });

/** The live Claude reader driven through its folder watcher, so a test picks the order in which files are read. */
function liveByWatch(roots) {
  const lifetime = { task: fn => fn, signal: new AbortController().signal, watchers: [], watchDirectory(dir, opts, cb) { this.watchers.push({ dir, cb }); } };
  const tailReader = createTailReader({ task: lifetime.task, signal: lifetime.signal, onChange() {}, createInfo: createTranscriptInfo });
  const pending = [];
  const reader = { ...tailReader, read: t => { const p = tailReader.read(t); pending.push(p); return p; } };
  const noop = () => {};
  const claude = createClaudeTranscripts({ roots, lifetime, reader, summarizeTool: () => '', findSession: () => null,
    onRecentSession: noop, onActivity: noop, onTool: noop, collectPrompt: noop, onAgentCall: noop, onAgentResult: noop,
    onAttach: noop, onCwd: noop, onSubagentMeta: noop, findOrAssignSubagent: noop, closeSub: noop, closeFromRecord: noop, onAgentNotice: noop, onSubWork: noop, applyNotices: noop, onChange: noop });
  claude.watch();
  return {
    reader,
    async change(file) {
      const w = lifetime.watchers.find(x => file.toLowerCase().startsWith(x.dir.toLowerCase() + path.sep));
      w.cb('change', path.relative(w.dir, file));
      while (pending.length) await pending.shift();
    },
    tokensOf: file => reader.find(file).info.tokens,
  };
}

test('a message id in a main transcript and its subagent transcripts counts once per session, in both paths', async t => {
  const dir = await tempDir(t);
  const now = Date.now();
  const at = Math.max(startOfDay(now), now - 10 * 60_000);
  const roots = [{ projects: path.join(dir, 'claude', 'projects') }];
  const project = path.join(roots[0].projects, 'C--repo');
  const main = path.join(project, 's1.jsonl');
  const subs = path.join(project, 's1', 'subagents');
  const fork = path.join(subs, 'agent-f.jsonl'), g = path.join(subs, 'agent-g.jsonl'), h = path.join(subs, 'agent-h.jsonl');
  const nested = path.join(subs, 'nested', 'agent-n.jsonl');
  const other = path.join(project, 's2.jsonl');
  await writeFile(main, [
    claudeLine({ id: 'msg_fork', model: 'claude-sonnet-5-5', ts: at, tok: [4, 1889, 98663, 416] }),
    claudeLine({ id: 'msg_fork', model: 'claude-sonnet-5-5', ts: at, tok: [4, 1889, 98663, 416] }),
    claudeLine({ id: 'msg_main', model: 'claude-sonnet-5-5', ts: at, tok: [1, 1, 1, 1] }),
  ]);
  await writeFile(fork, [
    forkRef(at),
    claudeLine({ id: 'msg_fork', model: 'claude-sonnet-5-5', ts: at, tok: [4, 8, 98663, 416] }),     // an earlier snapshot of the same message
    claudeLine({ id: 'msg_sub', model: 'claude-sonnet-5-5', ts: at, tok: [2, 2, 2, 2] }),
  ]);
  await writeFile(g, [claudeLine({ id: 'msg_ss', model: 'claude-haiku-5-5', ts: at, tok: [3, 3, 3, 3] })]);
  await writeFile(h, [forkRef(at), claudeLine({ id: 'msg_ss', model: 'claude-haiku-5-5', ts: at, tok: [3, 3, 3, 3] })]);
  await writeFile(nested, [
    forkRef(at),
    claudeLine({ id: 'msg_main', model: 'claude-sonnet-5-5', ts: at, tok: [1, 1, 1, 1] }),
    claudeLine({ id: 'msg_nested', model: 'claude-sonnet-5-5', ts: at, tok: [6, 6, 6, 6] }),
  ]);
  await writeFile(other, [claudeLine({ id: 'msg_fork', model: 'claude-sonnet-5-5', ts: at, tok: [5, 5, 5, 5] })]);   // another session folder

  const expected = tokens(21, 1906, 98680, 433);
  const res = await createUsageHistory({ roots, clock: () => now }).read();
  assert.deepEqual(res.daily.at(-1).tokens, expected);
  // msg_fork (main), msg_main, msg_sub, msg_nested and s2's msg_fork; msg_ss once.
  assert.deepEqual(res.models.map(m => [m.key, m.messages]), [['anthropic:claude-sonnet-5-5', 5], ['anthropic:claude-haiku-5-5', 1]]);
  assert.deepEqual(res.sources.claude, { files: 6, readable: true });

  // Live, through the startup scan (folder order) and through the watcher in two opposite orders: always the same.
  assert.deepEqual(await liveTokensToday(roots, [], now), expected);
  for (const order of [[main, fork, g, h, nested, other], [other, nested, h, g, fork, main]]) {
    const live = liveByWatch(roots);
    for (const file of order) await live.change(file);
    assert.deepEqual(dailyTokens(live.reader.values(), now), expected, `order ${order.map(f => path.basename(f)).join(' ')}`);
    // The kept copy is the main transcript's final line; the fork's copy and agent-h's copy count nowhere.
    assert.deepEqual(live.tokensOf(main), tokens(5, 1890, 98664, 417));
    assert.deepEqual(live.tokensOf(fork), tokens(2, 2, 2, 2));
    assert.deepEqual(live.tokensOf(g), tokens(3, 3, 3, 3));
    assert.deepEqual(live.tokensOf(h), zero());
    assert.deepEqual(live.tokensOf(nested), tokens(6, 6, 6, 6));
    assert.deepEqual(live.tokensOf(other), tokens(5, 5, 5, 5));
  }
});

test('session dedupe: a fork copy still counts once after thousands of newer messages', async t => {
  const dir = await tempDir(t);
  const now = Date.now();
  const at = Math.max(startOfDay(now), now - 10 * 60_000);
  const roots = [{ projects: path.join(dir, 'projects') }];
  const project = path.join(roots[0].projects, 'p');
  const main = path.join(project, 's1.jsonl');
  const fork = path.join(project, 's1', 'subagents', 'agent-f.jsonl');
  const usage = (id, input) => claudeLine({ id, model: 'claude-sonnet-5-5', ts: at, tok: [input, 0, 0, 0] });
  await writeFile(main, [usage('msg_fork', 7), ...Array.from({ length: 4000 }, (_, i) => usage(`msg_${i}`, 1))]);
  await writeFile(fork, [forkRef(at), usage('msg_fork', 3)]);

  const expected = tokens(4007, 0, 0, 0);
  const history = await createUsageHistory({ roots, clock: () => now }).read();
  assert.deepEqual(history.daily.at(-1).tokens, expected);
  for (const order of [[main, fork], [fork, main]]) {
    const live = liveByWatch(roots);
    for (const file of order) await live.change(file);
    assert.deepEqual(dailyTokens(live.reader.values(), now), expected, `first read ${path.basename(order[0])}`);
    assert.deepEqual(live.tokensOf(fork), zero());
  }
});

test('session dedupe: a tail that is reset neither double counts nor loses a shared message', async t => {
  const dir = await tempDir(t);
  const now = Date.now();
  const at = Math.max(startOfDay(now), now - 10 * 60_000);
  const roots = [{ projects: path.join(dir, 'claude', 'projects') }];
  const project = path.join(roots[0].projects, 'C--repo');
  const main = path.join(project, 's1.jsonl'), fork = path.join(project, 's1', 'subagents', 'agent-f.jsonl');
  const shared = claudeLine({ id: 'msg_fork', model: 'claude-opus-5-5', ts: at, tok: [10, 100, 1000, 10] });
  const own = claudeLine({ id: 'msg_main', model: 'claude-opus-5-5', ts: at, tok: [1, 1, 1, 1] });
  const padding = claudeLine({ id: 'msg_pad', model: 'claude-opus-5-5', ts: at, tok: [7, 7, 7, 7] });
  await writeFile(fork, [forkRef(at), claudeLine({ id: 'msg_fork', model: 'claude-opus-5-5', ts: at, tok: [10, 9, 1000, 10] })]);
  await writeFile(main, [padding, shared, own]);
  const live = liveByWatch(roots);
  const check = async expected => {
    assert.deepEqual(dailyTokens(live.reader.values(), now), expected);
    assert.deepEqual((await createUsageHistory({ roots, clock: () => now }).read()).daily.at(-1).tokens, expected);
  };
  await live.change(fork);
  await live.change(main);
  await check(tokens(18, 108, 1008, 18));

  // The main transcript is rewritten shorter (the tail reader resets it and reads it again from the start), still
  // holding the shared message: it is counted once, by the main transcript.
  await writeFile(main, [shared, own]);
  await live.change(main);
  await check(tokens(11, 101, 1001, 11));
  assert.deepEqual(live.tokensOf(fork), zero());

  // Rewritten again without it: the subagent's copy is now the only one, and counts.
  await writeFile(main, [own]);
  await live.change(main);
  await check(tokens(11, 10, 1001, 11));
  assert.deepEqual(live.tokensOf(fork), tokens(10, 9, 1000, 10));

  // The message comes back in the main transcript: it moves back, still once.
  await fs.appendFile(main, shared + '\n');
  await live.change(main);
  await check(tokens(11, 101, 1001, 11));
  assert.deepEqual(live.tokensOf(fork), zero());
});

test('session dedupe: the file cache rereads only the changed file of a session', async t => {
  const dir = await tempDir(t);
  const projects = path.join(dir, 'projects');
  const main = path.join(projects, 'p', 's1.jsonl'), fork = path.join(projects, 'p', 's1', 'subagents', 'agent-f.jsonl');
  const at = NOW - HOUR;
  await writeFile(main, [claudeLine({ id: 'msg_fork', model: 'claude-opus-5-5', ts: at, tok: [10, 100, 0, 0] })], { mtime: at });
  await writeFile(fork, [forkRef(at), claudeLine({ id: 'msg_fork', model: 'claude-opus-5-5', ts: at, tok: [10, 9, 0, 0] })], { mtime: at });
  const history = createUsageHistory({ roots: [{ projects }], clock: () => NOW, ttlMs: 0 });
  const read = async () => { const r = await history.read(); return [r.totals, r.models[0].messages, history.stats().filesOpened]; };
  assert.deepEqual(await read(), [tokens(10, 100, 0, 0), 1, 2]);
  // Only the subagent file grows: only it is read again, and its copy of the shared message still doesn't count.
  await fs.appendFile(fork, claudeLine({ id: 'msg_sub', model: 'claude-opus-5-5', ts: at, tok: [1, 1, 0, 0] }) + '\n');
  assert.deepEqual(await read(), [tokens(11, 101, 0, 0), 2, 3]);
  // Only the main transcript grows: only it is read again.
  await fs.appendFile(main, claudeLine({ id: 'msg_main', model: 'claude-opus-5-5', ts: at, tok: [2, 2, 0, 0] }) + '\n');
  assert.deepEqual(await read(), [tokens(13, 103, 0, 0), 3, 4]);
  // Nothing changed: nothing is read, the same numbers come back.
  assert.deepEqual(await read(), [tokens(13, 103, 0, 0), 3, 4]);
  // The main transcript is deleted: the subagent's copy is the only one left and counts, without reading anything.
  await fs.rm(main);
  assert.deepEqual(await read(), [tokens(11, 10, 0, 0), 2, 4]);
});

test('a Bedrock message id flags the file even on an assistant line without usage, as the live reader does (nit a)', async t => {
  const dir = await tempDir(t);
  const now = Date.now();
  const at = Math.max(startOfDay(now), now - 10 * 60_000);
  const roots = [{ projects: path.join(dir, 'projects') }];
  const project = path.join(roots[0].projects, 'C--repo');
  const noUsage = (id, extra = {}) => JSON.stringify({ type: 'assistant', timestamp: iso(at), uuid: `u-${id}`,
    message: { id, role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'hi' }] }, ...extra });
  await writeFile(path.join(project, 'bedrock.jsonl'), [
    noUsage('msg_bdrk_01'),                                                                        // the only Bedrock signal
    claudeLine({ id: 'msg_01', model: 'claude-opus-5-5', ts: at, tok: [10, 2, 30, 4] }),
  ]);
  await writeFile(path.join(project, 'not-bedrock.jsonl'), [
    JSON.stringify({ type: 'user', timestamp: iso(at), message: { role: 'user', content: 'what is "msg_bdrk_x"?' } }),   // not assistant
    noUsage('msg_02', { note: 'msg_bdrk_' }),                                                      // the text, not the id
    JSON.stringify({ type: 'assistant', timestamp: iso(at), message: '"msg_bdrk_03"' }),          // no message object
    claudeLine({ id: 'msg_04', model: 'claude-sonnet-5-5', ts: at, tok: [1, 1, 1, 1] }),
  ]);
  const res = await createUsageHistory({ roots, clock: () => now }).read();
  assert.deepEqual(res.models.map(m => [m.key, m.tokens, m.messages]), [
    ['bedrock:claude-opus-5-5', tokens(10, 2, 30, 4), 1],
    ['anthropic:claude-sonnet-5-5', tokens(1, 1, 1, 1), 1],
  ]);
  // The live reader flags the same files, and today's totals still agree.
  const reader = await liveRead(roots, []);
  const flags = Object.fromEntries([...reader.values()].map(x => [path.basename(x.file), !!x.info.bedrock]));
  assert.deepEqual(flags, { 'bedrock.jsonl': true, 'not-bedrock.jsonl': false });
  assert.deepEqual(res.daily.at(-1).tokens, dailyTokens(reader.values(), now));
});

test('a failing close() does not fail the scan or lose what was read (nit b)', async t => {
  const dir = await tempDir(t);
  const projects = path.join(dir, 'projects');
  const a = path.join(projects, 'p', 'a.jsonl');
  await writeFile(a, [claudeLine({ id: 'a1', model: 'claude-opus-5-5', ts: NOW - HOUR, tok: [1, 0, 0, 0] })], { mtime: NOW - HOUR });
  await writeFile(path.join(projects, 'p', 'b.jsonl'), [claudeLine({ id: 'b1', model: 'claude-opus-5-5', ts: NOW - HOUR, tok: [2, 0, 0, 0] })], { mtime: NOW - HOUR });
  const realOpen = fs.open;
  let failedCloses = 0;
  // usage-history.mjs imports the same node:fs/promises object, so its fsp.open is this mock.
  t.mock.method(fs, 'open', async (...args) => {
    const fh = await realOpen.apply(fs, args);
    const close = fh.close.bind(fh);
    fh.close = async () => { await close(); failedCloses++; throw Object.assign(new Error('EIO: i/o error, close'), { code: 'EIO' }); };
    return fh;
  });
  const history = createUsageHistory({ roots: [{ projects }], clock: () => NOW, ttlMs: 0 });
  const res = await history.read();
  assert.equal(failedCloses, 2);
  assert.deepEqual(res.totals, tokens(3, 0, 0, 0));
  assert.deepEqual(res.sources.claude, { files: 2, readable: true });
  assert.deepEqual([history.stats().filesOpened, history.stats().cachedFiles], [2, 2]);
  // What was read is cached: a rescan with unchanged files opens nothing, and a changed file is read again.
  await fs.appendFile(a, claudeLine({ id: 'a2', model: 'claude-opus-5-5', ts: NOW - HOUR, tok: [4, 0, 0, 0] }) + '\n');
  assert.deepEqual((await history.read()).totals, tokens(7, 0, 0, 0));
  assert.deepEqual([history.stats().filesOpened, failedCloses], [3, 3]);
});

test('a scan that crosses midnight is not served for the new day (nit d)', async t => {
  const dir = await tempDir(t);
  const projects = path.join(dir, 'projects');
  const lateEvening = new Date(2026, 10, 29, 23, 59, 59).getTime();
  const afterMidnight = new Date(2026, 10, 30, 0, 0, 2).getTime();
  const msgAt = new Date(2026, 10, 29, 22, 0, 0).getTime();
  await writeFile(path.join(projects, 'p', 's.jsonl'), [claudeLine({ id: 'm', model: 'claude-opus-5-5', ts: msgAt, tok: [5, 0, 0, 0] })], { mtime: msgAt });
  let now = lateEvening, crossing = true;
  // The redactor runs while the response is assembled, after the scan fixed its window: midnight passes right there.
  const redact = s => { if (crossing) { crossing = false; now = afterMidnight; } return s; };
  const history = createUsageHistory({ roots: [{ projects }], clock: () => now, redact });
  const [first, joined] = await Promise.all([history.read(), history.read()]);
  assert.equal(first, joined, 'a caller that joined the scan gets the same response');
  assert.deepEqual([first.today, first.cutoffDay, first.daily.at(-1).day], ['2026-11-30', '2026-11-01', '2026-11-30']);
  assert.equal(first.generatedAt, afterMidnight);
  assert.deepEqual(first.daily.at(-2), { day: '2026-11-29', tokens: tokens(5, 0, 0, 0), byModel: { 'anthropic:claude-opus-5-5': tokens(5, 0, 0, 0) } });
  assert.equal(history.stats().scans, 2, 'scanned once more for the new day');
  assert.equal(history.stats().filesOpened, 1, 'the second scan reuses the file cache');
  now += 30_000;
  assert.equal(await history.read(), first, 'the new-day response is cached as usual');
  assert.equal(history.stats().scans, 2);
});

test('the route: contract shape, the 60 s cache, a shared scan and a readable 500', async t => {
  const dir = await tempDir(t);
  const projects = path.join(dir, 'projects');
  await writeFile(path.join(projects, 'p', 's.jsonl'), [claudeLine({ id: 'm', model: 'claude-opus-5-5', ts: NOW - HOUR, tok: [1, 2, 3, 4] })], { mtime: NOW - HOUR });
  let now = NOW;
  const history = createUsageHistory({ roots: [{ projects }], codexRoots: [path.join(dir, 'codex')], clock: () => now });
  let failing = false;
  const source = {
    readSnapshot: () => ({ uptime: 0, totals: { sessions: 0 }, version: 'test' }), subscribeUpdates: () => () => {},
    readUsageHistory: options => failing ? Promise.reject(new Error('C:\\Users\\someone\\secret path')) : history.read(options),
  };
  const server = createHttpServer({ config: { host: '127.0.0.1', hostname: '127.0.0.1', port: 0, lan: false }, source, writer: {} });
  const { port } = await server.start();
  t.after(() => server.close());
  const url = `http://127.0.0.1:${port}/api/usage/history`;

  const [r1, r2] = await Promise.all([fetch(url), fetch(url)]);
  assert.equal(r1.status, 200);
  assert.match(r1.headers.get('content-type'), /^application\/json/);
  assert.equal(r1.headers.get('cache-control'), 'no-store');
  const body = await r1.json();
  assert.deepEqual(await r2.json(), body);
  assert.equal(history.stats().scans, 1, 'concurrent requests share one scan');
  assert.deepEqual(Object.keys(body), ['generatedAt', 'range', 'today', 'cutoffDay', 'days', 'sources', 'totals', 'models', 'daily']);
  assert.deepEqual(Object.keys(body.models[0]), ['key', 'model', 'provider', 'agent', 'tokens', 'messages', 'firstAt', 'lastAt']);
  assert.deepEqual(body.models[0], { key: 'anthropic:claude-opus-5-5', model: 'claude-opus-5-5', provider: 'anthropic', agent: 'claude',
    tokens: tokens(1, 2, 3, 4), messages: 1, firstAt: NOW - HOUR, lastAt: NOW - HOUR });
  assert.deepEqual(body.sources, { claude: { files: 1, readable: true }, codex: { files: 0, readable: false } });
  assert.equal(body.daily.length, 30);
  assert.deepEqual(Object.keys(body.daily[0]), ['day', 'tokens', 'byModel']);

  now += 59_000;
  assert.equal((await (await fetch(url)).json()).generatedAt, body.generatedAt);
  assert.equal(history.stats().scans, 1, 'cached for 60 s');
  now += 2_000;
  assert.equal((await (await fetch(url)).json()).generatedAt, now);
  assert.equal(history.stats().scans, 2, 'scanned again after 60 s');

  failing = true;
  const bad = await fetch(url);
  assert.equal(bad.status, 500);
  const err = await bad.json();
  assert.equal(typeof err.error, 'string');
  assert.ok(!err.error.includes('someone'), 'no local path in the response');
  failing = false;
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/health`)).status, 200, 'the server keeps running');
  assert.equal(await statusWithHost(port, '/api/usage/history', 'evil.example'), 403, 'same host check as /api/state');
});

test('demo history is deterministic, 30 days, and served by the demo runtime', async () => {
  const a = demoUsageHistory(NOW), b = demoUsageHistory(NOW);
  assert.deepEqual(a, b);
  assert.equal(a.daily.length, 30);
  assert.ok(a.models.length >= 6, 'enough models for top 5 plus Other');
  assert.ok(a.daily.filter(d => d.tokens.output > 0).length >= 20);
  const runtime = createDemoRuntime({ unclaimedMs: 1, stalledMs: 1, recordFile: null, acceptUsage: false, operatorDir: null }, 'demo');
  try {
    const res = await runtime.source.readUsageHistory();
    assert.equal(res.days, 30);
    assert.equal(res.today, dayKey(Date.now()));
    assert.ok(res.totals.output > 0);
  } finally { await runtime.close(); }
});

test('the HUD serves the route in live and demo mode (isolated instances)', { timeout: 60_000 }, async t => {
  for (const demo of [false, true]) {
    const hud = await startHud({ demo });
    t.after(() => hud.close());
    const res = await fetch(hud.base + '/api/usage/history');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.daily.length, 30);
    assert.equal(body.today, dayKey(Date.now()));
    if (demo) assert.ok(body.models.length > 0);
    else assert.deepEqual([body.models, body.totals, body.sources.claude], [[], zero(), { files: 0, readable: true }]);
    const state = await (await fetch(hud.base + '/api/state')).json();
    assert.ok(!('usageHistory' in state) && !JSON.stringify(state).includes('"daily"'), 'history is not in the snapshot');
  }
});

test('ranges: one scan of all time answers every range, and the days they share are equal', async t => {
  const dir = await tempDir(t);
  const projects = path.join(dir, 'projects');
  const days = [0, 3, 10, 45];
  const file = age => path.join(projects, 'p', `d${age}.jsonl`);
  for (const age of days) {
    const at = NOW - HOUR - age * 24 * HOUR;
    await writeFile(file(age), [claudeLine({ id: `m${age}`, model: 'claude-opus-5-5', ts: at, tok: [age + 1, 0, 0, 0] })], { mtime: at });
  }
  let now = NOW;
  const history = createUsageHistory({ roots: [{ projects }], clock: () => now });
  const week = await history.read({ range: '7d' });
  assert.deepEqual([week.range, week.days, week.cutoffDay, week.totals.input, week.sources.claude.files], ['7d', 7, '2026-11-24', 5, 2]);
  assert.equal(history.stats().filesOpened, 2, 'older files are not opened for 7 days');
  const all = await history.read({ range: 'all' });
  assert.deepEqual([all.range, all.days, all.cutoffDay, all.today, all.totals.input], ['all', 46, '2026-10-16', '2026-11-30', 1 + 4 + 11 + 46]);
  assert.equal(all.daily[0].tokens.input, 46, 'all time starts on the first day with usage');
  assert.equal(history.stats().filesOpened, 4, 'only the older files were still to read');
  const month = await history.read();
  assert.equal(history.stats().scans, 2, '30 days came with the scan of all time');
  assert.deepEqual([month.range, month.days, month.totals.input], ['30d', 30, 16]);
  assert.deepEqual(month.daily, all.daily.slice(-30));
  assert.deepEqual((await history.read({ range: '7d' })).daily, all.daily.slice(-7));

  // After the TTL, any range refreshes all of them in one scan, and only the changed file is read again.
  now += 61_000;
  await fs.appendFile(file(0), claudeLine({ id: 'new', model: 'claude-opus-5-5', ts: NOW, tok: [100, 0, 0, 0] }) + '\n');
  assert.equal((await history.read({ range: '7d' })).totals.input, 105);
  assert.equal((await history.read({ range: 'all' })).totals.input, 162);
  assert.deepEqual([history.stats().scans, history.stats().filesOpened], [3, 5]);
  await assert.rejects(history.read({ range: '90d' }), RangeError);
});

test('all time with no usage is just today', async t => {
  const res = await createUsageHistory({ roots: [{ projects: path.join(await tempDir(t), 'none') }], clock: () => NOW }).read({ range: 'all' });
  assert.deepEqual([res.days, res.cutoffDay, res.models], [1, '2026-11-30', []]);
});

test('cached: the last numbers of today come back at once, marked stale while a refresh runs', async t => {
  const dir = await tempDir(t);
  const projects = path.join(dir, 'projects'), file = path.join(projects, 'p', 's.jsonl');
  await writeFile(file, [claudeLine({ id: 'a', model: 'claude-opus-5-5', ts: NOW - HOUR, tok: [1, 0, 0, 0] })], { mtime: NOW - HOUR });
  let now = NOW;
  const history = createUsageHistory({ roots: [{ projects }], clock: () => now });
  assert.equal((await history.read({ cached: true })).stale, undefined, 'the first one is scanned');
  now += 10 * 60_000;
  await fs.appendFile(file, claudeLine({ id: 'b', model: 'claude-opus-5-5', ts: NOW, tok: [2, 0, 0, 0] }) + '\n');
  const old = await history.read({ cached: true });
  assert.deepEqual([old.stale, old.totals.input, old.generatedAt], [true, 1, NOW]);
  const fresh = await history.read();
  assert.deepEqual([fresh.stale, fresh.totals.input, history.stats().scans], [undefined, 3, 2], 'the wait joins the refresh already running');
  now += 24 * HOUR;
  assert.equal((await history.read({ cached: true })).today, '2026-12-01', "yesterday's response is never served");
});

test('two ranges asked for together read each file once', async t => {
  const dir = await tempDir(t);
  const projects = path.join(dir, 'projects');
  for (let i = 0; i < 12; i++) await writeFile(path.join(projects, 'p', `${i}.jsonl`), [claudeLine({ id: `m${i}`, model: 'claude-opus-5-5', ts: NOW - HOUR, tok: [1, 0, 0, 0] })], { mtime: NOW - HOUR });
  const history = createUsageHistory({ roots: [{ projects }], clock: () => NOW });
  const [a, b] = await Promise.all([history.read({ range: '7d' }), history.read({ range: 'all' })]);
  assert.deepEqual([a.totals.input, b.totals.input, history.stats().filesOpened], [12, 12, 12]);
});

test('the HUD warms the history after startup, serves each range and refuses others', { timeout: 60_000 }, async t => {
  const hud = await startHud({ start: false, env: { HUD_HISTORY_WARM_MS: '50' } });
  t.after(() => hud.close());
  const project = path.join(hud.claude, 'projects', 'p');
  await writeFile(path.join(project, 's.jsonl'), [claudeLine({ id: 'a', model: 'claude-opus-5-5', ts: Date.now() - 1000, tok: [5, 0, 0, 0] })]);
  await hud.restart();
  const get = async q => { const r = await fetch(hud.base + '/api/usage/history' + q); return [r.status, await r.json()]; };
  const [, warm] = await get('?range=all&cached=1');
  assert.equal(warm.totals.input, 5);
  for (const range of ['7d', '30d', 'all']) {
    const [status, body] = await get('?range=' + range);
    assert.deepEqual([status, body.range, body.totals.input], [200, range, 5]);
  }
  const [status, body] = await get('?range=90d');
  assert.deepEqual([status, body.error], [400, 'Unknown range. Use 7d, 30d or all.']);
  assert.equal(hud.stderr(), '');
});

test('demo ranges are slices of the same days', () => {
  const [week, month, all] = ['7d', '30d', 'all'].map(range => demoUsageHistory(NOW, range));
  assert.deepEqual([week.days, month.days, all.days], [7, 30, 140]);
  assert.deepEqual(week.daily, month.daily.slice(-7));
  assert.deepEqual(month.daily, all.daily.slice(-30));
});
