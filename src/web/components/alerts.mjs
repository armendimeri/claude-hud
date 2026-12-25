import { h, setAttr, setData, show, txt } from './dom.mjs';
import { shortReason } from './format.mjs';
import { glyph, icon } from './status.mjs';

export function createAlertComponents({ motion, timing, effects }) {
  const { since } = timing;
  const { reconcile } = effects;

  function banners(api = {}, summary = null) {
    const list = h('div', { class: 'ban-list' });
    const more = h('button', { class: 'ban-more label', type: 'button', 'aria-expanded': 'false', hidden: true });
    const warnings = h('div', { class: 'warnings', role: 'group', 'aria-label': 'Warnings', hidden: true });
    const announcement = h('span', { class: 'sr', role: 'status' });
    const el = h('div', { class: 'banners', role: 'region', 'aria-label': 'HUD alerts', hidden: true }, announcement, list, more, warnings, summary);
    const rows = new Map(), dismissed = new Set();
    const warningRows = new Map(), dismissedWarnings = new Set();
    let expanded = false, last = [], latestWarnings = [], waitingCount = 0, warningCount = 0;
    const visibility = () => {
      show(el, waitingCount > 0 || warningCount > 0 || (summary && !summary.hidden));
      const waiting = waitingCount ? `${waitingCount} ${waitingCount === 1 ? 'session needs' : 'sessions need'} you.` : '';
      const warning = warningCount ? `${warningCount} ${warningCount === 1 ? 'warning' : 'warnings'}.` : '';
      txt(announcement, [waiting, warning].filter(Boolean).join(' '));
    };
    more.addEventListener('click', () => { expanded = !expanded; updateWaiting(last); });
    function row(x) {
      const rl = h('span', { class: 'ban-rl' }), rs = h('span', { class: 'ban-rs' });   // the reason, and its short form for narrow screens
      const p = h('span', { class: 'ban-p label' }), t = h('span', { class: 'ban-t trunc' }), r = h('span', { class: 'ban-r' }, rl, rs), tm = h('span', { class: 'ban-tm' });
      let cur = x;
      const open = h('button', { class: 'ban-open', type: 'button', on: { click: () => api.jump?.(cur.id) } },
        h('span', { class: 'ban-w label' }, glyph('needs'), h('span', { text: 'Needs you' })), p, t, r, tm);
      const dismiss = h('button', { class: 'ban-x', type: 'button', 'data-tip': 'Dismiss until it asks again' }, icon('close'));
      const e = h('div', { class: 'ban cutbox' }, open, dismiss);
      dismiss.addEventListener('click', () => { dismissed.add(cur.id + ':' + cur.needsYou.since); updateWaiting(last); });
      return { el: e, set(y) {
        cur = y;
        const title = y.title || y.name || 'Untitled session';
        txt(p, y.project || ''); setData(p, 'tip', y.project || null); p.dataset.tipIf = 'trunc';
        txt(t, title); t.dataset.tip = title; t.dataset.tipIf = 'trunc';
        txt(rl, y.needsYou.reason); txt(rs, shortReason(y.needsYou.reason)); since(tm, y.needsYou.since);
        const name = [y.project, title].filter(Boolean).join(' · ');
        setAttr(open, 'aria-label', `Needs you. ${name}. ${y.needsYou.reason}. Go to session.`);
        setAttr(dismiss, 'aria-label', `Dismiss needs-you alert for ${name}`);
      } };
    }
    function updateWaiting(sessions) {
      last = sessions;
      const waiting = sessions.filter(x => x.status === 'needs-you' && x.needsYou && !dismissed.has(x.id + ':' + x.needsYou.since)).sort((a, b) => a.needsYou.since - b.needsYou.since);
      if (waiting.length < 2) expanded = false;
      const shown = expanded ? waiting : waiting.slice(0, 1);
      reconcile(list, rows, shown, x => x.id, row, (r, x) => r.set(x), !motion.rm);
      waitingCount = waiting.length;
      visibility();
      show(more, waiting.length > 1);
      txt(more, expanded ? 'Fewer' : `+${waiting.length - 1} more`);
      setAttr(more, 'aria-expanded', String(expanded));
      setAttr(more, 'aria-label', expanded ? 'Show only the longest-waiting session' : `Show all ${waiting.length} waiting sessions`);
      const first = rows.get(shown[0]?.id)?.el;
      if (first && more.parentElement !== first) first.lastElementChild.before(more);
      if (!first && more.parentElement !== el) warnings.before(more);
    }
    function warningRow(alert) {
      let current = alert;
      const project = h('span', { class: 'warning-project label trunc', 'data-tip-if': 'trunc' });
      const reason = alert.sessionId && api.jump
        ? h('button', { class: 'warning-text', type: 'button', on: { click: () => api.jump(current.sessionId, current.agentId) } })
        : h('span', { class: 'warning-text' });
      const close = h('button', { class: 'ban-x', type: 'button', on: { click: () => {
        dismissedWarnings.add(current.id);
        updateWarnings(latestWarnings);
      } } }, icon('close'));
      const row = h('div', { class: 'warning', 'data-kind': alert.kind, 'data-alert-id': alert.id },
        h('span', { class: 'warning-label label' }, icon('alert'), h('span', { text: 'Warning' })), project, reason, close);
      return { el: row, set(next) {
        current = next;
        const name = next.project || (next.sessionId ? 'Session' : 'Claude account');
        txt(project, name); setData(project, 'tip', name);
        txt(reason, next.text);
        setAttr(close, 'aria-label', `Dismiss warning: ${name}: ${next.text}`);
        if (reason.tagName === 'BUTTON') setAttr(reason, 'aria-label', `${name}: ${next.text}. Go to session.`);
      } };
    }
    function updateWarnings(alerts) {
      latestWarnings = alerts;
      const ids = new Set(alerts.map(a => a.id));
      for (const id of dismissedWarnings) if (!ids.has(id)) dismissedWarnings.delete(id);
      // The 90% context step replaces the 80% one: one fact, one row.
      const visible = alerts.filter(a => !dismissedWarnings.has(a.id) && !(a.kind === 'context' && a.id.endsWith(':80') && ids.has(a.id.slice(0, -2) + '90')));
      reconcile(warnings, warningRows, visible, a => a.id, warningRow, (row, a) => row.set(a));
      warningCount = visible.length;
      show(warnings, warningCount > 0);
      visibility();
    }
    return { el, visibility, update(sessions, alerts = []) { updateWaiting(sessions); updateWarnings(alerts); } };
  }

  function awaySummary(onChange = () => {}) {
    const metrics = [['turn-finished', 'turn finished', 'turns finished'], ['agent-done', 'agent done', 'agents done'],
      ['item-changed', 'item changed', 'items changed'], ['needs-you', 'needs-you event', 'needs-you events']];
    const counts = h('ul', { class: 'away-counts' }), needs = h('ul', { class: 'away-needs', 'aria-label': 'Needs-you events while away' });
    const title = h('h2', { class: 'label', text: 'While you were away' });
    const close = h('button', { class: 'ban-x', type: 'button', 'aria-label': 'Dismiss away summary',
      on: { click: () => { show(el, false); onChange(); } } }, icon('close'));
    const el = h('section', { class: 'away-summary', hidden: true }, h('div', { class: 'away-head' }, title, close), counts, needs);
    return { el, update(feed, since) {
      const totals = new Map(metrics.map(([key]) => [key, 0])), waiting = [];
      for (const f of feed) {
        if (f.at < since) continue;
        const key = f.kind === 'needs-you' ? f.kind : f.action;
        if (totals.has(key)) totals.set(key, totals.get(key) + 1);
        if (key === 'needs-you') waiting.push(h('li', {}, f.project ? h('b', { text: f.project + ' · ' }) : null, f.text));
      }
      counts.replaceChildren(...metrics.map(([key, one, many]) => {
        const n = totals.get(key);
        return h('li', {}, h('b', { 'data-action': key, text: n }), ' ' + (n === 1 ? one : many));
      }));
      needs.replaceChildren(...waiting);
      show(needs, waiting.length > 0);
      show(el, true); onChange();
    } };
  }

  return { banners, awaySummary };
}
