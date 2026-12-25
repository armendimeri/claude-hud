// Agents that went to sleep must not show as running. Claude Code fires no SubagentStop hook and writes no `finished`
// flag for an agent that was killed or stopped: its parent's transcript only gets a <task-notification>.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { ASLEEP_MS, asleepAt } from '../src/domain/subagents.mjs';
import { createTranscriptInfo, sessionStatus } from '../src/domain/sessions.mjs';
import { taskNotice } from '../src/sources/transcript-rules.mjs';
import { registry, startHud, transcript } from './helpers.mjs';

const MINUTE = 60_000;
const iso = at => new Date(at).toISOString();
const find = (state, id) => state.sessions.find(s => s.id === id);
const agentOf = (state, id, agentId) => find(state, id)?.subagents.find(a => a.id === agentId);
const notice = (sessionId, agentId, status, at, operation = 'enqueue') => ({ type: 'queue-operation', operation, timestamp: iso(at), sessionId,
  content: `<task-notification>\n<task-id>${agentId}</task-id>\n<tool-use-id>tu-${agentId}</tool-use-id>\n<output-file>x</output-file>\n<status>${status}</status>\n<summary>s</summary>\n</task-notification>` });
const agentLine = (sessionId, agentId, id, at, content) => ({ type: 'assistant', sessionId, agentId, timestamp: iso(at),
  message: { id, model: 'claude-opus-5-5', usage: { input_tokens: 1, output_tokens: 1 }, ...(content && { content }) } });

async function agentFile(hud, sessionId, agentId, lines, meta) {
  const dir = path.join(hud.claude, 'projects', 'p', sessionId, 'subagents');
  await fs.mkdir(dir, { recursive: true });
  if (meta) await fs.writeFile(path.join(dir, `agent-${agentId}.meta.json`), JSON.stringify(meta));
  await fs.appendFile(path.join(dir, `agent-${agentId}.jsonl`), lines.map(l => JSON.stringify(l) + '\n').join(''));
}
/** A session with one background agent that the hooks confirmed as running. */
async function withAgent(hud, id, agentId, at = Date.now()) {
  const ev = (event, fields = {}) => hud.post({ session_id: id, hook_event_name: event, cwd: hud.dir, ...fields });
  const file = await transcript(hud, id, [agentLine(id, undefined, 'm0', at)]);
  await registry(hud, id, { pid: process.pid, file: `${process.pid}.json`, status: 'busy', statusUpdatedAt: at });
  await ev('UserPromptSubmit', { transcript_path: file, hud_at: at });
  await ev('PreToolUse', { tool_name: 'Agent', tool_use_id: 'tu-' + agentId, hud_at: at, tool_input: { description: 'Review', subagent_type: 'worker', run_in_background: true } });
  await ev('PostToolUse', { tool_name: 'Agent', tool_use_id: 'tu-' + agentId, hud_at: at, tool_response: { agentId, status: 'async_launched' } });
  await ev('SubagentStart', { agent_id: agentId, agent_type: 'worker', hud_at: at });
  await agentFile(hud, id, agentId, [agentLine(id, agentId, 'a0', at)], { agentType: 'worker', description: 'Review', toolUseId: 'tu-' + agentId, spawnDepth: 1, requestShape: 'background' });
  await hud.until(s => agentOf(s, id, agentId)?.state === 'running');
  return ev;
}

test('taskNotice reads the id and outcome of an enqueued notice and nothing else', () => {
  const at = Date.UTC(2026, 11, 25);
  assert.deepEqual(taskNotice(JSON.stringify(notice('s', 'a1', 'killed', at))), { id: 'a1', status: 'killed', at });
  assert.equal(taskNotice(JSON.stringify(notice('s', 'a1', 'killed', at, 'remove'))), null, 'only the enqueue says when it happened');
  assert.equal(taskNotice(JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: iso(at), content: 'please look at <task-notification>' })), null);
  assert.equal(taskNotice(JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: iso(at),
    content: 'a prompt that quotes <task-notification>\n<task-id>a1</task-id><status>killed</status>' })), null, 'a prompt that quotes one is not one');
  assert.equal(taskNotice(JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: iso(at),
    content: '<task-notification>\n<task-id>a1</task-id>\n<summary>s</summary>\n<event>e</event>\n</task-notification>' })), null, 'a progress event is not an end');
});

test('a killed agent stops showing as running, and works again when it is resumed', { timeout: 60_000 }, async t => {
  const hud = await startHud();
  t.after(() => hud.close());
  const id = 'killed-agent', agentId = 'a00000000000killed';
  await withAgent(hud, id, agentId);

  const killedAt = Date.now();
  await transcript(hud, id, [notice(id, agentId, 'killed', killedAt)]);
  let s = await hud.until(s => agentOf(s, id, agentId)?.state === 'done');
  assert.equal(agentOf(s, id, agentId).outcome, 'stopped');
  assert.equal(agentOf(s, id, agentId).endedAt, killedAt);
  assert.equal(find(s, id).agentsRunning, 0);
  assert.ok(s.feed.some(f => f.text.startsWith('Agent stopped · worker')), 'the feed says stopped, not done');
  assert.ok(!s.feed.some(f => f.text.startsWith('Agent done')));

  // Resumed: a new assistant line, well after the notice, without any hook.
  await agentFile(hud, id, agentId, [agentLine(id, agentId, 'a1', killedAt + 11_000)]);
  s = await hud.until(s => agentOf(s, id, agentId)?.state === 'running');
  assert.equal(agentOf(s, id, agentId).outcome, undefined);
  assert.equal(agentOf(s, id, agentId).endedAt, null);
  assert.equal(hud.stderr(), '');
});

