import { h, s, setAttr, show, txt } from '../components/dom.mjs';
import { fmtClock, fmtInt, fmtTok, provName, shortModel } from '../components/format.mjs';
import { createLifetime } from '../components/lifetime.mjs';
import { provBadge } from '../components/status.mjs';
import { headline } from '../data/selectors.mjs';

/**
 * Usage: the last 30 local days of tokens by model, read on demand from GET /api/usage/history (token-history P1).
 * The headline is input + output + cache write, as on the Tokens today vital; cache read is always shown apart.
 * Nothing here rides the SSE stream: the page fetches on mount, on Refresh and every 5 minutes while mounted.
 */
export const REFRESH_MS = 5 * 60_000;
const TOP = 5;
const ROUTE = '/api/usage/history';

const dayLong = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
const dayShort = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
const dayYear = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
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
  const days = daily.map(d => {
    const sum = headline(d.tokens);
    const parts = top.map(r => headline(d.byModel?.[r.key]));
    if (rest.length) parts.push(Math.max(0, sum - parts.reduce((a, b) => a + b, 0)));
    // The day's top model among all models, not just the five in the chart ("Other" is never a model).
    let lead = null, leadValue = 0;
    for (const r of rows) { const v = headline(d.byModel?.[r.key]); if (v > leadValue) { lead = r; leadValue = v; } }
    return { day: d.day, tokens: d.tokens || {}, headline: sum, parts, lead };
  });
  const todayRow = days.find(d => d.day === data.today) || days[days.length - 1] || { headline: 0, tokens: {} };
  const busiest = days.reduce((best, d) => (d.headline > (best?.headline ?? -1) ? d : best), null);
  const active = days.filter(d => d.headline > 0).length;
  return { rows, series, days, total, totals, today: todayRow, busiest, active, top: rows[0] || null,
    average: days.length ? total / days.length : 0 };
}

