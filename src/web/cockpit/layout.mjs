// World units, y up, +z towards the default camera. The rules (also in handoffs/P2-01.md "Round 2"):
//
//  1. HUB. This PC sits at the origin. Nothing else comes within ORBIT.hubClear of it.
//  2. PROJECTS sit as platforms on one orbit around the hub, evenly spaced. With N projects, project i (in project
//     order) sits at angle θi = π/2 − (i − (N−1)/2)·2π/N, i.e. x = R·cos θ, z = R·sin θ. N = 1 puts the platform straight
//     in front of the hub (balanced left/right), N = 2 puts them left and right, N = 3 makes a triangle with one in front.
//     Project order is first-seen order; newcomers in one update are sorted by key. Positions re-space when the set
//     of projects changes (the scene animates the move); a project's place in the order never changes while it lives.
//  3. ORBIT RADIUS R = max(hubClear + Rmax, (2·Rmax + gap) / (2·sin(π/N))) for N ≥ 2, and hubClear + Rmax for N = 1,
//     where Rmax is the largest platform radius. Neighbouring platforms are therefore at least `gap` apart.
//  4. PLATFORM RADIUS = slotRing[outermost ring in use] + platformPad. Every platform uses the same slot pattern.
//  5. SESSION SLOTS. Root members (sessions and folded "+n idle" chips) take the lowest free slot in their platform,
//     in start order, and keep it while they live (a returning key gets its old slot back when free). Ring k holds
//     slotCap[k] slots; slot j of ring k sits at angle φ = π/2 + order(j)·2π/cap (+ half a step on odd rings) at radius
//     slotRing[k], where order() is a bit-reversal spread so the first slots are far apart (0 = front, 1 = back, ...).
//  6. TIERS. Sessions stand on the platform (tier 0, crystal at tierY[0]). Subagents float on a separate tier above
//     their parent: depth d at y = tierY[min(d, 3)]. A child takes the lowest free child index under its parent and
//     sits straight above the parent, offset sideways by s·childStep (s = 0, −1, +1, −2, +2; a second row behind).
//     Folded "+n finished" chips are children too.
//  7. LABELS. A project's name goes outside its platform, on the side away from the hub (rule in holo.mjs).
export const ORBIT = Object.freeze({
  hubClear: 5.2,
  gap: 5,
  slotRing: [4.2, 7.4, 10.6],
  slotCap: [6, 12, 18],
  platformPad: 2.3,
  tierY: [1.7, 4.6, 6.8, 8.6],
  childStep: 1.6,
  historyLimit: 256,
  maxDepth: 4,
});

const TAU = Math.PI * 2;
const byCode = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const spreadCache = new Map();
/** Bit-reversal order of 0..n-1 (first slots far apart). */
export function spread(n) {
  if (spreadCache.has(n)) return spreadCache.get(n);
  let bits = 0;
  while (2 ** bits < n) bits++;
  const out = [];
  for (let i = 0; i < 2 ** bits; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b);
    if (r < n) out.push(r);
  }
  spreadCache.set(n, out);
  return out;
}
export const slotCapacity = ring => ORBIT.slotCap[ring] ?? 6 * (ring + 1);
const slotRadius = ring => ORBIT.slotRing[ring] ?? ORBIT.slotRing[2] + (ring - 2) * 3.2;
function ringOf(slot) {
  let ring = 0, cap = slotCapacity(ring);
  while (slot >= cap) { slot -= cap; cap = slotCapacity(++ring); }
  return { k: ring, j: slot, cap };
}
/** Offset of a session slot from its platform centre. */
export function slotOffset(slot) {
  const { k, j, cap } = ringOf(slot);
  const a = Math.PI / 2 + spread(cap)[j] * TAU / cap + (k % 2 ? Math.PI / cap : 0);
  const r = slotRadius(k);
  return { x: Math.cos(a) * r, z: Math.sin(a) * r, ring: k };
}
/** Offset of a child from its parent (horizontal only; the height comes from the tier). */
export function childOffset(index) {
  // Children stack straight up on the tier above their parent. One child sits exactly above it; more spread
  // sideways along x in steps of childStep (0, −1, +1, −2, +2 ...); from the sixth child on, a second row
  // sits childStep further back (−z). Straight risers make "raised above its parent" readable at a glance.
  const row = Math.floor(index / 5), j = index % 5;
  const s = Math.ceil(j / 2) * (j % 2 ? -1 : 1);
  return { x: s * ORBIT.childStep, z: -row * ORBIT.childStep };
}
export const platformRadius = ring => slotRadius(ring) + ORBIT.platformPad;
/** Angle of project i of n on the orbit. */
export const orbitAngle = (i, n) => Math.PI / 2 - (i - (n - 1) / 2) * TAU / n;
export function orbitRadius(n, rMax) {
  const near = ORBIT.hubClear + rMax;
  return n <= 1 ? near : Math.max(near, (2 * rMax + ORBIT.gap) / (2 * Math.sin(Math.PI / n)));
}

