import assert from 'node:assert/strict';
import test from 'node:test';
import { createDispatcher } from '../src/operator/dispatch.mjs';
import { capabilities as caps, commands, createFixtureAdapter, deliveryCases, errors, receipts, targets,
  canaries } from './fixtures/cockpit/private.mjs';

const { parent } = targets;
const id2 = commands.deny.actionId;
const fail = (code, status) => ({ code, status });
const gate = () => Promise.withResolvers();
const ack = (t, c) => ({ actionId: c.actionId, status: 'acknowledged', at: receipts.immediate.at });

function setup(test, { capabilities = caps.multiple, dispatch = ack, reconcile, getCapabilities, ...limits } = {}) {
  const store = new Map(), reads = [], polls = [];
  const state = { now: receipts.pending.at, capabilities };
  const adapter = createFixtureAdapter({
    getCapabilities: t => { reads.push(t); return getCapabilities ? getCapabilities(t) : state.capabilities; },
    dispatch,
    reconcile: (t, r) => { polls.push({ target: t, receipt: r }); return reconcile?.(t, r); },
  });
  state.adapter = adapter;
  const d = createDispatcher({ epoch: commands.answer.epoch, clock: () => state.now,
    resolveAdapter: () => state.adapter, receiptStore: store, ...limits });
  test.after(() => d.close());
  function issue(command = commands.answer, sample = state.capabilities, target = parent) {
    return { ...command, actionWindow: d.issueActionWindow(target, sample) };
  }
  return { d, state, store, reads, polls, calls: adapter.calls, issue };
}

test('timeout, same-ID retry and authoritative GET produce pending → unknown → acknowledged with one dispatch', async t => {
  const entered = gate(), late = gate();
  const s = setup(t, { timeoutMs: 25, dispatch: () => { entered.resolve(); return late.promise; },
    reconcile: () => receipts.acknowledged });
  const c = s.issue(deliveryCases.reconnect.command);
  const original = s.d.submit(parent, c);
  await entered.promise;
  const pending = await s.d.receipt(parent, c.actionId);
  const unknown = await original;
  s.state.capabilities = caps.withdrawn;
  const retry = await s.d.submit(parent, { ...c });
  assert.deepEqual(retry, unknown);
  assert.equal(s.reads.length, 1);
  assert.deepEqual(s.calls, [{ target: parent, command: c }]);
  const confirmed = await s.d.receipt(parent, c.actionId);
  assert.deepEqual([pending, unknown, confirmed], deliveryCases.reconnect.receiptOrder);
  late.resolve({ ...receipts.immediate, status: 'rejected' });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(await s.d.receipt(parent, c.actionId), confirmed);
  assert.equal(s.polls.length, 1);
  t.diagnostic('timeout: pending → delivery-unknown → retry delivery-unknown → GET acknowledged; capabilities=1 dispatch=1 reconcile=1');
});

test('a native answer closes an issued capability before submit: zero dispatches', async t => {
  const s = setup(t, { capabilities: caps.question });
  const c = s.issue(deliveryCases.stale.command);
  s.state.capabilities = deliveryCases.stale.capabilities;
  await assert.rejects(s.d.submit(parent, c), { ...errors.stale, status: 409 });
  assert.deepEqual(s.reads, [parent]);
  assert.equal(s.store.size, 0);
  assert.equal(s.calls.length, 0);
  t.diagnostic('native answer first: r1 issued → r2 observed → 409 stale_request; capabilities=1 dispatch=0');
});

test('simultaneous pages reserve ID and native request before the asynchronous capability check', async t => {
  const entered = gate(), sample = gate();
  const s = setup(t, { getCapabilities: () => { entered.resolve(); return sample.promise; } });
  const c = s.issue();
  const one = s.d.submit(parent, c);
  const duplicate = s.d.submit(parent, { ...c, payload: { answers: [...c.payload.answers].reverse() } });
  await entered.promise;
  const mutated = { ...c, payload: commands.conflictingReuse.payload };
  await assert.rejects(s.d.submit(parent, mutated), { ...errors.conflict, status: 409 });
  await assert.rejects(s.d.submit(parent, { ...c, actionId: id2 }), fail('request_claimed', 409));
  assert.equal(s.calls.length, 0);
  sample.resolve(caps.multiple);
  assert.deepEqual(await Promise.all([one, duplicate]), [receipts.immediate, receipts.immediate]);
  s.state.adapter = null;
  assert.deepEqual(await s.d.submit(parent, c), receipts.immediate);
  assert.deepEqual(s.calls, [{ target: parent, command: c }]);
  assert.deepEqual(s.reads, [parent]);
});

