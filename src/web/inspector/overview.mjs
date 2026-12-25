// Inspector overview (inspector-ux P3). The public card of the shared inspector: breadcrumb, status and chips, title,
// the attention strip (when the session needs you), the now line, the facts grid (meters and time facts), the 30-minute
// activity line and the subagent list. Everything here comes from the public snapshot; nothing private is read.
//
//   createOverview({ components, onSelect, now, lifetime }) => { el, title, set(entity, serverTime, snapshot, opts),
//                                                                 setCanAnswer(bool), tick(), destroy() }
//
// `components` is the optional kit from `createOverviewComponents()` (the dashboard card's now line, meters, activity
// line and subagent rows, reused so one state looks the same everywhere). Without it the overview draws the same facts
// as plain text, so the harness and older hosts keep working.
//
// Provider text (titles, tool summaries, branches, folders, subagent descriptions) is written with textContent only and
// never into an attribute. The reused card components set `data-tip` tooltips from that text; `scrub()` removes them.
import { createDisplayEffects } from '../components/animation.mjs';
import { h, s, setAttr, setData, show, txt } from '../components/dom.mjs';
import { agentName, ctxLevel, fmtAge, fmtClock, fmtDur, fmtPct, fmtTok, plural, provName, shortModel } from '../components/format.mjs';
import { createLifetime } from '../components/lifetime.mjs';
import { createSessionComponents, viewStatus, vscodeHref } from '../components/sessions.mjs';
import { STATUS, icon, statusTag } from '../components/status.mjs';
import { createTiming } from '../components/timing.mjs';
import { headline, subState } from '../data/selectors.mjs';

/**
 * The reused card components, wired for the inspector: no ambient motion, its own lifetime, a clock from the store.
 * Returns `{ components, close }`; the host closes it with the panel.
 */
export function createOverviewComponents({ now }) {
  const lifetime = createLifetime();
  // A quiet stand-in for the page's motion object: the inspector does not glitch or fly rows in, and it must never
  // touch the page's `rm` / `fx` classes (the real motion object removes them when it closes).
  const motion = { rm: true, fx: false, ambient: false, listeners: new Set(), on() { return () => {}; } };
  const effects = createDisplayEffects(lifetime, motion);
  const timing = createTiming(now);
  const kit = createSessionComponents({ lifetime, motion, now, timing, effects });
  return {
    components: {
      nowLine: kit.nowLine, contextMeter: kit.contextMeter, tokenMeter: kit.tokenMeter, cacheMeter: kit.cacheMeter,
      subList: kit.subList, activityLine: timing.activityLine, tickTimers: timing.tickTimers,
    },
    close: () => lifetime.close(),
  };
}

const clockHM = ts => fmtClock(ts).slice(0, 5);
/** `…/parent/name`: the last two parts of a path, either separator. */
export function folderLabel(cwd) {
  const parts = String(cwd || '').split(/[\\/]+/).filter(Boolean);
  if (!parts.length) return '';
  return (parts.length > 2 ? '…/' : '') + parts.slice(-2).join('/');
}
/** D3: where to answer when the HUD cannot. */
export function answerWhere(entrypoint) {
  return /vscode/i.test(entrypoint || '') ? 'Answer in VS Code' : "Answer in the session's terminal";
}
/** The subagents below `rootId` (itself excluded), by parent links. */
function descendants(subs, rootId) {
  const out = [], seen = new Set([rootId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const sub of subs) if (!seen.has(sub.id) && seen.has(sub.parentId)) { seen.add(sub.id); out.push(sub); grew = true; }
  }
  return out;
}
/** Remove the card components' tooltips: they carry provider text in an attribute. */
function scrub(root) {
  for (const el of root.querySelectorAll('[data-tip], [data-tip-if]')) { el.removeAttribute('data-tip'); el.removeAttribute('data-tip-if'); }
}

