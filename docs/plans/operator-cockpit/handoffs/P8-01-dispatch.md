# P8-01 dispatch handoff

**2026-11-28 · Handed off · OpenAI GPT 6.2 Astra / high · dispatch lane, port 7793 · Next consumer P11**

## Summary

The dispatcher accepts authenticated, server-resolved targets, validates each command against current native capabilities, and reserves a single delivery for an action ID or pending request. Repeated submissions and receipt lookups recover status. Only an adapter outcome correlated to that action can confirm delivery.

## Revision and checkpoints

Shared checkout `armendimeri/claude-hud`, branch `main`, pickup and handoff HEAD `e266db7882be3531ad7ad99a563a2e507c96cbf5`. Changes are uncommitted. Node v22.12.0 on Windows. The board records coordinator acceptance of P1. Inputs were the P1 private fixtures and shared contracts, plus P8's registered factory seam. At pickup neither dispatch source nor dispatch test existed. Existing P2-02 visual work, PM documentation and unrelated changes were already present.

1. Claimed P8-01 and linked the pickup checkpoint before implementation.
2. Implemented signing, validation, reservation, delivery and reconciliation. Checkpointed the factory before starting tests.
3. An initial gate passed 18/19. A capacity test showed that a capability sample taken before receipt expiry could retire a spent request too early. Retirement now requires fresh withdrawal evidence after the recovery period. The gate then passed 19/19. Added three lifecycle tests and reran the final gate below.

## Exit gate

All commands ran from the checkout root. The test process used `$env:HUD_NO_AUTOINSTALL='1'`. The gate uses in-memory fake adapters and opens zero sockets or browser processes.

| PLAN requirement | Evidence |
|---|---|
| Validate, normalize, reserve ID and request, and enforce bounded replay | Tests cover 16 KiB measured in UTF-8, kind-specific fields, UUID, request and turn, provider, selection, native agent, generation, revision, expiry, epoch, detailed question schemas and per-permission decisions. A reversed answer array under the same ID joins the original submission. A changed choice returns 409. Competing IDs across pages, aliases and generations cannot answer the same request twice. Two distinct native requests both dispatch. |
| Distinguish pending, acknowledged, rejected and unknown, and reconcile by ID | Held calls expose pending. A provider rejection is terminal. An exception or timeout after invocation yields unknown. The late-result and polling tests confirm only a matching action receipt can settle delivery. A withdrawal event, wrong ID, or later contradiction cannot turn into a false acknowledgement. Returned receipts contain exactly three fields. |
| Exercise races, restart, recovery and capacity | Native resolution before validation produces zero dispatch calls. Native resolution inside the fake provider's conditional write yields one rejected call and zero HUD answers. A full journal rejects new submissions with 503 and preserves retained duplicates. A never-settled call keeps its provider slot occupied after timeout. Restart rejects the old epoch, invalidates its signature and returns no retained receipt. |
| Run combined exit check and record traces | `node --test tests/operator-dispatch.test.mjs tests/cockpit-contract.test.mjs` exited 0, **22/22 passed** (18 dispatcher, 4 frozen P1), 0 failed/skipped, 213.39 ms. Both `node --check src/operator/dispatch.mjs` and `node --check tests/operator-dispatch.test.mjs` exited 0. |

### Required durable traces

| P1 case | Observable sequence | Adapter trace |
|---|---|---|
| `deliveryCases.reconnect`, parent, turn `fixture-turn-1`, request `request-2` | Submit → pending → timeout → delivery-unknown. Change native capabilities, retry original command → same unknown receipt. GET receipt → acknowledged. A contradictory late result leaves the first authoritative terminal outcome intact. | **1** capability read, **1** dispatch to the exact original target with the original command, **1** reconcile. |
| `deliveryCases.stale`, parent, request `request-1` | Issue window for r1. Native answer advances to r2. Submit original command → 409 `stale_request`. | **1** capability read, **0** dispatches, **0** retained entries. |

The first two tests also print these traces in TAP output. All fixture IDs are synthetic.

## Files changed

| File | Change |
|---|---|
| `src/operator/dispatch.mjs` | New provider-neutral dispatcher. |
| `tests/operator-dispatch.test.mjs` | New fake-adapter lifecycle and contract tests. |
| `docs/plans/operator-cockpit/STATUS.md` | P8-01 row and appended handoff log entry. |
| `docs/plans/operator-cockpit/handoffs/P8-01-dispatch.md` | Pickup checkpoint, implementation checkpoint and final handoff. |

## Contract as built

`createDispatcher({epoch, resolveAdapter, clock = Date.now, receiptStore = new Map(), maxReceipts = 1024, maxLive = 16, recoveryMs = 1800000, windowMs = 300000, timeoutMs = 10000})` returns the following methods. Use one instance, one empty synchronous Map-compatible store and one unique epoch per server lifetime. The journal contains sanitized receipts, target and reservation metadata and a keyed body fingerprint. It holds no action text, draft, signed window or adapter error.

