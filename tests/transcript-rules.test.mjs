// The shared transcript counting rules (token-history-followups P1, D3): one module for the live "Tokens today"
// readers and the token history. Every function here is pure: inputs are frozen, so a write would throw.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  API_REQUEST_CHAR_LIMIT, API_REQUEST_PREFIX, BEDROCK_MESSAGE_ID_PREFIX, PREFIX_BYTES, SKIP_LINE_PREFIXES,
  apiRequestModel, claudeTokens, codexTokens, isApiRequestLine, isBedrockMessageId, isSkippedLine, skipLargeLine,
} from '../src/sources/transcript-rules.mjs';

const tokens = (input, output, cacheRead, cacheWrite) => ({ input, output, cacheRead, cacheWrite });
const padded = (head, bytes, fill = 'x') => Buffer.from(head + fill.repeat(Math.max(0, Math.ceil((bytes - Buffer.byteLength(head)) / Buffer.byteLength(fill)))));

test('the skipped prefixes are fixed and the prefix length covers each of them', () => {
  assert.deepEqual([...SKIP_LINE_PREFIXES], ['{"type":"api-request', '{"type":"file-history', '{"type":"atis-latch',
    '{"type":"queue-operation', '{"type":"last-prompt']);
  assert.ok(Object.isFrozen(SKIP_LINE_PREFIXES));
  assert.equal(API_REQUEST_PREFIX, '{"type":"api-request",');
  assert.equal(API_REQUEST_CHAR_LIMIT, 65536);
  assert.equal(BEDROCK_MESSAGE_ID_PREFIX, 'msg_bdrk_');
  for (const p of [API_REQUEST_PREFIX, ...SKIP_LINE_PREFIXES]) assert.ok(p.length <= PREFIX_BYTES, p);
  assert.equal(PREFIX_BYTES, Math.max(API_REQUEST_PREFIX.length, ...SKIP_LINE_PREFIXES.map(p => p.length)));
});

test('line classes: api-request lines, skipped metadata lines and counted lines', () => {
  const request = '{"type":"api-request","params":{"model":"claude-opus-5-5"}}';
  assert.equal(isApiRequestLine(request), true);
  assert.equal(isApiRequestLine(request.slice(0, PREFIX_BYTES)), true, 'the decoded prefix is enough');
  assert.equal(isApiRequestLine('{"type":"api-request-blob","x":1}'), false);
  for (const line of ['{"type":"api-request-blob","x":1}', '{"type":"api-request-shape"}', '{"type":"file-history-snapshot"}',
    '{"type":"atis-latch"}', '{"type":"queue-operation"}', '{"type":"last-prompt"}']) assert.equal(isSkippedLine(line), true, line);
  for (const line of ['{"type":"assistant","message":{}}', '{"type":"user"}', ' {"type":"file-history"}', '{"parentUuid":null,"type":"file-history"}', ''])
    assert.equal(isSkippedLine(line), false, line);
});

test('skipLargeLine: only large metadata lines are skipped unread; api-request lines only far above the limit', () => {
  const limit = API_REQUEST_CHAR_LIMIT;
  assert.equal(skipLargeLine(padded('{"type":"file-history-snapshot","x":"', limit)), false, 'at the limit: left to the parser');
  assert.equal(skipLargeLine(padded('{"type":"file-history-snapshot","x":"', limit + 1)), true);
  assert.equal(skipLargeLine(padded('{"type":"api-request-blob","x":"', limit + 1)), true, 'a blob is never read');
  assert.equal(skipLargeLine(padded('{"type":"assistant","x":"', 10 * limit)), false, 'a large counted line is read');
  assert.equal(skipLargeLine(padded('{"type":"api-request","x":"', limit + 1)), false);
  assert.equal(skipLargeLine(padded('{"type":"api-request","x":"', 3 * limit)), false);
  assert.equal(skipLargeLine(padded('{"type":"api-request","x":"', 3 * limit + 1)), true);
  // 70,000 two-byte characters: 140,000 bytes but above the UTF-16 limit only for the parser to decide.
  assert.equal(skipLargeLine(padded('{"type":"api-request","x":"', 140_000, 'é')), false);
});