function lowestFree(used) { let i = 0; while (used.has(i)) i++; return i; }
function remember(map, key, value) { map.delete(key); map.set(key, value); while (map.size > ORBIT.historyLimit) map.delete(map.keys().next().value); }

export function createLayout() {
  const order = [];                       // project keys in first-seen order
  const slotOf = new Map(), slotHistory = new Map(), groupOf = new Map();
  const childOf = new Map(), childHistory = new Map(), ownerOf = new Map();
  let first = true;

  function update({ groups = [], entities = [] }) {
    const issues = [];
    const byKey = new Map();
    for (const e of entities) if (!byKey.has(e.key)) byKey.set(e.key, e);
    // Parents, defensively (same rules as createLayout): unknown, cross-project or cyclic parents become roots.
    const parentOf = new Map();
    for (const e of byKey.values()) {
      let p = e.parentKey && e.parentKey !== e.key && byKey.has(e.parentKey) ? e.parentKey : null;
      if (e.parentKey && !p) issues.push({ type: 'orphan', key: e.key });
      if (p && byKey.get(p).groupKey !== e.groupKey) { issues.push({ type: 'cross-group-parent', key: e.key }); p = null; }
      parentOf.set(e.key, p);
    }
    for (const e of byKey.values()) {
      const seen = new Set([e.key]);
      for (let k = parentOf.get(e.key); k; k = parentOf.get(k)) { if (seen.has(k)) { parentOf.set(e.key, null); issues.push({ type: 'cycle', key: e.key }); break; } seen.add(k); }
    }
    const depthCache = new Map();
    const depth = k => { if (depthCache.has(k)) return depthCache.get(k); const p = parentOf.get(k); const d = p ? depth(p) + 1 : 0; depthCache.set(k, d); return d; };

    // Projects: keep first-seen order, drop the departed, append newcomers sorted.
    const live = new Set(groups.map(g => g.key));
    for (const e of byKey.values()) live.add(e.groupKey);
    for (let i = order.length - 1; i >= 0; i--) if (!live.has(order[i])) order.splice(i, 1);
    for (const key of [...live].filter(k => !order.includes(k)).sort(byCode)) order.push(key);

    // Session slots per platform.
    for (const [key, slot] of slotOf) if (byKey.get(key)?.groupKey !== groupOf.get(key) || parentOf.get(key)) {
      slotOf.delete(key); groupOf.delete(key); remember(slotHistory, key, slot);
    }
    for (const [key, idx] of childOf) if (!byKey.has(key) || parentOf.get(key) !== ownerOf.get(key)) {
      childOf.delete(key); ownerOf.delete(key); remember(childHistory, key, idx);
    }
    const sortOrder = (a, b) => (a.sortKey ?? 0) - (b.sortKey ?? 0) || byCode(a.key, b.key);
    const byGroup = new Map();
    for (const e of byKey.values()) { if (!byGroup.has(e.groupKey)) byGroup.set(e.groupKey, []); byGroup.get(e.groupKey).push(e); }
    for (const list of byGroup.values()) {
      const used = new Set(list.filter(e => slotOf.has(e.key)).map(e => slotOf.get(e.key)));
      for (const e of list.filter(x => !parentOf.get(x.key) && !slotOf.has(x.key)).sort(sortOrder)) {
        const old = slotHistory.get(e.key);
        const slot = old != null && !used.has(old) ? old : lowestFree(used);
        used.add(slot); slotOf.set(e.key, slot); groupOf.set(e.key, e.groupKey); slotHistory.delete(e.key);
      }
    }
    const kids = new Map();
    for (const e of byKey.values()) { const p = parentOf.get(e.key); if (p) { if (!kids.has(p)) kids.set(p, []); kids.get(p).push(e); } }
    for (const list of kids.values()) {
      const used = new Set(list.filter(e => childOf.has(e.key)).map(e => childOf.get(e.key)));
      for (const e of list.filter(x => !childOf.has(x.key)).sort(sortOrder)) {
        const old = childHistory.get(e.key);
        const idx = old != null && !used.has(old) ? old : lowestFree(used);
        used.add(idx); childOf.set(e.key, idx); ownerOf.set(e.key, parentOf.get(e.key)); childHistory.delete(e.key);
      }
    }

    // Platform sizes, then the orbit.
    const ringUsed = new Map();
    for (const e of byKey.values()) if (!parentOf.get(e.key)) {
      const r = slotOffset(slotOf.get(e.key)).ring;
      ringUsed.set(e.groupKey, Math.max(ringUsed.get(e.groupKey) ?? 0, r));
    }
    const shown = order.filter(k => byGroup.has(k));
    const radii = shown.map(k => platformRadius(ringUsed.get(k) ?? 0));
    const rMax = Math.max(0, ...radii);
    const R = shown.length ? orbitRadius(shown.length, rMax) : 0;
    const platforms = new Map();
    shown.forEach((key, i) => {
      const angle = orbitAngle(i, shown.length);
      platforms.set(key, { key, index: i, angle, x: Math.cos(angle) * R, z: Math.sin(angle) * R, radius: radii[i], ring: ringUsed.get(key) ?? 0 });
    });

    const nodes = new Map();
    const place = key => {
      if (nodes.has(key)) return nodes.get(key);
      const e = byKey.get(key), p = parentOf.get(key), plat = platforms.get(e.groupKey);
      let x, z;
      if (!p) { const o = slotOffset(slotOf.get(key)); x = plat.x + o.x; z = plat.z + o.z; }
      else { const parent = place(p), o = childOffset(childOf.get(key)); x = parent.x + o.x; z = parent.z + o.z; }
      const d = depth(key);
      const node = { key, x, z, y: ORBIT.tierY[Math.min(d, ORBIT.tierY.length - 1)], depth: Math.min(d, ORBIT.maxDepth), tier: Math.min(d, 3), groupKey: e.groupKey, parentKey: p,
        slot: p ? null : slotOf.get(key), child: p ? childOf.get(key) : null, orphan: !!e.parentKey && !p };
      nodes.set(key, node);
      return node;
    };
    for (const key of byKey.keys()) place(key);

    const bounds = { minX: -ORBIT.hubClear, maxX: ORBIT.hubClear, minZ: -ORBIT.hubClear, maxZ: ORBIT.hubClear, maxY: ORBIT.tierY[0] };
    for (const g of platforms.values()) {
      bounds.minX = Math.min(bounds.minX, g.x - g.radius); bounds.maxX = Math.max(bounds.maxX, g.x + g.radius);
      bounds.minZ = Math.min(bounds.minZ, g.z - g.radius); bounds.maxZ = Math.max(bounds.maxZ, g.z + g.radius);
    }
    for (const n of nodes.values()) {
      bounds.minX = Math.min(bounds.minX, n.x); bounds.maxX = Math.max(bounds.maxX, n.x);
      bounds.minZ = Math.min(bounds.minZ, n.z); bounds.maxZ = Math.max(bounds.maxZ, n.z);
      bounds.maxY = Math.max(bounds.maxY, n.y);
    }
    const wasFirst = first; first = false;
    return { groups: platforms, nodes, orbit: { radius: R, count: shown.length }, bounds, issues, first: wasFirst };
  }
  return {
    update,
    retained: () => ({ projects: order.length, slots: slotOf.size, children: childOf.size, slotHistory: slotHistory.size, childHistory: childHistory.size }),
  };
}

