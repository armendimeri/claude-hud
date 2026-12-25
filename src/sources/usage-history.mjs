import fsp from 'node:fs/promises';
import path from 'node:path';
import { addTokens, dayKey, modelInfo, normalizeModel, startOfDay, zero } from '../domain/models.mjs';
import { isObj, str } from '../domain/tools.mjs';
import fs from 'node:fs';
import { API_REQUEST_CHAR_LIMIT, BEDROCK_MESSAGE_ID_PREFIX, PREFIX_BYTES, apiRequestModel, claudeTokens, codexTokens, isApiRequestLine,
  isBedrockMessageId, isSkippedLine, opencodeProvider, opencodeTokens } from './transcript-rules.mjs';

// Token usage history (token-history P1): usage per day and per model over the last 7 days, the last 30 days or all time
// (every record still on disk), from the Claude Code transcripts and Codex rollouts. Read-only: it writes nothing.
//
// The live engine imports this module and warms it in the background shortly after startup, so opening the Usage page
// doesn't wait for gigabytes of transcripts. The live tailer never imports it.
//
// Counting rules are the live "Tokens today" rules (src/sources/claude-transcripts.mjs, src/sources/codex-rollouts.mjs);
// the line rules both share (skipped prefixes, api-request models, Bedrock ids, token fields) live in transcript-rules.mjs:
//   Claude  an assistant line's `message.usage`; one message id counted once per file, the last line with that id wins
//           (D4), and once per session folder (main transcript plus its subagents/ files): from the main transcript
//           if it holds the id, else from the subagent file with the smallest path (dedupeClaudeSessions,
//           token-history-followups D2); the model is that message's `message.model` (D3); `<synthetic>` models are
//           not counted; a message
//           without a model is `unknown`. A `msg_bdrk_` id on any assistant line (with or without usage) or a Bedrock
//           `api-request` model anywhere in the file, or the Claude folder's CLAUDE_CODE_USE_BEDROCK flag, makes the
//           file's Anthropic models Bedrock (as modelInfo()).
//   Codex   records are cumulative: the per-record delta is counted, at the record's time, under the model of the
//           latest `turn_context`; the provider is `session_meta.model_provider`. Lines before the first
//           `session_meta` are ignored, as the live reader does.
//   OpenCode each assistant `message` row of its SQLite database once (by its primary key), on the local day of
//           `time_created`, under its recorded `modelID` and `providerID` (opencode-sessions.mjs counts the same rows);
//           a local provider (opencodeProvider() === 'local') uses no quota and is not counted.
//           Only the `message` table is read, through a read-only connection.
// A record without a timestamp, or outside the window, is not counted. A final line without a newline is not read yet.
//
// Caching (D7): each file's day x model sums for all its days (and its message ids, for the session dedupe) are kept in
// memory, keyed by path, size and mtime, and only changed files are read again; the session dedupe runs on the cached
// files at each scan. One scan answers its range and every shorter one, so the ranges always agree. The assembled
// responses are kept for `ttlMs` (60 s); requests during a scan share it. `cached` returns the last response of today at
// any age, marked `stale`, and refreshes it behind the caller's back.

export const HISTORY_DAYS = 30;
/** Range id -> local calendar days including today; null is every day with a record. Shortest first: each holds the ones before it. */
export const HISTORY_RANGES = Object.freeze({ '7d': 7, '30d': HISTORY_DAYS, all: null });
export const DEFAULT_RANGE = '30d';
export const isHistoryRange = range => Object.hasOwn(HISTORY_RANGES, range);
const RANGE_IDS = Object.keys(HISTORY_RANGES);
const ALL_DAYS_MAX = 1830;    // five years: one record with a broken clock can't stretch the window without limit
export const RESPONSE_TTL_MS = 60_000;

