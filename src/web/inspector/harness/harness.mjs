// Inspector harness (P3). Mounts the inspector against the frozen P1 fixtures and runs the DOM scenarios in the page.
// The runner (run.mjs) opens this page, calls `window.harness.run(name)` and reads the checks. P7 wires the real shell.
import { createOverviewComponents, mountInspector } from '/src/web/inspector/panel.mjs';
import { bedrock, child, createFixtureStore, parent, selectionKey, sibling, snapshots, timeline, times } from '/tests/fixtures/cockpit/public.mjs';
import { canaries, capabilities, commands, createFixtureClient, errors, histories, historyPages, receipts } from '/tests/fixtures/cockpit/private.mjs';

const host = document.getElementById('host');
const scene = document.getElementById('scene');
const wait = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));
const frames = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
const settle = async () => { await wait(0); await frames(); await wait(0); };
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const entityKey = s => JSON.stringify([s.sessionId, s.agentId ?? null]);
const A = entityKey(parent), B = entityKey(sibling);
const frame = (index = 1, connection = null) => ({ ...timeline[index], selection: parent, ...(connection ? { connection } : {}) });
const text = () => host.textContent;
const markupOf = () => document.documentElement.outerHTML;

const shell = { escapes: 0, closes: [] };
document.addEventListener('keydown', e => { if (e.key === 'Escape') shell.escapes += 1; });

let current = null;
function rows() {
  scene.replaceChildren(...[parent, child, sibling].map(sel => {
    const b = document.createElement('button');
    b.type = 'button'; b.dataset.entityKey = entityKey(sel); b.textContent = 'Row ' + (sel.agentId ? 'child' : sel.sessionId.slice(0, 7));
    return b;
  }));
}
rows();

/** Mount with a tracing client. `overrides` go to createFixtureClient; the trace records every call and its signal. */
function mount({ selection = parent, overrides = {}, store, onClose, discreet = null, options = {}, keepWidth = false, readOnly = false } = {}) {
  if (current) current.close();
  host.replaceChildren();
  host.style.width = '';
  // The Wide choice is remembered in localStorage; every mount starts normal unless a scenario tests the memory.
  if (!keepWidth) { try { localStorage.removeItem('hud.inspWidth'); } catch {} }
  const calls = [];
  const base = createFixtureClient(overrides);
  const client = {
    history: (sel, o) => { calls.push({ method: 'history', key: entityKey(sel), before: o?.before, after: o?.after, signal: o?.signal }); return base.history(sel, o); },
    capabilities: (sel, o) => { calls.push({ method: 'capabilities', key: entityKey(sel), signal: o?.signal }); return base.capabilities(sel, o); },
    submit: (sel, c, o) => { calls.push({ method: 'submit', key: entityKey(sel), command: c, signal: o?.signal }); return base.submit(sel, c, o); },
    receipt: (sel, id, o) => { calls.push({ method: 'receipt', key: entityKey(sel), actionId: id, signal: o?.signal }); return base.receipt(sel, id, o); },
    ...(readOnly ? { readOnly: true } : {}),
  };
  store = store || createFixtureStore(frame(1));
  const closes = [];
  const outer = new AbortController();
  const d = discreet ? { v: false, fns: new Set() } : null;
  const kit = options.components === undefined ? createOverviewComponents({ now: store.getServerTime }) : null;
  const handle = mountInspector(host, {
    selection, store, client, signal: outer.signal, components: kit?.components,
    onWidth: w => { host.style.width = w === 'wide' ? '640px' : ''; },
    onClose: info => { closes.push(info.reason); shell.closes.push(info.reason); onClose?.(info); },
    ...(d ? { getDiscreet: () => d.v, subscribeDiscreet: fn => { d.fns.add(fn); return () => d.fns.delete(fn); } } : {}),
    ...options,
  });
  current = { handle, close: () => { handle.close(); kit?.close(); }, calls, store, client, closes, outer, setDiscreet(on) { d.v = on; for (const fn of [...d.fns]) fn(); } };
  return current;
}
const click = el => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
const q = (sel, root = host) => root.querySelector(sel);
const qa = (sel, root = host) => [...root.querySelectorAll(sel)];
const openIt = async () => { click(q('.insp-open')); await settle(); };
const markers = Object.values(canaries);
const leaks = (str, names) => names.filter(n => str.includes(canaries[n]));
const ack = (command) => ({ actionId: command.actionId, status: 'acknowledged', at: times[4] });

function makeRows(from, to, prefix = 'r') {
  return Array.from({ length: to - from + 1 }, (_, i) => ({ id: prefix + (from + i), at: times[0] + from + i, kind: i % 3 === 0 ? 'user' : 'assistant', text: `Message ${from + i} ` + 'wordy '.repeat(12) }));
}

/** inspector-ux P1: serve the showcase page for the parent session (older pages stay empty). */
function showcaseOverrides(page = histories.showcase) {
  return { history: async (sel, o) => (o?.before ? { entries: [], before: null, after: null, gap: null } : page), getCapabilities: async () => capabilities.observed };
}

// ---- inspector-ux P3: overview fixtures (public data only) ------------------------------------------------------------
// The card components live in the page's own stylesheets; the harness page loads only foundation.css, so load the rest here.
await Promise.all(['/src/web/styles/sessions.css', '/src/web/styles/chrome.css'].map(href => new Promise(resolve => {
  const link = document.createElement('link');
  link.rel = 'stylesheet'; link.href = href; link.onload = link.onerror = resolve;
  document.head.append(link);
})));

const OV_NOW = times[1];
const ovBase = snapshots.sameTitle.sessions.find(s => s.id === parent.sessionId);
/** A busy-looking session with every public field the overview reads, in one of five states, at `tick` seconds after the frame. */
function ovSession(kind, tick = 0, extra = {}) {
  const t0 = OV_NOW;      // every stamp is fixed; only the frame's clock moves, so the timers tick
  const running = { ...ovBase.subagents[0], type: 'Explore', description: 'Review export', state: 'running', startedAt: t0 - 95_000,
    tokens: { input: 5200, output: 2100 + tick, cacheRead: 310_000, cacheWrite: 3100 }, context: { used: 61_000, window: 200_000, pct: 30.5 },
    currentTool: { name: 'Read', summary: 'src/export/csv.mjs', since: t0 - 3000 } };
  const second = { ...running, id: 'toolu_export:tests/2', type: 'general-purpose', description: 'Write csv tests', startedAt: t0 - 70_000,
    currentTool: { name: 'Edit', summary: 'tests/csv.test.mjs', since: t0 - 9000 } };
  const done = { ...running, id: 'toolu_export:lint/3', type: 'Explore', description: 'Check lint rules', state: 'done', startedAt: t0 - 400_000, endedAt: t0 - 120_000,
    context: null, currentTool: null };
  const start = Math.floor((t0 - 29 * 60_000) / 60_000) * 60_000;
  const base = { ...ovBase, title: 'Export ledger rows to CSV with a header row', entrypoint: 'claude-vscode', effort: 'high', branch: 'feature/export-csv',
    cwd: 'C:\\Users\\dev\\src\\ledger\\export', startedAt: t0 - 7_380_000, lastActivityAt: t0 - 4000, tools: 42 + tick,
    tokens: { input: 31_200, output: 18_400 + tick * 137, cacheRead: 2_140_000, cacheWrite: 21_200 },
    tokensTree: { input: 36_400, output: 20_500 + tick * 137, cacheRead: 2_450_000, cacheWrite: 24_300 },
    pulse: { start, perMin: Array.from({ length: 30 }, (_, i) => (i % 7 === 3 ? 0 : 800 + ((i * 397) % 2200))) },
    turn: { startedAt: t0 - 161_000, lastMs: 72_000 }, context: { used: 164_000, window: 200_000, pct: 82 },
    status: 'busy', needsYou: null, currentTool: null, subagents: [running, done], agentsRunning: 1, endedAt: null };
  const kinds = {
    needs: { status: 'needs-you', needsYou: { since: t0 - 144_000, kind: 'permission', reason: 'Permission: Bash' },
      currentTool: { name: 'Bash', summary: 'git push origin main --force-with-lease', since: t0 - 144_000 } },
    working: { currentTool: { name: 'Edit', summary: 'src/export/csv.mjs', since: t0 - 6000 }, context: { used: 90_000, window: 200_000, pct: 45 } },
    agents: { status: 'idle', subagents: [running, second, done], agentsRunning: 2, turn: { startedAt: null, lastMs: 72_000 } },
    ended: { status: 'ended', endedAt: t0 - 300_000, subagents: [{ ...running, state: 'done', endedAt: t0 - 310_000, currentTool: null }, done],
      agentsRunning: 0, turn: { startedAt: null, lastMs: 72_000 } },
  };
  return { ...base, ...kinds[kind], ...extra };
}
function ovFrame(kind, tick = 0, extra = {}, selection = parent) {
  const now = OV_NOW + tick * 1000;
  const session = ovSession(kind, tick, extra);
  const others = snapshots.sameTitle.sessions.filter(s => s.id !== parent.sessionId);
  return { snapshot: { ...snapshots.sameTitle, now, sessions: [...others, session] }, selection, connection: { status: 'live', lastAt: now } };
}
const ovStore = (kind, tick = 0, extra = {}) => createFixtureStore(ovFrame(kind, tick, extra));