| Method | Result and caller obligations |
|---|---|
| `issueActionWindow(target, adapterCaps)` | Synchronous. Pass the fresh, complete, authoritative capability sample for this exact server-resolved target. Returns an opaque signed string for a supported write, otherwise `null`. The server's key signs epoch, public and native identity, connection generation, revision and expiry. A missing native identity or generation, an unavailable reason or read-only capabilities yield `null`. |
| `await submit(target, command)` | Validates the DTO and epoch. With a matching retained fingerprint and an unexpired original window, returns the receipt before consulting live state, including after a turn finishes or the connection drops. For a new command, calls `resolveAdapter(target)`, reads live capabilities, rechecks expiry and exact adapter ownership, and invokes `dispatch(target,command)` once. The registry must return a stable adapter object for its owned generation. The provider's write must conditionally target the specified turn/request to handle a native answer arriving after the live check. |
| `await receipt(target, actionId)` | Returns `{actionId,status,at}` or `null` for an unknown ID or another resolved owner. The caller must still authorize the public selection and native identity. The same owner can read a retained receipt after losing its connection. Unknown or pending delivery can be reconciled when a connection is available. Lookup and `adapter.reconcile(originalTarget,receipt)` use the original generation. A replacement adapter may return evidence only if it can prove the exact original action. An absent or unprovable outcome leaves the stored status available. |
| `close()` | Synchronous, idempotent. Invalidates signing and receipts, releases waiting callers and prevents late settlements from recreating journal entries. The adapter registry owns transport shutdown. |

An authoritative adapter reply is a DTO with the exact `actionId` and `status` of `pending`, `acknowledged`, `rejected` or `delivery-unknown`. An optional integer `at` supplies its timestamp. Return `rejected` for a proven refusal. A thrown transport error after invocation means delivery is ambiguous. A bare request resolution, thread activity or response to another action supplies no delivery evidence. Actual resumed work belongs to separate observed state.

Errors carry `{code,message,status}` for P8's existing error handling. Examples include `{status:409,code:'stale_request',message:'This question has closed.'}`, `{status:409,code:'action_id_conflict',message:'This action ID has already been used.'}` and `{status:409,code:'stale_epoch',message:'Check the native session before sending again.'}`. Other codes are 400 `bad_request`, 413 `too_large`, 409 `request_claimed` / `stale_window` and 503 `busy` / `provider_unavailable` / `actions_unavailable` / `closing`.

## Decisions taken

- A new random signing key per dispatcher fences restarts. Signed windows last five minutes. Matching POST retries must also present an unexpired original window. The receipt GET remains available for recovery after window expiry.
- A native claim binds provider, native session, native agent, turn and request. It covers competing public aliases and connection replacements. The digest treats answer order and selected choice order as immaterial and preserves exact submitted text for delivery.
- The journal retains receipts for 30 minutes after a status change. An ordinary expired entry can be removed when its provider work settles. A spent native request additionally requires a fresh post-retention capability sample with a changed revision that omits that request. Supplying that sample to the window issuer reclaims the slot. Until then it stays occupied, including if the session disappears. A full journal refuses new writes and still serves retained receipts.
- Sixteen simultaneous provider promises and a ten-second response deadline are the defaults. A timed-out promise continues to occupy its slot until it settles. A late dispatch result can still confirm delivery. Concurrent lookups share the available receipt while one reconcile is outstanding. Duplicate preflight waiters are also bounded.

## Deviations from the plan

The workflow filename is `P8-01-dispatch.md` as assigned. The additive window issuer resolves the open P8/P11 seam. The HTTP and runtime integration remains with P11.

## Known issues and limits

The fake adapter proves the dispatch boundary only. Provider ownership, native conditional writes, correct authoritative receipt correlation and actual original-session effects require P9/P10/P11 evidence. The full repository/browser suite and real HTTP integration were outside this lane. No provider, profile, service, listener, headless Edge process or installed release was used.

If a provider never settles its operations, its slots stay occupied until shutdown. P11 must close a replaced or disconnected transport and have its outstanding promises settle. A provider that cannot support reliable reconciliation must leave ambiguous delivery visible. Spent claims from permanently unavailable targets can consume journal capacity until restart.

## Out-of-scope findings

P11 must obtain a verified connection generation for writes and replace P8's current passthrough of `adapterCaps.actionWindow` with the issuer above. On `null`, expose observed-only capabilities: retain available history, clear write actions and pending controls, and send a null window. Keep demo mode observed-only. A retained receipt GET requires the same authorized selection and native identity even when the connection is absent. On replacement, the registry must either prove receipt identity across that generation or serve the cached receipt.

PM can add the issuer, lifecycle defaults and receipt rules to CONTRACTS at acceptance. For shared status/checks record 22 passing fake/contract tests and the outstanding P11 native verification. This item introduced no browser page.

## Changes to earlier items

None.

## Lasting knowledge

`src/operator/dispatch.mjs` documents the reservation, timeout, and provider-ownership boundaries. Keep these obligations with the adapter registration and capability-route documentation when P11 connects them.

## Next agent

The coordinator can accept P8-01 by rerunning the combined exit command and inspecting the two printed traces. P11 becomes eligible once P7-01, P8-01, P9 and P10 are accepted. Runner choices are OpenAI GPT 6.2 Astra / high or Anthropic Opus 5.5 / high.

> Do operator-cockpit/P11. Follow the workflow-run skill.

Suggested commit message for the owner: `[P8-01] Validate and reconcile provider-neutral operator actions`.

## Review

Accepted 2026-11-28 by the PM. Independently ran `node --test tests/operator-dispatch.test.mjs tests/cockpit-contract.test.mjs` on Node 22.12.0. All 22 passed. Timeout and retry made one dispatch, and the receipt GET recovered an acknowledgement. A prior native answer produced `stale_request` with zero dispatches. These used a fake provider. P11 owns original-session verification. The assigned port stayed free and the gate opened no browser.
