import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { HistoryError } from './errors.mjs';
import { createCursorCodec, entityTag } from './cursor.mjs';
import { toolInput, toolName } from '../opencode-sessions.mjs';

// Private OpenCode history (opencode-support D9). OpenCode keeps a conversation as rows in its SQLite database, not
// as a file, so this reader pages by row instead of by byte offset, under the same contract as reader.mjs:
// {entries, before, after, gap}, at most `entries` per page, `entryBytes` per entry, signed cursors bound to the entity.
//
// Shown: the text parts of user and assistant messages that OpenCode marks neither `synthetic` (injected file
// contents, reminders) nor `ignored`, plus one redacted summary per tool part. Hidden: reasoning, tool input and
// output, patches, snapshots, compaction and every other part type. Only `part` and `message` are read, through a
// read-only connection, and only the database configured for this HUD (never a path from the browser).
//
// Part ids are time-ordered, so a page is a range of part ids. A cursor holds the boundary part's id; if that part is
// gone (compaction, revert, deletion) the cursor is stale and the client refreshes, as with a rewritten transcript.

export const OPENCODE_CONVERSATION_SQL = Object.freeze({
  older: `SELECT p.id, p.time_created, json_extract(p.data, '$.type') AS type, substr(json_extract(p.data, '$.text'), 1, ?) AS text,
      length(json_extract(p.data, '$.text')) AS text_length, json_extract(p.data, '$.tool') AS tool,
      json_extract(p.data, '$.state.input') AS input, json_extract(m.data, '$.role') AS role
    FROM part p JOIN message m ON m.id = p.message_id
    WHERE p.session_id = ? AND p.id < ? AND (json_extract(p.data, '$.type') = 'tool' OR (json_extract(p.data, '$.type') = 'text'
      AND coalesce(json_extract(p.data, '$.synthetic'), 0) = 0 AND coalesce(json_extract(p.data, '$.ignored'), 0) = 0))
    ORDER BY p.id DESC LIMIT ?`,
  newer: `SELECT p.id, p.time_created, json_extract(p.data, '$.type') AS type, substr(json_extract(p.data, '$.text'), 1, ?) AS text,
      length(json_extract(p.data, '$.text')) AS text_length, json_extract(p.data, '$.tool') AS tool,
      json_extract(p.data, '$.state.input') AS input, json_extract(m.data, '$.role') AS role
    FROM part p JOIN message m ON m.id = p.message_id
    WHERE p.session_id = ? AND p.id > ? AND (json_extract(p.data, '$.type') = 'tool' OR (json_extract(p.data, '$.type') = 'text'
      AND coalesce(json_extract(p.data, '$.synthetic'), 0) = 0 AND coalesce(json_extract(p.data, '$.ignored'), 0) = 0))
    ORDER BY p.id ASC LIMIT ?`,
  exists: 'SELECT 1 AS found FROM part WHERE id = ? AND session_id = ?',
});

const TRUNCATION = ' … [truncated]';
const caseFold = p => process.platform === 'win32' ? p.toLowerCase() : p;
const NEWEST = '￿';     // sorts after every part id: "no upper boundary"

async function realPath(p) { try { return await fs.realpath(p); } catch { return null; } }

/** The configured database this record names, or an `unavailable` error. Never a path the browser supplied. */
export async function opencodeDatabase(record, roots = []) {
  if (record?.provider !== 'opencode' || typeof record.db !== 'string' || !record.db || typeof record.native?.sessionId !== 'string'
    || !record.native.sessionId) throw new HistoryError('unavailable', 'no source');
  const file = await realPath(record.db);
  if (!file) throw new HistoryError('unavailable', 'missing');
  const allowed = (await Promise.all(roots.map(realPath))).filter(Boolean).map(caseFold);
  if (!allowed.includes(caseFold(file))) throw new HistoryError('unavailable', 'outside configured roots');
  if (!(await fs.stat(file)).isFile()) throw new HistoryError('unavailable', 'not a file');
  return file;
}