test('two distinct pending questions can complete independently; alias and generation changes cannot double-answer', async t => {
  const s = setup(t);
  const c = s.issue();
  await s.d.submit(parent, c);
  const alias = { ...parent, selection: { ...parent.selection, sessionId: 'another-public-alias' },
    connectionGeneration: 'next' };
  await assert.rejects(s.d.submit(alias, s.issue({ ...c, actionId: id2 }, caps.multiple, alias)), fail('request_claimed', 409));
  const other = { ...c, actionId: id2, requestId: 'request-3', payload: { answers: [c.payload.answers[0]] } };
  await s.d.submit(parent, other);
  assert.deepEqual(s.calls.map(x => x.command.requestId), ['request-2', 'request-3']);
});

test('idle prompt, active steer, request-specific permission and definitive provider rejection', async t => {
  for (const [kind, sample] of [['prompt', caps.idle], ['steer', caps.active], ['allow', caps.permission], ['deny', caps.permission]]) {
    const s = setup(t, { capabilities: sample,
      dispatch: (target, c) => ({ ...ack(target, c), status: kind === 'deny' ? 'rejected' : 'acknowledged',
        providerBody: canaries.draft, resumed: true }) });
    const c = s.issue(commands[kind]);
    const r = await s.d.submit(parent, c);
    assert.equal(r.status, kind === 'deny' ? 'rejected' : 'acknowledged');
    assert.deepEqual(Object.keys(r).sort(), ['actionId', 'at', 'status']);
    assert.deepEqual(await s.d.receipt(parent, c.actionId), r);
    assert.deepEqual(s.calls, [{ target: parent, command: c }]);
    assert.equal(s.polls.length, 0);
    const journal = JSON.stringify([...s.store]);
    assert.ok(!journal.includes(canaries.draft));
    assert.ok(!journal.includes(c.actionWindow));
    assert.ok(!journal.includes('"payload"'));
  }
  const s = setup(t, { capabilities: caps.permission });
  const c = s.issue(commands.allow);
  s.state.capabilities = { ...caps.permission, pending: [{ ...caps.permission.pending[0], decisions: ['deny'] }] };
  await assert.rejects(s.d.submit(parent, c), fail('stale_request', 409));
  assert.equal(s.calls.length, 0);
});

test('bad DTOs, unknown fields, oversized UTF-8 and mismatched command shapes fail before a capability read', async t => {
  const s = setup(t), c = s.issue();
  for (const bad of [null, [], { ...c, actionId: 'bad' }, { ...c, kind: 'approve-all' },
    { ...c, target: targets.sibling }, { ...c, turnId: null }, { ...c, requestId: null },
    { ...c, payload: { text: 'allow-once' } }, { ...c, payload: { answers: [] } },
    { ...c, payload: { answers: Array(2).fill(c.payload.answers[0]) } },
    { ...c, payload: { answers: [{ questionId: 'q', choiceIds: ['a', 'a'] }] } },
    { ...c, payload: { answers: [{ questionId: 'q', choiceIds: 'x' }] } },
    { ...c, payload: { answers: [{ questionId: 'q', choiceIds: [], decision: 'deny' }] } },
    { ...s.issue(commands.allow, caps.permission), payload: { decision: 'deny' } },
    { ...s.issue(commands.steer, caps.active), requestId: 'bad' },
    { ...s.issue(commands.prompt, caps.idle), payload: { text: '   ' } },
    { ...s.issue(commands.prompt, caps.idle), turnId: 'old' }]) {
    await assert.rejects(s.d.submit(parent, bad), fail('bad_request', 400));
  }
  await assert.rejects(s.d.submit(parent, { ...s.issue(commands.prompt, caps.idle),
    payload: { text: '漢'.repeat(6000) } }), fail('too_large', 413));
  assert.equal(s.reads.length + s.calls.length + s.store.size, 0);
});

