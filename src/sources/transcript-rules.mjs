import { num } from '../domain/models.mjs';

// The counting rules for Claude Code transcripts and Codex rollouts, shared by the live "Tokens today" readers
// (claude-transcripts.mjs, codex-rollouts.mjs) and the token history (usage-history.mjs). Keep them here only: if the
// live count and the history read a line differently, the equality test in tests/usage-history.test.mjs fails.
// Every function is pure.

// Claude: `api-request` lines are small and read for their model id; `api-request-blob` / `-shape` lines (up to
// ~200 KB) and the other large metadata records below are skipped before parsing.
export const API_REQUEST_PREFIX = '{"type":"api-request",';
export const API_REQUEST_CHAR_LIMIT = 65536;
export const SKIP_LINE_PREFIXES = Object.freeze(['{"type":"api-request', '{"type":"file-history', '{"type":"atis-latch', '{"type":"queue-operation', '{"type":"last-prompt']);
/** Bytes that hold every prefix above: decode only this much of a line to classify it. */
export const PREFIX_BYTES = Math.max(API_REQUEST_PREFIX.length, ...SKIP_LINE_PREFIXES.map(prefix => prefix.length));
/** Claude message ids on Bedrock start with this, whatever the model id says. */
export const BEDROCK_MESSAGE_ID_PREFIX = 'msg_bdrk_';
const MODEL_ID_MAX = 200;

/** True for an `api-request` line (read for its model id). `line` may be just its first PREFIX_BYTES characters. */
export function isApiRequestLine(line) { return line.startsWith(API_REQUEST_PREFIX); }

/** True for a metadata line that is never counted. Test isApiRequestLine first: its prefix is in the list. */
export function isSkippedLine(line) { return SKIP_LINE_PREFIXES.some(prefix => line.startsWith(prefix)); }

/**
 * The tail reader's skip test on raw bytes: a large metadata line is skipped without decoding. An `api-request` line
 * is skipped only far above the parser's UTF-16 limit, so multibyte records near that limit are left to the parser.
 */
export function skipLargeLine(bytes) {
  if (bytes.length <= API_REQUEST_CHAR_LIMIT) return false;
  const prefix = bytes.toString('utf8', 0, PREFIX_BYTES);
  if (isApiRequestLine(prefix)) return bytes.length > 3 * API_REQUEST_CHAR_LIMIT;
  return isSkippedLine(prefix);
}

/** The model id of an `api-request` line (`params.model`), or null when the line is too long, unparsable or has none. */
export function apiRequestModel(line) {
  if (line.length > API_REQUEST_CHAR_LIMIT) return null;
  let j;
  try { j = JSON.parse(line); } catch { return null; }
  const model = j?.params?.model;
  return typeof model === 'string' && model && model.length <= MODEL_ID_MAX ? model : null;
}

/** True when a Claude `message.id` says Bedrock. */
export function isBedrockMessageId(id) { return typeof id === 'string' && id.startsWith(BEDROCK_MESSAGE_ID_PREFIX); }

/** The tokens of a Claude assistant line's `message.usage` (a per-message value, not cumulative). */
export function claudeTokens(u) {
  return { input: num(u.input_tokens), output: num(u.output_tokens), cacheRead: num(u.cache_read_input_tokens), cacheWrite: num(u.cache_creation_input_tokens) };
}

/**
 * OpenCode usage of one assistant message (a per-request value, not cumulative). OpenCode already reports `input`
 * without cache reads and writes, and `reasoning` apart from `output`; reasoning is output, as in Codex rollouts.
 */
export function opencodeTokens(t) {
  return { input: num(t?.input), output: num(t?.output) + num(t?.reasoning), cacheRead: num(t?.cache?.read), cacheWrite: num(t?.cache?.write) };
}

const OPENCODE_PROVIDERS = { anthropic: 'anthropic', openai: 'openai', 'amazon-bedrock': 'bedrock' };
const LOCAL_PROVIDER = /local|ollama|lmstudio|llama[.-]?cpp|vllm|localhost/i;
/**
 * The HUD provider of an OpenCode `providerID`. A local model (an id such as `qwen-local` or `ollama`) is `local`:
 * it uses no paid quota, so it counts in no usage total ("Tokens today", the Usage page), only in its session.
 */
export function opencodeProvider(providerID) {
  const id = typeof providerID === 'string' ? providerID : '';
  return OPENCODE_PROVIDERS[id] || (LOCAL_PROVIDER.test(id) ? 'local' : 'unknown');
}

/** Codex usage (cumulative per thread): cached and written input are split out of `input_tokens`. */
export function codexTokens(u) {
  const cached = Math.min(num(u.cached_input_tokens), num(u.input_tokens));
  const written = Math.min(num(u.cache_write_input_tokens), num(u.input_tokens) - cached);
  return { input: num(u.input_tokens) - cached - written, output: num(u.output_tokens), cacheRead: cached, cacheWrite: written };
}
