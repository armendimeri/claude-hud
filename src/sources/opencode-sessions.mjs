import fs from 'node:fs';
import { addDay, addPulse, addTokens, dayKey, minuteOf, startOfDay, zero } from '../domain/models.mjs';
import { ENDED_KEEP_MS, createTranscriptInfo } from '../domain/sessions.mjs';
import { isObj, oneLine, runsInBackground, str, truncate } from '../domain/tools.mjs';
import { opencodeProvider, opencodeTokens } from './transcript-rules.mjs';

// OpenCode sessions (opencode-support). OpenCode keeps every session in one SQLite database
// (`~/.local/share/opencode/opencode.db`, WAL mode). The same file also holds account tokens and credentials, so this
// module reads ONLY the tables and columns in SQL below, through a read-only connection with `query_only` set. It
// never writes, checkpoints or attaches. tests/opencode.test.mjs fails if another table name appears in this file.

export const OPENCODE_ID_PREFIX = 'opencode:';
const STEP_GRACE_MS = 2 * 60_000;     // a prompt with no reply yet, or a step that ended in tool calls, counts as busy this long
const FORGET_MS = 24 * 3600_000;      // an idle session silent this long is forgotten (re-read in full if it moves again)
const SESSION_BATCH = 500;

export const OPENCODE_SQL = Object.freeze({
  sessions: `SELECT id, parent_id, directory, title, version, agent, model, time_created, time_updated, time_archived
    FROM session WHERE time_updated > ? ORDER BY time_updated LIMIT ${SESSION_BATCH}`,
  messages: `SELECT id, time_created, time_updated,
      json_extract(data, '$.role') AS role, json_extract(data, '$.time.completed') AS completed,
      json_extract(data, '$.finish') AS finish, json_extract(data, '$.error.name') AS error,
      json_extract(data, '$.modelID') AS model_id, json_extract(data, '$.providerID') AS provider_id,
      json_extract(data, '$.tokens') AS tokens, json_extract(data, '$.path.cwd') AS cwd
    FROM message WHERE session_id = ? AND time_updated > ? ORDER BY time_updated, id`,
  tools: `SELECT id, time_created, time_updated,
      json_extract(data, '$.tool') AS tool, json_extract(data, '$.state.status') AS status,
      json_extract(data, '$.state.input') AS input
    FROM part WHERE session_id = ? AND time_updated > ? AND json_extract(data, '$.type') = 'tool'
    ORDER BY time_updated, id`,
});

// OpenCode tool names and inputs, mapped onto the names the shared tool summary knows.
const TOOL_NAMES = {
  bash: 'Bash', read: 'Read', write: 'Write', edit: 'Edit', multiedit: 'MultiEdit', glob: 'Glob', grep: 'Grep',
  list: 'LS', webfetch: 'WebFetch', websearch: 'WebSearch', codesearch: 'WebSearch', task: 'Task',
  todowrite: 'TodoWrite', todoread: 'TodoRead', patch: 'apply_patch', apply_patch: 'apply_patch', skill: 'Skill',
  question: 'request_user_input',
};
export const toolName = tool => TOOL_NAMES[str(tool)] || str(tool) || 'tool';
export function toolInput(input) {
  if (!isObj(input)) return {};
  return { ...input, file_path: str(input.filePath) || str(input.file_path) || undefined };
}
const parseJson = v => { if (typeof v !== 'string') return v ?? null; try { return JSON.parse(v); } catch { return null; } };

/**
 * @param {object} o
 * @param {string[]} o.databases  configured database files (a missing one is normal)
 * @param {object} o.lifetime     the runtime lifetime (task, signal)
 * @param {(raw: string) => string} o.redact
 * @param {(name: string, input: object, cwd: string|null) => string} o.summarizeTool
 * @param {(id: string, meta: object, tail: object) => object} o.onSession   returns the HUD session for `opencode:<id>`
 * @param {(s: object, cwd: string) => void} o.onCwd
 * @param {(s: object, ts: number) => void} o.onActivity
 * @param {(s: object, state: 'busy'|'idle'|'done'|'aborted', ts: number, key: string) => void} o.onStatus
 * @param {(s: object, id: string, name: string, summary: string, ts: number, open: boolean) => void} o.onTool
 * @param {(s: object, name: string) => void} o.onToolDone
 * @param {(s: object, reason: string) => void} o.onArchived
 * @param {(s: object) => void} o.onForget
 * @param {() => void} o.onChange
 * @param {() => Promise<{DatabaseSync: Function}>} [o.loadSqlite]
 */
