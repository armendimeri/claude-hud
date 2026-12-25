// Shared session inspector (P3).
//
//   mountInspector(host, {selection, store, client, onClose, signal, ...optional}) => {select(selection), close()}
//
// Immediately renders the public header and current activity from the store. Private history and interaction are
// read only after an explicit "Show conversation" press (`open`). Provider text is only ever written with
// textContent. P7 wires this into the page; P7-01 supplies the real client.
//
// Optional additive members (P3): `getDiscreet()` / `subscribeDiscreet(fn)` close the panel and drop everything
// private when discreet turns on; `restoreFocus(selection)` lets the host focus the entity's compact row on close;
// `onSelect` is not needed because the host owns selection.
//
// Optional additive members (inspector-ux P2): `openedBy: 'keyboard'|'pointer'` (the focus ring on the title shows only
// for keyboard opens; `select(next, {openedBy})` repeats it), `onWidth(width)` called with 'normal' or 'wide' when the
// Wide toggle changes (also announced as a bubbling `inspwidth` event on the panel root; the choice is remembered in
// `prefs.inspWidth`).
//
// Optional additive members (inspector-ux P3): `components` (the card components from `createOverviewComponents()`; the
// overview draws plain text without it) and `onSelect(selection)`, called after a subagent row or breadcrumb link in the
// overview selected another entity (the panel has already switched; the root also dispatches a bubbling `inspselect`).
import { createLifetime } from '../components/lifetime.mjs';
import { h, setAttr, show, txt } from '../components/dom.mjs';
import { prefs } from '../components/preferences.mjs';
import { plural } from '../components/format.mjs';
import { icon } from '../components/status.mjs';
import { createInspectorController, keyOf, questionComplete, reasonText } from './state.mjs';
import { createOverview, createOverviewComponents } from './overview.mjs';

export { createOverviewComponents };

const WHO = { user: 'You', assistant: 'Assistant', tool: 'Tool' };
const SHEET_QUERY = '(max-width: 599px)';
const uuid = () => (globalThis.crypto?.randomUUID?.() ?? 'a-' + Math.random().toString(16).slice(2) + Date.now().toString(16));

/** Find the public entity for a selection. Compare the tuple; a subagent matches its parent and its own ID. */
export function findEntity(snapshot, selection) {
  const session = snapshot?.sessions?.find(s => s.id === selection.sessionId);
  if (!session) return null;
  if (selection.agentId == null) return { kind: 'session', session, item: session };
  const sub = (session.subagents || []).find(a => a.id === selection.agentId);
  return sub ? { kind: 'sub', session, item: sub } : null;
}