const READ_BYTES = 1024 * 1024;
const READ_CONCURRENCY = 4;   // files read at once: overlaps disk reads with parsing
// A line can only carry usage when it contains the JSON key "usage"; every other line is skipped before decoding,
// unless it may hold a Bedrock message id and the file isn't Bedrock yet. That search looks for `_bdrk_` (part of
// msg_bdrk_): `"` and `m` are everywhere in JSON, `_` is not, so it is about 6x faster (67 vs 387 ms over 719 MB).
// It is only a filter; the parsed message id decides.
const USAGE_KEY = Buffer.from('"usage"');
const BEDROCK_ID_KEY = Buffer.from(BEDROCK_MESSAGE_ID_PREFIX.slice(BEDROCK_MESSAGE_ID_PREFIX.indexOf('_')));
const CODEX_MARKERS = ['"session_meta"', '"turn_context"', '"token_count"', '"token_usage_record"'].map(m => Buffer.from(m));
// Rollout lines start {"timestamp":…,"ordinal":…,"type":…}: the bulk (`response_item`) is recognised in the first bytes.
const CODEX_SKIP_HEAD = Buffer.from('"type":"response_item"');
const CODEX_HEAD_BYTES = 96;
const SUBAGENT_DEPTH = 3;

const yieldToLoop = () => new Promise(resolve => setImmediate(resolve));
const headline = t => t.input + t.output + t.cacheWrite;

/** The window for `now`: today and the HISTORY_DAYS - 1 local calendar days before it, oldest first. */
export function historyWindow(now, days = HISTORY_DAYS) {
  const d = new Date(startOfDay(now));
  d.setDate(d.getDate() - (days - 1));
  const cutoffStart = d.getTime();
  const dayKeys = [];
  for (let i = 0; i < days; i++) {
    dayKeys.push(dayKey(d.getTime()));
    d.setDate(d.getDate() + 1);
  }
  return { today: dayKeys[days - 1], cutoffDay: dayKeys[0], cutoffStart, dayKeys };
}

/** The window of "all time": from the first day with usage in `cellsList` to today. */
function allTimeWindow(now, cellsList) {
  const today = dayKey(now);
  let first = today;
  for (const cells of cellsList) for (const day of cells.keys()) if (day < first) first = day;
  const [y, m, d] = first.split('-').map(Number);
  const days = Math.round((startOfDay(now) - new Date(y, m - 1, d).getTime()) / 86_400_000) + 1;   // rounded: a DST day is 23 or 25 h
  return historyWindow(now, Math.min(days, ALL_DAYS_MAX));
}

/**
 * Calls `onLine(buffer)` for every complete (LF-terminated) line of the first `size` bytes of an open file.
 * The buffer passed is only valid during the call.
 */
export async function readLines(fh, size, onLine, signal) {
  const buf = Buffer.allocUnsafe(Math.min(READ_BYTES, Math.max(size, 1)));
  const rest = [];
  let offset = 0;
  while (offset < size) {
    if (signal?.aborted) throw new Error('HUD is closing');
    const { bytesRead } = await fh.read(buf, 0, Math.min(buf.length, size - offset), offset);
    if (!bytesRead) break;
    offset += bytesRead;
    const chunk = buf.subarray(0, bytesRead);
    let start = 0;
    for (let nl = chunk.indexOf(10); nl >= 0; nl = chunk.indexOf(10, start)) {
      let line = chunk.subarray(start, nl);
      if (rest.length) { rest.push(line); line = Buffer.concat(rest); rest.length = 0; }
      if (line.length) onLine(line);
      start = nl + 1;
    }
    if (start < chunk.length) rest.push(Buffer.from(chunk.subarray(start)));
  }
}

function cellKey(provider, model) { return provider + '\u0000' + model; }

function addCell(cells, day, key, tok, ts) {
  let byKey = cells.get(day);
  if (!byKey) { byKey = new Map(); cells.set(day, byKey); }
  let c = byKey.get(key);
  if (!c) { c = { tokens: zero(), messages: 0, firstAt: ts, lastAt: ts }; byKey.set(key, c); }
  addTokens(c.tokens, tok);
  c.messages++;
  if (ts < c.firstAt) c.firstAt = ts;
  if (ts > c.lastAt) c.lastAt = ts;
}

/** Day x model sums of a file's counted messages, leaving out the ids in `drop`. */
function claudeCells(messages, drop) {
  const cells = new Map();
  for (const [id, c] of messages) if (c && !drop?.has(id)) addCell(cells, c.day, c.key, c.tok, c.ts);
  return cells;
}