test('apiRequestModel: the request model id, or null', () => {
  assert.equal(apiRequestModel('{"type":"api-request","params":{"model":"us.anthropic.claude-opus-5-5-v1:0"}}'), 'us.anthropic.claude-opus-5-5-v1:0');
  const model200 = 'm'.repeat(200);
  assert.equal(apiRequestModel(JSON.stringify({ type: 'api-request', params: { model: model200 } })), model200);
  assert.equal(apiRequestModel(JSON.stringify({ type: 'api-request', params: { model: model200 + 'm' } })), null, 'longer than 200');
  assert.equal(apiRequestModel(JSON.stringify({ type: 'api-request', params: { model: '' } })), null);
  assert.equal(apiRequestModel(JSON.stringify({ type: 'api-request', params: { model: 7 } })), null);
  assert.equal(apiRequestModel(JSON.stringify({ type: 'api-request' })), null);
  assert.equal(apiRequestModel('null'), null);
  assert.equal(apiRequestModel('{"type":"api-request",'), null, 'unparsable');
  const long = JSON.stringify({ type: 'api-request', params: { model: 'claude-opus-5-5' }, pad: 'x'.repeat(API_REQUEST_CHAR_LIMIT) });
  assert.equal(apiRequestModel(long), null, 'longer than the parser limit');
});

test('isBedrockMessageId', () => {
  assert.equal(isBedrockMessageId('msg_bdrk_01ABC'), true);
  for (const id of ['msg_01ABC', 'MSG_BDRK_01', ' msg_bdrk_01', '', undefined, null, 42, {}]) assert.equal(isBedrockMessageId(id), false, String(id));
});

test('claudeTokens: the four usage fields, anything not a positive number is 0', () => {
  assert.deepEqual(claudeTokens(Object.freeze({ input_tokens: 10, output_tokens: 2, cache_read_input_tokens: 300, cache_creation_input_tokens: 40 })),
    tokens(10, 2, 300, 40));
  assert.deepEqual(claudeTokens(Object.freeze({ input_tokens: -5, output_tokens: '7', cache_read_input_tokens: NaN, cache_creation_input_tokens: Infinity })),
    tokens(0, 0, 0, 0));
  assert.deepEqual(claudeTokens(Object.freeze({})), tokens(0, 0, 0, 0));
});

test('codexTokens: cached and written input are split out of input_tokens, never below 0', () => {
  assert.deepEqual(codexTokens(Object.freeze({ input_tokens: 1000, cached_input_tokens: 400, cache_write_input_tokens: 100, output_tokens: 50 })),
    tokens(500, 50, 400, 100));
  assert.deepEqual(codexTokens(Object.freeze({ input_tokens: 100, cached_input_tokens: 30, output_tokens: 10, total_tokens: 110 })), tokens(70, 10, 30, 0));
  assert.deepEqual(codexTokens(Object.freeze({ input_tokens: 100, cached_input_tokens: 400, output_tokens: 1 })), tokens(0, 1, 100, 0), 'cached capped at input');
  assert.deepEqual(codexTokens(Object.freeze({ input_tokens: 100, cached_input_tokens: 60, cache_write_input_tokens: 90 })), tokens(0, 0, 60, 40), 'written capped at the rest');
  assert.deepEqual(codexTokens(Object.freeze({})), tokens(0, 0, 0, 0));
});

test('the live readers and the history import the rules instead of keeping copies', async () => {
  const fs = await import('node:fs/promises');
  const read = name => fs.readFile(new URL(`../src/sources/${name}`, import.meta.url), 'utf8');
  for (const name of ['claude-transcripts.mjs', 'codex-rollouts.mjs', 'usage-history.mjs']) {
    const src = await read(name);
    assert.match(src, /from '\.\/transcript-rules\.mjs'/, name);
    assert.ok(!src.includes('{"type":"file-history'), `${name} has no copy of the skipped prefixes`);
    assert.ok(!/function codexTokens|cached_input_tokens/.test(src), `${name} has no copy of codexTokens`);
    assert.ok(!src.includes("'msg_bdrk_'"), `${name} has no copy of the Bedrock id prefix`);
  }
});