test('question IDs, allowed choices, count bounds, and free text are checked against this request', async t => {
  const s = setup(t);
  const c = s.issue(), [date, format] = c.payload.answers;
  for (const answers of [[date], [date, { ...format, questionId: 'another' }],
    [{ ...date, choiceIds: ['csv'] }, format], [{ ...date, choiceIds: ['today', 'month'] }, format],
    [{ ...date, choiceIds: [] }, format], [{ ...date, text: 'typed' }, format]]) {
    await assert.rejects(s.d.submit(parent, { ...c, payload: { answers } }), fail('bad_request', 400));
  }
  for (const changes of [{ turnId: 'old-turn' }, { requestId: 'withdrawn' }, { requestId: 'permission-1' }]) {
    await assert.rejects(s.d.submit(parent, { ...c, ...changes }), fail('stale_request', 409));
  }
  assert.equal(s.calls.length, 0);
  const changed = structuredClone(caps.multiple);
  Object.assign(changed.pending[0].questions[0], { minChoices: 2, maxChoices: 2, allowText: true });
  s.state.capabilities = changed;
  await assert.rejects(s.d.submit(parent, { ...c, payload: { answers: [{ ...date, text: 'typed' }, format] } }), fail('bad_request', 400));
  const text = { ...c, payload: { answers: [{ ...date, choiceIds: [], text: 'typed' }, format] } };
  assert.deepEqual(await s.d.submit(parent, text), receipts.immediate);
  assert.deepEqual(s.calls, [{ target: parent, command: text }]);
});

test('the signature binds the selection, provider, native agent, generation, revision, epoch and expiry', async t => {
  const s = setup(t, { windowMs: 100 });
  const c = s.issue();
  for (const target of [targets.sibling, { ...parent, provider: 'bedrock' }, { ...parent, nativeSessionId: 'other' },
    { ...parent, nativeAgentId: 'child' }, { ...parent, connectionGeneration: 'new' },
    { ...parent, selection: { ...parent.selection, agentId: 'child' } }]) {
    await assert.rejects(s.d.submit(target, c), fail('stale_window', 409));
  }
  for (const changes of [{ revision: 'edited' }, { actionWindow: c.actionWindow.replace(/^\d/, '9') },
    { actionWindow: 'fixture-window-r3' }]) {
    await assert.rejects(s.d.submit(parent, { ...c, ...changes }), fail('stale_window', 409));
  }
  assert.equal(s.d.issueActionWindow(parent, caps.observed), null);
  assert.equal(s.d.issueActionWindow(parent, caps.unsupported), null);
  assert.equal(s.d.issueActionWindow({ ...parent, connectionGeneration: null }, caps.multiple), null);
  await assert.rejects(s.d.submit(parent, { ...c, epoch: 'other' }), fail('stale_epoch', 409));
  s.state.now += 100;
  await assert.rejects(s.d.submit(parent, c), fail('stale_window', 409));
  assert.equal(s.reads.length + s.calls.length, 0);
});

test('expiry, adapter replacement and withdrawal during validation cannot authorize a dispatch', async t => {
  for (const change of ['expiry', 'replacement', 'withdrawal']) {
    const entered = gate(), wait = gate();
    const s = setup(t, { windowMs: 10, getCapabilities: () => { entered.resolve(); return wait.promise; } });
    const original = s.d.submit(parent, s.issue());
    await entered.promise;
    if (change === 'expiry') s.state.now += 10;
    if (change === 'replacement') s.state.adapter = createFixtureAdapter();
    wait.resolve(change === 'withdrawal' ? { ...caps.multiple, pending: [] } : caps.multiple);
    await assert.rejects(original, fail(change === 'expiry' ? 'stale_window' : 'stale_request', 409));
    assert.equal(s.calls.length + s.store.size, 0);
  }
});