test('a restarted HUD reads the same outcome from disk', { timeout: 60_000 }, async t => {
  const hud = await startHud();
  t.after(() => hud.close());
  const id = 'restart-agent', killed = 'a0000000000restart1', resumed = 'a0000000000restart2';
  const at = Date.now() - 60_000;
  await withAgent(hud, id, killed, at);
  await agentFile(hud, id, resumed, [agentLine(id, resumed, 'b0', at), agentLine(id, resumed, 'b1', at + 40_000)], { agentType: 'worker', description: 'Resumed', spawnDepth: 1, requestShape: 'background' });
  await transcript(hud, id, [notice(id, killed, 'killed', at + 20_000), notice(id, resumed, 'completed', at + 20_000)]);
  await hud.restart();
  const s = await hud.until(s => agentOf(s, id, killed)?.state === 'done' && agentOf(s, id, resumed));
  assert.equal(agentOf(s, id, killed).outcome, 'stopped');
  assert.equal(agentOf(s, id, resumed).state, 'running', 'it worked after its last notice');
});

test('killing an agent also ends the foreground agents it was waiting for', { timeout: 60_000 }, async t => {
  const hud = await startHud();
  t.after(() => hud.close());
  const id = 'cascade', parent = 'a0000000000parent', child = 'a00000000000child';
  const ev = await withAgent(hud, id, parent);
  await ev('PreToolUse', { agent_id: parent, agent_type: 'worker', tool_name: 'Agent', tool_use_id: 'tu-child', tool_input: { description: 'Nested', subagent_type: 'Explore' } });
  await ev('SubagentStart', { agent_id: child, agent_type: 'Explore' });
  await hud.until(s => agentOf(s, id, child)?.state === 'running');
  await transcript(hud, id, [notice(id, parent, 'killed', Date.now())]);
  const s = await hud.until(s => find(s, id)?.agentsRunning === 0);
  assert.equal(agentOf(s, id, child).outcome, 'stopped');
});

test('an agent silent for 10 minutes with nothing open is asleep, and wakes on its next line', { timeout: 60_000 }, async t => {
  const hud = await startHud();
  t.after(() => hud.close());
  const id = 'quiet', agentId = 'a000000000000quiet';
  const at = Date.now() - ASLEEP_MS - MINUTE;
  const ev = (event, fields = {}) => hud.post({ session_id: id, hook_event_name: event, cwd: hud.dir, ...fields });
  const file = await transcript(hud, id, [agentLine(id, undefined, 'm0', Date.now())]);
  await registry(hud, id, { pid: process.pid, file: `${process.pid}.json`, status: 'busy', statusUpdatedAt: Date.now() });
  await ev('SubagentStart', { transcript_path: file, agent_id: agentId, agent_type: 'worker', hud_at: at });
  let s = await hud.until(s => agentOf(s, id, agentId)?.outcome === 'asleep');
  assert.equal(agentOf(s, id, agentId).state, 'done');
  assert.equal(agentOf(s, id, agentId).endedAt, at, 'asleep since its last activity');
  assert.equal(find(s, id).agentsRunning, 0);
  await ev('PostToolUse', { agent_id: agentId, agent_type: 'worker', tool_name: 'Read' });
  s = await hud.until(s => agentOf(s, id, agentId)?.state === 'running');
  assert.equal(find(s, id).agentsRunning, 1);
});

test('asleepAt keeps an agent awake while a tool is open or a child works', () => {
  const now = 100 * MINUTE, last = now - 11 * MINUTE;
  const info = createTranscriptInfo();
  const sub = { state: 'running', agentId: 'p', parentKey: 's', tail: { info }, lastHookAt: last, startedAt: last, startedByHook: true, currentTool: null };
  const s = { id: 's', subs: new Set([sub]), byAgent: new Map([['p', sub]]), tail: null, lastHookAt: now };
  assert.equal(asleepAt(s, sub, now), last);
  assert.equal(asleepAt(s, { ...sub, lastHookAt: now - 9 * MINUTE }, now), null, 'silent for less than 10 minutes');
  info.openTools.set('t', { id: 't', name: 'Bash', since: last });
  assert.equal(asleepAt(s, sub, now), null, 'a long command is work');
  assert.equal(asleepAt(s, sub, now + 30 * MINUTE), last, 'a tool open for over 30 minutes is not trusted');
  info.openTools.clear();
  s.subs.add({ state: 'running', agentId: 'c', type: 'Explore', parentKey: 'p', tail: null, lastHookAt: now, startedAt: now });
  assert.equal(asleepAt(s, sub, now), null, 'waiting for a child is not sleep');
});

