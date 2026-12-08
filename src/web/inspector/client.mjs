// Private, same-origin inspector transport. The browser owns the HttpOnly cookie.
const API = '/api/operator';
const ACTION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RECEIPTS = 'hud.operator.receipts';
const messages = {
  not_paired: 'Pair this browser to read the conversation.',
  pairing_expired: 'Pairing expired. Pair again to read the conversation.',
  pairing_failed: 'That code is invalid or expired. Generate a new code and try again.',
  pairing_unavailable: 'The HUD could not verify its private pairing folder.',
  too_many_attempts: 'Too many pairing attempts. Wait a minute and try again.',
  forbidden: 'Private conversations are available on this PC through localhost or 127.0.0.1.',
  unavailable: 'Conversation history is unavailable for this session.',
  provider_unavailable: 'The provider for this session is disconnected.',
  actions_unavailable: 'Sending from the HUD is unavailable for this session.',
  stale_epoch: 'Check the native session before sending again.',
  stale_window: 'Refresh the available actions.',
  stale_request: 'This question or turn has closed.',
  request_claimed: 'An action already reserved this request.',
  action_id_conflict: 'This action ID has already been used.',
  transport: 'The HUD could not complete this request. Try again shortly.',
};

function failure(code, status) {
  const message = Object.hasOwn(messages, code) ? messages[code] : messages.transport;
  return Object.assign(new Error(message), { code, status });
}

/** P8's canonical base64url-encoded UTF-8 JSON tuple. */
function selectionPath({ sessionId, agentId = null }) {
  const bytes = new TextEncoder().encode(JSON.stringify([sessionId, agentId]));
  const binary = Array.from(bytes, byte => String.fromCharCode(byte)).join('');
  const key = btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  return `${API}/sessions/${key}`;
}

export function createOperatorClient({ fetch: request = globalThis.fetch, storage } = {}) {
  let token = null;
  let paired = false;
  const bootstraps = new Map();

  function receiptHandles() {
    try {
      const rows = JSON.parse((storage ?? globalThis.sessionStorage)?.getItem(RECEIPTS) ?? '[]');
      return Array.isArray(rows) ? rows.filter(row => Array.isArray(row)
        && typeof row[0] === 'string' && typeof row[1] === 'string' && ACTION_ID.test(row[1])).slice(-16) : [];
    } catch { return []; }
  }

  function trackReceipt(path, id, keep) {
    const rows = receiptHandles().filter(([owner, saved]) => owner !== path || saved !== id);
    if (keep) rows.push([path, id]);
    try { (storage ?? globalThis.sessionStorage)?.setItem(RECEIPTS, JSON.stringify(rows.slice(-16))); } catch {}
  }

  function observeReceipt(path, id, receipt) {
    if (receipt?.actionId !== id) throw failure('transport');
    if (['acknowledged', 'rejected'].includes(receipt.status)) trackReceipt(path, id, false);
    return receipt;
  }

  async function json(path, { signal, credential = '1', body } = {}) {
    const headers = { 'X-HUD-Operator': credential };
    if (body) headers['Content-Type'] = 'application/json';
    let res;
    try {
      res = await request(path, { signal, headers, redirect: 'error', mode: 'same-origin', credentials: 'same-origin',
        cache: 'no-store', ...(body && { method: 'POST', body: JSON.stringify(body) }) });
      const data = await res.json();
      signal?.throwIfAborted();
      if (!res.ok) throw failure(typeof data?.code === 'string' ? data.code : 'transport', res.status);
      return data;
    } catch (error) {
      signal?.throwIfAborted();
      if (error?.status || error?.name === 'AbortError') throw error;
      throw failure('transport', res?.status);
    }
  }

  function bootstrap(signal) {
    if (token) return Promise.resolve(token);
    if (bootstraps.has(signal)) return bootstraps.get(signal);
    const job = json(`${API}/bootstrap`, { signal }).then(data => {
      if (typeof data?.token !== 'string' || !data.token) throw failure('transport');
      paired = true;
      return token = data.token;
    }).catch(error => {
      if (error.code === 'not_paired' && paired) throw failure('pairing_expired', error.status);
      throw error;
    }).finally(() => bootstraps.delete(signal));
    bootstraps.set(signal, job);
    return job;
  }

  async function read(path, signal) {
    const credential = await bootstrap(signal);
    try {
      return await json(path, { signal, credential });
    } catch (error) {
      if (error.code !== 'not_paired' && error.code !== 'forbidden') throw error;
      // An expired cookie or a replacement from another tab can make a cached token stale.
      if (token === credential) token = null;
      const current = await bootstrap(signal);
      if (current === credential) throw error;
      return json(path, { signal, credential: current });
    }
  }

  return {
    async pair(code, { signal } = {}) {
      token = null;
      await json(`${API}/pair`, { body: { code }, signal });
      paired = true;
      await bootstrap(signal);
    },
    history(selection, { before, after, signal } = {}) {
      const params = new URLSearchParams();
      if (before != null) params.set('before', before);
      if (after != null) params.set('after', after);
      const query = params.size ? `?${params}` : '';
      return read(`${selectionPath(selection)}/history${query}`, signal);
    },
    capabilities: (selection, { signal } = {}) => read(`${selectionPath(selection)}/capabilities`, signal),
    async submit(selection, command, { signal } = {}) {
      if (typeof command?.actionId !== 'string' || !ACTION_ID.test(command.actionId) || !command.actionWindow) {
        throw failure('actions_unavailable');
      }
      const path = selectionPath(selection);
      const credential = await bootstrap(signal);
      signal?.throwIfAborted();
      trackReceipt(path, command.actionId, true);
      try {
        const receipt = await json(`${path}/actions`, { signal, credential, body: command });
        return observeReceipt(path, command.actionId, receipt);
      } catch (error) {
        if ((error.status >= 400 && error.status < 500) || error.code === 'actions_unavailable') trackReceipt(path, command.actionId, false);
        if (token === credential && ['not_paired', 'forbidden'].includes(error.code)) token = null;
        if (error.code === 'not_paired') throw failure('pairing_expired', error.status);
        throw error;
      }
    },
    async receipt(selection, id, { signal } = {}) {
      if (typeof id !== 'string' || !ACTION_ID.test(id)) throw failure('bad_request');
      const path = selectionPath(selection);
      return observeReceipt(path, id, await read(`${path}/actions/${id}`, signal));
    },
    pendingReceipts(selection) {
      const path = selectionPath(selection);
      return receiptHandles().filter(([owner]) => owner === path).map(([, id]) => id);
    },
    forgetReceipt(selection, id) { trackReceipt(selectionPath(selection), id, false); },
  };
}