// Label placement (screen space). Pure so the "a waiting node always keeps its label" rule is a unit test.
// ---------------------------------------------------------------------------------------------------------------

export const LABEL = Object.freeze({ gap: 6, extra: 30, margin: 4, nodePad: 5, selectedPad: 32, maxWidth: 176, height: 38 });

const STATE_WORD = { 'needs-you': 'Needs you', working: 'Working', agents: 'Agents working', done: 'Done', idle: 'Idle', ended: 'Ended', sub: 'Working', 'sub-done': 'Done',
  'sub-asleep': 'Asleep', 'sub-stopped': 'Stopped', 'sub-failed': 'Failed' };
/** Estimated plate width for a label. The browser audit measures the real box; this keeps placement DOM-free. */
export function estimateLabelWidth(title, status = '') {
  const text = Math.max(String(title || '').length, 0);
  const top = Math.min(text, 26) * 7.2 + 14;
  // The state word is 11 px uppercase with 0.14em tracking (about 8.4 px a letter), plus glyph, gap and timer.
  const bottom = (STATE_WORD[status] || String(status || '')).length * 8.4 + 72;
  return Math.min(LABEL.maxWidth, Math.max(top, bottom, 64));
}

const intersects = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const hitsCircle = (box, c) => {
  const nx = Math.max(box.x, Math.min(c.x, box.x + box.w)), ny = Math.max(box.y, Math.min(c.y, box.y + box.h));
  return (nx - c.x) ** 2 + (ny - c.y) ** 2 < c.r * c.r;
};