test('native answer racing the actual write returns a definitive rejection; a disconnect stays unknown', async t => {
  let liveRequest = 'request-2', hudAnswers = 0;
  const insideProvider = gate(), resume = gate();
  const rejected = setup(t, { dispatch: async (t, c) => {
    insideProvider.resolve();
    await resume.promise;
    if (liveRequest !== c.requestId) return { ...ack(t, c), status: 'rejected' };
    hudAnswers++;
    return ack(t, c);
  } });
  const c = rejected.issue();
  const sending = rejected.d.submit(parent, c);
  await insideProvider.promise;
  liveRequest = null;
  resume.resolve();
  assert.equal((await sending).status, 'rejected');
  assert.equal((await rejected.d.submit(parent, c)).status, 'rejected');
  assert.equal(hudAnswers, 0);
  assert.equal(rejected.calls.length, 1);
  const s = setup(t, { dispatch: () => { throw new Error(canaries.draft); },
    reconcile: () => ({ actionId: id2, status: 'acknowledged', at: 1 }) });
  const command = s.issue();
  const r = await s.d.submit(parent, command);
  assert.deepEqual(r, receipts.unknown);
  assert.deepEqual(await s.d.receipt(parent, command.actionId), r);
  assert.deepEqual(await s.d.submit(parent, command), r);
  assert.equal(s.calls.length, 1);
});

test('receipt reads survive a lost connection and validate ownership; only correlated receipts can confirm delivery', async t => {
  let outcome = { type: 'serverRequest/resolved', requestId: 'request-2' };
  const s = setup(t, { dispatch: () => receipts.unknown, reconcile: () => outcome });
  const c = s.issue();
  await s.d.submit(parent, c);
  for (const target of [targets.sibling, { ...parent, nativeSessionId: 'other' }, { ...parent, nativeAgentId: 'other' }]) {
    assert.equal(await s.d.receipt(target, c.actionId), null);
  }
  assert.deepEqual(await s.d.receipt({ ...parent, connectionGeneration: null }, c.actionId), receipts.unknown);
  assert.equal(s.polls.length, 0);
  assert.deepEqual(await s.d.receipt(parent, c.actionId), receipts.unknown);
  outcome = receipts.acknowledged;
  assert.deepEqual(await s.d.receipt({ ...parent, connectionGeneration: 'new' }, c.actionId), receipts.acknowledged);
  assert.deepEqual(s.polls.map(p => p.target), [parent, parent]);
  assert.equal(await s.d.receipt(parent, id2), null);
  assert.equal(s.calls.length, 1);
});

test('bounded journal refuses unexpired receipts and spent requests that are still live', async t => {
  const s = setup(t, { maxReceipts: 1, windowMs: 50, recoveryMs: 100 });
  const c = s.issue();
  await s.d.submit(parent, c);
  const next = s.issue(commands.prompt, caps.idle);
  await assert.rejects(s.d.submit(parent, next), fail('busy', 503));
  assert.deepEqual(await s.d.submit(parent, c), receipts.immediate);
  s.state.now += 101;
  await assert.rejects(s.d.submit(parent, c), fail('stale_window', 409));
  await assert.rejects(s.d.submit(parent, s.issue({ ...commands.answer, actionId: id2 })), fail('request_claimed', 409));
  assert.equal(s.store.size, 1);
  s.state.capabilities = caps.idle;
  const prompt = s.issue(commands.prompt);
  assert.equal(await s.d.receipt(parent, c.actionId), null);
  await assert.rejects(s.d.submit(parent, c), fail('stale_window', 409));
  assert.equal((await s.d.submit(parent, prompt)).status, 'acknowledged');
  assert.equal(s.store.size, 1);
  assert.equal(s.calls.length, 2);
});

test('hung provider calls retain capacity after timeout; late dispatch evidence updates the original entry', async t => {
  const late = gate(), s = setup(t, { dispatch: () => late.promise, timeoutMs: 15, maxLive: 1 });
  const c = s.issue();
  assert.deepEqual(await s.d.submit(parent, c), receipts.unknown);
  const other = s.issue(commands.prompt, caps.idle);
  await assert.rejects(s.d.submit(parent, other), fail('busy', 503));
  assert.deepEqual(await s.d.submit(parent, c), receipts.unknown);
  assert.deepEqual(await s.d.receipt(parent, c.actionId), receipts.unknown);
  late.resolve(receipts.acknowledged);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(await s.d.receipt(parent, c.actionId), receipts.acknowledged);
  assert.equal(s.calls.length, 1);
});

