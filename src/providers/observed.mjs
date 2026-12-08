/** An adapter for a provider with no verified write transport. History is resolved by the operator service. */
export function createObservedAdapter(providers) {
  return {
    async capabilities(target) {
      if (!providers.includes(target?.provider) || !target.nativeSessionId) return null;
      return { revision: 'observed', available: [], activeTurnId: null, pending: [], reason: 'observed_only' };
    },
    async dispatch() {
      throw Object.assign(new Error('Actions are unavailable for this conversation.'), {
        code: 'actions_unavailable', status: 503,
      });
    },
    async reconcile() { return null; },
    close() {},
  };
}