/**
 * Day x model sums of one Claude Code transcript. Days before `cutoffDay` are dropped.
 * `messages` holds every message id with usage in the file, in line order: its counted contribution, or null when it
 * isn't counted (no timestamp, synthetic, before the cutoff). The session dedupe needs both.
 * @returns {Promise<{cells: Map<string, Map<string, {tokens, messages, firstAt, lastAt}>>, messages: Map<string, ?{day, key, tok, ts}>}>}
 */
export async function aggregateClaudeFile(fh, size, { cutoffDay, signal } = {}) {
  const msgs = new Map();
  let bedrock = false;
  await readLines(fh, size, line => {
    const prefix = line.toString('utf8', 0, Math.min(line.length, PREFIX_BYTES));
    if (isApiRequestLine(prefix)) {
      // As the live reader: a line far above the parser's limit is skipped unread (skipLargeLine), the rest is parsed.
      if (line.length > 3 * API_REQUEST_CHAR_LIMIT || bedrock) return;
      const model = apiRequestModel(line.toString('utf8'));
      if (model && normalizeModel(model).provider === 'bedrock') bedrock = true;
      return;
    }
    if (isSkippedLine(prefix)) return;
    const usage = line.indexOf(USAGE_KEY) >= 0;
    // Without usage a line counts nothing, but an assistant line's Bedrock message id still flags the file (nit a).
    if (!usage && (bedrock || line.indexOf(BEDROCK_ID_KEY) < 0)) return;
    let j;
    try { j = JSON.parse(line.toString('utf8')); } catch { return; }
    if (!isObj(j) || j.type !== 'assistant') return;
    const m = j.message;
    if (!isObj(m)) return;
    if (isBedrockMessageId(m.id)) bedrock = true;
    const u = m.usage;
    if (!usage || !isObj(u)) return;
    const tok = claudeTokens(u);
    const id = typeof m.id === 'string' ? m.id : str(j.uuid);
    const ts = typeof j.timestamp === 'string' ? Date.parse(j.timestamp) || 0 : 0;
    const raw = typeof m.model === 'string' && m.model ? m.model : null;
    // The live count replaces an earlier line with the same id; Map.delete keeps the latest line's position.
    msgs.delete(id);
    msgs.set(id, { tok, ts, raw, synthetic: !!raw && raw.startsWith('<') });
  }, signal);
  const messages = new Map();
  for (const [id, { tok, ts, raw, synthetic }] of msgs) {
    let counted = null;
    const day = ts && !synthetic ? dayKey(ts) : null;
    if (day && !(day < cutoffDay)) {
      const mi = modelInfo(raw, { bedrock });
      counted = { day, key: cellKey(mi.provider, mi.model ?? 'unknown'), tok, ts };
    }
    messages.set(id, counted);
  }
  return { cells: claudeCells(messages), messages };
}

/**
 * Session dedupe (token-history-followups D2). A forked subagent's transcript starts with a copy of the parent's last
 * assistant line: the same message id and API request, sometimes with an earlier streaming snapshot of its usage. Within
 * one session folder a message id is counted from one file only: the main transcript if it holds the id, else the
 * subagent file with the smallest lower-case path. The live reader applies the same rule (claude-transcripts.mjs).
 * `entries` are cache entries {key, session, main, cells, ids (main) | messages (subagent)}; entries without a session
 * (Codex) pass through. Returns each entry's cells, in order; only a subagent file holding a kept id gets new cells.
 */
export function dedupeClaudeSessions(entries) {
  const groups = new Map();
  for (const e of entries) {
    if (!e.session) continue;
    const g = groups.get(e.session);
    if (g) g.push(e); else groups.set(e.session, [e]);
  }
  const replaced = new Map();
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    const held = new Set();
    for (const e of [...g].sort((a, b) => (b.main - a.main) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))) {
      const ids = e.main ? e.ids : e.messages?.keys();
      if (!ids) continue;
      if (!e.main) {
        let drop = null;
        for (const id of e.messages.keys()) if (id && held.has(id)) (drop ??= new Set()).add(id);
        if (drop) replaced.set(e, claudeCells(e.messages, drop));
      }
      for (const id of ids) if (id) held.add(id);
    }
  }
  return entries.map(e => replaced.get(e) ?? e.cells);
}

