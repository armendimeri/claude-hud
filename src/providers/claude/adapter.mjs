import { createObservedAdapter } from '../observed.mjs';

// Claude Code and Bedrock have no verified original-session write transport.
export const createClaudeAdapter = () => createObservedAdapter(['anthropic', 'bedrock']);