function cap(text, length, max) {
  const bytes = Buffer.from(text);
  if (length <= text.length && bytes.length <= max) return { text, truncated: false };
  let end = Math.min(bytes.length, max - Buffer.byteLength(TRUNCATION));
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;     // whole code points only
  return { text: bytes.toString('utf8', 0, end) + TRUNCATION, truncated: true };
}

/**
 * @param {{summarizeTool: Function, limits: {entries: number, entryBytes: number}, key?: Buffer, instance?: string,
 *   loadSqlite?: () => Promise<{DatabaseSync: Function}>}} options
 */
export function createOpenCodeHistory({ summarizeTool, limits, key, instance, loadSqlite = () => import('node:sqlite') }) {
  const codec = createCursorCodec({ key, instance });

  function entryOf(row, cwd) {
    if (row.type === 'tool') {
      const name = toolName(row.tool);
      let input = null;
      try { input = JSON.parse(row.input); } catch {}
      const summary = summarizeTool(name, toolInput(input), cwd || '');
      return { id: 'oc:' + row.id, at: row.time_created || null, kind: 'tool', text: summary ? name + ' · ' + summary : name };
    }
    const text = typeof row.text === 'string' ? row.text : '';
    if (!text.trim()) return null;
    const capped = cap(text, row.text_length || text.length, limits.entryBytes);
    return { id: 'oc:' + row.id, at: row.time_created || null, kind: row.role === 'user' ? 'user' : 'assistant', text: capped.text,
      ...(capped.truncated && { truncated: true }) };
  }

  /** readHistory over an OpenCode record. `roots` are the configured database files. */
  async function readHistory({ record, roots, selection, before = null, after = null, signal } = {}) {
    if (before != null && after != null) throw new HistoryError('bad_request', 'both cursors');
    const entity = entityTag('opencode', selection);
    const cursor = before != null ? codec.decode(before, { entity, direction: 'b' })
      : after != null ? codec.decode(after, { entity, direction: 'f' }) : null;
    const file = await opencodeDatabase(record, roots);
    const sessionId = record.native.sessionId;
    const generation = crypto.createHash('sha256').update(caseFold(file) + '\u0000' + sessionId).digest('base64url').slice(0, 22);
    if (cursor && cursor.g !== generation) throw new HistoryError('stale_cursor', 'generation');
    signal?.throwIfAborted();
    let sqlite;
    try { sqlite = await loadSqlite(); } catch { throw new HistoryError('unavailable', 'node:sqlite unavailable'); }
    const db = new sqlite.DatabaseSync(file, { readOnly: true });
    try {
      db.exec('PRAGMA query_only = 1; PRAGMA busy_timeout = 500;');
      const boundary = cursor ? cursor.k[0] : null;
      if (cursor && boundary && !db.prepare(OPENCODE_CONVERSATION_SQL.exists).get(boundary, sessionId)) {
        throw new HistoryError('stale_cursor', 'boundary removed');
      }
      const take = limits.entries + 1, chars = limits.entryBytes;
      const rows = after != null
        ? db.prepare(OPENCODE_CONVERSATION_SQL.newer).all(chars, sessionId, boundary || '', take)
        : db.prepare(OPENCODE_CONVERSATION_SQL.older).all(chars, sessionId, boundary || NEWEST, take).reverse();
      signal?.throwIfAborted();
      const more = rows.length > limits.entries;
      const page = after != null ? rows.slice(0, limits.entries) : rows.slice(rows.length - Math.min(rows.length, limits.entries));
      const entries = page.map(row => entryOf(row, record.cwd)).filter(Boolean);
      const encode = (d, id) => codec.encode({ e: entity, g: generation, d, o: 0, s: false, a: '', k: id ? [id] : [] });
      const first = page[0]?.id, last = page.at(-1)?.id;
      let older = null, newer = null;
      if (after != null) newer = encode('f', last || boundary);
      else {
        if (more) older = encode('b', first);
        if (!cursor) newer = encode('f', last || null);
      }
      return { entries, before: older, after: newer, gap: null };
    } catch (error) {
      if (error instanceof HistoryError) throw error;
      throw new HistoryError('unavailable', 'database busy or unreadable');
    } finally {
      try { db.close(); } catch {}
    }
  }

  return { readHistory, instance: codec.instance };
}

