# P7-01 `history-ui` handoff

**Date:** 2026-11-28 · **State:** handed-off · **Model / effort used:** OpenAI GPT 6.2 Sol / high · **Next:** P11

## Checkpoint

- Working directory `C:/Users/armen/source/repos/armendimeri/claude-hud`, main at base and current HEAD `e266db7`. The changes listed below are uncommitted alongside the pre-existing working-tree edits.
- P7 and P8 were reviewed by the coordinator. The P8 review is recorded in its handoff and board note.
- Claimed history-ui lane with port 7795. Scratch profiles, captures and run logs go in `.hud-tmp/operator-cockpit/p7-01`. Use `HUD_NO_AUTOINSTALL=1`.
- All history and browser exit checks passed. Independent review can start with `edge/network-and-paging.json` and the evidence commands below.

## Summary

Cards and Cockpit keep the public inspector available immediately. Show conversation obtains a same-origin pairing token or opens an inline one-time-code form. Expiry clears private content and reloads the same session or child after pairing. Each open window starts at the newest page, preserves reading position when paging earlier, and catches up while the live window is visible.

## Exit gate

- [x] Native Edge history flow on loopback 7795 passed 1/1. See `edge-history.log` and `edge/network-and-paging.json` in the scratch directory. Opening ordinary Cards used one SSE request and zero inspector, Three.js or private requests. Opening the public inspector made zero private requests. An actual background tab and a closed inspector each made zero private requests over 5,400 ms. Returning to the tab fetched through the forward cursor and showed the appended native-shaped reply exactly once. Discreet display canceled a parked forward request and removed the private DOM.
- [x] Reviewed all eight real Edge captures under `edge/`. Cards has first-use pairing, expiry, conversation and earlier-page captures at 1440 × 900. Cockpit has conversation and earlier-page captures at 1024 × 768, a side-by-side conversation at 1440 × 900 and a narrow sheet at 390 × 844. Both earlier-page anchors held exactly, from −46 to −46 px in Cards and −66 to −66 px in Cockpit. The narrow sheet had zero page overflow and a 44 px paging control.
- [x] `node --test tests/operator-history-flow.test.mjs tests/operator-access.test.mjs` passed 13/13. See `operator-history-gate.log`. Exercised genuine HTTP credentials and isolated native-shaped files for both directions, duplicate hints, 200-row traversal, same-title sibling and busy child isolation, observed-only access, provider disconnect, truncation during a held file read, atomic replacement, expiry and re-pair, and secret/reasoning/output omission.
- [x] `node tests/browser-smoke.mjs` passed with 50 captures. See `browser-smoke.log` and `browser-smoke/`. Native Intel Iris Xe via Direct3D11 drew the scene and passed selection and cleanup. Cold route checks found one SSE stream and zero cockpit, inspector, Three.js or private requests.
- [x] `node --test tests/cockpit-inspector.test.mjs tests/cockpit-contract.test.mjs` passed 19/19, including the fixture Edge DOM scenarios. See `existing-inspector.log`.
- [x] Port 7795 had zero listeners after tests. The test command-line filter found zero owned Edge or Node processes. The scratch tree contained zero browser-profile or synthetic runtime directories.

### Reproduce

```powershell
$env:HUD_NO_AUTOINSTALL = '1'
$p7RunDir = Join-Path (Get-Location) '.hud-tmp/operator-cockpit/p7-01'
$p7TempDir = Join-Path $p7RunDir 'test-temp'
New-Item -ItemType Directory -Path $p7TempDir -Force | Out-Null
$env:TEMP = $p7TempDir
$env:TMP = $p7TempDir
node --test tests/operator-history-flow.test.mjs tests/operator-access.test.mjs
$env:HUD_HISTORY_EDGE = '1'
node --test --test-name-pattern='Edge pairs' tests/operator-history-flow.test.mjs
Remove-Item Env:HUD_HISTORY_EDGE
$env:HUD_TEST_SCREENSHOTS = Join-Path $p7RunDir 'browser-smoke'
$env:HUD_TEST_GPU = '1'
node tests/browser-smoke.mjs
```

The native Edge and Windows ACL checks run outside this host’s sandbox. In the sandbox the existing inspector harness could not establish its full CDP session and the operator access gate reported that Windows did not return permissions. The permission retries were limited to the listed test commands and scratch output. The injected history clock drives expiry while the test client still holds the cookie. Real ticket issue uses the CLI for first pairing and the underlying writer with the simulated clock for re-pair.

