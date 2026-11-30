// Private, same-origin inspector transport. The browser owns the HttpOnly cookie.
const API = '/api/operator';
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

export function createOperatorClient({ fetch: request = globalThis.fetch } = {}) {
  let token = null;
  let paired = false;
  const bootstraps = new Map();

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
    readOnly: true,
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
    submit: async () => { throw failure('actions_unavailable'); },
    receipt: async () => { throw failure('actions_unavailable'); },
  };
}
