// Usage: node --expose-gc tests/tools/usage-history-measure.mjs [--warm=5] [--compare-live]
// Measures the token history scan (GET /api/usage/history, src/sources/usage-history.mjs) on this machine's real Claude
// Code and Codex folders: files and bytes read, the cold first scan, warm rescans, a response-cache hit, RSS and
// event-loop delay. `--compare-live` also checks today's history total against the live "Tokens today" rule.
// Read-only: it opens transcripts and rollouts for reading, writes only its JSON result to stdout, and never contacts a
// running HUD. For a true cold-disk number run it once right after a reboot, before opening Claude Code or the HUD
// (docs/checks.md); otherwise "cold" means a new process with the OS file cache possibly warm.
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { readConfig } from '../../src/config.mjs';
import { createUsageHistory } from '../../src/sources/usage-history.mjs';
import { createClaudeTranscripts } from '../../src/sources/claude-transcripts.mjs';
import { createCodexRollouts } from '../../src/sources/codex-rollouts.mjs';
import { createTailReader } from '../../src/sources/tail-reader.mjs';
import { createTranscriptInfo } from '../../src/domain/sessions.mjs';
import { dailyTokens } from '../../src/domain/usage.mjs';

const USAGE = 'Usage: node --expose-gc tests/tools/usage-history-measure.mjs [--warm=5] [--compare-live]';
const args = process.argv.slice(2);
const warmArg = args.find(a => a.startsWith('--warm='));
const warmRuns = warmArg ? Number(warmArg.slice(7)) : 5;
const compareLive = args.includes('--compare-live');
if (args.includes('--help') || !Number.isSafeInteger(warmRuns) || warmRuns < 0 ||
    args.some(a => a !== '--compare-live' && !a.startsWith('--warm='))) {
  console.error(USAGE);
  process.exit(args.includes('--help') ? 0 : 2);
}

const gc = () => { if (global.gc) { global.gc(); global.gc(); } };
const mb = n => Math.round(n / 1048576 * 10) / 10;
const ms = n => Math.round(n * 10) / 10;
const config = readConfig({ argv: [] });
const roots = config.roots.map(r => ({ projects: r.projects, bedrock: false }));
const codexRoots = config.codexRoots;
const out = { node: process.version, platform: process.platform, gcExposed: !!global.gc, claudeRoots: roots.length, codexRoots: codexRoots.length };

// Cold: the first scan of a new service in a new process. Warm: the file cache only (response cache off).
gc();
const rss0 = process.memoryUsage().rss, heap0 = process.memoryUsage().heapUsed;
const history = createUsageHistory({ roots, codexRoots, ttlMs: 0 });
const loop = monitorEventLoopDelay({ resolution: 10 });
loop.enable();
let t = performance.now();
const cold = await history.read();
out.coldMs = Math.round(performance.now() - t);
loop.disable();
out.eventLoopDelayDuringColdMs = { p50: ms(loop.percentile(50) / 1e6), p99: ms(loop.percentile(99) / 1e6), max: ms(loop.max / 1e6) };
const coldStats = history.stats();
const rssAfterCold = process.memoryUsage().rss;
out.files = { claude: cold.sources.claude.files, codex: cold.sources.codex.files, opened: coldStats.filesOpened, bytes: coldStats.bytesRead, mb: mb(coldStats.bytesRead) };
gc();
const rss1 = process.memoryUsage().rss, heap1 = process.memoryUsage().heapUsed;
out.rssMb = { start: mb(rss0), afterCold: mb(rssAfterCold), afterGc: mb(rss1) };
out.rssDeltaMb = { beforeGc: mb(rssAfterCold - rss0), afterGc: mb(rss1 - rss0) };
out.heapDeltaMbAfterGc = mb(heap1 - heap0);
out.warmMs = [];
for (let i = 0; i < warmRuns; i++) { t = performance.now(); await history.read(); out.warmMs.push(Math.round(performance.now() - t)); }
out.warmReopened = history.stats().filesOpened - coldStats.filesOpened;   // files that changed meanwhile (live sessions)
const cachedHistory = createUsageHistory({ roots, codexRoots });
await cachedHistory.read();
t = performance.now(); await cachedHistory.read(); out.responseCacheHitMs = Math.round((performance.now() - t) * 100) / 100;
out.responseBytes = Buffer.byteLength(JSON.stringify(cold));
out.window = { today: cold.today, cutoffDay: cold.cutoffDay, days: cold.days };
out.models = cold.models.length;

// Today's history total against the live "Tokens today" rule: the real tail reader and adapters, callbacks stubbed.
async function liveTokensToday(now) {
  const lifetime = { task: fn => fn, signal: new AbortController().signal, watchDirectory() {} };
  const reader = createTailReader({ task: lifetime.task, signal: lifetime.signal, onChange() {}, createInfo: createTranscriptInfo });
  const noop = () => {};
  const claude = createClaudeTranscripts({ roots, lifetime, reader, summarizeTool: () => '', findSession: () => null,
    onRecentSession: noop, onActivity: noop, onTool: noop, collectPrompt: noop, onAgentCall: noop, onAgentResult: noop,
    onAttach: noop, onCwd: noop, onSubagentMeta: noop, findOrAssignSubagent: noop, closeSub: noop, closeFromRecord: noop, onAgentNotice: noop, onSubWork: noop, applyNotices: noop, onChange: noop });
  const codex = createCodexRollouts({ directories: codexRoots, lifetime, reader, redact: s => s, summarizeTool: () => '',
    onSession: (tail, id) => ({ id }), onCwd: noop, onActivity: noop, onStatus: noop, onTool: noop, onToolDone: noop, onIdle: noop, onChange: noop });
  await claude.scanRecentTranscripts();
  await codex.scan(true);
  return dailyTokens(reader.values(), now);
}
if (compareLive) {
  const now = Date.now();
  const live = await liveTokensToday(now);
  const today = (await createUsageHistory({ roots, codexRoots, ttlMs: 0, clock: () => now }).read()).daily.at(-1).tokens;
  out.todayVsLive = { equal: JSON.stringify(live) === JSON.stringify(today), live, history: today };
}
console.log(JSON.stringify(out, null, 2));