export function createOpenCodeSessions({ databases, lifetime, redact, summarizeTool, onSession, onCwd, onActivity, onStatus,
  onTool, onToolDone, onArchived, onForget, onChange, loadSqlite = () => import('node:sqlite'), clock = Date.now }) {
  const stores = databases.map(file => ({ file, db: null, statements: null, version: null, cursor: 0, entries: new Map() }));
  const monitoring = { readable: false, error: null };
  let sqlite = null, sqliteError = null, scanning = false;

  async function sqliteModule() {
    if (sqlite || sqliteError) return sqlite;
    try { sqlite = await loadSqlite(); }
    catch { sqliteError = 'node:sqlite is unavailable: use Node 22.13 or later, or start Node with --experimental-sqlite'; }
    return sqlite;
  }

  function open(store) {
    if (store.db) return true;
    if (!fs.existsSync(store.file)) return false;
    const db = new sqlite.DatabaseSync(store.file, { readOnly: true });
    try {
      db.exec('PRAGMA query_only = 1; PRAGMA busy_timeout = 200;');
      store.statements = Object.fromEntries(Object.entries(OPENCODE_SQL).map(([k, sql]) => [k, db.prepare(sql)]));
      store.version = null;
      store.db = db;
      return true;
    } catch (e) { try { db.close(); } catch {} throw e; }
  }
  function close(store) {
    try { store.db?.close(); } catch {}
    store.db = null; store.statements = null; store.version = null;
  }

  function newEntry(store, row) {
    const info = createTranscriptInfo();
    info.sessionId = OPENCODE_ID_PREFIX + row.id;
    const tail = { file: store.file, info, owner: null };
    const entry = { nativeId: row.id, tail, session: null, msgCursor: 0, toolCursor: 0, msgs: new Map(), tools: new Map(),
      latest: null, state: null, doneKeys: new Set(), parent: null };
    store.entries.set(row.id, entry);
    return entry;
  }

  function applySession(store, row) {
    let entry = store.entries.get(row.id);
    if (row.time_archived) {
      if (entry?.session) onArchived(entry.session, 'archived');
      return;
    }
    if (!entry) entry = newEntry(store, row);
    const info = entry.tail.info;
    const model = parseJson(row.model);
    info.title = truncate(redact(oneLine(str(row.title))), 300) || null;
    if (!info.modelRaw && str(model?.id)) {
      info.modelRaw = model.id;
      info.agentProvider = opencodeProvider(model.providerID);
    }
    if (str(row.directory)) info.cwd = row.directory;
    info.firstTs ||= row.time_created || 0;
    entry.parent = str(row.parent_id) ? OPENCODE_ID_PREFIX + row.parent_id : null;
    const s = onSession(OPENCODE_ID_PREFIX + row.id, {
      entrypoint: 'opencode', version: str(row.version) || null, startedAt: row.time_created || null,
      opencodeParent: entry.parent, kind: str(row.agent) || 'OpenCode',
      opencode: { db: store.file, nativeId: row.id },
    }, entry.tail);
    entry.session = s;
    entry.tail.owner = { session: s, agentId: null };
    if (info.cwd) onCwd(s, info.cwd);
  }

  function applyMessages(store, entry) {
    const info = entry.tail.info, s = entry.session;
    for (const m of store.statements.messages.all(entry.nativeId, entry.msgCursor)) {
      entry.msgCursor = Math.max(entry.msgCursor, m.time_updated);
      const at = Math.max(m.time_updated || 0, m.completed || 0);
      const advanced = at > info.lastTs;
      info.lastTs = Math.max(info.lastTs, at);
      if (advanced) onActivity(s, at);
      const prev = entry.msgs.get(m.id);
      const record = { role: m.role, created: m.time_created, completed: m.completed || null, finish: str(m.finish) || null,
        error: str(m.error) || null, tok: m.role === 'assistant' ? opencodeTokens(parseJson(m.tokens)) : zero() };
      entry.msgs.set(m.id, record);
      if (!entry.latest || record.created > entry.latest.record.created
        || (record.created === entry.latest.record.created && m.id >= entry.latest.id)) entry.latest = { id: m.id, record };
      if (m.role !== 'assistant') continue;
      if (str(m.model_id)) {
        info.modelRaw = m.model_id;
        info.agentProvider = opencodeProvider(m.provider_id);
      }
      if (str(m.cwd) && m.cwd !== info.cwd) { info.cwd = m.cwd; onCwd(s, m.cwd); }
      // Each message counts once: an update adds only its difference, on the day the message was created.
      const delta = addTokens({ ...record.tok }, prev?.tok || zero(), -1);
      addTokens(info.tokens, delta);
      if (m.time_created) {
        // A local model uses no quota: its tokens stay in the session, out of "Tokens today".
        if (opencodeProvider(m.provider_id) !== 'local') addDay(info, dayKey(m.time_created), delta, 1);
        addPulse(info.byMinute, minuteOf(record.completed || m.time_updated), delta.output, minuteOf(clock()));
      }
      const used = record.tok.input + record.tok.cacheRead + record.tok.cacheWrite + record.tok.output;
      if (used && (!entry.lastUsedAt || m.time_created >= entry.lastUsedAt)) { info.lastUsed = used; entry.lastUsedAt = m.time_created; }
    }
  }

  function applyTools(store, entry) {
    const info = entry.tail.info, s = entry.session;
    for (const p of store.statements.tools.all(entry.nativeId, entry.toolCursor)) {
      entry.toolCursor = Math.max(entry.toolCursor, p.time_updated);
      const name = toolName(p.tool);
      const open = p.status === 'pending' || p.status === 'running';
      if (p.time_updated > info.lastTs) { info.lastTs = p.time_updated; onActivity(s, p.time_updated); }
      if (!info.toolIds.has(p.id)) {
        const input = toolInput(parseJson(p.input));
        const summary = summarizeTool(name, input, info.cwd);
        info.toolIds.add(p.id);
        if (open) {
          info.openTools.set(p.id, { id: p.id, name, summary, since: p.time_created, background: runsInBackground(input) });
          if (info.openTools.size > 50) info.openTools.delete(info.openTools.keys().next().value);
        }
        onTool(s, p.id, name, summary, p.time_created, open);
      }
      if (!open && info.openTools.has(p.id)) { info.openTools.delete(p.id); onToolDone(s, name); }
    }
  }

  /** busy while a reply is being written, between the steps of one turn, or just after a prompt; idle otherwise. */
  function evaluate(entry, now) {
    const latest = entry.latest;
    if (!latest || !entry.session) return;
    const r = latest.record;
    let state, at, key = latest.id;
    if (r.role === 'user') { state = now - r.created < STEP_GRACE_MS ? 'busy' : 'idle'; at = r.created; }
    else if (!r.completed && !r.error) { state = now - Math.max(r.created, entry.tail.info.lastTs) < ENDED_KEEP_MS ? 'busy' : 'idle'; at = r.created; }
    else if (r.finish === 'tool-calls' && !r.error) { state = now - r.completed < STEP_GRACE_MS ? 'busy' : 'idle'; at = r.completed; }
    else { state = r.error ? 'aborted' : 'done'; at = r.completed || entry.tail.info.lastTs || r.created; }
    if (state === 'busy') {
      const start = turnStart(entry, r.created);
      if (entry.state !== 'busy') onStatus(entry.session, 'busy', start, key);
    } else if (state === 'done' || state === 'aborted') {
      if (!entry.doneKeys.has(key)) { entry.doneKeys.add(key); entry.tail.info.openTools.clear(); onStatus(entry.session, state, at, key); }
      state = 'idle';
    } else if (entry.state !== 'idle') onStatus(entry.session, 'idle', at, key);
    entry.state = state;
  }
  /** The newest user prompt at or before `ts`: when the current turn started. */
  function turnStart(entry, ts) {
    let best = 0;
    for (const r of entry.msgs.values()) if (r.role === 'user' && r.created <= ts && r.created > best) best = r.created;
    return best || ts;
  }

  function scanStore(store, force, now) {
    if (!open(store)) { close(store); return false; }
    const version = store.statements && store.db.prepare('PRAGMA data_version').get().data_version;
    const changed = force || version !== store.version;
    store.version = version;
    if (changed) {
      if (!store.cursor) store.cursor = Math.min(startOfDay(now), now - ENDED_KEEP_MS);
      let rows;
      do {
        rows = store.statements.sessions.all(store.cursor);
        for (const row of rows) { store.cursor = Math.max(store.cursor, row.time_updated); applySession(store, row); }
      } while (rows.length === SESSION_BATCH && !lifetime.signal.aborted);
      for (const entry of store.entries.values()) {
        if (!entry.session) continue;
        applyMessages(store, entry);
        applyTools(store, entry);
      }
    }
    for (const [id, entry] of store.entries) {
      if (!entry.session) { store.entries.delete(id); continue; }
      evaluate(entry, now);
      if (entry.state !== 'busy' && now - (entry.tail.info.lastTs || entry.tail.info.firstTs) > FORGET_MS) {
        store.entries.delete(id); entry.tail.owner = null; onForget(entry.session);
      }
    }
    return true;
  }

  const scan = lifetime.task(async function (force = false) {
    if (scanning || lifetime.signal.aborted) return;
    scanning = true;
    let readable = false, error = null;
    try {
      if (!stores.length) return;
      if (!(await sqliteModule())) { error = sqliteError; return; }
      const now = clock();
      for (const store of stores) {
        try { if (scanStore(store, force, now)) readable = true; }
        catch (e) {
          // A busy, locked or half-written database is retried on the next poll with a fresh connection.
          close(store);
          error = `OpenCode database: ${e.code || e.errcode || 'unreadable'}`;
        }
      }
    } finally {
      scanning = false;
      monitoring.readable = readable; monitoring.error = error;
      onChange();
    }
  });

  return {
    scan,
    monitoring: () => ({ ...monitoring }),
    /** Every session's token record, for "Tokens today". */
    tails: () => stores.flatMap(store => [...store.entries.values()].map(e => e.tail)),
    close() { for (const store of stores) close(store); },
  };
}
