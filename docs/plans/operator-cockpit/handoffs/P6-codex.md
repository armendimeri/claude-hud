# P6 Codex session capabilities

2026-11-28 · Handed off for PM review · OpenAI GPT 6.2 Astra / high · lane `codex` · loopback port 7797

## Summary

**P10 has zero verified provider writes.** A deliberately connected Windows App Server accepted an initial prompt, a same-turn steer and a later follow-up from a second client. The original owner recorded all three as user input. The isolated account was signed out, both observed turns ended interrupted, and no assistant response, structured question or permission request established model-side delivery. Ordinary CLI and VS Code sessions have no demonstrated controllable owner connection.

## Exit gate and native worksheet

- [x] P0 approval, PLAN worksheet and CONTRACTS checked. Shared `claude-hud` checkout, `main`, base and current HEAD `e266db7`, with the pre-existing work in place.
- [x] Installed Windows CLI **0.167.0-alpha.4.1**, VS Code **1.148.0 x64** and extension **openai.chatgpt 26.1106.51428**. Both CLI and editor probes returned signed out from disposable file-backed credential stores. Connected `account/read` reported `account:null` and `requiresOpenaiAuth:true`.
- [x] `codex app-server generate-json-schema --experimental --out <scratch>` exited 0 and emitted **474 JSON files**. Used `initialize` with `capabilities.experimentalApi:true`, followed by `initialized`. Starting or resuming a thread subscribes that client to its notifications. [OpenAI App Server documentation](https://developers.openai.com/codex/app-server/)
- [x] Original-thread evidence, consent, negative outcomes and outstanding prerequisites recorded below. All times are UTC on November 28. Aliases replace native IDs. There was no HUD write attempt or HUD receipt. The local timestamps are from the probe acting as a client.
- [x] P4 read **five genuine native rollouts**. The history and dispatcher regressions passed **33/33**. A separate completed-turn fixture produced HTTP 409 `stale_request` and zero adapter calls.

| Windows surface and setup | Visible history via P4 | Idle follow-up | Active steer | Structured answer | Allow once / deny | Original-session acknowledgement and consent |
|---|---|---|---|---|---|---|
| Ordinary CLI, two default `codex exec --json -s read-only` sessions | Both have the marker in native records. Each P4 page returned 0 entries and an explicit 5-record unknown gap. | Unverified | Unverified | Unverified | Both unverified | Native `thread.started` and `turn.started` on the launching client. No consent to an external connection. The second CLI was alive during the scoped proxy probe, had no default socket directory and the proxy exited 1 with `SUN_LEN`. |
| Interactive CLI with `--no-daemon`, separate scratch profile | No rollout produced | Unverified | Unverified | Unverified | Both unverified | Native process was alive during the probe. The profile-scoped proxy exited 1 with `SUN_LEN`. The no-daemon flag isolated this specific terminal run. Default background-daemon attachment remains unverified. |
| Ordinary VS Code with an isolated editor profile, installed extension and synthetic folder or empty window | No editor-authored rollout | Unverified | Unverified | Unverified | Both unverified | Untrusted synthetic folder did not expose the extension to the test host. Two trusted empty-window hosts activated the extension and opened the real `chatgpt.conversationEditor` tab. Its log records spawning App Server. While that panel was open the isolated login was signed out, the default socket directory was absent and the scoped proxy exited 1 with `SUN_LEN`. No prompt, shared account, thread ID or external attachment was available. |
| Explicit App Server, standard stdio or explicitly named private Windows Unix socket | Handshake only | Unverified | Unverified | Unverified | Both unverified | Stdio initialized and read the empty account. On an 83-character private socket path, `app-server proxy --sock <path>` forwarded a WebSocket HTTP 101 upgrade and the real `initialize` response. These servers were intentionally launched by the test. |
| Explicit App Server, experimental loopback WebSocket, per-run in-memory bearer and synthetic workspace | P4 recovered 2, 2 and 3 distinct user entries on three runs. Each reported a 3-record unknown gap. | Original owner recorded a new turn from a separately connected client after T1 ended. Model delivery unverified. | Owner accepted the exact active T1 and recorded the steer once. Model delivery unverified. | 0 requests, unverified | 0 requests, both unverified | Operator explicitly started the server, authorized the clients and selected its exact thread. Results apply only to that instance. Reconnect and disconnect observations follow below. |

The installed CLI advertises `stdio://`, `unix://`, `unix://PATH`, `ws://IP:PORT` and `off`. The successful private Unix socket proves this Windows installation can serve this transport. A second custom socket under a nonprivate directory was rejected, and the longer default path in these scratch profiles exceeded the native socket length limit. An editor spawning App Server, a rollout with a matching label, and `codex queue --thread` help each supply insufficient evidence of an ordinary running owner. OpenAI documents WebSocket as experimental and unsupported. [OpenAI App Server transports](https://developers.openai.com/codex/app-server/)

### Original owner evidence

The following observations are in `evidence/connected-repeat-final.json` and `evidence/history.json` below the scratch root. The three positive input markers were accepted **locally**. Both final turns in this run were interrupted. No model output followed.

| Action | Native evidence and timing |
|---|---|
| Establish ownership | The first client created S with `thread/start`, read-only sandbox and on-request approval. A separately initialized client found S via `thread/loaded/list`. An early `thread/read` returned −32603. Later reads on the same server returned S/T1 and both recorded inputs. |
| Initial prompt | `turn/start` sent 10:46:09.599, accepted 10:46:09.694. The owner’s completed user item and native canonical rollout event for `P6_WS_IVORY` were both observed at 10:46:10.232. |
| Steer | `turn/steer` named S and the exact expected T1 and returned T1. Owner’s completed user item and native canonical event for `P6_WS_STEER` were both observed at 10:46:10.369. A mismatched expectation returned −32600. P4 returned each marker once. |
| End T1 and reconnect | `turn/interrupt` cleared T1 and the owner saw `turn/completed` with `status:"interrupted"`. Reconnected `thread/read(includeTurns:true)` recovered both original input items. No native request was open to withdraw. |
| Disconnect before an acknowledgement | A secondary client resumed S, sent `turn/start` with `P6_WS_FOLLOW` and closed its connection immediately. It received no reply. A bounded original-owner reread and the retained rollout had no such marker. Delivery remains **unknown**. The test never retried that action. |
| Distinct idle follow-up | Another live client resumed S and sent a separately authorized `P6_SECOND_LIVE` at 10:46:23.812. Its RPC returned T2 at 10:46:23.828. The original owner and canonical rollout recorded the new user item at 10:46:23.903. P4 returned it once. Steering T2 with the **completed** T1 returned −32600. Neither mismatch marker appeared in history. |

The first CLI rollout recorded `P6_CLI_COBALT` at 02:10:24.627 as a user `response_item/message` and at 02:10:24.649 as `event_msg/item_completed`. Its native client reported transport errors and reached the 45-second bound. The second CLI reproduced this record-family mismatch. The connected server’s canonical `event_msg/user_message` records were readable. Its session metadata reported `source:"vscode"` even though the harness launched the server directly. Do not infer editor ownership from that metadata.

### Request identity and remaining prerequisites

Generated `ToolRequestUserInputParams` requires `threadId`, `turnId`, `itemId`, `questions` and `isBlocking`. The v2 method is `item/tool/requestUserInput`. A schema-only example reply for server JSON-RPC ID 71 is `{"id":71,"result":{"answers":{"color":{"answers":["teal"]}}}}`, where `color` is the provider question ID. `item/commandExecution/requestApproval` includes `threadId`, `turnId`, `itemId` and `startedAtMs`. For a separate server request 72 the one-time response is `{"id":72,"result":{"decision":"accept"}}` or `{"id":72,"result":{"decision":"decline"}}`. These examples were never sent. Only a real outstanding server request can authorize a reply.

A provider-action recheck needs isolated authorized model access, an identifiable running owner and a supported transport for the target surface. Use a genuine blocking two-choice question for answer, and separate genuinely prompted one-time reads of scratch `sample.txt` for allow and deny. The isolated client asked for both operations and received zero requests. Record outcomes on the original client, then have the native client withdraw or answer a fresh request before a second client responds. `serverRequest/resolved` contains `threadId` and `requestId` and can also mean cleanup. An input item, an interrupt, or this notification alone cannot establish provider delivery or resumed model work. [OpenAI request and approval lifecycle](https://developers.openai.com/codex/app-server/)

## Files changed and decisions

P6 changed this handoff and its own row/log in `../STATUS.md`. The generated schemas, helpers, scrubbed results and disposable profiles are in ignored `.hud-tmp/operator-cockpit/p6/`. No commits, production edits, deployment or production-HUD connection. The original recovery checkpoint’s CLI and schema evidence is retained. The test used file-backed credentials in clean profiles, a separate synthetic Git repository, distinct markers and explicit per-run WebSocket consent. Fresh connected threads used native legacy JSONL persistence so P4 could read their sources. Raw profiles stay local. Summary copies use aliases, method names, timestamps and synthetic markers.

## Contract for P10 and lasting knowledge

Expose `actionWindow:null`, `pending:[]`, `activeTurnId:null`, `reason:"observed_only"` and zero write kinds for these targets. Include `history` only for an authorized, resolved source, and preserve P4’s explicit gap for unsupported record families. The connected input acknowledgements belong in compatibility evidence. A native thread created by an independent server, a persisted resume, or a local enqueue on the wrong owner cannot authorize a HUD write. Preserve this distinction in P11’s compatibility notes.

**Out-of-scope finding for the history owner.** Default CLI 0.167.0-alpha.4.1 repeatedly represented the visible marker as `event_msg/item_completed` while P4 currently reads `event_msg/user_message`. Keep the attached fail-closed result until a version-aware reader can distinguish genuine user text from injected context. No earlier phase files were changed.

## Independent PM recheck

Run in PowerShell at the repository root. These checks use the retained native data, a new schema directory and the established fixture. They require no sign-in.

```powershell
$p6 = (Resolve-Path .hud-tmp/operator-cockpit/p6).Path
$env:CODEX_HOME = (Join-Path $p6 'tools-home')
$env:HUD_NO_AUTOINSTALL = '1'
$env:TEMP = (Join-Path $p6 'test-temp')
$env:TMP = $env:TEMP
codex --version
codex app-server generate-json-schema --experimental --out (Join-Path $p6 'schema-pm')
(Get-ChildItem (Join-Path $p6 'schema-pm') -Recurse -File -Filter '*.json').Count
node (Join-Path $p6 'cli.cjs') cli --status
node (Join-Path $p6 'cli.cjs') editor-live --status
node (Join-Path $p6 'verify.cjs')
node (Join-Path $p6 'history.mjs') --check
node (Join-Path $p6 'fixture-steer.mjs')
node --test tests/operator-history.test.mjs tests/operator-dispatch.test.mjs
```

Expected results are 474 schemas, both status probes signed out, three final local items found across the owner/rollout timestamps, P4 entry counts **0 / 0 / 2 / 2 / 3**, zero stale fixture dispatches and **33/33** regressions. To create another owned WebSocket sample, with 7797 free, run `node (Join-Path $p6 'connected.cjs') ('repeat-' + [guid]::NewGuid().ToString('N'))`. It binds loopback, creates a new disposable home, refuses an authenticated account, and checks ownership by thread ID. An immediate disconnect can produce different observations on another run. Treat uncertain delivery as unknown.

Three separate VS Code test hosts exited 0. The terminal tree stopped with exit 0. The first scratch WebSocket server needed a separate stop verified by PID, executable and its exact loopback launch arguments. Later runs stopped via their process handles. The process census found **0** P6 Codex, Code, Node, Edge or crash-handler processes and **0 listeners** on 7797. The final short CLI check also reported its child exited. No Edge or HUD server was started. Cleanup evidence is in `evidence/cleanup.json`.

**Next after PM acceptance:** P10, lane `codex`, Anthropic Opus 5.5 / high or OpenAI GPT 6.2 Astra / high. `Do operator-cockpit/P10. Follow the workflow-run skill.`

## Review

**Accepted by the PM, 2026-11-28.** Every independent recheck above was re-run in PowerShell, with the scoped `CODEX_HOME`, `TEMP` and `HUD_NO_AUTOINSTALL=1`. `codex` is not on the default PATH on this host, so the shell put the VS Code extension's `bin\windows-x86_64` first. That is the same binary P6 used.
- `codex --version`: `codex-cli 0.167.0-alpha.4.1`, extension 26.1106.51428.
- `codex app-server generate-json-schema --experimental --out .hud-tmp/operator-cockpit/p6/schema-pm-r2`: exit 0, **474** schemas.
- `cli.cjs cli --status` and `cli.cjs editor-live --status`: both `loggedOut: true` (isolated auth holds).
- `verify.cjs`: PASS, with 474 native schemas, CLI/editor isolation, stdio and Unix initialize, explicit WebSocket ownership and readback, **3 correlated local items** and 0 real pending requests (original-owner trace).
- `history.mjs --check`: **0 / 0 / 2 / 2 / 3** entries. The two ordinary CLI rollouts each show a 5-record unknown gap.
- `fixture-steer.mjs`: a completed-turn steer gets 409 `stale_request`, with **0 dispatches**.
- `node --test tests/operator-history.test.mjs tests/operator-dispatch.test.mjs`: **33/33**. Earlier in the session the PM also ran 29/29 on the history, codex and contract tests.
- Cleanup: 0 listeners on 7797. The only Codex processes were the owner's VS Code sessions, started before the recheck, and were left alone.

Carried forward:
- P10 has **zero verified write kinds**, so it is observed-only unless new native proof arrives.
- Authenticated execution and provider delivery are unverified.
- The ordinary Codex CLI visible-message format gap goes to history verification.
- Per the owner's 2026-11-28 rule, any P10 control must work without changes to the owner's other projects.
