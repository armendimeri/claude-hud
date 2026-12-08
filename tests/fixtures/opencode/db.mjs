// A synthetic OpenCode database (opencode-support). The tables the HUD reads have OpenCode 1.19.6's columns; `account`
// and `credential` are there too, holding marker strings that must never reach a HUD payload. Every value is synthetic.
// Writes run in a child Node process, so the test runner itself needs no --experimental-sqlite flag.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { NODE_FLAGS } from '../../helpers.mjs';

export const SECRET_MARKERS = ['ACCOUNT_SECRET_MARKER', 'CREDENTIAL_SECRET_MARKER'];

const SCHEMA = `
PRAGMA journal_mode = WAL;
CREATE TABLE project (id text PRIMARY KEY, worktree text NOT NULL, vcs text, name text, icon_url text, icon_url_override text,
  icon_color text, time_created integer NOT NULL, time_updated integer NOT NULL, time_initialized integer, sandboxes text NOT NULL, commands text);
CREATE TABLE session (id text PRIMARY KEY, project_id text NOT NULL, workspace_id text, parent_id text, slug text NOT NULL,
  directory text NOT NULL, path text, title text NOT NULL, version text NOT NULL, share_url text, summary_additions integer,
  summary_deletions integer, summary_files integer, summary_diffs text, metadata text, cost real DEFAULT 0 NOT NULL,
  tokens_input integer DEFAULT 0 NOT NULL, tokens_output integer DEFAULT 0 NOT NULL, tokens_reasoning integer DEFAULT 0 NOT NULL,
  tokens_cache_read integer DEFAULT 0 NOT NULL, tokens_cache_write integer DEFAULT 0 NOT NULL, revert text, permission text,
  agent text, model text, time_created integer NOT NULL, time_updated integer NOT NULL, time_compacting integer, time_archived integer);
CREATE INDEX session_parent_idx ON session (parent_id);
CREATE TABLE message (id text PRIMARY KEY, session_id text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL);
CREATE INDEX message_session_time_created_id_idx ON message (session_id, time_created, id);
CREATE TABLE part (id text PRIMARY KEY, message_id text NOT NULL, session_id text NOT NULL, time_created integer NOT NULL,
  time_updated integer NOT NULL, data text NOT NULL);
CREATE INDEX part_session_idx ON part (session_id);
CREATE TABLE account (id text PRIMARY KEY, email text NOT NULL, url text NOT NULL, access_token text NOT NULL,
  refresh_token text NOT NULL, token_expiry integer, time_created integer NOT NULL, time_updated integer NOT NULL);
CREATE TABLE credential (id text PRIMARY KEY, integration_id text, label text NOT NULL, value text NOT NULL, connector_id text,
  method_id text, active integer, time_created integer NOT NULL, time_updated integer NOT NULL);
INSERT INTO account VALUES ('acc1', 'someone@example.invalid', 'https://example.invalid', '${SECRET_MARKERS[0]}', '${SECRET_MARKERS[0]}', 0, 0, 0);
INSERT INTO credential VALUES ('cred1', null, 'key', '${SECRET_MARKERS[1]}', null, null, 1, 0, 0);
`;

const RUNNER = `
const { DatabaseSync } = require('node:sqlite');
let input = '';
process.stdin.on('data', c => input += c).on('end', () => {
  const { file, steps } = JSON.parse(input);
  const db = new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout = 2000');
  for (const step of steps) typeof step === 'string' ? db.exec(step) : db.prepare(step[0]).run(...step.slice(1));
  db.close();
});`;

/** Runs SQL steps (a string is executed as a script, an array is [sql, ...params]) against `file`, creating it if needed. */
export function sqlite(file, steps) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  execFileSync(process.execPath, [...NODE_FLAGS, '-e', RUNNER], { input: JSON.stringify({ file, steps }), windowsHide: true });
}

export const createDb = file => sqlite(file, [SCHEMA]);

export function session({ id, parent = null, directory, title = 'New session', agent = 'build', model, created, updated = created, archived = null }) {
  return ['INSERT OR REPLACE INTO session (id, project_id, parent_id, slug, directory, title, version, agent, model, time_created, time_updated, time_archived) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    id, 'proj1', parent, id, directory, title, '1.19.6', agent, JSON.stringify(model), created, updated, archived];
}
export const touchSession = (id, at) => ['UPDATE session SET time_updated = ? WHERE id = ?', at, id];

export function message({ id, session, role, created, updated = created, completed = null, finish = null, error = null,
  modelID, providerID, tokens = null, cwd = null }) {
  const data = role === 'user'
    ? { role, time: { created }, agent: 'build', model: { providerID, modelID } }
    : { role, time: { created, ...(completed && { completed }) }, ...(finish && { finish }), ...(error && { error: { name: error, data: {} } }),
      parentID: 'msg_user', modelID, providerID, mode: 'build', agent: 'build', path: { cwd, root: cwd }, cost: 0,
      tokens: tokens ?? { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } };
  return ['INSERT OR REPLACE INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)', id, session, created, updated, JSON.stringify(data)];
}

export function part({ id, message: messageId, session, created, updated = created, type = 'tool', tool, status, input = {}, text, extra = {} }) {
  const data = type === 'tool'
    ? { type, callID: 'call_' + id, tool, state: { status, input, ...(status === 'completed' && { output: 'PRIVATE_TOOL_OUTPUT', title: 't' }) } }
    : { type, text, ...extra };
  return ['INSERT OR REPLACE INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?)',
    id, messageId, session, created, updated, JSON.stringify(data)];
}