export function mountInspector(host, options) {
  const { selection, store, client, onClose = () => {}, signal: outer, getDiscreet, subscribeDiscreet, restoreFocus, onWidth, onSelect, components, backLabel = 'Back to map' } = options;
  const doc = host.ownerDocument;
  const lifetime = createLifetime();
  const controller = createInspectorController({ client, signal: lifetime.signal, onChange: schedule, catchUpMs: 5000 });
  let closed = false, renderQueued = false;
  let opener = doc.activeElement && doc.activeElement !== doc.body && !host.contains(doc.activeElement) ? doc.activeElement : null;
  let lastSignature = null;
  let lastLive = false;

  // ---- skeleton ---------------------------------------------------------------------------------------------------
  const summary = createOverview({ components, lifetime, now: () => store.getServerTime?.() ?? 0, onSelect: selectFromOverview });
  const closeButton = h('button', { class: 'insp-close', type: 'button', 'aria-label': 'Close inspector', on: { click: () => close('close') } }, icon('close'));
  const backButton = h('button', { class: 'insp-back', type: 'button', 'data-part': 'back', on: { click: () => close('back') } }, icon('back'), h('span', { text: backLabel }));
  const wideButton = h('button', { class: 'insp-wide', type: 'button', 'data-part': 'wide', 'aria-pressed': 'false',
    on: { click: () => setWidth(width === 'wide' ? 'normal' : 'wide') } }, icon('check'), h('span', { text: 'Wide' }));
  const foldButton = h('button', { class: 'insp-fold', type: 'button', 'data-part': 'fold', 'aria-expanded': 'false', hidden: true,
    on: { click: () => { if (detailsOpen) { detailsOpen = false; attentionOpen = false; } else detailsOpen = true; renderFold(); } } }, h('span', { text: 'Details' }), icon('chevron'));
  const hideButton = h('button', { class: 'insp-hide', type: 'button', 'data-part': 'hide', on: { click: () => {
    focusConversation = false;
    controller.hide();
    render();
    openButton.focus({ preventScroll: true });
  } } }, icon('eye-off'), h('span', { text: 'Hide conversation' }));
  const connection = h('p', { class: 'insp-note insp-conn', role: 'status', hidden: true });
  const openButton = h('button', { class: 'insp-btn insp-open', type: 'button', on: { click: () => {
    focusConversation = true;
    controller.open();
  } } }, 'Show conversation');
  const openNote = h('p', { class: 'insp-note', text: 'Reads this session’s private conversation on this PC.' });
  const gate = h('div', { class: 'insp-gate' }, openButton, openNote);
  const state = h('div', { class: 'insp-state', role: 'status' });
  const stateMessage = h('span');
  const reload = h('button', { class: 'insp-btn', type: 'button', hidden: true, on: { click: () => {
    focusConversation = true;
    controller.reload();
  } } });
  state.append(stateMessage, reload);
  const older = h('button', { class: 'insp-btn insp-older', type: 'button', hidden: true, on: { click: () => controller.loadOlder() } }, 'Load earlier messages');
  const logHead = h('div', { class: 'insp-log-head', 'data-part': 'log-head' });   // empty: P5 pins the Last prompt strip here
  const list = h('ol', { class: 'insp-log', role: 'log', 'aria-label': 'Conversation', tabindex: '0' });
  const latest = h('button', { class: 'insp-btn insp-latest', type: 'button', hidden: true, on: { click: () => {
    if (controller.history().detached) {
      focusConversation = true;
      controller.reload();
      return;
    }
    list.scrollTop = list.scrollHeight;
    unread = false;
    list.focus({ preventScroll: true });
    show(latest, false);
    show(historyActions, !older.hidden);
  } } }, 'Jump to latest');
  const historyActions = h('div', { class: 'insp-actions insp-history-actions' }, older, latest);
  const pairHeading = h('h3', { class: 'insp-pair-title' });
  const pairError = h('p', { class: 'insp-note insp-warn', role: 'status', hidden: true });
  const pairInput = h('input', { class: 'insp-input insp-pair-code', id: `insp-code-${uid()}`, type: 'password', required: true,
    autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', maxlength: 128 });
  const pairButton = h('button', { class: 'insp-btn insp-pair-submit', type: 'submit' }, 'Pair browser');
  const port = doc.location?.port;
  const pairCommand = `node hud.mjs operator pair${/^\d+$/.test(port) && port !== '7777' ? ` --port=${port}` : ''}`;
  const pairForm = h('form', { class: 'insp-pair', autocomplete: 'off', hidden: true, on: { submit: event => {
    event.preventDefault();
    const code = pairInput.value.trim();
    if (!code || controller.pairing?.pending) return;
    pairInput.value = '';
    controller.pair(code);
  } } }, pairHeading, h('p', { class: 'insp-note', text: 'Run this command in a terminal on this PC and paste the one-time code below.' }),
  h('code', { class: 'insp-pair-command mono', text: pairCommand }),
  h('label', { for: pairInput.id, text: 'Pairing code' }), pairInput, pairError, pairButton);
  const interaction = h('div', { class: 'insp-interaction' });
  const footerAlert = h('p', { class: 'insp-footer-alert', 'data-part': 'footer-alert', hidden: true }, icon('alert'), h('span'));
  const footer = h('div', { class: 'insp-footer', 'data-part': 'footer', hidden: true }, footerAlert, interaction);
  const convHead = h('div', { class: 'insp-conv-head', 'data-part': 'conv-head' }, h('span', { class: 'insp-spacer' }), hideButton);
  const conversation = h('section', { class: 'insp-conv', 'aria-label': 'Conversation', hidden: true }, convHead, state, historyActions, logHead, list);
  const overview = h('div', { class: 'insp-overview', 'data-part': 'overview', 'data-folded': 'false', 'data-more': 'true' }, summary.el, foldButton, connection);
  const root = h('section', { class: 'insp', 'aria-labelledby': 'insp-h-' + uid(), 'data-mode': 'side', 'data-width': 'normal',
    'data-opened-by': options.openedBy === 'keyboard' ? 'keyboard' : 'pointer' },
    h('div', { class: 'insp-bar', 'data-part': 'bar' }, backButton, h('span', { class: 'insp-spacer' }), wideButton, closeButton),
    overview, gate, pairForm, conversation, footer);
  root.setAttribute('aria-labelledby', (summary.title.id = root.getAttribute('aria-labelledby')));
  host.replaceChildren(root);

  // Wide toggle: 400 <-> 640 px, remembered. The host sets the width; the panel only reports the choice.
  let width = prefs.get('inspWidth', 'normal') === 'wide' ? 'wide' : 'normal';
  function setWidth(next, { save = true } = {}) {
    width = next === 'wide' ? 'wide' : 'normal';
    root.dataset.width = width;
    setAttr(wideButton, 'aria-pressed', String(width === 'wide'));
    if (save) prefs.set('inspWidth', width);
    try { onWidth?.(width); } catch { /* a host callback must not break the panel */ }
    root.dispatchEvent(new CustomEvent('inspwidth', { bubbles: true, detail: { width } }));
  }
  setWidth(width, { save: false });
  // Tab inside the panel is a keyboard user: show the focus ring on the title too.
  lifetime.listen(root, 'keydown', event => { if (event.key === 'Tab' && root.dataset.openedBy !== 'keyboard') root.dataset.openedBy = 'keyboard'; });

  const sheet = globalThis.matchMedia?.(SHEET_QUERY);
  const applyMode = () => { root.dataset.mode = sheet?.matches ? 'sheet' : 'side'; };
  applyMode();
  if (sheet) lifetime.listen(sheet, 'change', applyMode);

  // ---- rendering --------------------------------------------------------------------------------------------------
  function schedule() {
    if (closed || renderQueued) return;
    renderQueued = true;
    queueMicrotask(() => { renderQueued = false; if (!closed) render(); });
  }
  function live() { return (store.getConnection?.()?.status ?? 'live') === 'live'; }

  const rowEls = new Map();
  let renderedKey = null;
  let renderedRows = null;
  let unread = false;
  let focusConversation = false;
  function rowEl(row) {
    const el = h('li', { class: 'insp-row', 'data-kind': row.kind, 'data-id': row.id },
      h('span', { class: 'insp-who label', text: WHO[row.kind] || 'Message' }),
      h('span', { class: 'insp-text', text: String(row.text ?? '') }));
    if (row.truncated) el.append(h('span', { class: 'insp-trunc mono', text: '(truncated)' }));
    return el;
  }
  const atBottom = () => list.scrollHeight - list.scrollTop - list.clientHeight <= 4;
  // The footer (an interaction card) can appear or grow and shrink the log from below: a reader at the bottom stays at the
  // bottom; a reader higher up keeps their scrollTop.
  let pinned = true, lastClient = 0;
  if (typeof ResizeObserver === 'function') {
    lifetime.observeResize(list, () => {
      if (pinned && list.clientHeight !== lastClient) list.scrollTop = list.scrollHeight;
      lastClient = list.clientHeight;
    });
  }
  lifetime.listen(list, 'scroll', () => {
    pinned = atBottom();
    if (unread && atBottom()) {
      unread = false;
      show(latest, controller.history().detached); show(historyActions, !older.hidden || !latest.hidden);
    }
  }, { passive: true });
  function renderLog(rows) {
    const reset = renderedKey !== controller.key;
    if (reset) { rowEls.clear(); list.replaceChildren(); renderedKey = controller.key; unread = false; pinned = true; }
    if (!reset && renderedRows === rows) return;
    renderedRows = rows;
    const first = !list.firstChild;
    const bottom = first || atBottom();
    let anchor = null;
    for (const el of list.children) {
      if (el.offsetTop + el.offsetHeight > list.scrollTop) { anchor = { el, offset: el.offsetTop - list.scrollTop }; break; }
    }
    const lastBefore = list.lastElementChild?.dataset.id;
    const wanted = new Set(rows.map(r => r.id));
    for (const [id, el] of rowEls) if (!wanted.has(id)) { el.remove(); rowEls.delete(id); }
    let cursor = list.firstChild;
    for (const row of rows) {
      let el = rowEls.get(row.id);
      if (!el) { el = rowEl(row); rowEls.set(row.id, el); }
      if (el === cursor) cursor = cursor.nextSibling; else list.insertBefore(el, cursor);
    }
    const appended = !controller.history().detached && !!lastBefore && !!list.lastElementChild && list.lastElementChild.dataset.id !== lastBefore;
    if (bottom && (first || appended)) list.scrollTop = list.scrollHeight;
    else if (anchor && anchor.el.isConnected) list.scrollTop = anchor.el.offsetTop - anchor.offset;
    else if (anchor && controller.history().detached) list.scrollTop = list.scrollHeight;
    if (!rows.length || bottom) unread = false;
    else if (appended) unread = true;
  }

  function renderConversation() {
    const opened = controller.opened;
    const needsPair = controller.pairing;
    const pairingWasOpen = !pairForm.hidden;
    show(gate, !opened); show(conversation, opened && !needsPair); show(pairForm, !!needsPair);
    if (needsPair) {
      txt(pairHeading, needsPair.expired ? 'Pairing expired' : 'Pair this browser');
      txt(pairError, needsPair.error?.message ?? '');
      show(pairError, !!needsPair.error);
      pairInput.readOnly = needsPair.pending;
      setAttr(pairButton, 'aria-disabled', needsPair.pending ? 'true' : null);
      txt(pairButton, needsPair.pending ? 'Pairing…' : 'Pair browser');
      if (!pairingWasOpen) {
        focusConversation = false;
        renderLog([]);
        if (!doc.hidden && innerFocus()) pairInput.focus({ preventScroll: true });
      } else if (needsPair.error && doc.activeElement === pairButton) pairInput.focus({ preventScroll: true });
      return;
    }
    if (pairingWasOpen) { pairInput.value = ''; if (innerFocus()) focusConversation = true; }
    if (!opened) {
      // Hide conversation (or never opened): no private row may stay in the DOM.
      if (renderedKey !== null || rowEls.size || list.firstChild) {
        rowEls.clear(); list.replaceChildren(); renderedKey = null; renderedRows = null; unread = false;
        show(latest, false); show(older, false); show(historyActions, false); show(list, false); show(state, false);
        txt(stateMessage, ''); txt(reload, '');
      }
      return;
    }
    const hs = controller.history();
    let message = '', busy = false, retry = '';
    if (hs.status === 'loading' || hs.status === 'idle') { message = 'Loading conversation…'; busy = true; }
    else if (hs.status === 'empty') message = 'No messages yet. This conversation is empty.';
    else if (hs.status === 'error') { message = hs.error?.message || 'This conversation is unavailable.'; retry = 'Retry'; }
    else if (hs.status === 'partial') {
      const n = hs.gap?.records;
      message = hs.gap?.stale ? 'The conversation moved on while you were reading.'
        : `${n ? plural(n, 'record', 'records') : 'Some records'} could not be shown.`;
      retry = 'Load a fresh page';
    }
    if (!message && hs.earlierEvicted) { message = 'Older loaded messages left this view.'; retry = 'Load a fresh page'; }
    if (!message && hs.olderError) message = 'Could not load earlier messages. Try again.';
    if (!message && hs.newerError) message = 'Live updates paused. The HUD will retry shortly.';
    state.dataset.state = hs.status;
    txt(stateMessage, message); txt(reload, retry); show(reload, !!retry);
    setAttr(state, 'aria-busy', busy ? 'true' : null);
    show(state, !!message);
    if (!hs.before && doc.activeElement === older) focusConversation = true;
    show(older, !!hs.before);
    setAttr(older, 'aria-disabled', hs.older === 'loading' ? 'true' : null);
    txt(older, hs.older === 'loading' ? 'Loading…' : 'Load earlier messages');
    show(historyActions, !older.hidden || !latest.hidden || hs.detached);
    show(list, hs.rows.length > 0);
    renderLog(hs.rows);
    show(latest, (unread || hs.detached) && !hs.gap?.stale);
    show(historyActions, !older.hidden || !latest.hidden);
    if (focusConversation && !busy && !doc.hidden) {
      focusConversation = false;
      if (innerFocus()) (hs.rows.length ? list : retry ? reload : summary.title).focus({ preventScroll: true });
    }
  }

  // Interaction cards, keyed by turn + request + kind so a form survives re-renders and a closed request goes away.
  const cards = new Map();
  let composer = null, noticeKey = null, deliveriesEl = h('ul', { class: 'insp-deliveries', 'aria-label': 'Delivery status' }), noticesEl = h('div', { class: 'insp-notices', role: 'status' }), reasonEl = h('p', { class: 'insp-note insp-reason' });
  interaction.append(noticesEl, reasonEl, deliveriesEl);

  const actionsLive = () => live() && !controller.caps().refreshing;
  const pendingFor = (kind, requestId) => controller.deliveries().some(d =>
    (d.status === 'pending' || d.status === 'delivery-unknown') &&
    (!d.kind || (requestId ? d.requestId === requestId : d.kind === kind && d.requestId === null)));
  function command(caps, kind, requestId, payload) {
    return { actionId: uuid(), epoch: caps.epoch, revision: caps.revision, actionWindow: caps.actionWindow, kind,
      turnId: caps.activeTurnId ?? null, requestId, payload };
  }
  function innerFocus() { const a = doc.activeElement; return !a || a === doc.body || a === openButton || (root.contains(a) && !a.closest('.insp-interaction')); }

  function questionCard(caps, request) {
    const turnId = request.turnId ?? null;
    const saved = controller.getDraft(turnId, request.id, 'answer') || {};
    const value = JSON.parse(JSON.stringify(saved));
    const send = h('button', { class: 'insp-btn insp-send', type: 'button' }, 'Send answer');
    const sets = request.questions.map(q => {
      const multi = (q.maxChoices ?? 1) > 1, type = multi ? 'checkbox' : 'radio';
      const name = `q-${request.id}-${q.id}`;
      const inputs = q.choices.map(c => {
        const input = h('input', { type, name, value: c.id, id: `${name}-${c.id}` });
        input.checked = !!value[q.id]?.choiceIds?.includes(c.id);
        return { input, el: h('label', { class: 'insp-choice' }, input, h('span', { text: c.label })) };
      });
      const textarea = q.allowText ? h('textarea', { class: 'insp-input', rows: 2, 'aria-label': q.label + ' (your own answer)' }) : null;
      if (textarea) textarea.value = value[q.id]?.text || '';
      return { q, inputs, textarea, el: h('fieldset', { class: 'insp-ask' }, h('legend', { text: q.label }), inputs.map(i => i.el), textarea) };
    });
    const el = h('section', { class: 'insp-req', 'data-kind': 'question', 'data-request': request.id, role: 'group', 'aria-label': 'Question' },
      h('p', { class: 'insp-req-text', text: request.text }), sets.map(s => s.el), send);
    const read = () => Object.fromEntries(sets.map(s => [s.q.id, { choiceIds: s.inputs.filter(i => i.input.checked).map(i => i.input.value),
      ...(s.textarea && s.textarea.value.trim() ? { text: s.textarea.value } : {}) }]));
    const sync = () => {
      const answers = read();
      controller.setDraft(turnId, request.id, 'answer', Object.values(answers).some(a => a.choiceIds.length || a.text) ? answers : null);
      el.dataset.complete = String(sets.every(s => questionComplete(s.q, answers[s.q.id])));
      update();
    };
    el.addEventListener('change', sync);
    el.addEventListener('input', sync);
    for (const s of sets) if (s.textarea) s.textarea.addEventListener('keydown', e => { if (e.key !== 'Escape') e.stopPropagation(); });
    let sending = false;
    send.addEventListener('click', async () => {
      if (sending || send.disabled) return;
      sending = true; update();
      const answers = read();
      const payload = { answers: sets.map(s => ({ questionId: s.q.id, choiceIds: answers[s.q.id].choiceIds, ...(answers[s.q.id].text ? { text: answers[s.q.id].text } : {}) })) };
      try { await controller.submit(command(controller.caps().data, 'answer', request.id, payload), { label: 'Answer' }); } finally { sending = false; }
    });
    function update() {
      const answers = read();
      const complete = sets.every(s => questionComplete(s.q, answers[s.q.id]));
      const writable = actionsLive() && !sending && !pendingFor('answer', request.id);
      send.disabled = !complete || !writable;
      for (const s of sets) { s.el.disabled = !live(); }
      send.title = !live() ? 'Live actions paused while reconnecting' : !complete ? 'Choose an answer first' : '';
    }
    const focusFirst = () => { const s = sets.find(x => !questionComplete(x.q, value[x.q.id])) || sets[0]; (s.inputs[0]?.input || s.textarea)?.focus(); };
    update(); el.dataset.complete = String(sets.every(s => questionComplete(s.q, read()[s.q.id])));
    return { el, update, focusFirst };
  }

  function permissionCard(caps, request) {
    const decisions = (request.decisions || []).filter(d => caps.available.includes(d));
    const buttons = decisions.map(d => h('button', { class: 'insp-btn insp-decision', type: 'button', 'data-decision': d,
      on: { click: async () => {
        if (b.busy || buttonOf(d).disabled) return;
        b.busy = true; update();
        try { await controller.submit(command(controller.caps().data, d, request.id, { decision: d }), { label: d === 'allow-once' ? 'Allow once' : 'Deny' }); } finally { b.busy = false; }
      } } }, d === 'allow-once' ? 'Allow once' : 'Deny'));
    const b = { busy: false };
    const buttonOf = d => buttons[decisions.indexOf(d)];
    const el = h('section', { class: 'insp-req', 'data-kind': 'permission', 'data-request': request.id, role: 'group', 'aria-label': 'Permission request' },
      h('p', { class: 'insp-req-text', text: request.operation }), h('p', { class: 'insp-note', text: request.scope }),
      h('div', { class: 'insp-actions' }, buttons));
    function update() {
      const writable = actionsLive() && !b.busy && !decisions.some(d => pendingFor(d, request.id));
      for (const btn of buttons) btn.disabled = !writable;
    }
    update();
    return { el, update, focusFirst: () => buttons[0]?.focus() };
  }

  function composerCard(caps, kind) {
    const turnId = caps.activeTurnId ?? null;
    const writable0 = !!kind;
    const area = h('textarea', { class: 'insp-input insp-compose', rows: 3,
      'aria-label': kind === 'steer' ? 'Steer the current turn' : 'Send a message', placeholder: kind === 'steer' ? 'Steer the current turn' : 'Message this session' });
    const send = h('button', { class: 'insp-btn insp-send', type: 'button' }, kind === 'steer' ? 'Send steer' : 'Send');
    const el = h('section', { class: 'insp-req insp-composer', 'data-kind': kind || 'none' }, area, send);
    if (writable0) area.value = controller.getDraft(turnId, null, kind) || '';
    let sending = false;
    const submit = async () => {
      if (!writable0 || sending || send.disabled) return;
      const text = area.value;
      if (!text.trim()) return;
      sending = true; update();
      try { await controller.submit(command(controller.caps().data, kind, null, { text }), { label: kind === 'steer' ? 'Steer' : 'Message' }); } finally { sending = false; update(); }
      if (!controller.getDraft(turnId, null, kind)) area.value = '';
    };
    area.addEventListener('input', () => { controller.setDraft(turnId, null, kind, area.value); update(); });
    area.addEventListener('keydown', e => {
      if (e.isComposing) return;
      if (e.key !== 'Escape') e.stopPropagation();
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submit(); }
    });
    send.addEventListener('click', submit);
    function update() {
      area.disabled = !writable0 || !actionsLive();
      send.disabled = area.disabled || sending || !area.value.trim() || pendingFor(kind, null);
    }
    update();
    return { el, update, focusFirst: () => area.focus(), area };
  }

  function renderInteraction() {
    const opened = controller.opened;
    show(interaction, opened && !controller.pairing); show(footer, opened && !controller.pairing);
    if (!opened || controller.pairing) { clearCards(); noticesEl.replaceChildren(); deliveriesEl.replaceChildren(); setFooterAlert(null); return; }
    const cs = controller.caps();
    const caps = cs.status === 'ready' ? cs.data : null;
    // Notices (closed request, discarded draft).
    if (noticeKey !== controller.key) { noticesEl.replaceChildren(); noticeKey = controller.key; }
    for (const n of controller.takeNotices()) noticesEl.append(h('p', { class: 'insp-note insp-warn', text: n.text }));
    const want = new Map();
    const writable = !!caps?.actionWindow && !client.readOnly && (caps.available || []).some(kind => kind !== 'history');
    if (writable) {
      for (const request of caps.pending || []) {
        const k = JSON.stringify([request.turnId ?? null, request.id, request.kind, request]);
        want.set(k, () => request.kind === 'permission' ? permissionCard(caps, request) : questionCard(caps, request));
      }
      const writeKind = (caps.available || []).includes('prompt') ? 'prompt' : (caps.available || []).includes('steer') ? 'steer' : null;
      if (writeKind) want.set('composer:' + writeKind + ':' + (caps.activeTurnId ?? ''), () => composerCard(caps, writeKind));
    }
    for (const [k, c] of cards) if (!want.has(k)) { c.el.remove(); cards.delete(k); if (c === composer) composer = null; }
    let created = null;
    for (const [k, make] of want) {
      if (cards.has(k)) { cards.get(k).update(); continue; }
      const c = make();
      cards.set(k, c);
      if (!created && c.focusFirst && !k.startsWith('composer:')) created = c;
      interaction.insertBefore(c.el, reasonEl);
    }
    const reason = cs.status === 'loading' || cs.status === 'idle' ? 'Checking what this session accepts…'
      : cs.status === 'error' ? (cs.error?.message || 'Follow-up unavailable')
      : !writable ? reasonText(caps?.reason) : !live() ? REASONS_PAUSED : '';
    txt(reasonEl, reason); show(reasonEl, !!reason);
    // Delivery records for this entity only.
    deliveriesEl.replaceChildren(...controller.deliveries().map(d => h('li', { class: 'insp-delivery', 'data-status': d.status, 'data-action': d.actionId },
      h('span', { class: 'label', text: d.label }), h('span', { text: d.message }),
      ['pending', 'delivery-unknown'].includes(d.status) && !d.sending ? h('button', { class: 'insp-btn', type: 'button',
        on: { click: () => controller.check(d.actionId) } }, 'Check status') : null,
      d.status === 'delivery-unknown' && client.forgetReceipt ? h('button', { class: 'insp-btn', type: 'button',
        on: { click: () => controller.dismiss(d.actionId) } }, 'Dismiss') : null)));
    if (created && innerFocus()) created.focusFirst();
    const kinds = [...cards.values()].map(c => c.el.dataset.kind);
    setFooterAlert(kinds.includes('question') ? 'question' : kinds.includes('permission') ? 'permission' : null);
  }
  /** A question or permission card puts the alert frame and a word on the footer (status is never colour alone). */
  function setFooterAlert(kind) {
    setAttr(footer, 'data-alert', kind ? 'true' : null);
    show(footerAlert, !!kind);
    summary.setCanAnswer(!!kind);
    if (kind) txt(footerAlert.lastElementChild, kind === 'question' ? 'Needs your answer' : 'Needs your decision');
  }
  function clearCards() { for (const c of cards.values()) c.el.remove(); cards.clear(); composer = null; }
  const REASONS_PAUSED = 'Live actions paused while reconnecting';

  // Overview fold: with the conversation open the overview shrinks to status + title and the now line.
  // Three steps: folded (status, title, now line); unfolded by a needs-you alone (data-more=false: status, title and the attention
  // strip); Details (everything). Without the conversation open the overview is always whole.
  let detailsOpen = false, attentionOpen = false, wasNeeding = false;
  function renderFold() {
    const conversationOpen = controller.opened;     // pairing too: its form must be in view without scrolling
    const folded = conversationOpen && !detailsOpen && (!attentionOpen || !!controller.pairing);
    const more = !conversationOpen || detailsOpen;
    overview.dataset.folded = String(folded);
    overview.dataset.more = String(more);
    show(foldButton, conversationOpen);
    setAttr(foldButton, 'aria-expanded', String(more));
  }
  function renderHeader() {
    const snapshot = store.getSnapshot();
    const sel = controller.selection;
    const entity = sel ? findEntity(snapshot, sel) : null;
    summary.set(entity, store.getServerTime?.() ?? snapshot?.now ?? 0, snapshot);
    const needs = entity?.kind === 'session' && entity.item.status === 'needs-you';
    if (needs && !wasNeeding) attentionOpen = true;   // unfold the attention strip when it starts needing you
    if (!needs) attentionOpen = false;
    wasNeeding = needs;
    renderFold();
    const down = !live();
    show(connection, down);
    if (down) txt(connection, 'Reconnecting · showing last known state · live actions paused');
    root.dataset.entityKey = controller.key || '';
  }
  function render() {
    renderHeader(); renderConversation();
    // The footer can appear or grow and shrink the log from below: a reader at the bottom stays at the bottom.
    const stick = atBottom();
    renderInteraction();
    if (stick && controller.opened && list.scrollHeight > list.clientHeight) list.scrollTop = list.scrollHeight;
    renderFold();
  }

  // ---- public signals ---------------------------------------------------------------------------------------------
  // Refresh private state only when something that changes the capability revision moved, never on a clock tick.
  function signature() {
    const entity = controller.selection && findEntity(store.getSnapshot(), controller.selection);
    if (!entity) return 'gone';
    const i = entity.item;
    return JSON.stringify([live(), entity.kind, i.status ?? i.state, i.outcome, i.needsYou?.since, i.currentTool?.name,
      i.currentTool?.since, i.agentsRunning, i.endedAt]);
  }
  const unsubscribeStore = store.subscribe?.(() => {
    if (closed) return;
    const next = signature();
    if (next !== lastSignature) {
      const connected = live();
      const revalidate = connected && !lastLive;
      lastLive = connected;
      lastSignature = next;
      controller.refresh({ revalidate });
    }
    schedule();
  });
  lifetime.onClose(() => unsubscribeStore?.());
  const syncVisibility = () => controller.setVisible(!doc.hidden);
  lifetime.listen(doc, 'visibilitychange', syncVisibility);
  if (doc.defaultView) {
    lifetime.listen(doc.defaultView, 'pagehide', () => controller.setVisible(false));
    lifetime.listen(doc.defaultView, 'pageshow', syncVisibility);
  }

  // ---- keyboard: Escape closes the innermost panel and nothing else ----------------------------------------------
  function onKey(event) {
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    close('escape');
  }
  doc.addEventListener('keydown', onKey, { capture: true, signal: lifetime.signal });

  // ---- discreet, abort, close -------------------------------------------------------------------------------------
  const unsubscribeDiscreet = subscribeDiscreet?.(() => { if (getDiscreet?.()) close('discreet'); });
  if (unsubscribeDiscreet) lifetime.onClose(unsubscribeDiscreet);
  if (outer) {
    if (outer.aborted) queueMicrotask(() => close('signal'));
    else outer.addEventListener('abort', () => close('signal'), { once: true, signal: lifetime.signal });
  }

  function focusAfterClose(sel, key) {
    let target = null;
    if (sel && restoreFocus) { try { target = restoreFocus(sel) || null; } catch { target = null; } if (target === true) return; }
    if (!target && key) target = [...doc.querySelectorAll('[data-entity-key]')].find(el => el.dataset.entityKey === key) || null;
    if (!target && opener?.isConnected) target = opener;
    target?.focus?.();
  }
  function close(reason = 'close') {
    if (closed) return;
    closed = true;
    const sel = controller.selection, key = controller.key;
    controller.close();
    lifetime.close();
    rowEls.clear(); cards.clear(); composer = null;
    host.replaceChildren();
    if (reason !== 'signal') {
      try { onClose({ reason, selection: sel }); } finally { if (reason !== 'discreet') focusAfterClose(sel, key); }
    }
    opener = null;
  }

  // A click on a subagent row or a breadcrumb link inside the overview. The panel selects it here; the host is told through
  // the optional `onSelect` and a bubbling `inspselect` event (the Cockpit does not forward unknown options yet).
  function selectFromOverview(next) {
    if (closed || !next) return;
    api.select(next);
    try { onSelect?.(next); } catch { /* a host callback must not break the panel */ }
    root.dispatchEvent(new CustomEvent('inspselect', { bubbles: true, detail: { selection: next } }));
  }

  // ---- go ---------------------------------------------------------------------------------------------------------
  if (getDiscreet?.()) { queueMicrotask(() => close('discreet')); }
  syncVisibility();
  controller.select(selection);
  lastSignature = signature();
  lastLive = live();
  render();
  summary.title.focus({ preventScroll: true });
  lifetime.repeat(() => summary.tick(), 1000);
  lifetime.onClose(() => summary.destroy());

  const api = {
    select(next, { openedBy } = {}) {
      if (closed || !next) return;
      const changedEntity = keyOf(next) !== controller.key;
      if (changedEntity) { pairInput.value = ''; detailsOpen = false; attentionOpen = false; wasNeeding = false; }
      if (openedBy) root.dataset.openedBy = openedBy === 'keyboard' ? 'keyboard' : 'pointer';
      controller.select(next);
      lastSignature = signature();
      render();
      if (changedEntity && innerFocus()) summary.title.focus({ preventScroll: true });
    },
    close: () => close('close'),
    root,
    /** Read-only facts for tests and the host. */
    inspect: () => ({ key: controller.key, generation: controller.generation, opened: controller.opened, closed, drafts: controller.drafts.size }),
  };
  return api;
}

let counter = 0;
function uid() { return String(++counter); }