## Files changed

| File | New / changed | What |
|---|---|---|
| `src/web/inspector/client.mjs` | New | Pairing, same-origin bootstrap, exact tuple encoding and authenticated reads. |
| `src/web/inspector/panel.mjs`, `state.mjs`, `inspector.css` | Changed | Pair form, live and earlier windows, visibility and backoff, focus, existing tokens and inert history text. |
| `src/web/components/inspector-slot.mjs`, `src/http/assets.mjs` | Changed | Wire the client into the lazy inspector with one asset allowlist entry. The existing scene allowlist change belongs to P2-02. |
| `tests/operator-history-flow.test.mjs` | New | Real HTTP, synthetic native-shaped files, browser transport and opt-in native Edge captures. |

## Contract as built

- `createOperatorClient({fetch?})` supplies `history(selection,{before?,after?,signal?})`, `capabilities(selection,{signal?})` and `pair(code,{signal?})`. It advertises `readOnly: true`. `submit` and `receipt` reject locally with `actions_unavailable`.
- The client uses the platform cookie and holds the anti-forgery token in memory for the mounted inspector. Selection paths use the P8 canonical UTF-8 base64url tuple. The client calls bootstrap after the first private gesture and coalesces concurrent bootstrap calls for the same abort signal.
- The shared inspector retains the P3 mount, selection and injected client interface. Production reads use a five-second visible catch-up interval, one forward request at a time and an exponential failure delay capped at 60 seconds. Hiding, closing, changing selection or enabling discreet display aborts and invalidates the current reads.

## Decisions taken

- The newest page opens at its last message. Messages within each page remain in source reading order.
- The 200-message limit slides with explicit earlier paging. When advancing earlier evicts the newest end, Jump to latest fetches a fresh window. When forward updates evict the earliest end, the panel offers a fresh page. Both prevent merging over the missing range. An earlier page keeps the visible row anchored while that row stays in the window.
- The real read-only client shows the observed-only reason and gives the remaining space to the conversation. The injected write-capable fixture interface still renders its P3 controls.

## Deviations from the plan

None.

## Known issues

Actual signed-in provider transcripts and live control delivery remain outside this history test. The fixtures exercise the real live runtime, pairing service and native Claude-shaped file records. The narrow capture is headless Edge at a 390 px viewport.

## Out-of-scope findings

The existing 1024 px overlay covers the right side of the map. The crop is visible in both settled 1024 px captures. The 1440 px capture exercises the side-by-side layout and shows the framed scene.

## Lasting knowledge

The live window must keep its forward cursor when an older response returns `after: null`. Both history directions need an unbroken boundary to use a cursor after trimming. A Windows rename over an actively opened transcript fails, so test the in-flight invalidation with truncation and test an atomic replacement between reads.

## Next agent

P11 becomes eligible when P7-01, P8-01, P9 and P10 are accepted. The next runner choices are Claude Code Opus 5.5 / high or OpenAI GPT 6.2 Astra / high. Use `Do operator-cockpit/P11. Follow the workflow-run skill.`

## Review

Accepted 2026-11-28 by the PM. With `HUD_HISTORY_EDGE=1`, independently ran `node --test tests/operator-history-flow.test.mjs tests/operator-access.test.mjs` outside the sandbox for Windows ACL and Edge. All 14 passed. Separately ran `node --test tests/packaging.test.mjs tests/cockpit-contract.test.mjs` with 11/11 passing.

The paired browser recorded zero lazy/private requests and one SSE on cold entry, zero private requests across 5.4 seconds hidden and 5.4 seconds closed, exactly one appended reply, and cancellation in discreet mode. Anchors held at −46 px in Cards and −66 px in Cockpit. Reviewed first-use and expired pairing in Cards, paired conversations at 1440, 1024 and 390 px, and earlier paging. The existing 1024 px overlay covers part of the map. The 1440 px view gives the map and conversation separate space. Port 7795 was free after the run, the test profiles were removed and no owned Edge or Node processes remained.

The browser reads used scratch native-shaped transcripts. P5 independently verified only the genuine Claude login-error records. Successful authenticated provider history and original-session writes remain open for the provider checks.