export const usage = {
  key: 'usage',
  outlet: 'page',
  stylesheet: new URL('../styles/usage.css', import.meta.url).href,

  mount(element, { actions }) {
    const lifetime = createLifetime();
    const uid = 'usage' + (++seq);
    let controller = null, request = 0, data = null, shaped = null, phase = 'loading', error = '';

    // ---- frame ----------------------------------------------------------------------------------------------------
    const back = h('a', { class: 'usage-back', href: actions.dashboardUrl() },
      h('span', { 'aria-hidden': 'true', text: '← ' }), 'Dashboard');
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
    const stTotal = stat('30-day total'), stToday = stat('Today'), stAvg = stat('Daily average'), stBusy = stat('Busiest day'), stTop = stat('Top model');
    const summary = h('section', { class: 'usage-summary', 'aria-label': 'Summary' }, stTotal.el, stToday.el, stAvg.el, stBusy.el, stTop.el);

    const section = (cls, title, id, ...extra) => {
      const head = h('header', { class: 'ph' }, h('h2', { class: 'pt', id, text: title }), ...extra);
      const body = h('div', { class: 'usage-body' });
      return { el: h('section', { class: 'panel usage-sec ' + cls, 'aria-labelledby': id }, h('div', { class: 'pb cutbox' }, head, body)), body };
    };

    // chart
    const legend = h('ul', { class: 'usage-legend', 'aria-label': 'Models in the chart' });
    const plot = h('div', { class: 'usage-plot' });
    const tip = h('div', { class: 'usage-tip tip-b cutbox', id: uid + '-tip', role: 'tooltip', hidden: true });
    const chartBox = h('div', { class: 'usage-chart-box' }, plot, tip);
    const chartNote = h('p', { class: 'usage-hint', text: 'Hover or focus a day for its split by model. Arrow keys move between days.' });
    const chart = section('usage-chart', 'Daily tokens by model', uid + '-chart-h');
    chart.body.append(legend, chartBox, chartNote);

    // tables
    const scroller = (label, table) => h('div', { class: 'usage-scroll', role: 'region', 'aria-label': label, tabindex: '0' }, table);
    const modelBody = h('tbody'), modelFoot = h('tfoot');
    const numHead = (text, abbr) => h('th', { scope: 'col', class: 'num', ...(abbr ? { title: abbr } : {}) }, text);
    const modelTable = h('table', { class: 'usage-table usage-models-t' },
      h('caption', { class: 'sr', text: 'Tokens by model over the last 30 days, highest headline first' }),
      h('thead', {}, h('tr', {}, h('th', { scope: 'col', text: 'Provider' }), h('th', { scope: 'col', text: 'Model' }),
        numHead('Input'), numHead('Output'), numHead('Cache write'), numHead('Cache read'),
        numHead('Headline', 'input + output + cache write'), numHead('Share', 'share of the 30-day headline'))),
      modelBody, modelFoot);
    const models = section('usage-models', 'Models · 30 days', uid + '-models-h');
    models.body.append(scroller('Tokens by model', modelTable),
      h('p', { class: 'usage-hint', text: 'Headline = input + output + cache write. Cache read is counted apart and is not in the share.' }));

    const dayBody = h('tbody');
    const dayTable = h('table', { class: 'usage-table usage-days-t' },
      h('caption', { class: 'sr', text: 'Tokens per day, newest first' }),
      h('thead', {}, h('tr', {}, h('th', { scope: 'col', text: 'Day' }), numHead('Headline', 'input + output + cache write'),
        numHead('Input'), numHead('Output'), numHead('Cache write'), numHead('Cache read'), h('th', { scope: 'col', text: 'Top model' }))),
      dayBody);
    const days = section('usage-days', 'Per day', uid + '-days-h');
    days.body.append(scroller('Tokens per day', dayTable));

    const content = h('div', { class: 'usage-content', hidden: true }, summary, chart.el, models.el, days.el);
    const root = h('main', { class: 'usage-page', 'aria-labelledby': uid + '-h', 'data-phase': 'loading' },
      h('div', { class: 'usage-bar' }, back, h('div', { class: 'usage-actions' }, stamp, refresh)),
      h('header', { class: 'usage-heading' }, h('h1', { id: uid + '-h', text: 'Token usage' }), period, notes),
      stateBox, errorBox, discreetNote, content);
    element.append(root);

    // ---- navigation ---------------------------------------------------------------------------------------------
    lifetime.listen(back, 'click', event => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      actions.leaveView();
    });

    // ---- loading ------------------------------------------------------------------------------------------------
    async function load() {
      if (lifetime.signal.aborted || actions.discreet?.get()) return;
      controller?.abort();
      const mine = ++request;
      controller = new AbortController();
      const { signal } = controller;
      root.dataset.busy = 'true';
      refresh.disabled = true;
      setAttr(refresh, 'aria-busy', 'true');
      txt(refresh, 'Refreshing…');
      if (!data) { phase = 'loading'; draw(); }
      try {
        const response = await fetch(ROUTE, { signal, headers: { accept: 'application/json' }, cache: 'no-store' });
        let body = null;
        try { body = await response.json(); } catch { body = null; }
        if (mine !== request || lifetime.signal.aborted) return;
        if (!response.ok) {
          throw new Error(body?.error || (response.status === 404 ? 'This HUD does not serve token history.' : `The HUD answered ${response.status}.`));
        }
        if (!body || !Array.isArray(body.daily) || !Array.isArray(body.models)) throw new Error('The HUD sent token history in an unexpected shape.');
        data = body;
        shaped = shapeUsage(body);
        error = '';
        phase = shaped.total > 0 || shaped.totals.cacheRead > 0 ? 'ready' : 'empty';
      } catch (e) {
        if (signal.aborted || mine !== request || lifetime.signal.aborted) return;
        error = e instanceof TypeError ? 'The HUD server did not answer.' : String(e?.message || e);
        if (!data) phase = 'error';
      } finally {
        if (mine === request && !lifetime.signal.aborted) {
          delete root.dataset.busy;
          refresh.disabled = false;
          setAttr(refresh, 'aria-busy', null);
          txt(refresh, 'Refresh');
        }
      }
      if (mine === request && !lifetime.signal.aborted) draw();
    }
    lifetime.listen(refresh, 'click', () => load());
    lifetime.repeat(() => load(), REFRESH_MS);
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
      txt(stateBox, phase === 'loading' ? 'Loading the last 30 days…'
        : phase === 'empty' ? 'No token usage in the last 30 days.'
        : phase === 'error' ? 'Token history could not be loaded.' : '');
      show(errorBox, !!error);
      errorBox.replaceChildren(...(error ? [h('span', { text: data ? `Could not refresh: ${error} The numbers below are from ${fmtClock(data.generatedAt)}.` : error }),
        h('button', { class: 'btn', type: 'button', text: 'Try again', on: { click: () => load() } })] : []));
      if (!data) { txt(period, ''); txt(stamp, ''); show(content, false); return; }
      txt(stamp, 'Updated ' + fmtClock(data.generatedAt));
      txt(period, `${dayYear.format(asDate(data.cutoffDay))} to ${dayYear.format(asDate(data.today))} · ${data.days} local days · Claude Code and Codex`);
      const missing = Object.entries(data.sources || {}).filter(([, src]) => src && src.readable === false);
      notes.replaceChildren(...missing.map(([name]) => h('li', {
        text: `No data from ${name === 'codex' ? 'Codex' : name === 'claude' ? 'Claude Code' : name}: its folder could not be read, so it adds nothing here.` })));
      show(content, phase === 'ready');
      if (phase === 'ready') drawContent();
    }

    function drawContent() {
      const u = shaped;
      txt(stTotal.value, fmtTok(u.total));
      txt(stTotal.sub, `${fmtInt(u.total)} tokens · cache read ${fmtTok(u.totals.cacheRead)} apart`);
      txt(stToday.value, fmtTok(u.today.headline));
      txt(stToday.sub, `in ${fmtTok(u.today.tokens.input)} · out ${fmtTok(u.today.tokens.output)} · write ${fmtTok(u.today.tokens.cacheWrite)} · cache read ${fmtTok(u.today.tokens.cacheRead)} apart`);
      txt(stAvg.value, fmtTok(u.average));
      txt(stAvg.sub, `per day over ${u.days.length} days · ${u.active} with usage`);
      txt(stBusy.value, u.busiest && u.busiest.headline > 0 ? fmtTok(u.busiest.headline) : '—');
      txt(stBusy.sub, u.busiest && u.busiest.headline > 0 ? dayLong.format(asDate(u.busiest.day)) : 'no usage yet');
      txt(stTop.value, u.top ? u.top.base : '—');   // the provider is on the line below
      txt(stTop.sub, u.top ? `${provName(u.top.provider)} · ${fmtTok(u.top.headline)} · ${pct(u.top.headline, u.total)} of the headline` : '');
      for (const t of [stTotal, stToday, stAvg, stBusy, stTop]) { setAttr(t.sub, 'title', t.sub.textContent); setAttr(t.value, 'title', t.value.textContent); }

      legend.replaceChildren(...u.series.map(sr => h('li', {}, h('span', { class: 'usage-key', 'data-slot': sr.slot, 'aria-hidden': 'true' }), h('span', { text: sr.name }))));
      drawChart();

      modelBody.replaceChildren(...u.rows.map(r => {
        const badge = provBadge();
        badge.set(r.provider, r.model);
        const name = h('td', {}, h('div', { class: 'usage-model' },
          h('span', { class: 'usage-key', 'data-slot': r.slot, 'aria-hidden': 'true' }),
          h('span', { class: 'usage-model-n' }, h('span', { text: r.name }),
            r.model && r.model !== r.name ? h('span', { class: 'usage-model-id mono', text: r.model }) : null)));
        return h('tr', { 'data-key': r.key }, h('td', {}, badge.el), name,
          ...[r.tokens.input, r.tokens.output, r.tokens.cacheWrite, r.tokens.cacheRead].map(v => h('td', { class: 'num mono', text: fmtInt(v) })),
          h('td', { class: 'num mono usage-strong', text: fmtInt(r.headline) }),
          h('td', { class: 'num mono', text: pct(r.headline, u.total) }));
      }));
      modelFoot.replaceChildren(h('tr', {}, h('th', { scope: 'row', colspan: '2', text: `Total · ${plural(u.rows.length, 'model', 'models')}` }),
        ...[u.totals.input, u.totals.output, u.totals.cacheWrite, u.totals.cacheRead].map(v => h('td', { class: 'num mono', text: fmtInt(v) })),
        h('td', { class: 'num mono usage-strong', text: fmtInt(u.total) }), h('td', { class: 'num mono', text: u.total ? '100.0%' : '0.0%' })));

      dayBody.replaceChildren(...[...u.days].reverse().map(d => {
        const lead = d.lead;
        return h('tr', { 'data-day': d.day, 'data-empty': d.headline > 0 ? null : 'true' },
          h('th', { scope: 'row', class: 'mono' }, dayLong.format(asDate(d.day)), d.day === data.today ? h('span', { class: 'usage-today', text: ' · today' }) : null),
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
      const n = u.days.length || 1;
      const band = pw / n;
      const barW = Math.max(2, Math.min(24, band - 2));
      const max = Math.max(0, ...u.days.map(d => d.headline));
      const step = niceStep(max / 4);
      const yMax = max > 0 ? Math.ceil(max / step) * step : 1;
      const y = v => m.t + ph - (v / yMax) * ph;

      const svg = s('svg', { class: 'usage-svg', width, height, viewBox: `0 0 ${width} ${height}`, role: 'group',
        'aria-labelledby': uid + '-chart-h', 'aria-describedby': uid + '-chart-d' });
      svg.append(s('desc', { id: uid + '-chart-d', text: `${n} daily bars, oldest first, each stacked by model. Busiest day ${u.busiest ? dayLong.format(asDate(u.busiest.day)) + ', ' + fmtTok(u.busiest.headline) + ' tokens' : 'none'}.` }));
      const grid = s('g', { class: 'usage-grid', 'aria-hidden': 'true' });
      for (let v = 0; v <= yMax + step / 2; v += step) {
        const yy = Math.round(y(v)) + 0.5;
        grid.append(s('line', { class: v === 0 ? 'usage-base' : 'usage-gridline', x1: m.l, x2: width - m.r, y1: yy, y2: yy }),
          s('text', { class: 'usage-tick', x: m.l - 6, y: yy + 4, 'text-anchor': 'end', text: axisTok(v) }));
        if (max === 0) break;
      }
      svg.append(grid);
      // Day labels: walk back from today so the last bar is always labelled, at least 56 px apart (an 11 px "30 Nov" is ~40 px).
      const every = Math.max(1, Math.ceil(56 / band));
      const labels = s('g', { class: 'usage-xlabels', 'aria-hidden': 'true' });
      for (let i = n - 1; i >= 0; i -= every) {
        const d = u.days[i];
        labels.append(s('text', { class: 'usage-tick' + (d.day === data.today ? ' usage-tick-today' : ''), x: m.l + band * i + band / 2, y: height - 6,
          'text-anchor': i === n - 1 ? 'end' : 'middle', dx: i === n - 1 ? band / 2 : 0, text: d.day === data.today ? 'Today' : dayShort.format(asDate(d.day)) }));
      }
      svg.append(labels);

      const bars = s('g', { class: 'usage-bars' });
      cols = u.days.map((d, i) => {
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
      return `${dayLong.format(asDate(d.day))}${d.day === data.today ? ' (today so far)' : ''}: ${fmtTok(d.headline)} tokens` +
        (split.length ? `; ${split.join(', ')}` : '; no usage') + `; cache read ${fmtTok(d.tokens.cacheRead)} apart`;
    }

    function showTip(i) {
      const u = shaped, d = u.days[i], g = cols[i];
      if (!d || !g) return;
      active = i;
      for (const c of cols) c.classList.toggle('on', c === g);
      const rows = d.parts.map((v, k) => ({ v, k })).filter(p => p.v > 0).sort((a, b) => b.v - a.v);
      tip.replaceChildren(
        h('div', { class: 'usage-tip-d label', text: dayLong.format(asDate(d.day)) + (d.day === data.today ? ' · today so far' : '') }),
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
