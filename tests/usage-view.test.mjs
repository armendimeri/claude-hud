// The Usage page's pure shaping: one bar per day, or per week or month when the history is long.
import assert from 'node:assert/strict';
import test from 'node:test';
import { demoUsageHistory, historyWindow } from '../src/sources/usage-history.mjs';
import { RANGES, shapeUsage } from '../src/web/views/usage.mjs';

const NOW = new Date(2026, 11, 25, 12).getTime();     // a Friday
const MODEL = 'anthropic:claude-opus-5-5';
const tok = n => ({ input: n, output: 0, cacheRead: 0, cacheWrite: 0 });
function flat(days) {   // one token a day
  const { today, cutoffDay, dayKeys } = historyWindow(NOW, days);
  return { today, cutoffDay, days, totals: tok(days), models: [{ key: MODEL, model: 'claude-opus-5-5', provider: 'anthropic', tokens: tok(days) }],
    daily: dayKeys.map(day => ({ day, tokens: tok(1), byModel: { [MODEL]: tok(1) } })) };
}

test('up to 92 days is one bar per day', () => {
  for (const days of [1, 7, 30, 92]) {
    const u = shapeUsage(flat(days));
    assert.deepEqual([u.unit, u.bars.length, u.days.length], ['day', days, days]);
  }
});

test('a longer history is drawn by calendar week, then by month, and loses no token', () => {
  const week = shapeUsage(flat(93));
  assert.equal(week.unit, 'week');
  assert.deepEqual([week.bars.at(-1).from, week.bars.at(-1).to, week.bars.at(-1).headline], ['2026-12-21', '2026-12-25', 5], 'the running week starts on Monday');
  assert.ok(week.bars.slice(1, -1).every(b => b.headline === 7));
  const month = shapeUsage(flat(700));
  assert.equal(month.unit, 'month');
  assert.deepEqual(month.bars.slice(-2).map(b => [b.from, b.to, b.headline]), [['2026-11-01', '2026-11-30', 30], ['2026-12-01', '2026-12-25', 25]]);
  for (const u of [week, month]) {
    assert.equal(u.bars.reduce((n, b) => n + b.headline, 0), u.total);
    assert.equal(u.average, 1, 'the average stays per day');
    assert.equal(u.busiest.headline, 1, 'the busiest day stays a day');
  }
});

test('grouped bars keep the split by model of the demo history', () => {
  const data = demoUsageHistory(NOW, 'all'), u = shapeUsage(data);
  assert.equal(u.unit, 'week');
  for (const bar of u.bars) assert.equal(bar.parts.reduce((a, b) => a + b, 0), bar.headline);
  assert.equal(u.bars.reduce((n, b) => n + b.headline, 0), u.total);
  assert.deepEqual(RANGES.map(r => r.id), ['7d', '30d', 'all']);
});
