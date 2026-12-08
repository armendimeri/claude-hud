import { createObservedAdapter } from '../observed.mjs';

// A local rollout establishes observation, including for App Server threads.
export const createCodexAdapter = () => createObservedAdapter(['openai']);
