import { createClaudeAdapter } from './claude/adapter.mjs';
import { createCodexAdapter } from './codex/adapter.mjs';
import { createObservedAdapter } from './observed.mjs';

export function createProviderRegistry() {
  const claude = createClaudeAdapter();
  const codex = createCodexAdapter();
  const opencode = createObservedAdapter(['opencode']);     // observed only: OpenCode's database, no write transport
  const adapters = new Map([['anthropic', claude], ['bedrock', claude], ['openai', codex], ['opencode', opencode]]);
  return {
    resolveAdapter: target => adapters.get(target.provider) ?? null,
    close: () => Promise.all([claude.close(), codex.close()]),
  };
}
