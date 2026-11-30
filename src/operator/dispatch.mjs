import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const kinds = new Set(['prompt', 'steer', 'answer', 'allow-once', 'deny']);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const positive = value => Number.isSafeInteger(value) && value > 0;
const errors = {
  bad_request: [400, 'Invalid action.'],
  too_large: [413, 'The action exceeds 16 KiB.'],
  stale_epoch: [409, 'Check the native session before sending again.'],
  stale_request: [409, 'This question has closed.'],
  stale_window: [409, 'Refresh the available actions.'],
  action_id_conflict: [409, 'This action ID has already been used.'],
  request_claimed: [409, 'An action already reserved this request.'],
  actions_unavailable: [503, 'Actions are unavailable for this conversation.'],
  provider_unavailable: [503, 'The provider is unavailable.'],
  busy: [503, 'Too many outstanding actions.'],
  closing: [503, 'The dispatcher has closed.'],
};
function fault(code) {
  const [status, message] = errors[code];
  return Object.assign(new Error(message), { status, code });
}
function fields(value, required, optional = []) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && required.every(key => Object.hasOwn(value, key))
    && Object.keys(value).every(key => required.includes(key) || optional.includes(key));
}

// Only these fields establish ownership. P8 may resolve different public aliases to one native agent.
function ownerOf(target) {
  const { selection, provider, nativeSessionId, nativeAgentId = null, connectionGeneration = null } = target ?? {};
  if (!nonempty(selection?.sessionId) || !(selection.agentId === null || nonempty(selection.agentId))
    || !nonempty(provider) || !nonempty(nativeSessionId) || !(nativeAgentId === null || nonempty(nativeAgentId))
    || !(connectionGeneration === null || nonempty(connectionGeneration) || Number.isSafeInteger(connectionGeneration))) {
    throw fault('actions_unavailable');
  }
  return { selection: { sessionId: selection.sessionId, agentId: selection.agentId },
    provider, nativeSessionId, ...(nativeAgentId === null ? {} : { nativeAgentId }), connectionGeneration };
}
const nativeKey = t => [t.provider, t.nativeSessionId, t.nativeAgentId ?? null];
const ownerKey = t => JSON.stringify([...nativeKey(t), t.selection.sessionId, t.selection.agentId]);
const requestKey = (target, turn, request) => JSON.stringify([...nativeKey(target), turn, request]);

function commandOf(input) {
  let wire;
  try { wire = JSON.stringify(input); } catch { throw fault('bad_request'); }
  if (!wire) throw fault('bad_request');
  if (Buffer.byteLength(wire) > 16384) throw fault('too_large');
  const c = JSON.parse(wire);
  if (!fields(c, ['actionId', 'epoch', 'revision', 'actionWindow', 'kind', 'turnId', 'requestId', 'payload'])
    || typeof c.actionId !== 'string' || !uuid.test(c.actionId) || !nonempty(c.epoch)
    || !nonempty(c.revision) || !nonempty(c.actionWindow) || !kinds.has(c.kind)) throw fault('bad_request');
  c.actionId = c.actionId.toLowerCase();
  if (c.kind === 'prompt' ? c.turnId !== null : !nonempty(c.turnId)) throw fault('bad_request');
  const p = c.payload;
  if (c.kind === 'prompt' || c.kind === 'steer') {
    if (c.requestId !== null || !fields(p, ['text']) || !nonempty(p.text)) throw fault('bad_request');
  } else {
    if (!nonempty(c.requestId)) throw fault('bad_request');
    if (c.kind === 'answer') {
      if (!fields(p, ['answers']) || !Array.isArray(p.answers) || !p.answers.length) throw fault('bad_request');
      const ids = new Set();
      for (const a of p.answers) {
        if (!fields(a, ['questionId', 'choiceIds'], ['text']) || !nonempty(a.questionId) || ids.has(a.questionId)
          || !Array.isArray(a.choiceIds) || !a.choiceIds.every(nonempty) || new Set(a.choiceIds).size !== a.choiceIds.length
          || (Object.hasOwn(a, 'text') && !nonempty(a.text))) throw fault('bad_request');
        ids.add(a.questionId);
      }
    } else if (!fields(p, ['decision']) || p.decision !== c.kind) throw fault('bad_request');
  }
  return c;
}

function identity(c) {
  // Answers and selected choice IDs are sets. Preserve the original order and exact text for delivery.
  const payload = c.kind === 'answer'
    ? c.payload.answers.map(a => [a.questionId, [...a.choiceIds].sort(), a.text ?? null])
      .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    : c.payload.text ?? c.payload.decision;
  return [c.epoch, c.revision, c.actionWindow, c.kind, c.turnId, c.requestId, payload];
}