export const OPENCODE_HISTORY_SQL = `SELECT time_created, json_extract(data, '$.modelID') AS model_id,
    json_extract(data, '$.providerID') AS provider_id, json_extract(data, '$.tokens') AS tokens
  FROM message WHERE time_created >= ? AND json_extract(data, '$.role') = 'assistant'`;

/** Day x model sums of one OpenCode database (read-only). Rows before `cutoffStart` are not read. */
export function aggregateOpenCodeDb(DatabaseSync, file, { cutoffStart, cutoffDay }) {
  const cells = new Map();
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec('PRAGMA query_only = 1; PRAGMA busy_timeout = 1000;');
    for (const row of db.prepare(OPENCODE_HISTORY_SQL).all(cutoffStart)) {
      let t = null;
      try { t = JSON.parse(row.tokens); } catch {}
      const tok = opencodeTokens(t);
      if (!row.time_created || !(tok.input + tok.output + tok.cacheRead + tok.cacheWrite)) continue;
      const day = dayKey(row.time_created);
      if (day < cutoffDay) continue;
      const agentProvider = opencodeProvider(row.provider_id);
      if (agentProvider === 'local') continue;                 // a local model uses no quota (as the live count)
      const mi = modelInfo(str(row.model_id) || null, { agentProvider });
      addCell(cells, day, cellKey(mi.provider, mi.model ?? 'unknown'), tok, row.time_created);
    }
  } finally { db.close(); }
  return { cells };
}

/** Every configured OpenCode database that exists, summed. Absent from `sources` when none exists. */
async function readOpenCodeDbs(files, window, loadSqlite) {
  const present = files.filter(file => fs.existsSync(file));
  if (!present.length) return null;
  let DatabaseSync;
  try { ({ DatabaseSync } = await loadSqlite()); } catch { return { entries: [], source: { files: 0, readable: false } }; }
  const entries = [];
  for (const file of present) {
    try { entries.push({ agent: 'opencode', rootBedrock: false, cells: aggregateOpenCodeDb(DatabaseSync, file, window).cells }); }
    catch {}
  }
  return { entries, source: { files: entries.length, readable: entries.length > 0 } };
}

/** Day x model sums of one Codex rollout. Days before `cutoffDay` are dropped. */
export async function aggregateCodexFile(fh, size, { cutoffDay, signal } = {}) {
  const cells = new Map();
  let session = false, codexProvider = 'unknown', model = null, prev = zero();
  await readLines(fh, size, line => {
    if (line.subarray(0, CODEX_HEAD_BYTES).indexOf(CODEX_SKIP_HEAD) >= 0) return;
    if (!CODEX_MARKERS.some(m => line.indexOf(m) >= 0)) return;
    let j;
    try { j = JSON.parse(line.toString('utf8')); } catch { return; }
    if (!isObj(j) || !isObj(j.payload)) return;
    const p = j.payload;
    const ts = Date.parse(j.timestamp) || 0;
    if (j.type === 'session_meta' && str(p.id)) {
      session = true;
      codexProvider = p.model_provider === 'openai' ? 'openai' : 'unknown';
    }
    if (!session) return;
    let usage;
    if (j.type === 'turn_context') { if (str(p.model)) model = p.model; return; }
    if (j.type === 'token_usage_record') usage = p.thread_token_usage;
    else if (j.type === 'event_msg' && p.type === 'token_count') usage = p.info?.total_token_usage;
    if (!isObj(usage)) return;
    const tok = codexTokens(usage), delta = zero();
    for (const k of Object.keys(delta)) delta[k] = Math.max(0, tok[k] - prev[k]);
    prev = tok;      // repeated cumulative records (including the paired token_count event) never double count
    if (!ts || !(delta.input + delta.output + delta.cacheRead + delta.cacheWrite)) return;
    const day = dayKey(ts);
    if (day < cutoffDay) return;
    const mi = modelInfo(model, { codexProvider });
    addCell(cells, day, cellKey(mi.provider, mi.model ?? 'unknown'), delta, ts);
  }, signal);
  return { cells };
}

