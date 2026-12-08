import assert from 'node:assert/strict';
import test from 'node:test';
import { createClaudeAdapter } from '../src/providers/claude/adapter.mjs';

test('Claude and Bedrock session targets are observed only, including subagents', async () => {
  const adapter = createClaudeAdapter();
  const parent = {
    provider: 'anthropic', nativeSessionId: 'claude-parent',
    selection: { sessionId: 'claude-parent', agentId: null }, connectionGeneration: null,
  };
  const child = { ...parent, selection: { ...parent.selection, agentId: 'tool-use' }, nativeAgentId: 'agent' };
  const expected = { revision: 'observed', available: [], activeTurnId: null, pending: [], reason: 'observed_only' };
  for (const target of [parent, child, { ...parent, provider: 'bedrock' }]) {
    assert.deepEqual(await adapter.capabilities(target), expected);
    for (const kind of ['prompt', 'steer', 'answer', 'allow-once', 'deny']) {
      await assert.rejects(adapter.dispatch(target, { kind }), { code: 'actions_unavailable', status: 503 });
    }
    assert.equal(await adapter.reconcile(target, { actionId: 'unknown' }), null);
  }
  assert.equal(await adapter.capabilities({ ...parent, provider: 'openai' }), null);
  assert.equal(await adapter.capabilities({ ...parent, nativeSessionId: null }), null);
  adapter.close();
});
