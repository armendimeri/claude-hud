# 0002 Pair private operator access on loopback

Status: accepted 2026-12-02 · From the operator cockpit plan

## Context

The public HUD supports read-only LAN viewing. Conversation files include text that is
outside the public snapshot and feed. An observed session ID and local log also give
no proof that a provider connection can accept input for that session.

## Decision

Keep conversation reads on a separate, lazy operator API. Pair on loopback with a
one-time, instance-bound code and use a same-origin cookie and an anti-forgery
token. Resolve the current selection in the runtime registry before reading a
bounded page from a configured transcript root.

Expose writes only after verifying original-session delivery for that provider,
surface and operation. Bind commands to a signed action window, the provider
connection and any active turn or request. Reconcile receipts without replaying
the original command.

## Consequences

Cards and Cockpit can read supported local history once paired. The LAN dashboard
keeps its public projection. Claude, Bedrock and Codex currently expose observation
and supported history. Actions are demonstrated only in injected test providers.
[Operator setup](../../README.md#cockpit-and-private-conversation-history)