export function createOverview({ components = null, onSelect = () => {}, now = null, lifetime = null } = {}) {
  let clock = 0;
  let current = null;                  // { sessionId } of the entity on show, for subagent links
  let canAnswer = false, attention = false, vscode = false;
  let copyTimer = 0;
  const delay = (fn, ms) => (lifetime?.delay ? lifetime.delay(fn, ms) : setTimeout(fn, ms));

  // Timers use the same `data-since` / `data-age` attributes as the card's, so one ticker serves both.
  const since = (el, ts) => { if (ts) { setData(el, 'since', ts); txt(el, fmtDur(clock - ts)); } else { setData(el, 'since', null); txt(el, ''); } };
  const age = (el, ts, pre = '', post = '') => {
    setData(el, 'pre', pre); setData(el, 'post', post);
    if (ts) { setData(el, 'age', ts); txt(el, pre + fmtAge(clock - ts) + post); } else { setData(el, 'age', null); txt(el, ''); }
  };

  // ---- breadcrumb and header -------------------------------------------------------------------------------------
  const crumbList = h('ol', { class: 'insp-crumb-list' });
  const crumbs = h('nav', { class: 'insp-crumbs', 'data-part': 'breadcrumb', 'aria-label': 'Breadcrumb' }, crumbList);
  const status = statusTag();
  const prov = h('span', { class: 'chip prov insp-prov' });
  const model = h('span', { class: 'chip insp-model' });
  const chips = h('div', { class: 'insp-chips' }, status.el, prov, model);
  const title = h('h2', { class: 'insp-title', tabindex: '-1' });
  const meta = h('p', { class: 'insp-meta', hidden: true });

  // ---- attention strip (H1, D3) ----------------------------------------------------------------------------------
  const attnReason = h('span', { class: 'insp-attn-reason' });
  const attnTimer = h('span', { class: 'insp-attn-timer mono' });
  const attnTool = h('p', { class: 'insp-attn-tool mono', hidden: true });
  // Opening VS Code is a navigation, but the folder is provider text: the address is built on the press, never kept in an attribute.
  let windowHref = null;
  const openWindow = () => { if (windowHref) location.assign(windowHref); };
  const whereText = h('span'), whereOpen = h('button', { class: 'insp-btn insp-attn-open', type: 'button', hidden: true, on: { click: openWindow } }, icon('window'), h('span'));
  const whereIcon = h('span', { class: 'insp-attn-icon' });
  const where = h('p', { class: 'insp-attn-where', 'data-part': 'answer-where', hidden: true }, whereIcon, whereText, whereOpen);
  const attn = h('div', { class: 'insp-attn', 'data-part': 'attention', role: 'group', 'aria-label': 'Needs your attention', hidden: true },
    h('p', { class: 'insp-attn-head' }, icon('alert'), attnReason, h('span', { class: 'insp-attn-wait' }, h('span', { class: 'label', text: 'Waiting' }), attnTimer)),
    attnTool, where);

  // ---- now line (H2) ---------------------------------------------------------------------------------------------
  const nowLine = components?.nowLine?.() ?? null;
  const nowText = h('p', { class: 'insp-now-text' });
  const nowBox = h('div', { class: 'insp-now', 'data-part': 'now' }, nowLine ? nowLine.el : nowText);

  // ---- facts grid (H3 to H5, H7) ---------------------------------------------------------------------------------
  const ctxMeter = components?.contextMeter?.(), tokMeter = components?.tokenMeter?.(), cacheMeter = components?.cacheMeter?.();
  const meters = ctxMeter && tokMeter && cacheMeter ? h('div', { class: 'meters insp-meters', 'data-part': 'meters' }, ctxMeter.el, tokMeter.el, cacheMeter.el) : null;
  function fact(part, label, { wide = false } = {}) {
    const value = h('span', { class: 'insp-fact-v mono' }), note = h('span', { class: 'insp-fact-n' });
    const dd = h('dd', { class: 'insp-fact-d' }, value, note);
    const el = h('div', { class: 'insp-fact', 'data-part': part, hidden: true }, h('dt', { class: 'label', text: label }), dd);
    if (wide) el.dataset.wide = 'true';
    return { el, dd, value, note, show: on => show(el, on) };
  }
  // Text versions of the three meters, used only when the card components are not provided.
  const fCtx = fact('ctx', 'Context'), fTok = fact('tokens', 'Tokens'), fCache = fact('cache', 'Cache read');
  const fTurn = fact('turn', 'Turn'), fStarted = fact('started', 'Started'), fLast = fact('last', 'Last activity'), fEnded = fact('ended', 'Ended'), endedLabel = fEnded.el.firstElementChild;
  const fTools = fact('tools', 'Tools'), fType = fact('type', 'Type');
  const fBranch = fact('branch', 'Branch', { wide: true }), fFolder = fact('folder', 'Folder', { wide: true });
  // A compact icon button on the folder value's line: 32 px drawn, 44 px to hit. The copy glyph follows DESIGN §5 (24 grid, 1.5 px stroke).
  const copyIcon = () => s('svg', { class: 'ic', viewBox: '0 0 24 24', 'aria-hidden': 'true', focusable: 'false' },
    s('rect', { x: 9, y: 9, width: 11, height: 11, rx: 2 }), s('path', { d: 'M15 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h3' }));
  const copyButton = h('button', { class: 'insp-copy', type: 'button', 'aria-label': 'Copy folder path', on: { click: () => copy() } }, copyIcon());
  const folderOpen = h('button', { class: 'insp-folder-open', type: 'button', 'aria-label': 'Open folder in VS Code', hidden: true, on: { click: openWindow } }, icon('window'));
  fFolder.dd.append(folderOpen, copyButton);
  let folderPath = '';
  function copy() {
    // Feedback without words on the button: the glyph becomes a check and the label says what happened, for 1.5 s.
    const done = (label, glyph) => {
      setAttr(copyButton, 'aria-label', label); setAttr(copyButton, 'data-state', glyph); copyButton.replaceChildren(glyph === 'copied' ? icon('check') : copyIcon());
      clearTimeout(copyTimer);
      copyTimer = delay(() => { setAttr(copyButton, 'aria-label', 'Copy folder path'); setAttr(copyButton, 'data-state', null); copyButton.replaceChildren(copyIcon()); }, 1500);
    };
    const select = () => {      // fall back to selecting the text so Ctrl+C works
      const range = copyButton.ownerDocument.createRange();
      range.selectNodeContents(fFolder.value);
      const sel = copyButton.ownerDocument.defaultView.getSelection();
      sel.removeAllRanges(); sel.addRange(range);
      done('Folder path selected, press Ctrl+C', 'selected');
    };
    const write = globalThis.navigator?.clipboard?.writeText;
    if (!write || !folderPath) { select(); return; }
    write.call(navigator.clipboard, folderPath).then(() => done('Copied folder path', 'copied'), select);
  }
  const factList = h('dl', { class: 'insp-fact-list' }, fCtx.el, fTok.el, fCache.el, fType.el, fTurn.el, fStarted.el, fLast.el, fEnded.el, fTools.el, fBranch.el, fFolder.el);
  const facts = h('div', { class: 'insp-facts', 'data-part': 'facts' }, ...(meters ? [meters] : []), factList);

  // ---- activity (H5) ---------------------------------------------------------------------------------------------
  const activity = components?.activityLine?.() ?? null;
  const activityBox = h('div', { class: 'insp-activity', 'data-part': 'activity', hidden: true }, h('span', { class: 'label', text: 'Output · 30 min' }), activity ? activity.el : null);

  // ---- subagents (H6) --------------------------------------------------------------------------------------------
  const subKit = components?.subList?.() ?? null;
  const subHead = h('h3', { class: 'insp-subs-head label' });
  const liteList = h('div', { class: 'insp-sub-lite' });
  const subsBox = h('section', { class: 'insp-subs', 'data-part': 'subagents', 'aria-label': 'Subagents', hidden: true }, subHead, subKit ? subKit.el : liteList);
  const pick = row => {
    const id = row?.dataset.id;
    if (id && current) onSelect({ sessionId: current.sessionId, agentId: id });
  };
  subsBox.addEventListener('click', event => pick(event.target.closest?.('.sub, .insp-sub-row')));
  subsBox.addEventListener('keydown', event => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const row = event.target.closest?.('.sub');
    if (!row || event.target !== row) return;
    event.preventDefault();
    pick(row);
  });

  const vitals = h('p', { class: 'insp-vitals mono sr' });
  const el = h('div', { class: 'insp-card', 'data-part': 'card' }, crumbs, chips, title, meta, attn, nowBox, facts, activityBox, subsBox, vitals);

  // ---- helpers that draw the keyed parts ---------------------------------------------------------------------------
  let crumbKey = '', metaKey = '';
  const link = (label, selection) => h('button', { class: 'insp-link', type: 'button', text: label, on: { click: () => onSelect(selection) } });
  function drawCrumbs(items) {
    const key = JSON.stringify(items.map(i => [i.label, !!i.selection]));
    if (key === crumbKey) return;
    crumbKey = key;
    crumbList.replaceChildren(...items.map((item, index) => {
      const li = h('li', { class: 'insp-crumb' },
        item.selection ? link(item.label, item.selection) : h('span', { class: 'insp-crumb-t', text: item.label }));
      if (index) li.prepend(h('span', { class: 'insp-crumb-sep', 'aria-hidden': 'true', text: '›' }));
      return li;
    }));
    show(crumbs, items.length > 0);
  }
  function drawMeta(parentTitle, parentSelection) {
    const key = parentSelection ? JSON.stringify(['sub', parentTitle]) : '';
    if (key === metaKey) return;
    metaKey = key;
    if (!parentSelection) { meta.replaceChildren(); show(meta, false); return; }
    meta.replaceChildren('Subagent of ', link(parentTitle, parentSelection));
    show(meta, true);
  }
  // Subagent rows are keyboard buttons: the card draws them as plain rows.
  function enableRows() {
    for (const row of subKit.el.querySelectorAll('.sub')) { setAttr(row, 'role', 'button'); setAttr(row, 'tabindex', '0'); }
  }
  function drawLite(subs) {
    liteList.replaceChildren(...subs.map(a => h('button', { class: 'insp-sub-row', type: 'button', 'data-id': a.id },
      h('span', { class: 'label', text: a.type || 'agent' }), h('span', { class: 'insp-sub-d', text: a.description || '' }),
      h('span', { class: 'insp-sub-s label', text: STATUS[subState(a)][1] }))));
  }
  function setNow(item, entity) {
    const view = entity.kind === 'sub'
      ? { status: item.state === 'running' ? 'busy' : 'ended', currentTool: item.state === 'running' ? item.currentTool : null, outcome: item.outcome, endedAt: item.endedAt, lastActivityAt: item.lastActivityAt }
      : item;
    if (nowLine) { nowLine.set(view); scrub(nowBox); return; }
    // Text fallback, the same words as the card's now line.
    const tool = view.currentTool;
    const state = entity.kind === 'sub' ? subState(item) : viewStatus(item);
    let line;
    if (view.status === 'needs-you') line = (item.needsYou?.reason || 'Needs you') + (item.needsYou?.since ? ' · ' + fmtDur(clock - item.needsYou.since) : '');
    else if (tool) line = [tool.name, tool.summary].filter(Boolean).join(' · ') + (tool.since ? ' · ' + fmtDur(clock - tool.since) : '');
    else if (state === 'agents') line = plural(item.agentsRunning, 'subagent running', 'subagents running');
    else if (state === 'busy' || state === 'running') line = 'Working between tools';
    else line = state === 'ended' || state === 'done' ? 'Finished' : entity.kind === 'sub' ? STATUS[state][1] : 'Idle';
    txt(nowText, line);
  }

  let lastState = 'ended';
  function setEmpty() {
    lastState = 'ended';
    el.dataset.empty = 'true'; setData(el, 's', 'ended');
    txt(title, 'No longer in the live snapshot'); status.set('ended', null, 'Gone');
    show(prov, false); show(model, false); show(crumbs, false); show(attn, false);
    txt(nowText, '');
    show(nowBox, false); show(facts, false); show(activityBox, false); show(subsBox, false);
    drawMeta('', null); crumbKey = ''; attention = false; el.dataset.attention = 'false';
    txt(meta, 'It may have ended or been removed.'); show(meta, true); metaKey = 'gone';
    txt(vitals, '');
  }

  function set(entity, serverTime) {
    clock = serverTime || clock;
    if (!entity) { current = null; setEmpty(); return; }
    delete el.dataset.empty;
    const { item, session, kind } = entity;
    const sub = kind === 'sub';
    current = { sessionId: session.id };
    const name = sub ? (item.description || item.type || 'Subagent') : (item.title || item.name || 'Untitled session');
    const parentName = session.title || session.name || 'Session';
    const state = sub ? subState(item) : viewStatus(item);
    lastState = state;
    setData(el, 's', sub ? (item.state === 'running' ? 'agents' : 'ended') : state);

    // breadcrumb: project > session > subagent
    const items = [];
    // The project only: the entity itself is the title right below, and a subagent's parent is the link under that title.
    if (session.project) items.push({ label: session.project });
    drawCrumbs(items);

    status.set(state);
    show(prov, true); prov.dataset.p = item.provider || 'unknown'; txt(prov, provName(item.provider));
    const chipText = [sub ? null : agentName(item.agent), shortModel(item.model || item.modelRaw) || (sub ? null : 'model unknown'), sub ? null : item.effort].filter(Boolean).join(' · ');
    txt(model, chipText); show(model, !!chipText);
    txt(title, name);
    drawMeta(parentName, sub ? { sessionId: session.id, agentId: null } : null);

    windowHref = sub ? null : vscodeHref(item);
    // attention strip
    const needs = !sub && item.status === 'needs-you';
    attention = needs; el.dataset.attention = String(needs);
    show(attn, needs);
    if (needs) {
      txt(attnReason, item.needsYou?.reason || 'Needs you');
      since(attnTimer, item.needsYou?.since);
      const tool = item.currentTool;
      const line = tool ? [tool.name, tool.summary].filter(Boolean).join(' · ') : '';
      txt(attnTool, line); show(attnTool, !!line);
      vscode = /vscode/i.test(item.entrypoint || '');
      const linked = vscode && !!windowHref;
      txt(linked ? whereOpen.lastElementChild : whereText, answerWhere(item.entrypoint));
      show(whereOpen, linked); show(whereText, !linked); show(whereIcon, !linked);
      if (!linked) whereIcon.replaceChildren(icon(vscode ? 'window' : 'terminal'));
      show(where, !canAnswer);
    }

    show(nowBox, true);
    setNow(item, entity);

    // facts
    const tokens = item.tokens, tree = sub ? null : item.tokensTree;
    const ctx = item.context;
    show(facts, true);
    if (meters) {
      ctxMeter.set(ctx); tokMeter.set(tokens, tree, headline(tree || tokens) || 1); cacheMeter.set(tokens?.cacheRead || 0, (tokens?.cacheRead || 0) + headline(tokens));
      scrub(meters);
    } else {
      fCtx.show(true); fTok.show(true); fCache.show(true);
      setData(fCtx.el, 'lvl', ctxLevel(ctx ? ctx.pct : null));
      txt(fCtx.value, fmtPct(ctx ? ctx.pct : null)); txt(fCtx.note, ctx ? `${fmtTok(ctx.used)} of ${fmtTok(ctx.window)}` : 'window unknown');
      txt(fTok.value, fmtTok(headline(tokens)));
      txt(fTok.note, tree && headline(tree) > headline(tokens) ? `incl. subagents ${fmtTok(headline(tree))}` : '');
      txt(fCache.value, fmtTok(tokens?.cacheRead || 0));
    }
    txt(vitals, `Context ${fmtPct(ctx ? ctx.pct : null)} · Tokens ${fmtTok(headline(tokens))}`);

    // Turn: running time, or how long the last one took.
    fTurn.show(!sub);
    if (!sub) {
      const turn = item.turn || {};
      if (turn.startedAt) { since(fTurn.value, turn.startedAt); txt(fTurn.note, 'running'); }
      else if (turn.lastMs != null) { since(fTurn.value, null); txt(fTurn.value, fmtDur(turn.lastMs)); txt(fTurn.note, 'last turn'); }
      else { since(fTurn.value, null); txt(fTurn.value, '—'); txt(fTurn.note, ''); }
    }
    fType.show(sub); if (sub) txt(fType.value, item.type || 'agent');
    fStarted.show(true);
    if (item.startedAt) { txt(fStarted.value, clockHM(item.startedAt)); age(fStarted.note, item.startedAt, '· ', ' ago'); }
    else { txt(fStarted.value, '—'); age(fStarted.note, null); }
    fLast.show(true);
    if (item.lastActivityAt) { age(fLast.value, item.lastActivityAt, '', ' ago'); } else { age(fLast.value, null); txt(fLast.value, '—'); }
    const ended = sub ? item.state === 'done' && item.endedAt : item.endedAt;
    fEnded.show(!!ended);
    if (ended) { txt(endedLabel, !sub || !item.outcome ? 'Ended' : item.outcome === 'asleep' ? 'Asleep since' : STATUS[item.outcome][1]); txt(fEnded.value, clockHM(ended)); age(fEnded.note, ended, '· ', ' ago'); }
    fTools.show(!sub); if (!sub) txt(fTools.value, String(item.tools ?? 0));
    fBranch.show(!sub && !!item.branch); if (!sub) txt(fBranch.value, item.branch || '');
    folderPath = !sub ? (item.cwd || '') : '';
    show(folderOpen, !!windowHref); fFolder.show(!sub && !!folderPath); if (!sub) txt(fFolder.value, folderLabel(folderPath));

    // activity line
    show(activityBox, !!activity && !sub);     // a subagent has no output history of its own
    if (activity && !sub) { activity.set(item.pulse, null); scrub(activityBox); }

    // subagents
    const subs = sub ? descendants(session.subagents || [], item.id) : (item.subagents || []);
    const running = subs.filter(a => a.state === 'running').length, failed = subs.filter(a => a.outcome === 'failed').length;
    txt(subHead, 'Subagents' + (subs.length ? ' · ' + (running ? running + ' running' : 'none running') + (failed ? ` · ${failed} failed` : '') : ''));
    show(subsBox, subs.length > 0);
    if (subKit) { subKit.update(subs, item.id, null, { runningFirst: true }); scrub(subKit.el); enableRows(); }
    else drawLite(subs);
  }

  function tick() {
    if (!el.isConnected) return;
    if (now) clock = now() || clock;
    for (const node of el.querySelectorAll('[data-since]')) txt(node, fmtDur(clock - Number(node.dataset.since)));
    for (const node of el.querySelectorAll('[data-age]')) txt(node, (node.dataset.pre || '') + fmtAge(clock - Number(node.dataset.age)) + (node.dataset.post || ''));
    components?.tickTimers?.(el);
  }

  return {
    el, title,
    set,
    setCanAnswer(value) {
      value = !!value;
      if (value === canAnswer) return;
      canAnswer = value;
      if (attention) show(where, !canAnswer);
    },
    tick,
    destroy() { clearTimeout(copyTimer); },
    /** For tests: the state word the overview last drew. */
    get state() { return lastState; },
  };
}