async function readDir(dir) {
  try { return await fsp.readdir(dir, { withFileTypes: true }); } catch (e) { return e; }
}

/** Every Claude transcript (main and subagent) under the configured roots, as {file, root, session, main}. */
async function listClaudeFiles(roots, signal) {
  const out = [];
  let readable = false;
  for (const root of roots) {
    const projects = await readDir(root.projects);
    if (projects instanceof Error) continue;
    readable = true;
    for (const p of projects) {
      if (signal?.aborted) throw new Error('HUD is closing');
      if (!p.isDirectory()) continue;
      const dir = path.join(root.projects, p.name);
      const ents = await readDir(dir);
      if (ents instanceof Error) continue;
      for (const e of ents) {
        if (e.isFile() && e.name.endsWith('.jsonl')) out.push({ file: path.join(dir, e.name), root, session: path.join(dir, e.name.slice(0, -6)).toLowerCase(), main: true });
        else if (e.isDirectory()) await walkSubagents(path.join(dir, e.name, 'subagents'), 0, root, out, path.join(dir, e.name).toLowerCase());
      }
    }
  }
  return { files: out, readable };
}

async function walkSubagents(dir, depth, root, out, session) {
  const ents = await readDir(dir);
  if (ents instanceof Error) return;
  for (const e of ents) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) { if (depth < SUBAGENT_DEPTH) await walkSubagents(f, depth + 1, root, out, session); }
    else if (e.isFile() && e.name.endsWith('.jsonl')) out.push({ file: f, root, session, main: false });
  }
}

/** Every Codex rollout under `<dir>/sessions` (numeric date folders, never symlinks or other CODEX_HOME files). */
async function listCodexFiles(directories, signal) {
  const out = [];
  let readable = false;
  const visit = async (dir, depth) => {
    if (signal?.aborted) throw new Error('HUD is closing');
    const ents = await readDir(dir);
    if (ents instanceof Error) return;
    if (!depth) readable = true;
    for (const e of ents) {
      const f = path.join(dir, e.name);
      if (e.isDirectory() && depth < 3 && /^\d+$/.test(e.name)) await visit(f, depth + 1);
      else if (e.isFile() && /^rollout-.*\.jsonl$/.test(e.name)) out.push({ file: f, root: null });
    }
  };
  for (const dir of directories) await visit(path.join(dir, 'sessions'), 0);
  return { files: out, readable };
}

/**
 * Builds the response from per-file cells. `entries` are {agent, cells, rootBedrock}.
 * Exported for the demo generator and tests; the shape is the PLAN contract.
 */
export function assembleHistory({ now, range = DEFAULT_RANGE, window, entries, sources, redact = s => s }) {
  const inWindow = new Set(window.dayKeys);
  const daily = new Map(window.dayKeys.map(day => [day, { day, tokens: zero(), byModel: {} }]));
  const models = new Map();
  const totals = zero();
  for (const { agent, cells, rootBedrock } of entries) {
    for (const [day, byKey] of cells) {
      if (!inWindow.has(day)) continue;
      const d = daily.get(day);
      for (const [rawKey, c] of byKey) {
        const sep = rawKey.indexOf('\u0000');
        let provider = rawKey.slice(0, sep);
        const rawModelId = rawKey.slice(sep + 1);
        if (provider === 'anthropic' && rootBedrock) provider = 'bedrock';
        const model = redact(rawModelId);
        const key = `${provider}:${model}`;
        let row = models.get(key);
        if (!row) {
          row = { key, model, provider, agent, tokens: zero(), messages: 0, firstAt: c.firstAt, lastAt: c.lastAt };
          models.set(key, row);
        }
        if (row.agent !== agent) row.agent = 'mixed';
        addTokens(row.tokens, c.tokens);
        row.messages += c.messages;
        row.firstAt = Math.min(row.firstAt, c.firstAt);
        row.lastAt = Math.max(row.lastAt, c.lastAt);
        addTokens(d.tokens, c.tokens);
        addTokens(d.byModel[key] ??= zero(), c.tokens);
        addTokens(totals, c.tokens);
      }
    }
  }
  return {
    generatedAt: now, range,
    today: window.today, cutoffDay: window.cutoffDay, days: window.dayKeys.length,
    sources,
    totals,
    models: [...models.values()].sort((a, b) => headline(b.tokens) - headline(a.tokens) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)),
    daily: [...daily.values()],
  };
}

