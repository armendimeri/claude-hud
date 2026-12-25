import { h, s, setAttr, setData, show, txt } from '../components/dom.mjs';
import { agentName, fmtClock, fmtInt, fmtTok, provName, shortModel } from '../components/format.mjs';
import { createLifetime } from '../components/lifetime.mjs';
import { prefs } from '../components/preferences.mjs';
import { icon, provBadge } from '../components/status.mjs';
import { headline } from '../data/selectors.mjs';

/**
 * Usage: tokens by model over 7 days, 30 days or all time, from GET /api/usage/history (token-history P1).
 * The headline is input + output + cache write, as on the Tokens today vital; cache read is always shown apart.
 * Nothing here rides the SSE stream. On mount and on a tab change the page asks for the server's last numbers
 * (`cached=1`), draws them at once and refreshes them quietly; it also refreshes every 5 minutes while mounted.
 */
export const REFRESH_MS = 5 * 60_000;
const TOP = 5;
const ROUTE = '/api/usage/history';
export const RANGES = [
  { id: '7d', tab: '7 days', total: '7-day total', share: '7-day', span: 'the last 7 days' },
  { id: '30d', tab: '30 days', total: '30-day total', share: '30-day', span: 'the last 30 days' },
  { id: 'all', tab: 'All time', total: 'All-time total', share: 'all-time', span: 'all time' },
];
const DEFAULT_RANGE = '30d';
const rangeOf = id => RANGES.find(r => r.id === id);
// One bar per day stays readable up to about three months; a longer history is drawn by week, then by month.
const DAY_BARS_MAX = 92, WEEK_BARS_MAX = 92 * 7;
const UNITS = {
  day: { title: 'Daily', per: 'Per day', head: 'Day', current: 'today', axisNow: 'Today' },
  week: { title: 'Weekly', per: 'Per week', head: 'Week', current: 'this week', axisNow: 'This week' },
  month: { title: 'Monthly', per: 'Per month', head: 'Month', current: 'this month', axisNow: 'This month' },
};

