// OpenCode private history checks, run by tests/opencode.test.mjs in a child Node process that can load node:sqlite
// (Node 22.12 needs --experimental-sqlite; the test runner itself does not get the flag). Exits non-zero on failure.
// argv: <database file> <a second, unconfigured database file>
import assert from 'node:assert/strict';
import { createOpenCodeHistory, createHistoryService, historyAvailable, HistoryError, LIMITS } from '../../../src/sources/history/index.mjs';
import { createLiveResolver } from '../../../src/operator/resolver.mjs';
import { createToolSummary } from '../../../src/domain/tools.mjs';
import { createProviderRegistry } from '../../../src/providers/registry.mjs';

const [db, other] = process.argv.slice(2);
const summarizeTool = createToolSummary(s => s.replace(/--token \S+/g, '--token •••'));
const reader = createOpenCodeHistory({ summarizeTool, limits: { ...LIMITS, entries: 3 } });
const selection = { sessionId: 'opencode:ses_lead', agentId: null };
const record = { provider: 'opencode', db, native: { sessionId: 'ses_lead', agentId: null }, cwd: null };
const read = (args = {}) => reader.readHistory({ record, roots: [db], selection, ...args });
const rejects = (promise, code) => assert.rejects(promise, e => e instanceof HistoryError && e.code === code);

// Newest page first, then older pages; ascending order inside a page; hidden parts never appear.
const first = await read();
assert.equal(first.entries.length, 3, 'a full newest page');
assert.ok(first.before && first.after, 'an older and a newer cursor');
const all = [...first.entries];
let page = first;
while (page.before) { page = await read({ before: page.before }); all.unshift(...page.entries); }
const texts = all.map(e => `${e.kind}:${e.text}`);
assert.deepEqual(texts, [
  'user:Please fix the login form',
  'tool:Bash · npm test --token •••',
  'assistant:The form now validates the email field.',
  'user:Thanks, now the README',
  'assistant:README updated.',
], 'visible parts in order, tool summary redacted');
const body = JSON.stringify(all);
for (const hidden of ['PRIVATE_REASONING', 'PRIVATE_SYNTHETIC', 'PRIVATE_TOOL_OUTPUT', 'PRIVATE_IGNORED', 'CHILD_TEXT']) assert.ok(!body.includes(hidden), hidden);
assert.equal(new Set(all.map(e => e.id)).size, all.length, 'stable unique ids');

// A newer page from the initial `after` cursor is empty until something is appended.
const none = await read({ after: first.after });
assert.equal(none.entries.length, 0);
assert.ok(none.after);

// Cursors are bound to the entity and direction, and refuse forgery.
await rejects(reader.readHistory({ record, roots: [db], selection: { ...selection, sessionId: 'opencode:other' }, before: first.before }), 'invalid_cursor');
await rejects(read({ after: first.before }), 'invalid_cursor');
await rejects(read({ before: first.before.slice(0, -2) + 'xx' }), 'invalid_cursor');
await rejects(read({ before: first.before, after: first.after }), 'bad_request');

// Only a configured database is read.
await rejects(reader.readHistory({ record: { ...record, db: other }, roots: [db], selection }), 'unavailable');
await rejects(reader.readHistory({ record, roots: [], selection }), 'unavailable');
assert.equal(await historyAvailable(record, [db]), true);
assert.equal(await historyAvailable({ ...record, db: other }, [db]), false);
assert.equal(await historyAvailable({ ...record, db: db + '.missing' }, [db + '.missing']), false);

// The service routes OpenCode records to this reader and never to the file reader.
const service = createHistoryService({ resolve: async () => record, readHistory: () => assert.fail('file reader used'),
  readOpenCode: reader.readHistory, roots: { opencode: [db] } });
assert.equal((await service.history(selection)).entries.length, first.entries.length);

// The resolver routes by agent: an OpenCode session on an Anthropic model is still OpenCode, and a child resolves only
// through its own recorded chain.
const sessions = new Map();
const add = (id, extra) => { const s = { id, agent: 'opencode', cwd: null, ...extra }; s.tail = { owner: { session: s } }; sessions.set(id, s); return s; };
add('opencode:ses_lead', { opencode: { db, nativeId: 'ses_lead' }, opencodeParent: null });
add('opencode:ses_child', { opencode: { db, nativeId: 'ses_child' }, opencodeParent: 'opencode:ses_lead' });
add('opencode:ses_stray', { opencode: { db, nativeId: 'ses_stray' }, opencodeParent: 'opencode:ses_nowhere' });
const snapshot = { sessions: [{ id: 'opencode:ses_lead', agent: 'opencode', provider: 'anthropic',
  subagents: [{ id: 'opencode:ses_child' }, { id: 'opencode:ses_stray' }] }] };
const resolver = createLiveResolver({ findSession: id => sessions.get(id), readSnapshot: () => snapshot });
const lead = resolver.resolve(selection);
assert.equal(lead.record.provider, 'opencode');
assert.equal(lead.target.provider, 'opencode');
assert.equal(lead.record.native.sessionId, 'ses_lead');
const kid = resolver.resolve({ sessionId: 'opencode:ses_lead', agentId: 'opencode:ses_child' });
assert.equal(kid.record.native.sessionId, 'ses_child');
assert.equal(resolver.resolve({ sessionId: 'opencode:ses_lead', agentId: 'opencode:ses_stray' }), null, 'broken ancestor chain');
assert.equal(resolver.resolve({ sessionId: 'opencode:ses_lead', agentId: 'opencode:ses_unpublished' }), null);
const kidPage = await reader.readHistory({ record: kid.record, roots: [db], selection: kid.target.selection });
assert.deepEqual(kidPage.entries.map(e => e.text), ['CHILD_TEXT'], 'the child shows its own rows');

// Observed only: history, no writes.
const registry = createProviderRegistry();
const caps = await registry.resolveAdapter(lead.target).capabilities(lead.target);
assert.deepEqual(caps, { revision: 'observed', available: [], activeTurnId: null, pending: [], reason: 'observed_only' });
await registry.close();

// Rows deleted under a cursor (compaction, revert): the cursor is stale and the client reloads.
const { DatabaseSync } = await import('node:sqlite');
const writer = new DatabaseSync(db);
writer.prepare('DELETE FROM part WHERE id = ?').run(first.entries[0].id.slice(3));
writer.close();
await rejects(read({ before: first.before }), 'stale_cursor');
console.log('opencode history probe: all checks passed');
