import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { addDay, addPulse, addTokens, dayKey, minuteOf, normalizeModel, startOfDay, zero } from '../domain/models.mjs';
import { AGENT_TOOLS, isObj, runsInBackground, str } from '../domain/tools.mjs';
import { ENDED_KEEP_MS } from '../domain/sessions.mjs';
import { apiRequestModel, claudeTokens, isApiRequestLine, isBedrockMessageId, isSkippedLine, skipLargeLine, taskNotice, taskNotices } from './transcript-rules.mjs';

const SUBAGENT_DEPTH = 3;

async function readJson(file) { try { return JSON.parse((await fsp.readFile(file, 'utf8')).replace(/^\uFEFF/, '')); } catch { return null; } }

export function createClaudeTranscripts({ roots, lifetime, reader, summarizeTool, findSession, onRecentSession,
  onActivity, onTool, collectPrompt, onAgentCall, onAgentResult, onAttach, onCwd, onSubagentMeta, findOrAssignSubagent,
  closeFromRecord, onAgentNotice, onSubWork, applyNotices, onChange }) {
  const readTail = reader.read;
  function getTail(file) {
    const t = reader.open(file, processLine, onReset, skipLargeLine);
    const key = file.toLowerCase();
    t.info.rootBedrock = !!roots.find(root => key.startsWith(root.projects.toLowerCase() + path.sep))?.bedrock;
    joinSession(t);
    return t;
  }

  // Session dedupe (token-history-followups D2). A forked subagent's transcript starts with a copy of the parent's last
  // assistant line: the same message id and API request, sometimes with an earlier streaming snapshot of its usage.
  // Within one session folder (<project>/<session>.jsonl and every file under <project>/<session>/subagents/) a message
  // id counts in one tail only: the main transcript's if it holds the id, else the subagent file with the smallest
  // lower-case path, whatever order the files are read in. The history applies the same rule (dedupeClaudeSessions in
  // usage-history.mjs). Every tail keeps its own copy in info.msgs with a `counted` flag, so the registry is just the
  // session's tails: when a better tail reports the id the current one gives it up, and when the counting tail is reset
  // (its file shrank or was replaced) the best remaining copy counts again. The reader never drops a tail, so a group
  // lives exactly as long as its tails do. Keep every message contribution for that lifetime so a late copy can still
  // find the original and so resetting the winning tail can hand off any shared id.
  const sessionTails = new Map();     // lower-case session folder -> Set of tails
  function joinSession(t) {
    if (t.dedupe !== undefined) return;
    t.dedupe = null;
    for (const root of roots) {
      const rel = path.relative(root.projects, t.file);
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
      const parts = rel.split(path.sep);
      const main = parts.length === 2 && parts[1].endsWith('.jsonl');
      if (!main && !(parts.length >= 4 && parts[2].toLowerCase() === 'subagents')) return;
      const key = path.join(root.projects, parts[0], main ? parts[1].slice(0, -6) : parts[1]).toLowerCase();
      let tails = sessionTails.get(key);
      if (!tails) sessionTails.set(key, tails = new Set());
      tails.add(t);
      t.dedupe = { tails, rank: (main ? '0' : '1') + t.file.toLowerCase(), info: t.info };
      return;
    }
  }
  function countMsg(info, e, bucketNow) {
    addTokens(info.tokens, e.tok);
    if (e.day) addDay(info, e.day, e.tok, 1);
    addPulse(info.byMinute, e.minute, e.tok.output, bucketNow);
  }
  function uncountMsg(info, e, bucketNow) {
    addTokens(info.tokens, e.tok, -1);
    if (e.day) addDay(info, e.day, e.tok, -1);
    addPulse(info.byMinute, e.minute, -e.tok.output, bucketNow);
  }
  /** The other tail of `t`'s session that counts `id`, if any (at most one does). */
  function countedElsewhere(t, id) {
    for (const o of t.dedupe.tails) if (o !== t && o.info.msgs.get(id)?.counted) return o;
    return null;
  }
  // The tail reader has already replaced t.info (and with it everything the tail counted) when it calls this. Each id
  // the old info counted passes to the best remaining copy; if the re-read finds the id again it takes it back.
  function onReset(t) {
    const d = t.dedupe;
    if (!d) return;
    const old = d.info;
    d.info = t.info;
    if (!old || old === t.info) return;
    const bucketNow = minuteOf(Date.now());
    for (const [id, e] of old.msgs) {
      if (!e.counted || !id || countedElsewhere(t, id)) continue;
      let best = null, copy = null;
      for (const o of d.tails) {
        const c = o === t ? null : o.info.msgs.get(id);
        if (c && (!best || o.dedupe.rank < best.dedupe.rank)) { best = o; copy = c; }
      }
      if (best) { countMsg(best.info, copy, bucketNow); copy.counted = true; }
    }
  }

  function processLine(t, line) {
    if (isApiRequestLine(line)) { onApiRequestLine(t, line); return; }
    if (isSkippedLine(line)) {
      const notice = taskNotice(line);
      if (notice) onAgentNotice(t, notice);
      return;
    }
    let j;
    try { j = JSON.parse(line); } catch { return; }
    if (!isObj(j)) return;
    const info = t.info;
    if (typeof j.sessionId === 'string') info.sessionId ??= j.sessionId;
    if (typeof j.agentId === 'string') info.agentId ??= j.agentId;
    const ts = typeof j.timestamp === 'string' ? Date.parse(j.timestamp) || 0 : 0;
    if (ts) {
      if (ts > info.lastTs) info.lastTs = ts;
      if (!info.firstTs) info.firstTs = ts;
      if (t.owner && !t.owner.agentId) onActivity(t.owner.session);
    }
    if (typeof j.customTitle === 'string' && j.customTitle) info.customTitle = j.customTitle;
    if (j.type === 'ai-title' && typeof j.aiTitle === 'string') info.title = j.aiTitle;
    else if (j.type === 'summary' && typeof j.summary === 'string') info.title ??= j.summary;
    else if (j.type === 'assistant') onAssistantLine(t, j, ts);
    else if (j.type === 'user') onUserLine(t, j, ts);
  }

  function onApiRequestLine(t, line) {
    const model = apiRequestModel(line);
    if (!model) return;
    t.info.requestModel = model;
    if (normalizeModel(model).provider === 'bedrock') t.info.bedrock = true;
  }

  function noteOwnWork(t) {
    const s = t.owner?.session, sub = t.owner?.agentId && s.byAgent.get(t.owner.agentId);
    if (sub) onSubWork(s, sub, t.info.lastSaidTs);
  }

  function onAssistantLine(t, j, ts) {
    const info = t.info, m = j.message;
    if (!isObj(m)) return;
    if (ts > info.lastSaidTs) info.lastSaidTs = ts;
    noteOwnWork(t);
    if (typeof m.model === 'string' && m.model && !m.model.startsWith('<')) info.modelRaw = m.model;
    if (isBedrockMessageId(m.id)) info.bedrock = true;   // Bedrock message ids, whatever the model id says
    if (typeof j.effort === 'string' && j.effort) info.effort = j.effort;
    if (typeof j.gitBranch === 'string' && j.gitBranch) info.branch = j.gitBranch;
    if (typeof j.cwd === 'string' && j.cwd) info.cwd = j.cwd;
    const u = m.usage;
    if (isObj(u)) {
      // One message is often written as several lines that repeat the same usage: count each message id once, the
      // latest line wins. Across the files of one session the id counts in one tail only (joinSession above).
      const tok = claudeTokens(u);
      const id = typeof m.id === 'string' ? m.id : str(j.uuid);
      const day = ts ? dayKey(ts) : null;
      const minute = ts ? minuteOf(ts) : null;
      const prev = info.msgs.get(id);
      const bucketNow = minuteOf(Date.now());
      if (prev) {
        if (prev.counted) uncountMsg(info, prev, bucketNow);
        info.msgs.delete(id);
      }
      const entry = { tok, day, minute, counted: true };
      const keeper = t.dedupe && id ? countedElsewhere(t, id) : null;
      if (keeper && keeper.dedupe.rank < t.dedupe.rank) entry.counted = false;
      else {
        if (keeper) { const e = keeper.info.msgs.get(id); uncountMsg(keeper.info, e, bucketNow); e.counted = false; }
        countMsg(info, entry, bucketNow);
      }
      info.msgs.set(id, entry);
      info.lastUsed = tok.input + tok.cacheRead + tok.cacheWrite;   // context: the latest turn only (D13)
    }
    if (!Array.isArray(m.content)) return;
    for (const c of m.content) {
      if (!isObj(c) || c.type !== 'tool_use' || typeof c.id !== 'string' || info.toolIds.has(c.id)) continue;
      info.toolIds.add(c.id);
      const name = str(c.name) || '?';
      const summary = summarizeTool(name, c.input, info.cwd);
      info.openTools.set(c.id, { id: c.id, name, summary, since: ts || Date.now(), background: runsInBackground(c.input) });
      if (info.openTools.size > 50) info.openTools.delete(info.openTools.keys().next().value);
      const input = isObj(c.input) ? c.input : null;
      if (AGENT_TOOLS.has(name)) {
        onAgentCall(t, c.id, {
          description: str(input?.description), subagent_type: str(input?.subagent_type), model: str(input?.model),
          run_in_background: runsInBackground(input), prompt: str(input?.prompt),
        }, ts);
      }
      onTool(t, c.id, name, summary, str(input?.file_path), ts);
    }
  }

  function onUserLine(t, j, ts) {
    const content = j.message?.content;
    if (j.origin?.kind === 'task-notification') for (const notice of taskNotices(content, ts)) onAgentNotice(t, notice);
    // A prompt (hud-0-3 D3): only its ID-shaped words are kept, the text is dropped here. Lines Claude Code adds itself
    // (isMeta, a compaction summary) and tool results are not prompts.
    const prompt = !j.isMeta && !j.isCompactSummary && !j.isVisibleInTranscriptOnly;
    if (typeof content === 'string') { if (prompt) collectPrompt(t.info, content); return; }
    if (!Array.isArray(content)) return;
    let results = false;
    for (const b of content) {
      if (!isObj(b) || b.type !== 'tool_result' || typeof b.tool_use_id !== 'string') continue;
      results = true;
      t.info.openTools.delete(b.tool_use_id);
      if (t.info.agentCalls.has(b.tool_use_id)) {
        const result = isObj(j.toolUseResult) ? j.toolUseResult : null;
        onAgentResult(t, b.tool_use_id, {
          agentId: result?.agentId, status: result?.status, isAsync: result?.isAsync,
          byUser: typeof j.toolUseResult === 'string' && /^User rejected tool use|\[Request interrupted by user/.test(j.toolUseResult),
        }, b.is_error === true, ts);
      }
    }
    if (prompt && !results) collectPrompt(t.info, content.filter(b => isObj(b) && b.type === 'text').map(b => str(b.text)).join('\n'));
  }

  function attachSubTail(s, sub, file) {
    if (sub.tail) return;
    const t = getTail(file);
    t.owner = { session: s, agentId: sub.agentId };
    sub.tail = t;
    noteOwnWork(t);                          // lines read before the agent was known
    onAttach(t);
    readTail(t);
  }
  function subagentsDir(s) { return s.transcriptPath ? path.join(path.dirname(s.transcriptPath), s.id, 'subagents') : null; }

  function attachKnownSubTail(s, sub, agentId) {
    const dir = subagentsDir(s);
    if (!sub.tail && dir) attachSubTailIfPresent(s, sub, path.join(dir, `agent-${agentId}.jsonl`));
    applyNotices(s, sub, [s.tail?.info, ...[...s.subs].map(x => x.tail?.info)]);
  }

  function attachSubTailIfPresent(s, sub, file) {
    if (fs.existsSync(file)) attachSubTail(s, sub, file);
  }

  const readMeta = lifetime.task(async function (s, file) {
    const meta = await readJson(file);
    const m = /agent-(.+)\.meta\.json$/i.exec(path.basename(file));
    if (!isObj(meta) || !m) return;
    const agentId = m[1];
    const sub = onSubagentMeta(s, agentId, meta);
    let mtime = Date.now();
    try { const st = await fsp.stat(file); mtime = st.mtimeMs; sub.startedAt ??= st.birthtimeMs || st.mtimeMs; } catch {}
    if (meta.finished === true) closeFromRecord(s, sub, mtime);    // Claude Code marks a finished subagent here
    const jsonl = file.replace(/\.meta\.json$/i, '.jsonl');
    if (!sub.tail && fs.existsSync(jsonl)) attachSubTail(s, sub, jsonl);
    onChange();
  });

  const scanSubagents = lifetime.task(async function (s) {
    const dir = subagentsDir(s);
    if (!dir) return;
    const walk = async (d, depth) => {
      let ents;
      try { ents = await fsp.readdir(d, { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        const f = path.join(d, e.name);
        if (e.isDirectory()) { if (depth < SUBAGENT_DEPTH) await walk(f, depth + 1); }
        else if (/^agent-.+\.meta\.json$/i.test(e.name)) await readMeta(s, f);
      }
      for (const e of ents) {
        const m = /^agent-(.+)\.jsonl$/i.exec(e.name);
        if (m && !e.isDirectory()) ensureSubTail(s, m[1], path.join(d, e.name));
      }
    };
    await walk(dir, 0);
  });
  function ensureSubTail(s, agentId, file) {
    const sub = findOrAssignSubagent(s, agentId);
    if (!sub.tail) attachSubTail(s, sub, file);
    else readTail(sub.tail);
  }

  function slugFor(cwd) { return cwd.replace(/[^A-Za-z0-9]/g, '-'); }
  function findTranscript(s) {
    if (s.cwd) {
      for (const r of s.root ? [s.root, ...roots.filter(x => x !== s.root)] : roots) {
        const f = path.join(r.projects, slugFor(s.cwd), `${s.id}.jsonl`);
        if (fs.existsSync(f)) return f;
      }
    }
    if (Date.now() - s.lastFind < 10_000) return null;
    s.lastFind = Date.now();
    for (const r of roots) {
      let dirs = [];
      try { dirs = fs.readdirSync(r.projects); } catch {}
      for (const d of dirs) {
        const f = path.join(r.projects, d, `${s.id}.jsonl`);
        if (fs.existsSync(f)) return f;
      }
    }
    return null;
  }
  function attachSessionTranscript(s, hint) {
    if (s.agent === 'codex' || s.agent === 'opencode') return;
    if (s.tail) return;
    const file = hint && fs.existsSync(hint) ? hint : findTranscript(s);
    if (!file) return;
    s.transcriptPath = file;
    const t = getTail(file);
    t.owner = { session: s, agentId: null };
    s.tail = t;
    onAttach(t);
    readTail(t).then(() => {
      if (!s.cwd && t.info.cwd) onCwd(s, t.info.cwd);
      return scanSubagents(s);
    });
  }

  function onProjectsChange(root, rel) {
    if (!rel) return;
    const parts = String(rel).split(/[\\/]/);
    const base = parts[parts.length - 1];
    const file = path.join(root.projects, ...parts);
    if (parts.length === 2 && base.endsWith('.jsonl')) {
      const s = findSession(base.slice(0, -6));
      if (s?.tail) readTail(s.tail);
      else if (s) attachSessionTranscript(s, file);
      else readTail(getTail(file));            // a transcript nobody shows yet: still counted in "tokens today"
      return;
    }
    const si = parts.indexOf('subagents');
    if (si >= 2) {
      const s = findSession(parts[1]);
      const m = /^agent-(.+)\.jsonl$/i.exec(base);
      if (!s) { if (m) readTail(getTail(file)); return; }
      if (/\.meta\.json$/i.test(base)) readMeta(s, file);
      else if (m) ensureSubTail(s, m[1], file);
    }
  }

  async function scanRecentSubagents(dir, sessionId, since, depth = 0) {
    if (lifetime.signal.aborted) return;
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < SUBAGENT_DEPTH) await scanRecentSubagents(file, sessionId, since, depth + 1);
        continue;
      }
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
      let stat;
      try { stat = await fsp.stat(file); } catch { continue; }
      if (stat.mtimeMs >= since && !findSession(sessionId)) await readTail(getTail(file));
    }
  }

  // At start: read every transcript touched today ("tokens today" survives a restart) or in the last two hours
  // (sessions that ended recently are shown as ended).
  const scanRecentTranscripts = lifetime.task(async function () {
    const since = Math.min(startOfDay(), Date.now() - ENDED_KEEP_MS);
    const dirs = [];
    for (const r of roots) {
      try { for (const d of await fsp.readdir(r.projects, { withFileTypes: true })) dirs.push([r, d]); } catch {}
    }
    for (const [root, d] of dirs) {
      if (lifetime.signal.aborted) return;
      if (!d.isDirectory()) continue;
      const dir = path.join(root.projects, d.name);
      let ents = [];
      try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { continue; }
      for (const e of ents) {
        const f = path.join(dir, e.name);
        if (e.isDirectory()) {
          await scanRecentSubagents(path.join(f, 'subagents'), e.name, since);
          continue;
        }
        if (!e.isFile() || !e.name.endsWith('.jsonl')) continue;
        let st;
        try { st = await fsp.stat(f); } catch { continue; }
        if (st.mtimeMs < since) continue;
        const id = e.name.slice(0, -6);
        const s = findSession(id);
        if (s) { attachSessionTranscript(s, f); continue; }
        const t = getTail(f);
        await readTail(t);
        if (st.mtimeMs >= Date.now() - ENDED_KEEP_MS && t.info.lastTs) {
          onRecentSession(id, f, t.info.lastTs);
        }
      }
    }
    onChange();
  });

  function watch() {
    for (const root of roots) lifetime.watchDirectory(root.projects, { recursive: true }, (event, file) => onProjectsChange(root, file));
  }

  return { watch, scanRecentTranscripts, attachSessionTranscript, attachKnownSubTail, attachSubTailIfPresent, processLine };
}