/**
 * The on-demand history service.
 * @param {object} options
 * @param {{projects: string, bedrock?: boolean}[]} options.roots  Claude folders; `bedrock` is read at each assembly.
 * @param {string[]} options.codexRoots  CODEX_HOME folders (their `sessions` subfolder is read).
 * @param {string[]} [options.opencodeDbs]  OpenCode database files (read-only; a missing one is left out).
 * @param {(s: string) => string} [options.redact]  the snapshot's redactor, applied to model strings (D8).
 * @param {() => number} [options.clock]
 * @param {number} [options.ttlMs]  response cache lifetime.
 * @param {AbortSignal} [options.signal]  aborts a running scan when the HUD closes.
 * @param {(fn: Function) => Function} [options.task]  lifetime.task, so closing waits for a running scan.
 */
export function createUsageHistory({ roots = [], codexRoots = [], opencodeDbs = [], loadSqlite = () => import('node:sqlite'), redact = s => s, clock = Date.now, ttlMs = RESPONSE_TTL_MS,
  signal, task = fn => fn } = {}) {
  const cache = new Map();     // lower-case path -> {key, file, agent, root, session, main, size, mtimeMs, cells, ids | messages}
  const stats = { scans: 0, filesOpened: 0, bytesRead: 0, lastScanMs: 0 };
  const responses = new Map(); // range -> its last response
  const inflight = new Map();  // range being scanned -> promise of its response
  const reading = new Map();   // key -> promise: scans of two ranges read a file once
  let complete = false;        // every file was read once: from then on a scan costs the same for any range

  function readOnce(item, agent) {
    let read = reading.get(item.key);
    if (!read) reading.set(item.key, read = readOne(item, agent).finally(() => reading.delete(item.key)));
    return read;
  }
  async function readOne({ key, file, root, session, main }, agent) {
    let fh;
    try { fh = await fsp.open(file, 'r'); } catch { return false; }
    try {
      // Read against the open file's own size and mtime: those are the cache key for what was read.
      const fst = await fh.stat();
      stats.filesOpened++;
      stats.bytesRead += fst.size;
      const aggregate = agent === 'claude' ? aggregateClaudeFile : aggregateCodexFile;
      const { cells, messages } = await aggregate(fh, fst.size, { signal });
      const entry = { key, file, agent, root, session, main, size: fst.size, mtimeMs: fst.mtimeMs, cells };
      // The session dedupe needs a main transcript's ids only (its copies are always kept), and a subagent file's contributions.
      if (messages) { if (main) entry.ids = new Set(messages.keys()); else entry.messages = messages; }
      cache.set(key, entry);
      return true;
    } catch (e) {
      if (signal?.aborted) throw e;
      return false;                         // unreadable for now: keep what was read before, the next scan tries again
    } finally {
      // What was read is already in the cache: a failing close (nit b) must not fail the scan or hide that result.
      try { await fh.close(); } catch {}
    }
  }

  /** Read the files of `list` that changed and were written since `since`. `seen` gets every file's key and mtime. */
  async function scanSet(list, agent, since, seen) {
    const todo = [];
    for (const { file, root, session, main } of list) {
      if (signal?.aborted) throw new Error('HUD is closing');
      const key = file.toLowerCase();
      if (seen.has(key)) continue;           // the same file through two configured roots
      let st;
      try { st = await fsp.stat(file); } catch { continue; }
      seen.set(key, st.mtimeMs);
      if (st.mtimeMs < since) continue;      // D2: never opened
      const hit = cache.get(key);
      if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) continue;
      todo.push({ key, file, root, session, main });
    }
    todo.sort((a, b) => seen.get(b.key) - seen.get(a.key));   // newest first: a shorter range asked for meanwhile is soon ready
    let next = 0;
    const worker = async () => {
      while (next < todo.length) {
        const item = todo[next++];
        await readOnce(item, agent);         // a file that can't be read and never was is in no response
        await yieldToLoop();
      }
    };
    // Settle every reader before failing, so no file handle outlives a closing scan.
    const done = await Promise.allSettled(Array.from({ length: Math.min(READ_CONCURRENCY, todo.length) }, worker));
    const failed = done.find(r => r.status === 'rejected');
    if (failed) throw failed.reason;
  }

  /** Scan for `range`; returns the responses of that range and of every shorter one. */
  const scan = task(async function scan(range) {
    const started = clock();
    const limit = HISTORY_RANGES[range] === null ? { cutoffStart: 0, cutoffDay: '' } : historyWindow(started, HISTORY_RANGES[range]);
    const [claude, codex] = [await listClaudeFiles(roots, signal), await listCodexFiles(codexRoots, signal)];
    const seen = new Map();
    await scanSet(claude.files, 'claude', limit.cutoffStart, seen);
    await scanSet(codex.files, 'codex', limit.cutoffStart, seen);
    for (const key of cache.keys()) if (!seen.has(key)) cache.delete(key);   // deleted
    const opencode = await readOpenCodeDbs(opencodeDbs, limit, loadSqlite);
    if (range === 'all') complete = true;
    const now = clock(), results = new Map();
    for (const id of RANGE_IDS.slice(0, RANGE_IDS.indexOf(range) + 1)) {
      const days = HISTORY_RANGES[id];
      const fixed = days === null ? null : historyWindow(started, days);
      const files = [...cache.values()].filter(e => !fixed || seen.get(e.key) >= fixed.cutoffStart);
      const cells = dedupeClaudeSessions(files);
      const entries = files.map((e, i) => ({ agent: e.agent, cells: cells[i], rootBedrock: !!e.root?.bedrock }));
      if (opencode) entries.push(...opencode.entries);
      const count = agent => files.reduce((n, e) => n + (e.agent === agent), 0);
      results.set(id, assembleHistory({
        now, range: id, window: fixed ?? allTimeWindow(started, entries.map(e => e.cells)), entries, redact,
        sources: { claude: { files: count('claude'), readable: claude.readable }, codex: { files: count('codex'), readable: codex.readable },
          ...(opencode && { opencode: opencode.source }) },
      }));
    }
    stats.scans++;
    stats.lastScanMs = clock() - started;
    return results;
  });

  // A scan that crosses midnight describes the old day's window, and callers that joined it are already on the new day:
  // scan once more for the new day (nit d). Two midnights in one request can't happen, so a second scan is the last.
  async function scanForToday(range) {
    let results = await scan(range);
    if (results && dayKey(clock()) !== results.get(range).today) results = await scan(range);
    if (!results) throw new Error('HUD is closing');
    return results;
  }
  function refresh(range) {
    const wide = complete ? 'all' : range;
    let pending = inflight.get(wide);
    if (!pending) {
      pending = scanForToday(wide).then(results => {
        // A scan of another range may have finished meanwhile: the newest numbers stay.
        for (const [id, result] of results) if (!(responses.get(id)?.generatedAt > result.generatedAt)) responses.set(id, result);
      }).finally(() => inflight.delete(wide));
      inflight.set(wide, pending);
    }
    return pending.then(() => responses.get(range));
  }

  /**
   * The history response of one range (PLAN contract). Kept for `ttlMs` within the same local day; concurrent calls
   * share a scan. With `cached`, today's last response comes back at once whatever its age: `stale: true` says that a
   * refresh is running, which a call without `cached` waits for.
   */
  async function read({ range = DEFAULT_RANGE, cached = false } = {}) {
    if (!isHistoryRange(range)) throw new RangeError('Unknown history range');
    const now = clock(), last = responses.get(range);
    if (last && last.today === dayKey(now)) {
      if (now - last.generatedAt < ttlMs) return last;
      if (cached) { refresh(range).catch(() => {}); return { ...last, stale: true }; }
    }
    return refresh(range);
  }

  /** Read everything once, shortest range first, so the page finds its numbers ready. */
  async function warm() { for (const range of RANGE_IDS) await read({ range }); }

  return { read, warm, stats: () => ({ ...stats, cachedFiles: cache.size }) };
}