test('a busy session silent for 10 minutes with nothing open reads as idle', () => {
  const now = 100 * MINUTE, last = now - 11 * MINUTE;
  const s = { ended: false, needsYou: null, hookStatus: 'busy', hookStatusAt: last, regStatus: 'busy', regStatusAt: last,
    lastHookAt: last, turnAt: last, currentTool: null, doneTools: new Set(), subs: new Set(), tail: { info: createTranscriptInfo() } };
  assert.equal(sessionStatus(s, now), 'idle');
  assert.equal(sessionStatus(s, last + 9 * MINUTE), 'busy');
  assert.equal(sessionStatus({ ...s, currentTool: { id: 't', name: 'Bash', since: last } }, now), 'busy', 'a tool is open');
  assert.equal(sessionStatus({ ...s, needsYou: { since: last } }, now), 'needs-you');
});

test('a restarted HUD never shows a sleeping agent as running, and the end of its session stops it', { timeout: 60_000 }, async t => {
  const hud = await startHud();
  t.after(() => hud.close());
  const id = 'restart-asleep', agentId = 'a000000000asleep01', at = Date.now() - 60 * MINUTE;
  const call = { type: 'tool_use', id: 'tu-old', name: 'Agent', input: { description: 'Review', subagent_type: 'worker', run_in_background: true } };
  const file = await transcript(hud, id, [agentLine(id, undefined, 'm0', at, [call]), agentLine(id, undefined, 'm1', Date.now())]);
  await registry(hud, id, { pid: process.pid, file: `${process.pid}.json`, status: 'busy', statusUpdatedAt: Date.now() });
  await agentFile(hud, id, agentId, [agentLine(id, agentId, 'a0', at)], { agentType: 'worker', description: 'Review', toolUseId: 'tu-old', spawnDepth: 1, requestShape: 'background' });
  await hud.until(s => agentOf(s, id, agentId)?.outcome === 'asleep');
  await hud.restart();
  const seen = new Set();
  const s = await hud.until(s => {
    const a = agentOf(s, id, agentId);
    if (a?.tokens.output) seen.add(a.state);      // from the first snapshot that has read its transcript
    return a?.outcome === 'asleep';
  });
  assert.deepEqual([...seen], ['done'], 'no snapshot counted it as running');
  assert.equal(find(s, id).agentsRunning, 0);
  await hud.post({ session_id: id, hook_event_name: 'SessionEnd', cwd: hud.dir, transcript_path: file, reason: 'exit' });
  await hud.until(s => agentOf(s, id, agentId)?.outcome === 'stopped');
});

test('a foreground agent whose call failed is failed, and one the user interrupted is stopped', { timeout: 60_000 }, async t => {
  const hud = await startHud();
  t.after(() => hud.close());
  const id = 'fg-fail', now = Date.now();
  const ev = (event, fields = {}) => hud.post({ session_id: id, hook_event_name: event, cwd: hud.dir, ...fields });
  const file = await transcript(hud, id, [agentLine(id, undefined, 'm0', now)]);
  await registry(hud, id, { pid: process.pid, file: `${process.pid}.json`, status: 'busy', statusUpdatedAt: now });
  await ev('UserPromptSubmit', { transcript_path: file });
  for (const [call, agent, end] of [['t1', 'a1', { error: 'API Error 500' }], ['t2', 'a2', { is_interrupt: true }]]) {
    await ev('PreToolUse', { tool_name: 'Agent', tool_use_id: call, tool_input: { description: call, subagent_type: 'worker' } });
    await ev('SubagentStart', { agent_id: agent, agent_type: 'worker' });
    await ev('PostToolUseFailure', { tool_name: 'Agent', tool_use_id: call, ...end });
  }
  let s = await hud.until(s => agentOf(s, id, 'a2')?.state === 'done');
  assert.deepEqual(['a1', 'a2'].map(a => agentOf(s, id, a).outcome), ['failed', 'stopped']);
  assert.ok(s.feed.some(x => /Agent failed/.test(x.text)) && !s.feed.some(x => /Agent done/.test(x.text)), 'the feed does not call it done');

  // The same from the transcript alone: a failed call, and one the user refused.
  const use = (call, i) => ({ ...agentLine(id, undefined, 'mu' + i, now + i), message: { id: 'mu' + i, model: 'claude-opus-5-5', usage: { input_tokens: 1, output_tokens: 1 },
    content: [{ type: 'tool_use', id: call, name: 'Agent', input: { description: call, subagent_type: 'worker' } }] } });
  const result = (call, text, i) => ({ type: 'user', sessionId: id, timestamp: iso(now + i), toolUseResult: text, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: call, is_error: true, content: text }] } });
  await transcript(hud, id, [use('t3', 1), result('t3', 'Error: API Error 500', 2), use('t4', 3), result('t4', 'User rejected tool use', 4)]);
  s = await hud.until(s => agentOf(s, id, 't4')?.state === 'done');
  assert.deepEqual(['t3', 't4'].map(a => agentOf(s, id, a).outcome), ['failed', 'stopped']);
});