const dayLong = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
const dayShort = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
const dayYear = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const monthYear = new Intl.DateTimeFormat('en-GB', { month: 'short', year: 'numeric' });
const asDate = key => { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d); };
const pct = (part, whole) => {
  if (!whole || !part) return '0.0%';
  const p = part / whole * 100;
  return p < 0.05 ? '<0.1%' : p.toFixed(1) + '%';
};
// Axis ticks: compact and clean ("50M", not "50.0M").
const axisTok = v => fmtTok(v).replace(/\.0+(?=[kMB]$)/, '');
function niceStep(raw) {
  if (!(raw > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(raw)), f = raw / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
}
const plural = (n, one, many) => `${fmtInt(n)} ${n === 1 ? one : many}`;
const keyOf = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
/** The words of a bar: its day, its week ("1 Dec to 7 Dec") or its month. A week outside this year says its year. */
function barLabel(unit, bar) {
  if (unit === 'day') return dayLong.format(asDate(bar.from));
  if (unit === 'month') return monthYear.format(asDate(bar.from));
  const last = (asDate(bar.to).getFullYear() === new Date().getFullYear() ? dayShort : dayYear).format(asDate(bar.to));
  return bar.from === bar.to ? last : `${dayShort.format(asDate(bar.from))} to ${last}`;
}
const axisLabel = (unit, bar) => (unit === 'month' ? monthYear : dayShort).format(asDate(bar.from));
/** Group the daily rows into calendar weeks (from Monday) or months. The first and last group can be partial. */
function groupDays(daily, unit) {
  if (unit === 'day') return daily.map(d => ({ ...d, from: d.day, to: d.day }));
  const groups = new Map();
  const add = (to, from) => { for (const k of ['input', 'output', 'cacheRead', 'cacheWrite']) to[k] = (to[k] || 0) + (from?.[k] || 0); };
  for (const d of daily) {
    const start = asDate(d.day);
    start.setDate(unit === 'month' ? 1 : start.getDate() - (start.getDay() + 6) % 7);
    const key = keyOf(start);
    let g = groups.get(key);
    if (!g) groups.set(key, g = { day: key, from: d.day, to: d.day, tokens: {}, byModel: {} });
    g.to = d.day;
    add(g.tokens, d.tokens);
    for (const [model, tokens] of Object.entries(d.byModel || {})) add(g.byModel[model] ??= {}, tokens);
  }
  return [...groups.values()];
}
let seq = 0;

/** Shape the route's response into what the page draws. Pure, so the numbers can be checked without a browser. */
export function shapeUsage(data) {
  const models = data.models || [];
  const daily = data.daily || [];
  const totals = data.totals || {};
  const total = headline(totals);
  // Two rows can share a short name (anthropic and bedrock opus): the provider then joins the label.
  // shortModel cuts ids over 16 characters ("codex-auto-revi…"); a table has room for the whole id, so keep it.
  const shortNames = models.map(m => { const n = shortModel(m.model); return !n ? m.model || 'unknown' : n.endsWith('…') ? m.model : n; });
  const count = new Map();
  for (const n of shortNames) count.set(n, (count.get(n) || 0) + 1);
  const rows = models.map((m, i) => ({
    ...m, base: shortNames[i], name: count.get(shortNames[i]) > 1 ? `${shortNames[i]} · ${provName(m.provider)}` : shortNames[i],
    headline: headline(m.tokens), slot: i < TOP ? String(i + 1) : 'other',
  }));
  const top = rows.slice(0, TOP);
  const rest = rows.slice(TOP);
  const series = top.map(r => ({ key: r.key, name: r.name, slot: r.slot }));
  if (rest.length) series.push({ key: 'other', name: rest.length === 1 ? rest[0].name : `Other (${rest.length} models)`, slot: 'other' });
  const unit = daily.length <= DAY_BARS_MAX ? 'day' : daily.length <= WEEK_BARS_MAX ? 'week' : 'month';
  const shape = d => {
    const sum = headline(d.tokens);
    const parts = top.map(r => headline(d.byModel?.[r.key]));
    if (rest.length) parts.push(Math.max(0, sum - parts.reduce((a, b) => a + b, 0)));
    // The day's top model among all models, not just the five in the chart ("Other" is never a model).
    let lead = null, leadValue = 0;
    for (const r of rows) { const v = headline(d.byModel?.[r.key]); if (v > leadValue) { lead = r; leadValue = v; } }
    return { day: d.day, from: d.from, to: d.to, tokens: d.tokens || {}, headline: sum, parts, lead };
  };
  const days = groupDays(daily, 'day').map(shape);
  const bars = unit === 'day' ? days : groupDays(daily, unit).map(shape);
  const todayRow = days.find(d => d.day === data.today) || days[days.length - 1] || { headline: 0, tokens: {} };
  const busiest = days.reduce((best, d) => (d.headline > (best?.headline ?? -1) ? d : best), null);
  const active = days.filter(d => d.headline > 0).length;
  const busiestBar = bars.reduce((best, b) => (b.headline > (best?.headline ?? -1) ? b : best), null);
  return { rows, series, days, unit, bars, busiestBar, total, totals, today: todayRow, busiest, active, top: rows[0] || null,
    average: days.length ? total / days.length : 0 };
}

export const usage = {
  mount(element, { actions }) {
    const lifetime = createLifetime();
    const uid = 'usage' + (++seq);
    const loaded = new Map();       // range id -> { data, shaped }: a tab that was open is drawn again at once
    let range = rangeOf(new URLSearchParams(location.search).get('range')) || rangeOf(prefs.get('usageRange', DEFAULT_RANGE)) || rangeOf(DEFAULT_RANGE);
    let controller = null, request = 0, data = null, shaped = null, phase = 'loading', error = '';

    // ---- frame ----------------------------------------------------------------------------------------------------
    const back = h('a', { class: 'usage-back', href: actions.dashboardUrl() },
      icon('back'), 'Dashboard');
    const stamp = h('span', { class: 'usage-stamp mono', role: 'status' });
    const refresh = h('button', { class: 'btn usage-refresh', type: 'button', text: 'Refresh' });
    const period = h('p', { class: 'usage-period' });
    const notes = h('ul', { class: 'usage-notes' });
    const stateBox = h('div', { class: 'usage-state', role: 'status' });
    const errorBox = h('div', { class: 'usage-error', role: 'alert', hidden: true });
    const discreetNote = h('p', { class: 'usage-state usage-discreet', hidden: true,
      text: 'Discreet display is on. Usage numbers and model names are hidden.' });

    // summary tiles
    const stat = (label) => {
      const value = h('div', { class: 'usage-stat-v mono' }), sub = h('div', { class: 'usage-stat-s mono' });
      return { el: h('div', { class: 'usage-stat' }, h('div', { class: 'usage-stat-l label', text: label }), value, sub), value, sub };
    };
    const stTotal = stat(range.total), stToday = stat('Today'), stAvg = stat('Daily average'), stBusy = stat('Busiest day'), stTop = stat('Top model');
    const summary = h('section', { class: 'usage-summary', 'aria-label': 'Summary' }, stTotal.el, stToday.el, stAvg.el, stBusy.el, stTop.el);

    const section = (cls, title, id, ...extra) => {
      const heading = h('h2', { class: 'pt', id, text: title });
      const head = h('header', { class: 'ph' }, heading, ...extra);
      const body = h('div', { class: 'usage-body' });
      return { el: h('section', { class: 'panel usage-sec ' + cls, 'aria-labelledby': id }, h('div', { class: 'pb cutbox' }, head, body)), body, heading };
    };

    // chart
    const legend = h('ul', { class: 'usage-legend', 'aria-label': 'Models in the chart' });
    const plot = h('div', { class: 'usage-plot' });
    const tip = h('div', { class: 'usage-tip tip-b cutbox', id: uid + '-tip', role: 'tooltip', hidden: true });
    const chartBox = h('div', { class: 'usage-chart-box' }, plot, tip);
    const chartNote = h('p', { class: 'usage-hint' });
    const chart = section('usage-chart', 'Daily tokens by model', uid + '-chart-h');
    chart.body.append(legend, chartBox, chartNote);

    // tables
    const scroller = (label, table) => h('div', { class: 'usage-scroll', role: 'region', 'aria-label': label, tabindex: '0' }, table);
    const modelBody = h('tbody'), modelFoot = h('tfoot');
    const numHead = (text, abbr) => h('th', { scope: 'col', class: 'num', ...(abbr ? { title: abbr } : {}) }, text);
    const modelCaption = h('caption', { class: 'sr' }), shareHead = numHead('Share');
    const modelTable = h('table', { class: 'usage-table usage-models-t' },
      modelCaption,
      h('thead', {}, h('tr', {}, h('th', { scope: 'col', text: 'Model' }), numHead('Total', 'input + output + cache write'), shareHead,
        numHead('Input'), numHead('Output'), numHead('Cache write'), numHead('Cache read'), h('th', { scope: 'col', text: 'Provider' }))),
      modelBody, modelFoot);
    const models = section('usage-models', 'Models', uid + '-models-h');
    models.body.append(scroller('Tokens by model', modelTable),
      h('p', { class: 'usage-hint', text: 'Total = input + output + cache write. Cache read is counted apart: it is not in the total or the share.' }));

    const dayBody = h('tbody');
    const dayCaption = h('caption', { class: 'sr' }), dayHead = h('th', { scope: 'col', text: 'Day' });
    const dayTable = h('table', { class: 'usage-table usage-days-t' },
      dayCaption,
      h('thead', {}, h('tr', {}, dayHead, numHead('Total', 'input + output + cache write'),
        numHead('Input'), numHead('Output'), numHead('Cache write'), numHead('Cache read'), h('th', { scope: 'col', text: 'Top model' }))),
      dayBody);
    const days = section('usage-days', 'Per day', uid + '-days-h');
    const dayScroller = scroller('Tokens per day', dayTable);
    days.body.append(dayScroller);

    const content = h('div', { class: 'usage-content', hidden: true }, summary, chart.el, models.el, days.el);
    const tabs = new Map(RANGES.map(r => [r.id, h('button', { class: 'usage-tab', type: 'button', role: 'tab', id: `${uid}-tab-${r.id}`,
      'data-range': r.id, 'aria-controls': uid + '-panel', text: r.tab })]));
    const tabList = h('div', { class: 'usage-tabs', role: 'tablist', 'aria-label': 'Period' }, ...tabs.values());
    const tabPanel = h('div', { class: 'usage-panel', role: 'tabpanel', id: uid + '-panel' }, period, notes, stateBox, errorBox, discreetNote, content);
    const root = h('main', { class: 'usage-page', 'aria-labelledby': uid + '-h', 'data-phase': 'loading' },
      h('div', { class: 'usage-bar' }, back, h('div', { class: 'usage-actions' }, stamp, refresh)),
      h('header', { class: 'usage-heading' }, h('h1', { id: uid + '-h', text: 'Token usage' }), tabList), tabPanel);
    element.append(root);

    // ---- navigation ---------------------------------------------------------------------------------------------
    lifetime.listen(back, 'click', event => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      actions.leaveView();
    });

    // ---- period tabs --------------------------------------------------------------------------------------------
    function drawTabs() {
      for (const [id, tab] of tabs) {
        setAttr(tab, 'aria-selected', String(id === range.id));
        setAttr(tab, 'tabindex', id === range.id ? '0' : '-1');
      }
      setAttr(tabPanel, 'aria-labelledby', tabs.get(range.id).id);
    }
    function selectRange(id) {
      if (id === range.id) return;
      range = rangeOf(id);
      prefs.set('usageRange', id);
      const url = new URL(location.href);
      url.searchParams.set('range', id);
      history.replaceState(history.state, '', url.href);
      ({ data, shaped } = loaded.get(id) || { data: null, shaped: null });
      error = '';
      phase = data ? phaseOf(shaped) : 'loading';
      focusIndex = active = -1;
      drawTabs();
      draw();
      load({ quiet: !!data });
    }
    lifetime.listen(tabList, 'click', event => { const tab = event.target.closest('[role="tab"]'); if (tab) selectRange(tab.dataset.range); });
    lifetime.listen(tabList, 'keydown', event => {
      const at = RANGES.indexOf(range), last = RANGES.length - 1;
      const to = { ArrowLeft: at ? at - 1 : last, ArrowRight: at < last ? at + 1 : 0, Home: 0, End: last }[event.key];
      if (to === undefined) return;
      event.preventDefault();
      selectRange(RANGES[to].id);
      tabs.get(range.id).focus();
    });

    // ---- loading ------------------------------------------------------------------------------------------------
    const phaseOf = u => u.total > 0 || u.totals.cacheRead > 0 ? 'ready' : 'empty';
    async function fetchRange(id, { cached, signal }) {
      const response = await fetch(`${ROUTE}?range=${id}${cached ? '&cached=1' : ''}`, { signal, headers: { accept: 'application/json' }, cache: 'no-store' });
      let body = null;
      try { body = await response.json(); } catch { body = null; }
      if (!response.ok) {
        throw new Error(body?.error || (response.status === 404 ? 'This HUD does not serve token history.' : `The HUD answered ${response.status}.`));
      }
      if (!body || !Array.isArray(body.daily) || !Array.isArray(body.models)) throw new Error('The HUD sent token history in an unexpected shape.');
      return body;
    }
    /** Fetch the other tabs once, so the first switch to them is instant too. A failure shows when the tab is opened. */
    async function prefetch() {
      for (const r of RANGES) {
        if (lifetime.signal.aborted || actions.discreet?.get()) return;
        if (loaded.has(r.id)) continue;
        try {
          const body = await fetchRange(r.id, { cached: true, signal: lifetime.signal });
          if (!loaded.has(r.id)) loaded.set(r.id, { data: body, shaped: shapeUsage(body) });
        } catch { return; }
      }
    }
    /** `fresh` (Refresh) waits for new numbers; otherwise the last ones are drawn first. `quiet` leaves the page undimmed. */
    async function load({ fresh = false, quiet = false } = {}) {
      if (lifetime.signal.aborted || actions.discreet?.get()) return;
      controller?.abort();
      const mine = ++request;
      controller = new AbortController();
      const { signal } = controller, { id } = range;
      const setBusy = on => {
        setData(root, 'busy', on ? 'true' : null);
        refresh.disabled = on;
        setAttr(refresh, 'aria-busy', on ? 'true' : null);
        txt(refresh, on ? 'Refreshing…' : 'Refresh');
      };
      setBusy(!quiet);
      if (!data) { phase = 'loading'; draw(); }
      try {
        for (let cached = !fresh; ; cached = false) {
          const body = await fetchRange(id, { cached, signal });
          if (mine !== request || lifetime.signal.aborted) return;
          data = body;
          shaped = shapeUsage(body);
          loaded.set(id, { data, shaped });
          error = '';
          phase = phaseOf(shaped);
          if (!body.stale) break;
          setBusy(false);
          draw();
        }
      } catch (e) {
        if (signal.aborted || mine !== request || lifetime.signal.aborted) return;
        error = e instanceof TypeError ? 'The HUD server did not answer.' : String(e?.message || e);
        if (!data) phase = 'error';
      } finally {
        if (mine === request && !lifetime.signal.aborted) setBusy(false);
      }
      if (mine !== request || lifetime.signal.aborted) return;
      draw();
      if (!error) void prefetch();
    }
    lifetime.listen(refresh, 'click', () => load({ fresh: true }));
    lifetime.repeat(() => load({ quiet: !!data }), REFRESH_MS);
    lifetime.onClose(() => controller?.abort());

    // ---- drawing ------------------------------------------------------------------------------------------------
    function draw() {
      const masked = !!actions.discreet?.get();
      root.dataset.phase = phase;
      root.dataset.discreet = masked ? 'on' : 'off';
      show(discreetNote, masked);
      if (masked) {
        show(content, false); show(stateBox, false); show(errorBox, false); hideTip();
        txt(period, ''); notes.replaceChildren(); txt(stamp, '');
        return;
      }
      show(stateBox, phase !== 'ready');
      txt(stateBox, phase === 'loading' ? `Loading ${range.span}…`
        : phase === 'empty' ? `No token usage in ${range.span}.`
        : phase === 'error' ? 'Token history could not be loaded.' : '');
      show(errorBox, !!error);
      errorBox.replaceChildren(...(error ? [h('span', { text: data ? `Could not refresh: ${error} The numbers below are from ${fmtClock(data.generatedAt)}.` : error }),
        h('button', { class: 'btn', type: 'button', text: 'Try again', on: { click: () => load({ fresh: true }) } })] : []));
      if (!data) { txt(period, ''); txt(stamp, ''); show(content, false); return; }
      txt(stamp, `Updated ${fmtClock(data.generatedAt)}${data.stale && !error ? ' · updating…' : ''}`);
      txt(period, `${dayYear.format(asDate(data.cutoffDay))} to ${dayYear.format(asDate(data.today))} · ${plural(data.days, 'local day', 'local days')} · Claude Code, Codex and OpenCode`);
      const missing = Object.entries(data.sources || {}).filter(([, src]) => src && src.readable === false);
      notes.replaceChildren(...missing.map(([name]) => h('li', {
        text: `No data from ${agentName(name)}: its ${name === 'opencode' ? 'database' : 'folder'} could not be read, so it adds nothing here.` })),
        ...(range.id === 'all' ? [h('li', { text: 'All time is every transcript still on this PC. Claude Code deletes old ones (cleanupPeriodDays in its settings), so earlier use can be missing.' })] : []));
      show(content, phase === 'ready');
      if (phase === 'ready') drawContent();
    }

    function drawContent() {
      const u = shaped, unit = UNITS[u.unit];
      txt(stTotal.el.firstChild, range.total);
      txt(chart.heading, `${unit.title} tokens by model`);
      txt(chartNote, `Hover or focus a ${u.unit} for its split by model. Arrow keys move between ${u.unit}s.`);
      txt(models.heading, `Models · ${range.tab}`);
      txt(modelCaption, `Tokens by model over ${range.span}, highest total first`);
      setAttr(shareHead, 'title', `share of the ${range.share} total`);
      txt(days.heading, unit.per);
      txt(dayHead, unit.head);
      txt(dayCaption, `Tokens per ${u.unit}, newest first`);
      setAttr(dayScroller, 'aria-label', `Tokens per ${u.unit}`);
      txt(stTotal.value, fmtTok(u.total));
      txt(stTotal.sub, `${fmtInt(u.total)} tokens · cache read ${fmtTok(u.totals.cacheRead)} apart`);
      txt(stToday.value, fmtTok(u.today.headline));
      txt(stToday.sub, `in ${fmtTok(u.today.tokens.input)} · out ${fmtTok(u.today.tokens.output)} · write ${fmtTok(u.today.tokens.cacheWrite)} · cache read ${fmtTok(u.today.tokens.cacheRead)} apart`);
      txt(stAvg.value, fmtTok(u.average));
      txt(stAvg.sub, `per day over ${plural(u.days.length, 'day', 'days')} · ${u.active} with usage`);
      txt(stBusy.value, u.busiest && u.busiest.headline > 0 ? fmtTok(u.busiest.headline) : '—');
      txt(stBusy.sub, u.busiest && u.busiest.headline > 0 ? dayLong.format(asDate(u.busiest.day)) : 'no usage yet');
      txt(stTop.value, u.top ? u.top.base : '—');   // the provider is on the line below
      txt(stTop.sub, u.top ? `${provName(u.top.provider)} · ${fmtTok(u.top.headline)} · ${pct(u.top.headline, u.total)} of the total` : '');
      for (const t of [stTotal, stToday, stAvg, stBusy, stTop]) { setAttr(t.sub, 'title', t.sub.textContent); setAttr(t.value, 'title', t.value.textContent); }

      legend.replaceChildren(...u.series.map(sr => h('li', {}, h('span', { class: 'usage-key', 'data-slot': sr.slot, 'aria-hidden': 'true' }), h('span', { text: sr.name }))));
      drawChart();

      modelBody.replaceChildren(...u.rows.map(r => {
        const badge = provBadge();
        badge.set(r.provider, r.model);
        const name = h('th', { scope: 'row' }, h('div', { class: 'usage-model' },
          h('span', { class: 'usage-key', 'data-slot': r.slot, 'aria-hidden': 'true' }),
          h('span', { class: 'usage-model-n' }, h('span', { text: r.name }),
            r.model && r.model !== r.name ? h('span', { class: 'usage-model-id mono', text: r.model }) : null)));
        return h('tr', { 'data-key': r.key }, name,
          h('td', { class: 'num mono usage-strong', text: fmtInt(r.headline) }), h('td', { class: 'num mono', text: pct(r.headline, u.total) }),
          ...[r.tokens.input, r.tokens.output, r.tokens.cacheWrite, r.tokens.cacheRead].map(v => h('td', { class: 'num mono', text: fmtInt(v) })),
          h('td', {}, badge.el));
      }));
      modelFoot.replaceChildren(h('tr', {}, h('th', { scope: 'row', text: plural(u.rows.length, 'model', 'models') }),
        h('td', { class: 'num mono usage-strong', text: fmtInt(u.total) }), h('td', { class: 'num mono', text: u.total ? '100.0%' : '0.0%' }),
        ...[u.totals.input, u.totals.output, u.totals.cacheWrite, u.totals.cacheRead].map(v => h('td', { class: 'num mono', text: fmtInt(v) })), h('td')));

      dayBody.replaceChildren(...[...u.bars].reverse().map((d, i) => {
        const lead = d.lead;
        return h('tr', { 'data-day': d.day, 'data-empty': d.headline > 0 ? null : 'true' },
          h('th', { scope: 'row', class: 'mono' }, barLabel(u.unit, d), i === 0 ? h('span', { class: 'usage-today', text: ' · ' + unit.current }) : null),
          h('td', { class: 'num mono usage-strong', text: fmtInt(d.headline) }),
          ...[d.tokens.input, d.tokens.output, d.tokens.cacheWrite, d.tokens.cacheRead].map(v => h('td', { class: 'num mono', text: fmtInt(v) })),
          h('td', {}, lead ? h('div', { class: 'usage-lead' }, h('span', { class: 'usage-key', 'data-slot': lead.slot, 'aria-hidden': 'true' }), h('span', { text: lead.name })) : h('span', { class: 'usage-dim', text: '—' })));
      }));
    }

    // ---- chart ----------------------------------------------------------------------------------------------------
    let cols = [], active = -1, focusIndex = -1, lastWidth = 0;
    function drawChart() {
      const u = shaped;
      const width = Math.max(260, Math.floor(plot.clientWidth || chartBox.clientWidth || 600));
      lastWidth = width;
      const narrow = width < 560;
      const height = narrow ? 200 : 260;
      const m = { l: 44, r: 4, t: 12, b: 24 };
      const pw = width - m.l - m.r, ph = height - m.t - m.b;
      const n = u.bars.length || 1;
      const band = pw / n;
      const barW = Math.max(2, Math.min(24, band - 2));
      const max = Math.max(0, ...u.bars.map(d => d.headline));
      const step = niceStep(max / 4);
      const yMax = max > 0 ? Math.ceil(max / step) * step : 1;
      const y = v => m.t + ph - (v / yMax) * ph;

      const svg = s('svg', { class: 'usage-svg', width, height, viewBox: `0 0 ${width} ${height}`, role: 'group',
        'aria-labelledby': uid + '-chart-h', 'aria-describedby': uid + '-chart-d' });
      svg.append(s('desc', { id: uid + '-chart-d', text: `${n} ${UNITS[u.unit].title.toLowerCase()} bars, oldest first, each stacked by model. Busiest ${u.unit} ${u.busiestBar ? barLabel(u.unit, u.busiestBar) + ', ' + fmtTok(u.busiestBar.headline) + ' tokens' : 'none'}.` }));
      const grid = s('g', { class: 'usage-grid', 'aria-hidden': 'true' });
      for (let v = 0; v <= yMax + step / 2; v += step) {
        const yy = Math.round(y(v)) + 0.5;
        grid.append(s('line', { class: v === 0 ? 'usage-base' : 'usage-gridline', x1: m.l, x2: width - m.r, y1: yy, y2: yy }),
          s('text', { class: 'usage-tick', x: m.l - 6, y: yy + 4, 'text-anchor': 'end', text: axisTok(v) }));
        if (max === 0) break;
      }
      svg.append(grid);
      // Day labels: walk back from today so the last bar is always labelled, at least 56 px apart (an 11 px "30 Nov" is ~40 px).
      const every = Math.max(1, Math.ceil((u.unit === 'day' ? 56 : 80) / band));
      const labels = s('g', { class: 'usage-xlabels', 'aria-hidden': 'true' });
      for (let i = n - 1; i >= 0; i -= every) {
        const d = u.bars[i], now = i === n - 1;
        // The last label sits under its bar like the others, unless it would run past the edge (11 px mono: 6.7 px a character).
        const text = now ? UNITS[u.unit].axisNow : axisLabel(u.unit, d), over = now && text.length * 6.7 > band + 2 * m.r;
        labels.append(s('text', { class: 'usage-tick' + (now ? ' usage-tick-today' : ''), x: m.l + band * i + band / 2, y: height - 6,
          'text-anchor': over ? 'end' : 'middle', dx: over ? band / 2 : 0, text }));
      }
      svg.append(labels);

      const bars = s('g', { class: 'usage-bars' });
      cols = u.bars.map((d, i) => {
        const x0 = m.l + band * i, bx = x0 + (band - barW) / 2;
        const g = s('g', { class: 'usage-col', 'data-i': i, 'data-day': d.day, tabindex: '-1', role: 'img', 'aria-label': describeDay(d) });
        g.append(s('rect', { class: 'usage-hit', x: x0, y: m.t, width: band, height: ph }),
          s('rect', { class: 'usage-ring', x: x0 + 1, y: m.t, width: Math.max(1, band - 2), height: ph, rx: 2 }));
        // Segments from the baseline up; a 2 px surface gap between neighbours; a 4 px round on the top end only.
        let acc = 0;
        const shown = d.parts.map((v, k) => ({ v, k })).filter(p => p.v > 0);
        shown.forEach((p, idx) => {
          const yb = y(acc), yt = y(acc + p.v);
          acc += p.v;
          const topmost = idx === shown.length - 1;
          const gap = topmost ? 0 : 2;
          const hgt = yb - yt - gap;
          if (hgt < 0.5) return;
          const slot = u.series[p.k].slot;
          const top = yt + gap;
          if (topmost) {
            const r = Math.min(4, barW / 2, hgt);
            g.append(s('path', { class: 'usage-seg', 'data-slot': slot,
              d: `M${bx},${yb}V${top + r}Q${bx},${top} ${bx + r},${top}H${bx + barW - r}Q${bx + barW},${top} ${bx + barW},${top + r}V${yb}Z` }));
          } else g.append(s('rect', { class: 'usage-seg', 'data-slot': slot, x: bx, y: top, width: barW, height: hgt }));
        });
        g.dataset.top = String(d.headline > 0 ? y(d.headline) : m.t + ph);
        g.dataset.cx = String(x0 + band / 2);
        bars.append(g);
        return g;
      });
      svg.append(bars);
      if (focusIndex < 0 || focusIndex >= cols.length) focusIndex = cols.length - 1;
      cols.forEach((g, i) => g.setAttribute('tabindex', i === focusIndex ? '0' : '-1'));
      const hadFocus = plot.contains(document.activeElement);
      plot.replaceChildren(svg);
      if (hadFocus && cols[focusIndex]) cols[focusIndex].focus({ preventScroll: true });
      if (active >= 0 && cols[active]) showTip(active); else hideTip();
    }

    function describeDay(d) {
      const u = shaped;
      const split = d.parts.map((v, k) => ({ v, k })).filter(p => p.v > 0).sort((a, b) => b.v - a.v)
        .map(p => `${u.series[p.k].name} ${fmtTok(p.v)}`);
      return `${barLabel(u.unit, d)}${d.to === data.today ? ` (${UNITS[u.unit].current} so far)` : ''}: ${fmtTok(d.headline)} tokens` +
        (split.length ? `; ${split.join(', ')}` : '; no usage') + `; cache read ${fmtTok(d.tokens.cacheRead)} apart`;
    }

    function showTip(i) {
      const u = shaped, d = u.bars[i], g = cols[i];
      if (!d || !g) return;
      active = i;
      for (const c of cols) c.classList.toggle('on', c === g);
      const rows = d.parts.map((v, k) => ({ v, k })).filter(p => p.v > 0).sort((a, b) => b.v - a.v);
      tip.replaceChildren(
        h('div', { class: 'usage-tip-d label', text: barLabel(u.unit, d) + (d.to === data.today ? ` · ${UNITS[u.unit].current} so far` : '') }),
        h('div', { class: 'usage-tip-v mono' }, h('b', { text: fmtTok(d.headline) }), h('span', { text: ` tokens (${fmtInt(d.headline)})` })),
        rows.length ? h('ul', { class: 'usage-tip-rows' }, ...rows.map(p => h('li', {},
          h('span', { class: 'usage-line', 'data-slot': u.series[p.k].slot, 'aria-hidden': 'true' }),
          h('b', { class: 'mono', text: fmtTok(p.v) }), h('span', { class: 'usage-tip-n', text: u.series[p.k].name }),
          h('span', { class: 'usage-tip-p mono', text: pct(p.v, d.headline) })))) : h('div', { class: 'usage-tip-n', text: 'No usage' }),
        h('div', { class: 'usage-tip-c mono', text: `cache read ${fmtTok(d.tokens.cacheRead)}, counted apart` }));
      tip.hidden = false;
      const boxW = chartBox.clientWidth, tw = tip.offsetWidth, th = tip.offsetHeight;
      const cx = Number(g.dataset.cx), top = Number(g.dataset.top);
      let x = Math.max(0, Math.min(boxW - tw, cx - tw / 2));
      let yy = top - th - 8;
      if (yy < 0) {
        // Not enough room above a tall bar: sit beside it instead, on the side with more room.
        yy = 0;
        x = cx < boxW / 2 ? Math.min(boxW - tw, cx + 16) : Math.max(0, cx - 16 - tw);
      }
      tip.style.transform = `translate(${Math.round(x)}px, ${Math.round(yy)}px)`;
    }
    function hideTip() {
      active = -1;
      tip.hidden = true;
      for (const c of cols) c.classList.remove('on');
    }
    function focusCol(i) {
      if (!cols.length) return;
      focusIndex = Math.max(0, Math.min(cols.length - 1, i));
      cols.forEach((g, k) => g.setAttribute('tabindex', k === focusIndex ? '0' : '-1'));
      cols[focusIndex].focus({ preventScroll: true });
    }
    const colOf = target => target?.closest?.('.usage-col');
    lifetime.listen(plot, 'pointerover', e => { const g = colOf(e.target); if (g) showTip(Number(g.dataset.i)); });
    lifetime.listen(plot, 'pointerleave', () => { if (!plot.contains(document.activeElement)) hideTip(); else showTip(focusIndex); });
    lifetime.listen(plot, 'focusin', e => { const g = colOf(e.target); if (g) { focusIndex = Number(g.dataset.i); showTip(focusIndex); } });
    lifetime.listen(plot, 'focusout', e => { if (!plot.contains(e.relatedTarget)) hideTip(); });
    lifetime.listen(plot, 'keydown', e => {
      const g = colOf(e.target);
      if (!g) return;
      const i = Number(g.dataset.i);
      const move = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: cols.length - 1 }[e.key];
      if (move !== undefined) { e.preventDefault(); focusCol(move); }
      else if (e.key === 'Escape' && active >= 0) { e.preventDefault(); hideTip(); }
    });
    lifetime.observeResize(chartBox, () => {
      if (phase !== 'ready' || !shaped || content.hidden) return;
      const width = Math.floor(plot.clientWidth || chartBox.clientWidth);
      if (width && Math.abs(width - lastWidth) >= 1) drawChart();
    });

    // ---- discreet display -----------------------------------------------------------------------------------------
    if (actions.discreet?.subscribe) lifetime.onClose(actions.discreet.subscribe(on => { if (on) controller?.abort(); draw(); if (!on && !data) load(); }));

    drawTabs();
    draw();
    load();

    function close() {
      if (lifetime.signal.aborted) return;
      lifetime.close();
      root.remove();
    }
    return Object.assign(close, { focusView: () => back.focus({ preventScroll: true }) });
  },
};