function checkAnswers(answers, questions) {
  if (!Array.isArray(questions) || questions.length !== answers.length) throw fault('bad_request');
  const byId = new Map(answers.map(a => [a.questionId, a]));
  for (const q of questions) {
    const a = byId.get(q?.id);
    if (!a || !Array.isArray(q.choices) || !Number.isSafeInteger(q.minChoices) || q.minChoices < 0
      || !Number.isSafeInteger(q.maxChoices) || q.maxChoices < q.minChoices || typeof q.allowText !== 'boolean') {
      throw fault('bad_request');
    }
    byId.delete(q.id);
    const choices = new Set(q.choices.map(choice => choice?.id));
    const n = a.choiceIds.length;
    if (choices.size !== q.choices.length || ![...choices].every(nonempty) || a.choiceIds.some(id => !choices.has(id))
      || n > q.maxChoices || (a.text !== undefined && !q.allowText)
      || (n < q.minChoices && !(n === 0 && a.text))) throw fault('bad_request');
  }
}
function checkLive(c, caps) {
  if (caps?.revision !== c.revision || caps.reason != null || !Array.isArray(caps.available) || !caps.available.includes(c.kind)
    || caps.activeTurnId !== c.turnId) throw fault('stale_request');
  if (c.requestId === null) return;
  const matching = Array.isArray(caps.pending) ? caps.pending.filter(r => r?.id === c.requestId) : [];
  const [r] = matching;
  if (matching.length !== 1 || r.turnId !== c.turnId) throw fault('stale_request');
  if (c.kind === 'answer' && r.kind === 'question') return checkAnswers(c.payload.answers, r.questions);
  if (r.kind !== 'permission' || !['allow-once', 'deny'].includes(c.kind)
    || !Array.isArray(r.decisions) || !r.decisions.includes(c.kind)) throw fault('stale_request');
}

/**
 * One dispatcher and one empty, synchronous Map-like receiptStore per server epoch.
 * The caller authenticates and resolves targets. The adapter registry owns connection lifetimes.
 * issueActionWindow consumes a fresh, authoritative capabilities sample for that exact target.
 */