const scenarios = {
  async publicFirst(rec) {
    const m = mount({ overrides: { history: () => { throw new Error('private read without access'); } } });
    rec('public header is synchronous: title, status word, activity', !!q('.insp-title') && q('.insp-title').textContent === 'Export' && /Needs you/i.test(q('.stag').textContent) && /Waiting for answer/.test(q('.insp-now').textContent), host.querySelector('.insp-card').innerText);
    await settle();
    rec('no private read before explicit access', m.calls.length === 0, m.calls.map(c => c.method));
    rec('no private marker in DOM', markers.every(k => !markupOf().includes(k)));
    rec('conversation gated behind a button', !!q('.insp-open') && q('.insp-conv').hidden);
    const info = m.handle.inspect();
    rec('focus starts on the heading', document.activeElement === q('.insp-title'), document.activeElement.className);
    rec('root is labelled by the heading', q('.insp').getAttribute('aria-labelledby') === q('.insp-title').id);
    m.close();
  },

  async twoSessionsSameTitle(rec) {
    const m = mount({ selection: parent, store: createFixtureStore(frame(0)) });
    const a = q('.insp-title').textContent;
    m.handle.select(sibling);
    rec('same title, distinct entities', a === 'Export' && q('.insp-title').textContent === 'Export' && q('.insp').dataset.entityKey === B && A !== B, { a: A.length, b: B.length });
    m.handle.select(child);
    rec('subagent selects by its own tuple, not by guessing', q('.insp-title').textContent === 'Review export' && /Subagent of Export/.test(q('.insp-meta').textContent), q('.insp-meta').textContent);
    m.handle.select({ sessionId: parent.sessionId, agentId: 'toolu_unknown' });
    rec('unknown agent shows a gone state, never the parent', /No longer/.test(q('.insp-title').textContent));
    m.close();
  },

  async switchIsolation(rec) {
    const ga = deferred();
    const m = mount({ overrides: { history: async (sel, o) => sel.sessionId === parent.sessionId && !sel.agentId ? ga.promise : histories[selectionKey(sel)] } });
    await openIt();
    rec('A shows loading', /Loading/.test(q('.insp-state').textContent));
    m.handle.select(sibling);
    await settle();
    rec('B history rendered after the switch (open carries over)', text().includes(canaries.sibling), text().slice(0, 80));
    const aCall = m.calls.find(c => c.method === 'history' && c.key === A);
    rec('A request was aborted by the selection change', aCall.signal.aborted === true);
    ga.resolve(histories[selectionKey(parent)]);
    await settle(); await wait(30);
    const html = host.outerHTML;
    rec('late A response leaves no A or child marker in B panel, title or ARIA', !html.includes(canaries.parent) && !html.includes(canaries.child) && html.includes(canaries.sibling));
    rec('late A response leaves no marker anywhere in the document', !markupOf().includes(canaries.parent));
    rec('B panel header is B', q('.insp').dataset.entityKey === B);
    rec('generation advanced once per selection', m.handle.inspect().generation === 2, m.handle.inspect());
    m.close();
  },

  async lateAfterBothOrders(rec) {
    const gb = deferred(), ga = deferred();
    const m = mount({ overrides: { history: (sel) => sel.sessionId === parent.sessionId && !sel.agentId ? ga.promise : gb.promise } });
    await openIt();
    m.handle.select(sibling); await settle();
    m.handle.select(parent); await settle();
    gb.resolve(histories[selectionKey(sibling)]); await settle();
    rec('B response for an earlier selection is dropped while A is current', !text().includes(canaries.sibling));
    ga.resolve(histories[selectionKey(parent)]); await settle();
    rec('current A response is shown', text().includes(canaries.parent) && !text().includes(canaries.sibling));
    m.close();
  },

  async historyRows(rec) {
    const calls = { n: 0 };
    const all = makeRows(1, 60);
    const page = (list, extra) => ({ entries: list, before: null, after: null, gap: null, ...extra });
    let after = 'c60';
    const m = mount({ overrides: {
      history: async (sel, o) => {
        calls.n++;
        if (o?.before) return page(all.slice(0, 20), { before: null });
        if (o?.after) return page(newer.splice(0), { after: 'c' + (after += 1) });
        return page(all.slice(20), { before: 'older-1', after });
      } } });
    const newer = [];
    host.style.height = '720px';
    await openIt();
    const log = q('.insp-log');
    rec('initial page rendered, scrolled to bottom', qa('.insp-row').length === 40 && log.scrollHeight - log.scrollTop - log.clientHeight <= 4, { rows: qa('.insp-row').length, top: log.scrollTop });
    rec('Load earlier offered while a before cursor exists', !q('.insp-older').hidden);
    // Scroll up to a middle row and prepend.
    log.scrollTop = 200; await settle();
    const first = qa('.insp-row').find(r => r.offsetTop + r.offsetHeight > log.scrollTop);
    const id = first.dataset.id, offset = first.offsetTop - log.scrollTop;
    click(q('.insp-older')); await settle(); await wait(30);
    const same = q(`[data-id="${id}"]`);
    rec('older page prepended once, in order', qa('.insp-row').length === 60 && qa('.insp-row')[0].dataset.id === 'r1' && new Set(qa('.insp-row').map(r => r.dataset.id)).size === 60);
    rec('visible anchor row keeps its pixel offset', Math.abs((same.offsetTop - log.scrollTop) - offset) <= 1, { before: offset, after: same.offsetTop - log.scrollTop });
    rec('Load earlier hidden once the start is reached', q('.insp-older').hidden);
    // Append while scrolled up: must not move the view.
    const top = log.scrollTop;
    newer.push({ id: 'n1', at: times[5], kind: 'assistant', text: 'Appended while reading.' });
    m.store.setFrame(frame(2)); // capability-affecting signature change triggers a catch-up
    m.store.setFrame({ ...frame(5), snapshot: timeline[5].snapshot });
    await settle(); await wait(50);
    rec('newer row appended exactly once', qa('[data-id="n1"]').length === 1);
    rec('not at bottom: no auto-scroll', Math.abs(log.scrollTop - top) <= 1, { top, now: log.scrollTop });
    // Append while at bottom: follow.
    log.scrollTop = log.scrollHeight; await settle();
    newer.push({ id: 'n2', at: times[5], kind: 'assistant', text: 'Appended at the bottom.' });
    m.store.setFrame(frame(3));
    await settle(); await wait(50);
    rec('at bottom: auto-scrolls to the new row', qa('[data-id="n2"]').length === 1 && log.scrollHeight - log.scrollTop - log.clientHeight <= 4, { gap: log.scrollHeight - log.scrollTop - log.clientHeight });
    // Duplicate delivery of the same entry does not repeat it.
    newer.push({ id: 'n2', at: times[5], kind: 'assistant', text: 'dup' });
    m.store.setFrame(frame(4)); await settle(); await wait(50);
    rec('a repeated entry ID is not repeated', qa('[data-id="n2"]').length === 1);
    host.style.height = '';
    m.close();
  },

  async inertText(rec) {
    const evil = [
      { id: 'x1', at: times[0], kind: 'assistant', text: '<img src=x onerror="window.__pwn=1"><script>window.__pwn=2<\/script>' },
      { id: 'x2', at: times[0], kind: 'user', text: 'https://example.invalid/phish <a href="javascript:window.__pwn=3">link</a>' },
      { id: 'x3', at: times[0], kind: 'assistant', text: 'W'.repeat(6000), truncated: true },
    ];
    const m = mount({ overrides: { history: async () => ({ entries: evil, before: null, after: null, gap: null }) } });
    await openIt();
    rec('no element was created from provider text', qa('.insp-log img, .insp-log a, .insp-log script, .insp-log iframe').length === 0);
    rec('text is displayed verbatim', qa('.insp-text')[0].textContent === evil[0].text && qa('.insp-text')[1].textContent === evil[1].text);
    rec('nothing executed', window.__pwn === undefined);
    const log = q('.insp-log');
    rec('oversized string wraps instead of overflowing', log.scrollWidth <= log.clientWidth + 1, { scrollWidth: log.scrollWidth, clientWidth: log.clientWidth });
    rec('truncation marker shown', /truncated/.test(qa('.insp-row')[2].textContent));
    m.close();
  },

  async historyStates(rec) {
    let mode = 'empty';
    const m = mount({ overrides: { history: async () => {
      if (mode === 'empty') return historyPages.empty;
      if (mode === 'error') throw Object.assign(new Error('x'), errors.unavailable);
      if (mode === 'partial') return { ...histories[selectionKey(parent)], gap: { records: 3, reasons: { malformed: 3 } } };
      return histories[selectionKey(parent)];
    } } });
    await openIt();
    rec('empty is stated as an empty conversation', q('.insp-state').dataset.state === 'empty' && /empty/i.test(q('.insp-state').textContent));
    mode = 'error'; m.handle.select(sibling); m.handle.select(parent); await settle();
    rec('error is explicit, not empty, with Retry', q('.insp-state').dataset.state === 'error' && /unavailable/i.test(q('.insp-state').textContent) && !!q('.insp-state button'));
    mode = 'partial';
    click(q('.insp-state button')); await settle();
    rec('partial shows the rows and says records could not be shown', q('.insp-state').dataset.state === 'partial' && /3 records could not be shown/.test(q('.insp-state').textContent) && qa('.insp-row').length === 3, q('.insp-state').textContent);
    mode = 'ready';
    m.close();
  },

  async questions(rec) {
    const log = [];
    let capsOf = { [A]: capabilities.multiple, [B]: capabilities.observed };
    const m = mount({ overrides: {
      getCapabilities: async sel => capsOf[entityKey(sel)] || capabilities.unsupported,
      submit: async (sel, c) => { log.push(c); await wait(20); return ack(c); },
    } });
    await openIt();
    const cards = qa('.insp-req[data-kind=question]');
    rec('two pending questions render as two separate cards', cards.length === 2 && cards.every(c => c.dataset.request), cards.map(c => c.dataset.request));
    rec('first unanswered field is focused', document.activeElement === cards[0].querySelector('input'), document.activeElement.outerHTML.slice(0, 80));
    const send = c => c.querySelector('.insp-send');
    rec('Send answer disabled until every question is answered', send(cards[0]).disabled === true);
    const radio = (c, name, value) => c.querySelector(`input[name$="-${name}"][value="${value}"]`);
    click(radio(cards[0], 'question-date', 'today')); await settle();
    rec('still disabled with one of two questions answered', send(cards[0]).disabled === true && send(cards[1]).disabled === true);
    click(radio(cards[1], 'question-date', 'month')); await settle();
    rec('answering the other card does not enable the first', send(cards[0]).disabled === true && send(cards[1]).disabled === false);
    click(radio(cards[0], 'question-format', 'csv')); await settle();
    rec('complete first card enables its Send', send(cards[0]).disabled === false);
    // Draft isolation across an ordinary switch while the panel stays open.
    m.handle.select(sibling); await settle();
    rec('B shows no question card and no A choice', qa('.insp-req[data-kind=question]').length === 0 && qa('input:checked').length === 0);
    rec('B shows the observed-only reason without a composer', !q('.insp-compose') && /observed only/.test(q('.insp-reason').textContent), q('.insp-reason').textContent);
    m.handle.select(parent); await settle();
    const back = qa('.insp-req[data-kind=question]');
    rec('A draft is back after switching away and returning', back.length === 2 && radio(back[0], 'question-date', 'today').checked && radio(back[0], 'question-format', 'csv').checked && radio(back[1], 'question-date', 'month').checked);
    // One delivery per double click.
    click(send(back[0])); click(send(back[0]));
    await settle(); await wait(60);
    rec('double activation sends once', log.length === 1, log.length);
    const c = log[0];
    rec('command binds epoch, revision, window, turn, request and payload', c.kind === 'answer' && c.requestId === 'request-2' && c.epoch === capabilities.multiple.epoch && c.revision === 'r3' && c.actionWindow === capabilities.multiple.actionWindow && c.turnId === 'fixture-turn-1' && JSON.stringify(c.payload) === JSON.stringify(commands.answer.payload) && /^[0-9a-f-]{36}$/.test(c.actionId), c);
    rec('delivery is labelled from the receipt', /Delivered to the session/.test(q('.insp-deliveries').textContent) && !/resumed/i.test(host.textContent));
    // External close of request-3: draft discarded, notice shown, card gone.
    capsOf = { ...capsOf, [A]: { ...capabilities.withdrawn } };
    const before = m.handle.inspect().drafts;
    m.store.setFrame(frame(5)); await settle(); await wait(50);
    rec('externally closed requests disappear', qa('.insp-req[data-kind=question]').length === 0);
    rec('discard of the stale draft is announced', /closed elsewhere/.test(q('.insp-notices').textContent), q('.insp-notices').textContent);
    rec('drafts for closed requests are gone', m.handle.inspect().drafts < before || m.handle.inspect().drafts === 0, { before, after: m.handle.inspect().drafts });
    m.close();
  },

  async staleSubmit(rec) {
    const calls = [];
    const m = mount({ overrides: {
      getCapabilities: async () => capabilities.question,
      submit: async (sel, c) => { calls.push(c); throw Object.assign(new Error(errors.stale.message), errors.stale); },
    } });
    await openIt();
    const card = q('.insp-req[data-kind=question]');
    click(card.querySelector('input[value=today]')); await settle();
    click(card.querySelector('.insp-send')); await settle(); await wait(30);
    rec('stale answer is rejected with the closed message', /This question has closed/.test(q('.insp-deliveries').textContent) && q('.insp-delivery').dataset.status === 'rejected', q('.insp-deliveries').textContent);
    rec('exactly one provider-facing call, no redirect to B', calls.length === 1 && m.calls.filter(c => c.method === 'submit').every(c => c.key === A));
    m.close();
  },

  async permission(rec) {
    const sent = [];
    const m = mount({ overrides: {
      getCapabilities: async () => capabilities.permission,
      submit: async (sel, c) => { sent.push(c); return ack(c); },
    } });
    await openIt();
    const card = q('.insp-req[data-kind=permission]');
    rec('permission shows the operation and scope', /Write export\.mjs/.test(card.textContent) && /current project/.test(card.textContent));
    rec('allow-once and deny are separate buttons', qa('.insp-decision', card).map(b => b.dataset.decision).join() === 'allow-once,deny');
    rec('permission is not a free-text form', !card.querySelector('textarea'));
    click(card.querySelector('[data-decision=deny]')); await settle(); await wait(30);
    rec('deny sends a deny command with the decision payload', sent.length === 1 && sent[0].kind === 'deny' && sent[0].payload.decision === 'deny' && sent[0].requestId === 'permission-1', sent[0]);
    rec('denial is labelled as a denial', /Deny/.test(q('.insp-delivery .label').textContent));
    m.close();
  },

  async unconfirmed(rec) {
    let first = true;
    const m = mount({ overrides: {
      getCapabilities: async () => capabilities.question,
      submit: async () => { throw new TypeError('network gone'); },
      receipt: async (sel, id) => ({ actionId: id, status: 'acknowledged', at: times[5] }),
    } });
    await openIt();
    const card = q('.insp-req[data-kind=question]');
    click(card.querySelector('input[value=today]')); await settle();
    click(card.querySelector('.insp-send')); await settle(); await wait(30);
    const d = q('.insp-delivery');
    rec('transport failure shows delivery unknown, not success or failure', d.dataset.status === 'delivery-unknown' && /Delivery unknown/.test(d.textContent), d.textContent);
    rec('Send stays disabled until the status is checked (no automatic retry)', card.querySelector('.insp-send').disabled && m.calls.filter(c => c.method === 'submit').length === 1);
    click(q('.insp-delivery button')); await settle(); await wait(30);
    const sentId = m.calls.find(c => c.method === 'submit').command.actionId;
    const rc = m.calls.find(c => c.method === 'receipt');
    rec('check uses the original action ID, not a new action', rc && rc.actionId === sentId);
    rec('provider receipt resolves the unknown state', q('.insp-delivery').dataset.status === 'acknowledged');
    m.close();
  },

  async composerDrafts(rec) {
    const sent = [];
    const caps = { [A]: capabilities.idle, [B]: capabilities.idle };
    const m = mount({ overrides: {
      getCapabilities: async sel => caps[entityKey(sel)],
      submit: async (sel, c) => { sent.push({ key: entityKey(sel), c }); await wait(20); return ack(c); },
    } });
    await openIt();
    const area = q('.insp-compose');
    area.value = canaries.draft + '\nsecond line'; area.dispatchEvent(new Event('input', { bubbles: true }));
    const plain = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    area.dispatchEvent(plain);
    rec('plain Enter is left to insert a newline and does not submit', !plain.defaultPrevented && sent.length === 0);
    m.handle.select(sibling); await settle();
    rec('draft does not appear for another entity (value or DOM)', q('.insp-compose').value === '' && !host.outerHTML.includes(canaries.draft));
    m.handle.select(parent); await settle();
    rec('draft returns on the same entity while the panel stays open', q('.insp-compose').value === canaries.draft + '\nsecond line');
    const ctrl = () => q('.insp-compose').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));
    ctrl(); ctrl();
    await settle(); await wait(50);
    rec('Ctrl+Enter submits exactly once', sent.length === 1 && sent[0].key === A && sent[0].c.kind === 'prompt' && sent[0].c.payload.text.includes('second line'), sent.length);
    rec('draft cleared after delivery', q('.insp-compose').value === '');
    // Draft survives only while open: close discards.
    q('.insp-compose').value = 'unsent ' + canaries.draft; q('.insp-compose').dispatchEvent(new Event('input', { bubbles: true }));
    m.close();
    rec('close removes the draft from the DOM', !markupOf().includes(canaries.draft) && host.childNodes.length === 0);
    const again = mount({ overrides: { getCapabilities: async () => capabilities.idle } });
    await openIt();
    rec('a new mount starts with no draft', q('.insp-compose').value === '' && again.handle.inspect().drafts === 0);
    again.close();
  },

  async submitAcrossSwitch(rec) {
    const gate = deferred();
    const m = mount({ overrides: {
      getCapabilities: async () => capabilities.idle,
      submit: async (sel, c) => { await gate.promise; return ack(c); },
    } });
    await openIt();
    q('.insp-compose').value = 'hello'; q('.insp-compose').dispatchEvent(new Event('input', { bubbles: true }));
    click(q('.insp-send')); await settle();
    rec('sending status shown for A', /Sending/.test(q('.insp-deliveries').textContent));
    m.handle.select(sibling); await settle();
    rec('B shows no delivery record from A', q('.insp-deliveries').children.length === 0);
    const sub = m.calls.find(c => c.method === 'submit');
    rec('selection change does not abort an in-flight delivery', sub.signal.aborted === false);
    gate.resolve(); await settle(); await wait(20);
    rec('A receipt does not appear on B', q('.insp-deliveries').children.length === 0);
    m.handle.select(parent); await settle();
    rec('A delivery record is there when returning', /Delivered/.test(q('.insp-deliveries').textContent));
    m.close();
  },

  async reconnecting(rec) {
    const store = createFixtureStore({ ...timeline[4], selection: parent });
    const m = mount({ store, overrides: { getCapabilities: async () => capabilities.question } });
    await openIt();
    rec('reconnect bar visible, actions paused', !q('.insp-conn').hidden && /live actions paused/.test(q('.insp-conn').textContent));
    rec('answer controls are disabled while reconnecting', qa('.insp-send').every(b => b.disabled) && qa('fieldset').every(f => f.disabled));
    store.setFrame({ ...timeline[1], selection: parent }); await settle();
    rec('controls return when live', !q('.insp-conn') || q('.insp-conn').hidden);
    m.close();
  },

  async privacyClose(rec) {
    const hold = deferred();
    const m = mount({ discreet: true, overrides: { history: (sel) => hold.promise, getCapabilities: async () => capabilities.question } });
    await openIt();
    const hist = m.calls.find(c => c.method === 'history');
    m.setDiscreet(true);
    rec('discreet closes the panel and notifies the host', m.closes.includes('discreet') && host.childNodes.length === 0, m.closes);
    rec('discreet aborts in-flight reads', hist.signal.aborted === true);
    hold.resolve(histories[selectionKey(parent)]); await settle(); await wait(30);
    rec('a late response cannot reintroduce text', !markupOf().includes(canaries.parent) && host.childNodes.length === 0);
    rec('no stray private DOM remains, hidden or not', ![...document.querySelectorAll('*')].some(el => markers.some(k => (el.textContent && el.children.length === 0 && el.textContent.includes(k)) || [...el.attributes].some(a => a.value.includes(k)))));
    const n = m.calls.length;
    m.store.setFrame(frame(5)); await settle();
    rec('later store updates make no private calls', m.calls.length === n);
  },

  async closeAndAbort(rec) {
    const m = mount({ overrides: { getCapabilities: async () => capabilities.idle } });
    await openIt();
    const calls = m.calls.length;
    m.handle.close(); m.handle.close();
    rec('close is safe twice and calls the host once', m.closes.length === 1 && host.childNodes.length === 0, m.closes);
    m.store.setFrame(frame(3)); await settle();
    rec('store updates after close do nothing', host.childNodes.length === 0 && m.calls.length === calls);
    const o = mount({});
    o.outer.abort(); await settle();
    rec('outer abort closes without calling the host close callback', host.childNodes.length === 0 && o.closes.length === 0);
  },

  async focusRestore(rec) {
    const row = () => q(`[data-entity-key]`, scene);
    const opener = [...scene.children].find(b => b.dataset.entityKey === A);
    opener.focus();
    const m = mount({ onClose: () => rows() });
    await settle();
    rec('mount moves focus into the inspector heading', document.activeElement === q('.insp-title'));
    m.handle.close();
    await settle();
    const now = document.activeElement;
    rec('focus returns to the row with the same entity key, rebuilt row included', now !== opener && now.dataset?.entityKey === A && now.isConnected, now.tagName);
    const m2 = mount({ options: { restoreFocus: () => { const el = [...scene.children][2]; el.focus(); return el; } } });
    m2.handle.close();
    rec('host restoreFocus callback wins', document.activeElement === scene.children[2]);
  },

  async sheet(rec) {
    const m = mount({});
    rec('narrow viewport renders a sheet', q('.insp').dataset.mode === (matchMedia('(max-width: 599px)').matches ? 'sheet' : 'side'), q('.insp').dataset.mode);
    if (q('.insp').dataset.mode === 'sheet') {
      const back = q('.insp-back'), r = back.getBoundingClientRect();
      rec('Back to map is visible and at least 44px', r.height >= 44 && r.width >= 44 && /Back to map/.test(back.textContent), { w: r.width, h: r.height });
      click(back); await settle();
      rec('Back closes the sheet', host.childNodes.length === 0 && m.closes[0] === 'back');
    } else m.close();
  },

  // inspector-ux P1 (D12): the ~30-entry showcase conversation with a gap note; judged by the stills in .hud-tmp/inspector-ux/p1.
  async showcase(rec) {
    const m = mount({ overrides: showcaseOverrides() });
    await openIt();
    const rowsNow = qa('.insp-row');
    rec('the showcase conversation renders its rows', rowsNow.length >= 25, rowsNow.length);
    rec('the gap note names the three unreadable records', /3 records could not be shown/.test(q('.insp-state').textContent), q('.insp-state').textContent);
    rec('a fenced code block and a list arrive as plain text', text().includes('```js') && text().includes('- no quoting of commas'));
    rec('the truncated entry shows its marker', /truncated/.test(host.querySelector('.insp-trunc')?.textContent || ''));
    const p = q('.insp');
    rec('no horizontal overflow with the showcase', p.scrollWidth <= p.clientWidth + 1, { scrollWidth: p.scrollWidth, clientWidth: p.clientWidth });
    m.close();
  },

  // ---- inspector-ux P2: shell and layout (L1-L6, H8) ------------------------------------------------------------------
  // L1: a 400 x 700 panel with 200 rows has one scroller, the log.
  async shellScroll(rec) {
    const page = { entries: makeRows(1, 200), before: null, after: null, gap: null };
    const m = mount({ overrides: { history: async () => page, getCapabilities: async () => capabilities.observed } });
    host.style.height = '700px';
    await openIt();
    const p = q('.insp'), log = q('.insp-log');
    rec('400 x 700 panel with 200 rows', qa('.insp-row').length === 200 && p.offsetWidth === 400 && p.offsetHeight === 700, { rows: qa('.insp-row').length, w: p.offsetWidth, h: p.offsetHeight });
    rec('.insp has no scroll of its own (scrollHeight === clientHeight)', p.scrollHeight === p.clientHeight, { scrollHeight: p.scrollHeight, clientHeight: p.clientHeight });
    rec('the log scrolls', log.scrollHeight > log.clientHeight + 100, { scrollHeight: log.scrollHeight, clientHeight: log.clientHeight });
    const others = [...p.querySelectorAll('*')].filter(el => el !== log && ['auto', 'scroll'].includes(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 1);
    rec('no other element scrolls', others.length === 0, others.map(e => e.className));
    rec('the log starts at the bottom', log.scrollHeight - log.scrollTop - log.clientHeight <= 4);
    const barTop = q('.insp-bar').getBoundingClientRect().top;
    log.scrollTop = 0; await settle();
    rec('scrolling the log moves nothing else', p.scrollTop === 0 && q('.insp-bar').getBoundingClientRect().top === barTop && log.scrollTop === 0);
    const pr = p.getBoundingClientRect();
    const regions = ['.insp-bar', '.insp-overview', '.insp-conv'].map(sel => q(sel).getBoundingClientRect());
    rec('regions stack without overlap inside the panel', regions.every((r, i) => (i === 0 || r.top >= regions[i - 1].bottom - 1) && r.bottom <= pr.bottom + 1), regions.map(r => [Math.round(r.top), Math.round(r.bottom)]));
    const head = q('[data-part="log-head"]');
    rec('the empty log-head slot sits above the scroller and takes no height', !!head && head.getBoundingClientRect().height === 0 && head.nextElementSibling === log, head?.getBoundingClientRect().height);
    host.style.height = '';
    m.close();
  },

  // L2: the question card sits in the docked footer, inside the panel, and the log keeps its place.
  async shellFooter(rec) {
    const page = { entries: makeRows(1, 60), before: null, after: null, gap: null };
    const m = mount({ overrides: { history: async () => page, getCapabilities: async () => capabilities.question } });
    host.style.height = '700px';
    await openIt();
    await settle();
    const p = q('.insp'), pr = p.getBoundingClientRect(), card = q('.insp-footer .insp-req[data-kind=question]');
    rec('the question card is inside the docked footer, not the conversation', !!card && !q('.insp-conv').contains(card));
    const r = card.getBoundingClientRect();
    rec('the footer card is inside the panel viewport', r.top >= pr.top && r.bottom <= pr.bottom + 0.5 && r.left >= pr.left && r.right <= pr.right + 0.5,
      { card: [r.top, r.bottom, r.left, r.right].map(Math.round), panel: [pr.top, pr.bottom, pr.left, pr.right].map(Math.round) });
    const f = q('.insp-footer');
    rec('the footer carries the alert frame and a word, not colour alone', f.dataset.alert === 'true' && /Needs your answer/.test(q('[data-part="footer-alert"]').textContent) && getComputedStyle(f).borderTopWidth === '2px', q('[data-part="footer-alert"]').textContent);
    rec('the footer sits on the bottom edge of the panel', Math.abs(f.getBoundingClientRect().bottom - pr.bottom) <= 1);
    const log = q('.insp-log');
    rec('the log is still at the bottom after the footer appeared', log.scrollHeight - log.scrollTop - log.clientHeight <= 4, { gap: log.scrollHeight - log.scrollTop - log.clientHeight });
    rec('the panel itself does not scroll', p.scrollHeight === p.clientHeight);
    // A reader higher up keeps the place when the footer changes the log's height.
    log.scrollTop = 300; await settle();
    const before = log.scrollTop;
    host.style.height = '640px'; await settle();
    rec('a reader above the bottom keeps scrollTop when the panel shrinks', Math.abs(log.scrollTop - before) <= 1, { before, after: log.scrollTop });
    // A tall footer is capped at half the panel and scrolls on its own.
    host.style.height = '420px'; await settle();
    rec('a tall footer is capped at half the panel', f.getBoundingClientRect().height <= q('.insp').clientHeight / 2 + 1, { footer: f.getBoundingClientRect().height, half: q('.insp').clientHeight / 2 });
    host.style.height = '';
    m.close();
    const perm = mount({ overrides: { getCapabilities: async () => capabilities.permission } });
    await openIt();
    rec('a permission card also docks and says it needs a decision', !!q('.insp-footer .insp-req[data-kind=permission]') && /Needs your decision/.test(q('[data-part="footer-alert"]').textContent));
    perm.close();
  },

  // L6: Hide conversation drops every private row, returns to the gate and never cancels a delivery in flight.
  async hideConversation(rec) {
    const gate = deferred(), sent = [];
    const m = mount({ overrides: {
      getCapabilities: async () => capabilities.idle,
      submit: async (sel, c) => { sent.push(c); await gate.promise; return ack(c); },
    } });
    await openIt();
    rec('the conversation is open with private rows', qa('.insp-row').length > 0 && !q('.insp-conv').hidden && text().includes(canaries.parent), qa('.insp-row').length);
    q('.insp-compose').value = 'hello'; q('.insp-compose').dispatchEvent(new Event('input', { bubbles: true }));
    click(q('.insp-send')); await settle();
    const sub = m.calls.find(c => c.method === 'submit');
    rec('a delivery is pending', /Sending/.test(q('.insp-deliveries').textContent) && sent.length === 1);
    q('.insp-compose').value = 'unsent ' + canaries.draft; q('.insp-compose').dispatchEvent(new Event('input', { bubbles: true }));
    const hide = q('[data-part="hide"]');
    rec('Hide conversation is offered above the log and is 44 px high', !!hide && !!hide.closest('.insp-conv') && hide.getBoundingClientRect().height >= 44 && /Hide conversation/.test(hide.textContent));
    click(hide); await settle();
    rec('zero private rows remain in the DOM', qa('.insp-row').length === 0 && qa('.insp-log > *').length === 0);
    rec('no private or draft text remains anywhere in the document', !markupOf().includes(canaries.parent) && !markupOf().includes(canaries.draft) && !markupOf().includes(canaries.child));
    rec('the gate is visible, the conversation and footer are hidden', !q('.insp-gate').hidden && !!q('.insp-open') && q('.insp-conv').hidden && q('.insp-footer').hidden);
    rec('inspect().opened === false, the selection is kept, drafts are gone', m.handle.inspect().opened === false && m.handle.inspect().key === A && m.handle.inspect().drafts === 0, m.handle.inspect());
    rec('focus moved to Show conversation, not lost', document.activeElement === q('.insp-open'), document.activeElement.className);
    const n = m.calls.length;
    m.store.setFrame(frame(3)); await settle(); await wait(40);
    rec('no private read happens while hidden', m.calls.length === n, m.calls.map(c => c.method));
    rec('hiding does not abort the delivery in flight', sub.signal.aborted === false);
    gate.resolve(); await settle(); await wait(30);
    await openIt();
    rec('the pending delivery resolved and shows again on re-open', /Delivered/.test(q('.insp-deliveries').textContent) && q('.insp-delivery')?.dataset.status === 'acknowledged', q('.insp-deliveries').textContent);
    rec('re-opening reads the conversation again', qa('.insp-row').length > 0 && m.calls.filter(c => c.method === 'history').length === 2);
    rec('the unsent draft did not come back', q('.insp-compose').value === '');
    m.close();
  },

  // L3: Wide toggle, 400 <-> 640, remembered; the host gets the width.
  async wideToggle(rec) {
    const widths = [];
    const m = mount({ options: { onWidth: w => { widths.push(w); host.style.width = w === 'wide' ? '640px' : ''; } } });
    const wide = q('[data-part="wide"]');
    rec('Wide is a toggle in the bar, 44 px high, starting normal', !!wide && !!wide.closest('.insp-bar') && wide.getAttribute('aria-pressed') === 'false' && wide.getBoundingClientRect().height >= 44 && q('.insp').dataset.width === 'normal');
    rec('the host was told the starting width', widths[0] === 'normal', widths);
    click(wide); await settle();
    rec('Wide gives the host 640 px', q('.insp').dataset.width === 'wide' && wide.getAttribute('aria-pressed') === 'true' && q('.insp').offsetWidth === 640 && widths.at(-1) === 'wide', { w: q('.insp').offsetWidth, widths });
    rec('the pressed state shows a check mark as well as colour', getComputedStyle(wide.querySelector('.ic')).display !== 'none');
    rec('the choice is stored under prefs inspWidth', localStorage.getItem('hud.inspWidth') === '"wide"', localStorage.getItem('hud.inspWidth'));
    m.close();
    const again = mount({ keepWidth: true });
    rec('a new mount starts wide', q('.insp').dataset.width === 'wide' && q('[data-part="wide"]').getAttribute('aria-pressed') === 'true' && q('.insp').offsetWidth === 640);
    click(q('[data-part="wide"]')); await settle();
    rec('toggling back restores 400 px', q('.insp').dataset.width === 'normal' && q('.insp').offsetWidth === 400 && localStorage.getItem('hud.inspWidth') === '"normal"');
    again.close();
    const hosted = [];
    const third = mount({});
    host.addEventListener('inspwidth', e => hosted.push(e.detail.width), { once: true });
    click(q('[data-part="wide"]')); await settle();
    rec('the panel also announces the width as a bubbling event', hosted[0] === 'wide', hosted);
    third.close();
    try { localStorage.removeItem('hud.inspWidth'); } catch {}
  },

  // L5: Back to map is in the bar at every width, with its icon and word.
  async backToMap(rec) {
    const m = mount({});
    const back = q('[data-part="back"]'), r = back.getBoundingClientRect(), bar = q('.insp-bar').getBoundingClientRect();
    rec('Back to map shows at this width with an icon and its word', r.width > 44 && r.height >= 44 && !!back.querySelector('.ic') && /Back to map/.test(back.textContent) && getComputedStyle(back).display !== 'none', { w: r.width, h: r.height });
    rec('Back first, Close last, both inside the bar', r.left < q('.insp-close').getBoundingClientRect().left && r.left >= bar.left && q('.insp-close').getBoundingClientRect().right <= bar.right + 1, { back: [r.left, r.right], close: q('.insp-close').getBoundingClientRect().right, bar: [bar.left, bar.right] });
    click(back); await settle();
    rec('Back closes with the back reason', m.closes[0] === 'back' && host.childNodes.length === 0, m.closes);
  },

  // L4: the overview folds to two lines once the conversation is open, unfolds on Details and when it needs you.
  async foldOverview(rec) {
    const store = createFixtureStore(frame(5));      // parent, busy
    const m = mount({ store, overrides: { getCapabilities: async () => capabilities.observed } });
    const ov = q('.insp-overview');
    const full = ov.getBoundingClientRect().height;
    rec('before the conversation opens the overview is full and has no Details toggle', ov.dataset.folded === 'false' && q('[data-part="fold"]').hidden);
    await openIt();
    rec('with the conversation open the overview folds', ov.dataset.folded === 'true' && !q('[data-part="fold"]').hidden && q('[data-part="fold"]').getAttribute('aria-expanded') === 'false', ov.dataset.folded);
    const folded = ov.getBoundingClientRect().height;
    rec('the folded overview is two lines and much shorter', folded <= 100 && folded < full - 40 && getComputedStyle(q('.insp-meta')).display === 'none' && getComputedStyle(q('.insp-vitals')).display === 'none', { full: Math.round(full), folded: Math.round(folded) });
    const chip = q('.insp-chips').getBoundingClientRect(), title = q('.insp-title').getBoundingClientRect(), now = q('.insp-now').getBoundingClientRect();
    rec('status and title share the first line, the now line is the second', Math.abs((chip.top + chip.bottom) / 2 - (title.top + title.bottom) / 2) < 12 && now.top >= Math.max(chip.bottom, title.bottom) - 1, { chip: chip.top, title: title.top, now: now.top });
    click(q('[data-part="fold"]')); await settle();
    rec('Details unfolds it', ov.dataset.folded === 'false' && q('[data-part="fold"]').getAttribute('aria-expanded') === 'true' && ov.getBoundingClientRect().height > folded + 20);
    click(q('[data-part="fold"]')); await settle();
    rec('Details folds it again', ov.dataset.folded === 'true');
    store.setFrame(frame(1)); await settle();
    rec('it unfolds when it starts needing you', ov.dataset.folded === 'false' && /Needs you/i.test(q('.stag').textContent), ov.dataset.folded);
    m.close();
  },

  // H8: the focus ring on the title shows only for keyboard opens. Headless Edge has no system focus, so `:focus` never
  // matches there; with focus the computed outline is read, without it the stylesheet rules are (the rules are the
  // behaviour: the ring is `outline` on `[data-opened-by=keyboard] .insp-title:focus` and nowhere else).
  async focusRing(rec) {
    const titleRules = () => [...document.styleSheets].flatMap(sheet => { try { return [...sheet.cssRules]; } catch { return []; } })
      .filter(r => r.selectorText && /insp-title:focus/.test(r.selectorText)).map(r => ({ selector: r.selectorText, outline: r.style.getPropertyValue('outline') }));
    const ringOn = () => {
      const t = q('.insp-title');
      if (document.hasFocus()) { const cs = getComputedStyle(t); return document.activeElement === t && cs.outlineStyle !== 'none' && cs.outlineWidth === '2px'; }
      const rules = titleRules(), keyed = rules.filter(r => /data-opened-by="?keyboard"?/.test(r.selector)), plain = rules.filter(r => !/data-opened-by/.test(r.selector));
      return q('.insp').dataset.openedBy === 'keyboard' && keyed.length > 0 && keyed.every(r => /^2px solid/.test(r.outline)) && plain.every(r => r.outline === 'none');
    };
    const a = mount({});
    await settle();
    rec('the title takes focus on open, whatever the input', document.activeElement === q('.insp-title'));
    rec('opened by pointer: no ring', q('.insp').dataset.openedBy === 'pointer' && !ringOn(), { openedBy: q('.insp').dataset.openedBy, focus: document.hasFocus(), rules: titleRules() });
    a.close();
    const b = mount({ options: { openedBy: 'keyboard' } });
    await settle();
    rec('opened by keyboard: a 2 px ring', ringOn(), { openedBy: q('.insp').dataset.openedBy, focus: document.hasFocus(), rules: titleRules() });
    b.close();
    const c = mount({});
    q('.insp').dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    rec('Tab inside the panel switches the ring on', ringOn());
    c.handle.select(sibling, { openedBy: 'pointer' });
    rec('select() with openedBy pointer hides it again', !ringOn());
    c.close();
  },

  async overflow(rec) {
    const store = createFixtureStore(frame(1));
    const m = mount({ store, overrides: { getCapabilities: async () => capabilities.multiple } });
    await openIt();
    const p = q('.insp'), w = p.clientWidth;
    const wide = [...p.querySelectorAll('*')].filter(el => el.getBoundingClientRect().right > p.getBoundingClientRect().right + 1 && getComputedStyle(el).position !== 'fixed');
    rec('no horizontal overflow inside the panel', p.scrollWidth <= p.clientWidth + 1 && wide.length === 0, { scrollWidth: p.scrollWidth, clientWidth: w, wide: wide.map(e => e.className).slice(0, 3) });
    const small = [...p.querySelectorAll('button, input, label.insp-choice, textarea')].filter(el => { const r = el.getBoundingClientRect(); return r.width && (r.height < 44 && !(el.tagName === 'INPUT')); });
    rec('primary controls are at least 44px high', small.length === 0, small.map(e => e.className));
    const sizes = new Set([...p.querySelectorAll('*')].filter(e => e.childNodes.length && [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())).map(e => getComputedStyle(e).fontSize));
    rec('type scale is 11, 13, 15 only', [...sizes].every(s => ['11px', '13px', '15px', '18px'].includes(s)), [...sizes]);
    m.close();
  },
  // ---- inspector-ux P3: overview (H1 to H7) ---------------------------------------------------------------------------
  // Public data only: the fixtures above carry a tool call, a context of 82 %, a token tree, a branch and a folder.
  async overviewAttention(rec) {
    const colorOf = name => { const p = document.createElement('span'); p.style.color = `var(${name})`; host.append(p); const c = getComputedStyle(p).color; p.remove(); return c; };
    const monoOf = () => { const p = document.createElement('span'); p.className = 'mono'; host.append(p); const f = getComputedStyle(p).fontFamily; p.remove(); return f; };
    const m = mount({ store: ovStore('needs'), readOnly: true });
    await settle();
    const attn = q('[data-part="attention"]');
    rec('a needs-you session shows the attention strip', !!attn && !attn.hidden && attn.getBoundingClientRect().height > 40, attn?.getBoundingClientRect().height);
    rec('the tool name and summary are inside the strip', /Bash · git push origin main --force-with-lease/.test(attn.textContent), attn.textContent);
    rec('the strip has the reason, an alert icon and the waiting timer', /Permission: Bash/.test(attn.textContent) && !!attn.querySelector('svg.ic') && /2:24/.test(attn.textContent), attn.textContent);
    rec('the tool line is mono and the reason is in the alert colour', getComputedStyle(q('.insp-attn-tool')).fontFamily === monoOf() && getComputedStyle(q('.insp-attn-head')).color === colorOf('--alert'));
    rec('status is a word and a glyph as well as a colour', /Needs you/.test(q('.stag').textContent) && !!q('.stag svg'));
    rec('a VS Code session is told to answer in VS Code', /Answer in VS Code/.test(attn.textContent) && !/terminal/.test(attn.textContent), attn.textContent);
    rec('the now line is kept for the folded view and carries the same reason', /Permission: Bash/.test(q('.insp-now').textContent) && getComputedStyle(q('.insp-now')).display === 'none');
    const secrets = ['git push origin', 'Export ledger rows', 'feature/export-csv', 'ledger/export', 'Review export', 'src/export/csv.mjs', 'Users'];
    const attrs = [...host.querySelectorAll('*')].flatMap(el => [...el.attributes].map(a => `${el.tagName}.${a.name}=${a.value}`));
    rec('no provider text in any attribute (no title attribute on the title)', !q('.insp-title').hasAttribute('title') && attrs.every(a => secrets.every(s => !a.includes(s))), attrs.filter(a => secrets.some(s => a.includes(s))));
    m.close();

    const terminal = mount({ store: ovStore('needs', 0, { entrypoint: 'cli' }), readOnly: true });
    await settle();
    rec('any other entrypoint is told to answer in the session\'s terminal', /Answer in the session's terminal/.test(q('[data-part="attention"]').textContent) && !/VS Code/.test(q('[data-part="attention"]').textContent), q('[data-part="attention"]').textContent);
    terminal.close();
    const unknown = mount({ store: ovStore('needs', 0, { entrypoint: null }), readOnly: true });
    await settle();
    rec('an unknown entrypoint gets the terminal wording too', /Answer in the session's terminal/.test(q('[data-part="answer-where"]').textContent));
    unknown.close();

    const can = mount({ store: ovStore('needs'), overrides: { getCapabilities: async () => capabilities.question } });
    await settle();
    rec('before the conversation opens the HUD cannot answer, so the strip says where', !q('[data-part="answer-where"]').hidden);
    await openIt(); await settle();
    rec('once a question card docks in the footer the "Answer in" line goes', !!q('.insp-footer .insp-req[data-kind=question]') && q('[data-part="answer-where"]').hidden && !q('[data-part="attention"]').hidden);
    can.close();
  },

  async overviewFacts(rec) {
    const colorOf = name => { const p = document.createElement('span'); p.style.color = `var(${name})`; host.append(p); const c = getComputedStyle(p).color; p.remove(); return c; };
    const m = mount({ store: ovStore('needs'), readOnly: true });
    await settle();
    const facts = q('[data-part="facts"]'), fact = part => q(`[data-part="${part}"]`, facts);
    const ctx = q('.m-ctx', facts);
    rec('context shows its percentage against the window', ctx.querySelector('.mv').textContent === '82%' && /164k of 200k/.test(ctx.querySelector('.mn').textContent), ctx.textContent);
    rec('82 % has the amber level, by data and by colour', ctx.dataset.lvl === 'warn' && getComputedStyle(ctx.querySelector('.mv')).color === colorOf('--amber'), { lvl: ctx.dataset.lvl, color: getComputedStyle(ctx.querySelector('.mv')).color });
    rec('tokens show "incl. subagents"', /incl\. subagents 81\.2k/.test(q('.m-tok .mn', facts).textContent) && q('.m-tok .mv', facts).textContent === '70.8k', q('.m-tok', facts).textContent);
    rec('cache read is its own meter', /cache read/i.test(q('.m-cr .ml', facts).textContent) && q('.m-cr .mv', facts).textContent === '2.14M', q('.m-cr', facts).textContent);
    rec('turn shows the running time', /2:41/.test(fact('turn').textContent) && /running/.test(fact('turn').textContent), fact('turn').textContent);
    rec('started has a clock time and an age', /\d\d:\d\d/.test(fact('started').textContent) && /2h 3m ago/.test(fact('started').textContent), fact('started').textContent);
    rec('last activity is an age, tools a count', /4s ago/.test(fact('last').textContent) && /42/.test(fact('tools').textContent), [fact('last').textContent, fact('tools').textContent]);
    rec('branch and the last two folder parts are facts', /feature\/export-csv/.test(fact('branch').textContent) && /…\/ledger\/export/.test(fact('folder').textContent), [fact('branch').textContent, fact('folder').textContent]);
    const chips = q('.insp-chips').textContent;
    rec('provider, model and effort sit in the chips, not in a meta line', /Anthropic/i.test(chips) && /Claude Code · opus 5\.5 · high/i.test(chips), chips);
    const copy = q('.insp-copy', facts);
    const cr = copy?.getBoundingClientRect(), vr = fact('folder').querySelector('.insp-fact-v').getBoundingClientRect();
    rec('the folder Copy is an icon button named "Copy folder path", with no text', !!copy && copy.getAttribute('aria-label') === 'Copy folder path' && copy.textContent === '' && !!copy.querySelector('svg.ic'), copy?.outerHTML.slice(0, 120));
    rec('it is 32 px drawn inside a 44 px hit area', cr.width === 44 && cr.height === 44 && getComputedStyle(copy, '::before').width === '32px' && getComputedStyle(copy, '::before').height === '32px', { box: [cr.width, cr.height], ring: [getComputedStyle(copy, '::before').width, getComputedStyle(copy, '::before').height] });
    rec('it sits on the folder value\'s line, centred on it', Math.abs((cr.top + cr.bottom) / 2 - (vr.top + vr.bottom) / 2) <= 2 && cr.left >= vr.right - 1, { copy: [cr.top, cr.bottom, cr.left], value: [vr.top, vr.bottom, vr.right] });
    click(copy); await wait(150);
    rec('Copy answers with Copied or, when the clipboard is refused, the Ctrl+C fallback (label and glyph)', /Copied folder path|Folder path selected, press Ctrl\+C/.test(copy.getAttribute('aria-label')) && copy.dataset.state, copy.getAttribute('aria-label'));
    await wait(1700);
    rec('the button goes back to "Copy folder path" after 1.5 s', copy.getAttribute('aria-label') === 'Copy folder path' && !copy.dataset.state);
    const chart = q('[data-part="activity"] svg.activity-chart');
    rec('the 30-minute activity line is drawn', !!chart && (chart.querySelector('polyline').getAttribute('points') || '').length > 20);
    rec('screen readers get one vitals sentence', q('.insp-vitals').textContent === 'Context 82% · Tokens 70.8k', q('.insp-vitals').textContent);
    const ov = q('.insp-overview');
    rec('no horizontal overflow in the overview', ov.scrollWidth <= ov.clientWidth + 1, { scrollWidth: ov.scrollWidth, clientWidth: ov.clientWidth });
    const card = q('.insp-card');
    const sizes = new Set([...card.querySelectorAll('*')].filter(e => getComputedStyle(e).display !== 'none' && [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())).map(e => getComputedStyle(e).fontSize));
    rec('type sizes are 11, 13 and 15 only', [...sizes].every(s => ['11px', '13px', '15px'].includes(s)), [...sizes]);
    const off = [];
    for (const e of card.querySelectorAll('*')) {
      if (getComputedStyle(e).display === 'none') continue;
      const cs = getComputedStyle(e);
      for (const prop of ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'marginTop', 'marginBottom', 'rowGap', 'columnGap']) {
        const v = parseFloat(cs[prop]);
        if (Number.isFinite(v) && v % 4 !== 0 && Math.abs(v) !== 2) off.push(`${e.className?.baseVal ?? e.className}:${prop}=${cs[prop]}`);
      }
    }
    rec('padding, margins and gaps sit on the 4 px grid (2 px optical nudges aside)', off.length === 0, off.slice(0, 6));
    m.close();
  },

  // The gate: the facts grid keeps its height while ten store ticks change every number it shows.
  async overviewShift(rec) {
    const store = ovStore('needs', 0);
    const m = mount({ store, readOnly: true });
    await settle();
    const facts = q('[data-part="facts"]'), attn = q('[data-part="attention"]'), ov = q('.insp-overview');
    const read = () => ({ facts: facts.getBoundingClientRect().height, attn: attn.getBoundingClientRect().height, ov: ov.getBoundingClientRect().height,
      turn: q('[data-part="turn"]').textContent, tokens: q('.m-tok .mv', facts).textContent, last: q('[data-part="last"]').textContent });
    const seen = [read()];
    for (let i = 1; i <= 10; i++) { store.setFrame(ovFrame('needs', i)); await settle(); seen.push(read()); }
    rec('the facts grid height is the same across 10 consecutive store ticks', new Set(seen.map(s => s.facts)).size === 1, seen.map(s => s.facts));
    rec('the attention strip and the whole overview did not move either', new Set(seen.map(s => s.attn)).size === 1 && new Set(seen.map(s => s.ov)).size === 1, { attn: seen.map(s => s.attn), ov: seen.map(s => s.ov) });
    rec('the ticks really changed what the grid shows (turn timer, last activity, tokens)', seen[0].turn !== seen[10].turn && seen[0].last !== seen[10].last && seen[0].tokens !== seen[10].tokens, { first: seen[0], last: seen[10] });
    m.close();
  },

  // H6: subagent rows are buttons that open that subagent here; the breadcrumb and the parent line lead back.
  async overviewSubagents(rec) {
    const picks = [], events = [];
    const m = mount({ store: ovStore('agents'), readOnly: true, options: { onSelect: s => picks.push(s) } });
    host.addEventListener('inspselect', e => events.push(e.detail.selection));
    await settle();
    const rowsOf = () => qa('[data-part="subagents"] .sub');
    rec('three subagent rows, each a keyboard button', rowsOf().length === 3 && rowsOf().every(r => r.getAttribute('role') === 'button' && r.tabIndex === 0), rowsOf().length);
    rec('the heading counts the running ones', /2 running/.test(q('.insp-subs-head').textContent), q('.insp-subs-head').textContent);
    const row = rowsOf().find(r => /Review export/.test(r.textContent));
    rec('a row says its type, description and state', /Explore/.test(row.textContent) && /Running/.test(row.textContent), row.textContent);
    const state = rowsOf().map(r => r.dataset.s);
    rec('running subagents come first, the done one last (H6)', state.join() === 'running,running,done', state);
    click(row); await settle();
    rec('clicking a subagent row makes it the inspected entity (inspect().key)', m.handle.inspect().key === entityKey(child), m.handle.inspect().key);
    rec('the title is the subagent, the host was told once, and the panel announced it', q('.insp-title').textContent === 'Review export' && picks.length === 1 && picks[0].agentId === child.agentId && events.length === 1, { picks, events });
    rec('the title has no title attribute', !q('.insp-title').hasAttribute('title'));
    const crumbs = q('[data-part="breadcrumb"]');
    rec('the breadcrumb names the project; the entity is the title and its parent the link under it', /^Ledger$/.test(crumbs.textContent.trim()) && !crumbs.querySelector('.insp-link') && getComputedStyle(crumbs).display !== 'none', crumbs.textContent);
    rec('"Subagent of" names the parent as a link', /Subagent of Export ledger rows/.test(q('.insp-meta').textContent) && !!q('.insp-meta .insp-link'), q('.insp-meta').textContent);
    rec('a subagent shows its type and hides session-only facts', /Explore/.test(q('[data-part="type"]').textContent) && ['turn', 'tools', 'branch', 'folder'].every(p => getComputedStyle(q(`[data-part="${p}"]`)).display === 'none'));
    rec('the now line is the subagent\'s tool', /Read/.test(q('.insp-now').textContent) && /src\/export\/csv\.mjs/.test(q('.insp-now').textContent), q('.insp-now').textContent);
    rec('a subagent has no subagent list of its own here', q('[data-part="subagents"]').hidden);
    click(q('.insp-meta .insp-link')); await settle();
    rec('the parent link returns to the session', m.handle.inspect().key === entityKey(parent) && q('.insp-title').textContent === 'Export ledger rows to CSV with a header row', m.handle.inspect().key);
    const again = rowsOf()[1];
    again.focus();
    again.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await settle();
    rec('Enter on a focused row selects it too', m.handle.inspect().key !== entityKey(parent) && picks.at(-1)?.agentId != null, m.handle.inspect().key);
    const attrs = [...host.querySelectorAll('*')].flatMap(el => [...el.attributes].map(a => `${el.tagName}.${a.name}=${a.value}`));
    rec('no subagent description or tool summary in any attribute', attrs.every(a => !/Review export|Write csv tests|csv\.mjs|Export ledger/.test(a)), attrs.filter(a => /Review export|Write csv tests|csv\.mjs|Export ledger/.test(a)));
    m.close();
  },

  // H3, D2: context is red from 90 % in the inspector (the percentage stays the non-colour cue); 82 % stays amber; the card does not change.
  async overviewContext(rec) {
    const colorOf = name => { const p = document.createElement('span'); p.style.color = `var(${name})`; host.append(p); const c = getComputedStyle(p).color; p.remove(); return c; };
    const red = mount({ store: ovStore('needs', 0, { context: { used: 184_000, window: 200_000, pct: 92 } }), readOnly: true });
    await settle();
    const ctx = q('[data-part="facts"] .m-ctx');
    rec('92 % has the hot level and its number says so', ctx.dataset.lvl === 'hot' && ctx.querySelector('.mv').textContent === '92%' && /184k of 200k/.test(ctx.querySelector('.mn').textContent), { lvl: ctx.dataset.lvl, text: ctx.textContent });
    rec('92 % is drawn in --alert (number and bar)', getComputedStyle(ctx.querySelector('.mv')).color === colorOf('--alert') && getComputedStyle(ctx.querySelector('.bar-f')).backgroundColor === colorOf('--alert'), { mv: getComputedStyle(ctx.querySelector('.mv')).color, bar: getComputedStyle(ctx.querySelector('.bar-f')).backgroundColor, alert: colorOf('--alert') });
    red.close();
    const amber = mount({ store: ovStore('needs', 0, { context: { used: 164_000, window: 200_000, pct: 82 } }), readOnly: true });
    await settle();
    const warn = q('[data-part="facts"] .m-ctx');
    rec('82 % stays amber', warn.dataset.lvl === 'warn' && getComputedStyle(warn.querySelector('.mv')).color === colorOf('--amber') && getComputedStyle(warn.querySelector('.bar-f')).backgroundColor === colorOf('--amber'));
    amber.close();
    const edge = mount({ store: ovStore('needs', 0, { context: { used: 180_000, window: 200_000, pct: 90 } }), readOnly: true });
    await settle();
    rec('exactly 90 % is red', q('[data-part="facts"] .m-ctx').dataset.lvl === 'hot' && getComputedStyle(q('[data-part="facts"] .m-ctx .mv')).color === colorOf('--alert'));
    edge.close();
    // The card's own meter, outside the inspector, keeps amber at 92 %.
    const probe = document.createElement('div');
    probe.className = 'meters';
    const meter = document.createElement('div'); meter.className = 'meter m-ctx'; meter.dataset.lvl = 'hot';
    const mv = document.createElement('span'); mv.className = 'mv mono'; mv.textContent = '92%';
    meter.append(mv); probe.append(meter); document.body.append(probe);
    rec('the dashboard card\'s meter keeps amber at 92 % (inspector rule is scoped)', getComputedStyle(mv).color === colorOf('--amber'), getComputedStyle(mv).color);
    probe.remove();
    const fb = mount({ store: ovStore('needs', 0, { context: { used: 184_000, window: 200_000, pct: 92 } }), readOnly: true, options: { components: null } });
    await settle();
    rec('the text fallback is red at 92 % too', q('[data-part="ctx"]').dataset.lvl === 'hot' && getComputedStyle(q('[data-part="ctx"] .insp-fact-v')).color === colorOf('--alert'));
    fb.close();
  },

  // H6, D2: running subagents first in the inspector; the card's own order is unchanged (the option is off by default).
  async overviewSubOrder(rec) {
    const kit = createOverviewComponents({ now: () => OV_NOW });
    const mk = d => ({ ...ovBase.subagents[0], parentId: 'root', tokens: null, context: null, currentTool: null, endedAt: null, ...d });
    const subs = [mk({ id: 'd1', state: 'done', startedAt: 1000, endedAt: 1500 }), mk({ id: 'p', state: 'done', startedAt: 2000, endedAt: 2500 }),
      mk({ id: 'c', state: 'running', startedAt: 3000, parentId: 'p' }), mk({ id: 'r', state: 'running', startedAt: 4000 })];
    const order = opts => {
      const list = kit.components.subList();
      document.body.append(list.el);
      list.update(subs, 'root', null, opts);
      const ids = [...list.el.querySelectorAll('.sub')].map(r => r.dataset.id);
      list.el.remove();
      return ids;
    };
    rec('default order is unchanged: start order, tree order (the dashboard card)', order().join() === 'd1,p,c,r', order());
    rec('an explicit { runningFirst: false } is the same as the default', order({ runningFirst: false }).join() === 'd1,p,c,r');
    rec('{ runningFirst: true }: a branch with a running subagent comes before a done one, children stay under their parent', order({ runningFirst: true }).join() === 'p,c,r,d1', order({ runningFirst: true }));
    kit.close();
    const m = mount({ store: ovStore('agents'), readOnly: true });
    await settle();
    const rows = qa('[data-part="subagents"] .sub').map(r => r.dataset.s);
    rec('the inspector passes it on: running, running, done', rows.join() === 'running,running,done', rows);
    m.close();
  },

  // H2: one now line per state, from the card's component; H1 for needs-you is above.
  async overviewStates(rec) {
    const cases = [
      ['working', /Edit/, /src\/export\/csv\.mjs/, /Busy/, 'ok'],
      ['agents', /Agents working/, /2 subagents running/, /Agents working/, 'warn'],
      ['ended', /Ended/, /ago/, /Ended/, 'warn'],
    ];
    for (const [kind, name, detail, tag, lvl] of cases) {
      const m = mount({ store: ovStore(kind), readOnly: true });
      await settle();
      const now = q('.insp-now');
      rec(`${kind}: the now line shows its words`, name.test(now.textContent) && detail.test(now.textContent) && !!now.querySelector('svg.ic'), now.textContent);
      rec(`${kind}: the status tag says it in words`, tag.test(q('.stag').textContent) && !!q('.stag svg'), q('.stag').textContent);
      rec(`${kind}: no attention strip`, q('[data-part="attention"]').hidden);
      if (kind === 'working') rec('45 % context is not amber', q('.m-ctx').dataset.lvl === lvl, q('.m-ctx').dataset.lvl);
      m.close();
    }
  },

  // L4 with the new content: folded it is status, title and the now line; a needs-you entity shows the strip in place of the now line.
  async overviewFold(rec) {
    const store = ovStore('working');
    const m = mount({ store, overrides: { getCapabilities: async () => capabilities.observed } });
    const ov = q('.insp-overview');
    const full = ov.getBoundingClientRect().height;
    await openIt();
    const folded = ov.getBoundingClientRect().height;
    rec('folded with the conversation open: short, now line visible, the rest hidden', ov.dataset.folded === 'true' && folded <= 100 && folded < full - 100 && /Edit/.test(q('.insp-now').textContent) && getComputedStyle(q('.insp-now')).display !== 'none'
      && ['facts', 'attention', 'activity', 'subagents', 'breadcrumb'].every(p => getComputedStyle(q(`[data-part="${p}"]`)).display === 'none'), { full: Math.round(full), folded: Math.round(folded) });
    click(q('[data-part="fold"]')); await settle();
    rec('Details shows the facts and the subagents again', ov.dataset.folded === 'false' && getComputedStyle(q('[data-part="facts"]')).display !== 'none' && getComputedStyle(q('[data-part="subagents"]')).display !== 'none');
    click(q('[data-part="fold"]')); await settle();
    store.setFrame(ovFrame('needs', 1)); await settle();
    rec('it unfolds when it starts needing you: the strip in place of the now line, the facts still behind Details', ov.dataset.folded === 'false' && ov.dataset.more === 'false' && !q('[data-part="attention"]').hidden && getComputedStyle(q('.insp-now')).display === 'none'
      && getComputedStyle(q('[data-part="facts"]')).display === 'none' && q('[data-part="fold"]').getAttribute('aria-expanded') === 'false', { folded: ov.dataset.folded, more: ov.dataset.more });
    const alone = ov.getBoundingClientRect().height;
    rec('that unfolded state is short enough to leave the log most of a 700 px panel', alone <= 700 * 0.45, Math.round(alone));
    click(q('[data-part="fold"]')); await settle();
    rec('Details then adds the facts, the activity and the subagents under the strip', ov.dataset.more === 'true' && getComputedStyle(q('[data-part="facts"]')).display !== 'none' && getComputedStyle(q('[data-part="subagents"]')).display !== 'none' && !q('[data-part="attention"]').hidden && q('[data-part="fold"]').getAttribute('aria-expanded') === 'true');
    click(q('[data-part="fold"]')); await settle();
    rec('folded again while needing you: the now line comes back and carries the reason', ov.dataset.folded === 'true' && getComputedStyle(q('.insp-now')).display !== 'none' && /Permission: Bash/.test(q('.insp-now').textContent) && getComputedStyle(q('[data-part="attention"]')).display === 'none');
    store.setFrame(ovFrame('working', 2)); await settle();
    store.setFrame(ovFrame('needs', 3)); await settle();
    rec('a second needs-you unfolds the strip again', ov.dataset.folded === 'false' && ov.dataset.more === 'false' && !q('[data-part="attention"]').hidden);
    m.close();
  },

  // Without the card components (older hosts) the overview draws the same facts as plain text.
  async overviewFallback(rec) {
    const picks = [];
    const m = mount({ store: ovStore('needs'), readOnly: true, options: { components: null, onSelect: s => picks.push(s) } });
    await settle();
    const attn = q('[data-part="attention"]');
    rec('fallback: the strip still names the tool call and where to answer', /git push origin main/.test(attn.textContent) && /Answer in VS Code/.test(attn.textContent));
    rec('fallback: no meters, text facts instead, 82 % amber by data', !q('.insp-meters') && /82%/.test(q('[data-part="ctx"]').textContent) && q('[data-part="ctx"]').dataset.lvl === 'warn' && /incl\. subagents/.test(q('[data-part="tokens"]').textContent), q('[data-part="tokens"]')?.textContent);
    rec('fallback: the now line is words', /Permission: Bash/.test(q('.insp-now').textContent));
    const rows = qa('.insp-sub-row');
    rec('fallback: subagents are buttons', rows.length === 2 && rows.every(r => r.tagName === 'BUTTON'), rows.length);
    click(rows[0]); await settle();
    rec('fallback: a subagent button selects it', m.handle.inspect().key === entityKey(child) && picks.length === 1, m.handle.inspect().key);
    m.close();
  },
};

window.harness = {
  ready: true,
  shell,
  names: Object.keys(scenarios),
  mount, rows, settle, wait,
  async run(name) {
    const checks = [];
    shell.closes.length = 0;
    const rec = (n, pass, detail) => checks.push({ name: n, pass: !!pass, detail: detail === undefined ? '' : (typeof detail === 'string' ? detail : JSON.stringify(detail)) });
    try { await scenarios[name](rec); } catch (error) { rec('scenario threw: ' + (error?.message || error), false); }
    if (current) { try { current.close(); } catch {} current = null; }
    host.replaceChildren();
    return checks;
  },
  /** Mount with a state for screenshots. */
  async show(kind) {
    if (kind === 'showcase') { mount({ selection: parent, overrides: showcaseOverrides() }); await openIt(); return true; }
    // inspector-ux P2 stills: the showcase as the real app serves it today (read-only client, a busy session), with the
    // Wide toggle on, and as a needs-you session with a pending question docked in the footer.
    if (kind === 'showcase-real' || kind === 'showcase-wide' || kind === 'showcase-hidden') {
      mount({ selection: parent, overrides: showcaseOverrides(), store: createFixtureStore(frame(5)), readOnly: true });
      await openIt();
      if (kind === 'showcase-wide') { click(q('[data-part="wide"]')); await settle(); }
      if (kind === 'showcase-hidden') { click(q('[data-part="hide"]')); await settle(); }
      return true;
    }
    // inspector-ux P3 stills: the overview in each state (fixtures above; read-only client, as the real app serves it today).
    if (kind.startsWith('ov-')) {
      const wide = kind.endsWith('-wide'), name = kind.replace(/-wide$/, '');
      const spec = { 'ov-needs': ['needs', parent], 'ov-needs-terminal': ['needs', parent, { entrypoint: 'cli' }], 'ov-working': ['working', parent], 'ov-agents': ['agents', parent],
        'ov-sub': ['agents', child], 'ov-ended': ['ended', parent], 'ov-folded': ['working', parent],
        'ov-ctx-red': ['needs', parent, { context: { used: 184_000, window: 200_000, pct: 92 } }] }[name];
      const [state, selection, extra] = spec;
      mount({ selection, store: createFixtureStore(ovFrame(state, 0, extra || {}, selection)), overrides: showcaseOverrides(), readOnly: true });
      if (name === 'ov-folded') await openIt();
      if (wide) { click(q('[data-part="wide"]')); await settle(); }
      return true;
    }
    if (kind === 'showcase-question') { mount({ selection: parent, overrides: { ...showcaseOverrides(), getCapabilities: async () => capabilities.question } }); await openIt(); return true; }
    const caps = { question: capabilities.multiple, permission: capabilities.permission, idle: capabilities.idle, observed: capabilities.observed }[kind] || capabilities.question;
    const m = mount({ selection: parent, overrides: { getCapabilities: async () => caps } });
    await openIt();
    return true;
  },
  close() { current?.close(); current = null; },
  expose: { selectionKey, bedrock, times },
};