function candidates(node, w, h, must = false) {
  const { x: cx, y: cy, r } = node;
  const at = (extra) => {
    const g = LABEL.gap + extra, d = r * 0.72 + g * 0.72;
    return [
      { side: 'right', x: cx + r + g, y: cy - h / 2 }, { side: 'left', x: cx - r - g - w, y: cy - h / 2 },
      { side: 'below', x: cx - w / 2, y: cy + r + g }, { side: 'above', x: cx - w / 2, y: cy - r - g - h },
      { side: 'se', x: cx + d, y: cy + d }, { side: 'sw', x: cx - d - w, y: cy + d },
      { side: 'ne', x: cx + d, y: cy - d - h }, { side: 'nw', x: cx - d - w, y: cy - d - h },
    ];
  };
  // Right, left, below, above, the four diagonals, then right, left, below, above again 30 px further out. A must label may go 60 and 120 px out in all eight.
  const list = [...at(0), ...at(LABEL.extra).filter(c => ['right', 'left', 'below', 'above'].includes(c.side))];
  // A label that must be shown (a waiting node) may stand further out, in the same eight directions.
  if (must) list.push(...at(LABEL.extra * 2), ...at(LABEL.extra * 4));
  return list;
}

/**
 * Place labels first-come by priority; a label that cannot be placed is hidden, except a `must` label, which takes the
 * candidate with the fewest conflicts and is reported in `forced`.
 *
 * nodes:   [{key, x, y, r, w, h?, prio, must?, selected?, label?: false}]   (screen px, sorted by `order`)
 * blocks:  [{x,y,w,h}] boxes that labels may not cover (project names)
 * rect:    {w, h}
 */
export function placeLabels(nodes, rect, blocks = []) {
  const placed = new Map(), hidden = [], forced = [];
  const boxes = [];
  const circles = nodes.map(n => ({ key: n.key, x: n.x, y: n.y, r: n.r + (n.selected ? LABEL.selectedPad : LABEL.nodePad) }));
  const queue = nodes.map((n, i) => ({ n, i })).filter(({ n }) => n.label !== false)
    .sort((a, b) => a.n.prio - b.n.prio || a.i - b.i);
  const m = LABEL.margin;
  const conflicts = (box, key) => {
    let count = 0;
    if (box.x < m || box.y < m || box.x + box.w > rect.w - m || box.y + box.h > rect.h - m) count += 4;
    for (const c of circles) if (c.key !== key && hitsCircle(box, c)) count++;
    for (const b of boxes) if (intersects(box, b)) count++;
    for (const b of blocks) if (intersects(box, b)) count++;
    return count;
  };
  for (const { n } of queue) {
    const w = n.w, h = n.h || LABEL.height;
    let best = null;
    const options = candidates(n, w, h, n.must);
    if (n.must && w <= rect.w - 2 * m && h <= rect.h - 2 * m) {
      // A node near an edge may have room beside it once the label is tucked inside the frame.
      for (const c of options.slice()) options.push({
        ...c, x: Math.max(m, Math.min(c.x, rect.w - w - m)), y: Math.max(m, Math.min(c.y, rect.h - h - m)),
      });
    }
    for (const c of options) {
      const box = { x: c.x, y: c.y, w, h };
      const count = conflicts(box, n.key);
      if (count === 0) { best = { ...box, side: c.side, count }; break; }
      if (!best || count < best.count) best = { ...box, side: c.side, count };
    }
    if (best.count === 0) { placed.set(n.key, best); boxes.push(best); }
    else if (n.must) { placed.set(n.key, { ...best, forced: true }); boxes.push(best); forced.push(n.key); }
    else hidden.push(n.key);
  }
  return { placed, hidden, forced };
}