// ---------------------------------------------------------------------------------------------------------------------
// Demo history (D11): deterministic synthetic usage. The numbers depend only on the calendar day and the model, so
// every request on the same day returns the same days, and the smoke and /design can rely on them.

const DEMO_MODELS = [
  { agent: 'claude', provider: 'anthropic', model: 'claude-opus-5-5', scale: 1, out: 0.022 },
  { agent: 'claude', provider: 'anthropic', model: 'claude-sonnet-5-5', scale: 0.55, out: 0.03 },
  { agent: 'codex', provider: 'openai', model: 'gpt-5.5-codex', scale: 0.35, out: 0.02 },
  { agent: 'claude', provider: 'bedrock', model: 'claude-sonnet-5-5', scale: 0.22, out: 0.03 },
  { agent: 'claude', provider: 'anthropic', model: 'claude-haiku-5-5', scale: 0.16, out: 0.04 },
  { agent: 'claude', provider: 'anthropic', model: 'claude-fable-5-2', scale: 0.08, out: 0.025, maxAge: 17 },
  { agent: 'claude', provider: 'anthropic', model: 'claude-opus-4-8', scale: 0.05, out: 0.02, minAge: 20 },
];

function hashSeed(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function seeded(seed) {   // mulberry32
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DEMO_ALL_DAYS = 140;     // enough for "all time" to be drawn by week

/** Synthetic history for `now` in the contract shape. Today's numbers grow with the time of day. */
export function demoUsageHistory(now, range = DEFAULT_RANGE) {
  const window = historyWindow(now, HISTORY_RANGES[range] ?? DEMO_ALL_DAYS);
  const dayFraction = Math.min(1, Math.max(0.05, (now - startOfDay(now)) / 86_400_000));
  const entries = DEMO_MODELS.map(m => ({ agent: m.agent, rootBedrock: false, cells: new Map() }));
  window.dayKeys.forEach((day, index) => {
    const weekday = new Date(`${day}T12:00:00`).getDay();
    const weekend = weekday === 0 || weekday === 6;
    DEMO_MODELS.forEach((m, i) => {
      const age = window.dayKeys.length - 1 - index;
      if (age > (m.maxAge ?? Infinity) || age < (m.minAge ?? 0)) return;
      const rnd = seeded(hashSeed(`${day}|${m.provider}:${m.model}`));
      if (rnd() < (weekend ? 0.45 : 0.08)) return;                 // a quiet day for this model
      const today = index === window.dayKeys.length - 1;
      const size = m.scale * (weekend ? 0.3 : 1) * (0.4 + rnd() * 1.2) * (today ? dayFraction : 1);
      const cacheRead = Math.round(size * 42_000_000);
      const tok = {
        input: Math.round(size * 60_000 + rnd() * 5_000),
        output: Math.round(cacheRead * m.out * (0.7 + rnd() * 0.6)),
        cacheRead,
        cacheWrite: Math.round(cacheRead * (0.04 + rnd() * 0.05)),
      };
      const messages = Math.max(1, Math.round(size * 900));
      const dayStart = new Date(`${day}T00:00:00`).getTime();
      const firstAt = dayStart + Math.round((8 + rnd() * 2) * 3_600_000);
      const lastAt = today ? Math.max(firstAt, now - 60_000) : dayStart + Math.round((17 + rnd() * 5) * 3_600_000);
      entries[i].cells.set(day, new Map([[cellKey(m.provider, m.model), { tokens: tok, messages, firstAt: Math.min(firstAt, lastAt), lastAt }]]));
    });
  });
  return assembleHistory({
    now, range, window, entries,
    sources: { claude: { files: 0, readable: true }, codex: { files: 0, readable: true } },
  });
}

/** The demo service: the same `read()` as the live one, over demoUsageHistory(). */
export function createDemoUsageHistory({ clock = Date.now } = {}) {
  return { read: async ({ range } = {}) => demoUsageHistory(clock(), range), stats: () => ({ scans: 0, filesOpened: 0, bytesRead: 0, cachedFiles: 0 }) };
}
