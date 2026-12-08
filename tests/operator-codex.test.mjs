import assert from 'node:assert/strict';
import test from 'node:test';
import { createCodexAdapter } from '../src/providers/codex/adapter.mjs';

test('Codex rollout targets cannot gain writes from thread, turn or connection hints', async () => {
  const adapter = createCodexAdapter();
  const parent = { provider: 'openai', nativeSessionId: 'root',
    selection: { sessionId: 'codex:root', agentId: null }, connectionGeneration: null };
  const child = { ...parent, nativeSessionId: 'child', selection: { ...parent.selection, agentId: 'codex:child' } };
  const expected = { revision: 'observed', available: [], activeTurnId: null, pending: [], reason: 'observed_only' };
  for (const target of [parent, child, { ...parent, connectionGeneration: 'synthetic', activeTurnId: 'turn', version: 'unknown' }]) {
    assert.deepEqual(await adapter.capabilities(target), expected);
    for (const kind of ['prompt', 'steer', 'answer', 'allow-once', 'deny']) {
      await assert.rejects(adapter.dispatch(target, { kind, turnId: 'turn', requestId: 'stale' }),
        { code: 'actions_unavailable', status: 503 });
    }
    assert.equal(await adapter.reconcile(target, { actionId: 'unknown' }), null);
  }
  assert.equal(await adapter.capabilities({ ...parent, provider: 'anthropic' }), null);
  assert.equal(await adapter.capabilities({ ...parent, nativeSessionId: null }), null);
  adapter.close();
});