export function createDispatcher({ epoch, clock = Date.now, resolveAdapter, receiptStore = new Map(),
  maxReceipts = 1024, maxLive = 16, recoveryMs = 30 * 60_000, windowMs = 5 * 60_000, timeoutMs = 10_000 }) {
  if (!nonempty(epoch) || typeof clock !== 'function' || typeof resolveAdapter !== 'function' || receiptStore.size !== 0
    || ![maxReceipts, maxLive, recoveryMs, windowMs, timeoutMs].every(positive) || windowMs > recoveryMs
    || timeoutMs > 2_147_483_647) throw new TypeError('Invalid dispatcher configuration.');
  const key = randomBytes(32);
  const checks = new Map(), active = new Set(), reconciling = new Set(), sending = new Set();
  let closed = false, waitingForCheck = 0;
  const assertOpen = () => { if (closed) throw fault('closing'); };
  const digest = parts => createHmac('sha256', key).update(JSON.stringify(parts)).digest('base64url');
  const signature = (t, revision, until) => digest(['window', epoch, ownerKey(t), t.connectionGeneration, revision, until]);

  function sweep() {
    const now = clock();
    for (const [id, e] of receiptStore) {
      if (e.expiresAt <= now && !e.claim && !checks.has(e) && !sending.has(e) && !reconciling.has(e)) {
        receiptStore.delete(id);
      }
    }
  }
  function issueActionWindow(target, caps) {
    assertOpen();
    if (!target?.nativeSessionId || target.connectionGeneration == null) return null;
    const t = ownerOf(target);
    // Retire a spent native request only on a fresh authoritative sample that no longer lists it.
    // This prevents a second ID answering a still-advertised request after its receipt ages out.
    if (nonempty(caps?.revision) && Array.isArray(caps.pending) && caps.reason == null) {
      const pending = new Set(caps.pending.map(r => requestKey(t, r?.turnId, r?.id)));
      for (const e of receiptStore.values()) {
        if (e.claim && e.sent && e.expiresAt <= clock() && !sending.has(e) && !reconciling.has(e)
          && ownerKey(e.target) === ownerKey(t) && caps.revision !== e.revision && !pending.has(e.claim)) {
          e.claim = null;
        }
      }
      sweep();
    }
    if (!nonempty(caps?.revision) || caps.reason != null || !Array.isArray(caps.available)
      || !caps.available.some(kind => kinds.has(kind))) return null;
    const until = clock() + windowMs;
    return until + '.' + signature(t, caps.revision, until);
  }
  function checkWindow(t, c) {
    const match = /^(\d{1,16})\.([\w-]{43})$/.exec(c.actionWindow);
    if (!match || t.connectionGeneration === null) throw fault('stale_window');
    const until = Number(match[1]);
    if (!Number.isSafeInteger(until) || until <= clock() || !timingSafeEqual(Buffer.from(match[2]),
      Buffer.from(signature(t, c.revision, until)))) throw fault('stale_window');
  }
  function adapterFor(t) {
    try { return resolveAdapter(t); } catch { throw fault('provider_unavailable'); }
  }

  // A timed-out provider promise occupies its slot until settlement. Late authoritative results still apply.
  function invoke(call, settled = () => {}) {
    assertOpen();
    if (active.size >= maxLive) throw fault('busy');
    return new Promise((resolve, reject) => {
      const stop = () => { clearTimeout(timer); reject(fault('closing')); };
      active.add(stop);
      const timer = setTimeout(() => reject(fault('provider_unavailable')), timeoutMs);
      function finish(ok, value) {
        clearTimeout(timer);
        active.delete(stop);
        if (!closed) settled(ok, value);
        if (ok) resolve(value);
        else reject(fault('provider_unavailable'));
      }
      try { Promise.resolve(call()).then(value => finish(true, value), () => finish(false)); }
      catch { finish(false); }
    });
  }
  const final = r => r.status === 'acknowledged' || r.status === 'rejected';
  function record(e, result, fallback) {
    if (closed || final(e.receipt) || receiptStore.get(e.receipt.actionId) !== e) return;
    const valid = result?.actionId === e.receipt.actionId
      && ['acknowledged', 'rejected', 'pending', 'delivery-unknown'].includes(result.status);
    const status = valid ? result.status : fallback;
    if (!status || status === e.receipt.status || (status === 'pending' && e.receipt.status === 'delivery-unknown')) return;
    e.receipt = { actionId: e.receipt.actionId, status, at: valid && Number.isSafeInteger(result.at) ? result.at : clock() };
    e.expiresAt = clock() + recoveryMs;
  }

  async function deliver(t, c, e) {
    try {
      assertOpen();
      const adapter = adapterFor(t);
      if (!adapter || typeof adapter.dispatch !== 'function' || typeof adapter.capabilities !== 'function') {
        throw fault('actions_unavailable');
      }
      const caps = await invoke(() => adapter.capabilities(t));
      assertOpen();
      checkWindow(t, c);
      checkLive(c, caps);
      if (adapterFor(t) !== adapter) throw fault('stale_request');
      // No await between the last ownership check and dispatch. The native adapter must condition its
      // own write on the exact turn/request, including a native answer racing this capability read.
      await invoke(() => {
        e.sent = true;
        sending.add(e);
        return adapter.dispatch(t, c);
      }, (ok, result) => {
        sending.delete(e);
        record(e, ok && result, 'delivery-unknown');
      });
    } catch (error) {
      if (closed) throw fault('closing');
      if (!e.sent) { receiptStore.delete(c.actionId); throw error; }
      record(e, null, 'delivery-unknown');
    }
    return { ...e.receipt };
  }

  async function submit(target, input) {
    assertOpen();
    const t = ownerOf(target), c = commandOf(input);
    if (c.epoch !== epoch) throw fault('stale_epoch');
    sweep();
    const fingerprint = digest(['body', ownerKey(t), ...identity(c)]);
    const existing = receiptStore.get(c.actionId);
    if (existing) {
      if (fingerprint !== existing.digest) throw fault('action_id_conflict');
      checkWindow(existing.target, c);
      if (!existing.sent && checks.has(existing)) {
        if (waitingForCheck >= maxLive) throw fault('busy');
        waitingForCheck++;
        try { return { ...await checks.get(existing) }; } finally { waitingForCheck--; }
      }
      return { ...existing.receipt };
    }
    checkWindow(t, c);
    const claim = c.requestId === null ? null : requestKey(t, c.turnId, c.requestId);
    if (claim && [...receiptStore.values()].some(e => e.claim === claim)) throw fault('request_claimed');
    if (receiptStore.size >= maxReceipts || checks.size >= maxLive || active.size >= maxLive) throw fault('busy');
    const now = clock();
    const e = { target: t, revision: c.revision, digest: fingerprint, claim, sent: false,
      expiresAt: now + recoveryMs, receipt: { actionId: c.actionId, status: 'pending', at: now } };
    receiptStore.set(c.actionId, e);
    const operation = Promise.resolve().then(() => deliver(t, c, e));
    checks.set(e, operation);
    try { return await operation; } finally { checks.delete(e); }
  }

  async function receipt(target, actionId) {
    assertOpen();
    if (typeof actionId !== 'string' || !uuid.test(actionId)) throw fault('bad_request');
    sweep();
    const e = receiptStore.get(actionId.toLowerCase());
    if (!e || ownerKey(ownerOf(target)) !== ownerKey(e.target)) return null;
    if (!e.sent || final(e.receipt) || checks.has(e) || reconciling.has(e)
      || active.size >= maxLive || target.connectionGeneration == null) return { ...e.receipt };
    // A replaced connection can testify only to a receipt correlated to this original native action.
    // Pass the original target/generation; the registry must refuse any unsupported lookup.
    let adapter;
    try { adapter = adapterFor(e.target); } catch { return { ...e.receipt }; }
    if (typeof adapter?.reconcile === 'function') {
      reconciling.add(e);
      try {
        await invoke(() => adapter.reconcile(e.target, { ...e.receipt }), (ok, result) => {
          reconciling.delete(e);
          if (ok) record(e, result, null);
        });
      } catch { assertOpen(); }
    }
    return { ...e.receipt };
  }
  function close() {
    if (closed) return;
    closed = true;
    for (const stop of active) stop();
    active.clear(); checks.clear(); reconciling.clear(); sending.clear(); receiptStore.clear();
    key.fill(0);
  }
  return { issueActionWindow, submit, receipt, close };
}