test('a hung preflight is safely abandoned, sanitized, and counted until settlement', async t => {
  const late = gate();
  const s = setup(t, { maxLive: 1, timeoutMs: 15, getCapabilities: () => late.promise });
  const c = s.issue();
  await assert.rejects(s.d.submit(parent, c), fail('provider_unavailable', 503));
  assert.equal(s.store.size, 0);
  await assert.rejects(s.d.submit(parent, c), fail('busy', 503));
  late.resolve(caps.multiple);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(s.calls.length, 0);
  assert.deepEqual(await s.d.submit(parent, c), receipts.immediate);
  assert.equal(s.calls.length, 1);
});

test('closing interrupts preflight and restart invalidates old signed commands and receipt handles', async t => {
  const wait = gate(), entered = gate();
  const s = setup(t, { getCapabilities: () => { entered.resolve(); return wait.promise; } });
  const c = s.issue();
  const original = s.d.submit(parent, c);
  await entered.promise;
  s.d.close(); s.d.close();
  await assert.rejects(original, fail('closing', 503));
  wait.resolve(caps.multiple);
  await new Promise(resolve => setImmediate(resolve));
  const next = setup(t, { epoch: 'restart' });
  await assert.rejects(next.d.submit(parent, c), fail('stale_epoch', 409));
  await assert.rejects(next.d.submit(parent, { ...c, epoch: 'restart' }), fail('stale_window', 409));
  assert.equal(await next.d.receipt(parent, c.actionId), null);
  assert.equal(s.calls.length + next.calls.length, 0);
});

test('many retrying pages and concurrent receipt polls share bounded work without a second delivery', async t => {
  const entered = gate(), sample = gate(), poll = gate(), read = gate();
  const s = setup(t, { maxLive: 1, getCapabilities: () => { entered.resolve(); return sample.promise; },
    dispatch: () => receipts.unknown, reconcile: () => { read.resolve(); return poll.promise; } });
  const c = s.issue();
  const first = s.d.submit(parent, c);
  await entered.promise;
  const duplicate = s.d.submit(parent, c);
  await assert.rejects(s.d.submit(parent, c), fail('busy', 503));
  sample.resolve(caps.multiple);
  assert.deepEqual(await Promise.all([first, duplicate]), [receipts.unknown, receipts.unknown]);
  const lookup = s.d.receipt(parent, c.actionId);
  await read.promise;
  assert.deepEqual(await s.d.receipt(parent, c.actionId), receipts.unknown);
  poll.resolve(receipts.acknowledged);
  assert.deepEqual(await lookup, receipts.acknowledged);
  assert.deepEqual([s.reads.length, s.calls.length, s.polls.length], [1, 1, 1]);
});

test('adapter absence and pre-dispatch errors release the reservation and expose only static messages', async t => {
  const s = setup(t, { getCapabilities: () => { throw new Error(canaries.draft); } });
  const c = s.issue();
  await assert.rejects(s.d.submit(parent, c), { ...fail('provider_unavailable', 503), message: 'The provider is unavailable.' });
  s.state.adapter = null;
  await assert.rejects(s.d.submit(parent, c), fail('actions_unavailable', 503));
  assert.equal(s.calls.length + s.store.size, 0);
});

test('expired prompt receipts release journal capacity and their old signed windows stay spent after eviction', async t => {
  const s = setup(t, { capabilities: caps.idle, maxReceipts: 1, windowMs: 20, recoveryMs: 100 });
  const c = s.issue(commands.prompt);
  const saved = await s.d.submit(parent, c);
  s.state.now += 20;
  await assert.rejects(s.d.submit(parent, c), fail('stale_window', 409));
  assert.deepEqual(await s.d.receipt(parent, c.actionId), saved);
  s.state.now += 80;
  assert.equal(await s.d.receipt(parent, c.actionId), null);
  await assert.rejects(s.d.submit(parent, c), fail('stale_window', 409));
  assert.equal((await s.d.submit(parent, s.issue({ ...commands.prompt, actionId: id2 }))).status, 'acknowledged');
  assert.equal(s.calls.length, 2);
});
