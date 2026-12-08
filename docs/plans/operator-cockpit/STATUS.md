# Operator cockpit implementation board

Start at your phase heading in [the implementation plan](PLAN.md#implementation-phases-by-model-and-effort). Use the [shared contracts](CONTRACTS.md) and the named dependency handoffs for integration.

Choose either model/effort pair in Notes for every row. At dispatch, record the chosen runner in the single Model / effort field. P0 remains owner-authorized with either model available for coordination.

## Board

| ID | Item | Agent | Depends on | Model / effort | State | Since | Handoff | Notes |
|---|---|---|---|---|---|---|---|---|
| P0 | Accept implementation defaults | human | — | — | done | 2026-11-27 | [P0](handoffs/P0.md) | Owner approved the P1 start |
| P1 | Freeze interfaces and capture baseline | contract | P0 | Codex API session | done | 2026-11-27 | [P1](handoffs/P1.md) | Accepted by coordinator: 14/14 contract tests re-run on Node 22.12.0. Fixtures in `4e07e03`. Baseline-runner fix still uncommitted in main. Native-GPU timing open (docs/checks.md). |
| P1-01 | Prove sparse and dense screen layouts | design | P0 | Claude Code subagent · Sonnet 5.5 / high | done | 2026-11-27 | [P1-01](handoffs/P1-01.md) | Accepted by coordinator: re-ran build.mjs and render.mjs (all 10 frames pass the audit) and the contract test (4/4). Static 2D frames only. Live fonts, native GPU and owner taste review unverified. |
| P2 | Build stable 3D scene | scene | P1, P1-01 | Claude Code subagent · Sonnet 5.5 / high | done | 2026-11-27 | [P2](handoffs/P2.md) | Accepted by coordinator: re-ran the full suite (108/108) and the software-WebGL harness (64/64). Native Iris Xe run by the agent (64/64, orbit p95 16.9 ms, headless). Narrow composition handed to P7. Crowded selected cluster noted for design review. |
| P3 | Build shared session inspector | inspector | P1, P1-01 | Claude Code subagent · Sonnet 5.5 / medium | done | 2026-11-27 | [P3](handoffs/P3.md) | Accepted by coordinator: re-ran the full suite (123/123, includes the 98-check Edge test). Fixture clients only; not yet in the real shell. |
| P4 | Read private history on demand | history | P1 | Claude Code subagent · Opus 5.5 / high | done | 2026-11-27 | [P4](handoffs/P4.md) | Accepted by coordinator: re-ran the phase exit check (30/30) and the full suite (87/87). Synthetic formats only, not yet checked against real Claude/Codex files. Contract clarifications recorded in CONTRACTS. |
| P5 | Prove Claude session capabilities | claude | P0 | OpenAI GPT 6.2 Astra / high | accepted | 2026-11-28 | [P5](handoffs/P5-claude.md) | Port 7796. PM reproduced two genuine CLI login-error histories and 15/15 reader tests. Claude writes remain observed-only. |
| P6 | Prove Codex session capabilities | codex | P0 | OpenAI GPT 6.2 Astra / high | accepted | 2026-11-28 | [P6](handoffs/P6-codex.md) | Port 7797. PM re-ran the full recheck: 474 schemas, isolated auth signed out, 3 correlated local items, history 0/0/2/2/3, stale fixture 0 dispatches, 33/33 regressions. P10 has zero verified write kinds. |
| P7 | Integrate lazy route and inspector | shell | P2, P3, P2-02 | Claude Code · Sonnet 5.5 / high, resumed in Codex | accepted | 2026-11-28 | [P7](handoffs/P7.md) | PM re-ran 17/17 and native Edge smoke, including one SSE, zero cold cockpit/private requests and three-width capture review. P12 owns packaged startup timing. |
| P8 | Pair local operator and serve history | operator | P1, P4 | Claude Code subagent · Opus 5.5 / high | done | 2026-11-27 | [P8](handoffs/P8.md) | Accepted by coordinator: re-ran the exit check (48/48), full suite (97/97) and contract test (4/4). Six access decisions accepted as defaults and recorded in CONTRACTS. Real LAN device and scheduled-task pairing unverified. |
| P8-01 | Validate, dispatch and reconcile actions | dispatch | P1 | OpenAI GPT 6.2 Astra / high | accepted | 2026-11-28 | [P8-01](handoffs/P8-01-dispatch.md) | Port 7793 reserved. PM re-ran 22/22 fake and contract checks. P11 owns runtime wiring and native verification. |
| P9 | Implement verified Claude actions | claude | P1, P5 | Codex API session | accepted | 2026-12-02 | [P9](handoffs/P9.md) | Claude and Bedrock observed-only. 18 checks passed. |
| P10 | Implement verified Codex actions | codex | P1, P6 | Codex API session | accepted | 2026-12-02 | [P10](handoffs/P10.md) | Codex observed-only. 11 checks passed. |
| P7-01 | Deliver real history in cards and cockpit | history-ui | P7, P8 | OpenAI GPT 6.2 Sol / high | accepted | 2026-11-28 | [P7-01](handoffs/P7-01-history-ui.md) | Port 7795. PM re-ran 14/14 history/access including paired Edge and 11/11 packaging/contract tests. Reviewed captures at three widths. |
| P11 | Connect providers and verify live actions | integration | P7-01, P8-01, P9, P10 | Codex API session | accepted | 2026-12-02 | [P11](handoffs/P11.md) | 22 checks passed. Native writes remain unverified for both providers. |
| P12 | Verify packaged build and close | review | P11 | Codex API session | partial | 2026-12-02 | [P12](handoffs/P12.md) | Functional, privacy and native GPU gates passed. Repeat cold median +5.57% and p95 +22.47% exceed the 5% target. Startup returns to P7. |
| P2-01 | Cinematic look study (JARVIS hologram + opening) | `look` | P1-01 | Opus 5.5 / high | accepted | 2026-11-28 | [P2-01](handoffs/P2-01.md) | Round 2 stills checked: structured platforms, visible lineage links and smaller hub. |
| O-1 | Owner approves the P2-01 look | owner | P2-01 | — | accepted | 2026-11-28 | [P2-01 review](handoffs/P2-01.md#review) | The owner's conditional approval in the 2026-11-28 log took effect after the stills check. |
| P2-02 | Rebuild the scene to the approved look | `scene` | P2-01, O-1 | Codex API session | accepted | 2026-11-28 | [P2-02](handoffs/P2-02-scene.md) | Owner approved the cockpit installed on 7777. Technical gate passed: 133/133 suite, 70/70 software WebGL, native Iris Xe orbit p95 17.0 ms. |
| P2-03 | Remove the orbit track around THIS PC | `scene` | P2-02 | Claude Code subagent · Sonnet 5.5 / medium | accepted | 2026-11-28 | [P2-03](handoffs/P2-03.md) | Run R-S1, port 7790. PM re-ran 154/154 suite and 71/71 software harness (zero orbit objects, GPU back to zero), and opened the sparse still: no ellipse. |
| P2-04 | Vitals in the 3D world (hub gauges, readout, satellites) | `scene` | P2-03 | Claude Code subagent · Opus 5.5 / high | accepted | 2026-11-28 | [P2-04](handoffs/P2-04.md) | Port 7790. PM re-ran 155/155 suite, 83/83 software harness and browser smoke; native Iris Xe dense p95 17.0 ms, opening 2.4 s. Opened all three stills. Owner look is O-2. |
| O-2 | Owner approves P2-03 + P2-04 on the 7790 preview | owner | P2-04 | — | accepted | 2026-11-28 | [P2-04 deployment](handoffs/P2-04.md#deployment) | Owner said "approve". 7777 reinstalled as `wt-e266db7-20261128-r-s1`. |

## Runs

| Run | Items, in order | Model / effort | Lane | Start when | State |
|---|---|---|---|---|---|
| R-S1 | P2-03 → P2-04 | per item (Sonnet 5.5 / medium, then Opus 5.5 / high) | A | now, before the P6 review | done |

## Decisions (P0)

- [x] Start the operator-first cockpit with a stable layout, HTML detail panel and optional discreet display.
- [x] Keep private chat on demand and controls local. Expose actions per verified session capability.
- [x] Use the proposed laptop performance budgets and four-slot schedule as the initial implementation targets.
- [x] **V7–V11 (scene polish, 2026-11-28, confirmed by the owner):** remove the orbit track and radial guides, vitals become hub gauges + readout + satellites, Vitals button focuses the hub (drawer kept as fallback), owner yes on 7790 before 7777, same budget. Details in PLAN "Scene polish before the P6 review". Confirmed by the owner sending the R-S1 PM prompt.
- [x] **V1–V6 (visual redo, 2026-11-28, confirmed by the owner):** JARVIS hologram direction, cinematic opening (≤ 2.5 s, skippable), look approved before code, plumbing kept, same performance budget, visual work paused until O-1. Details in PLAN "Visual redo".

## Kickoff

After approval, start four independent worktrees. Each kickoff below specifies the first evidence to bring back.

| Lane | First assignment | First handoff |
|---|---|---|
| Contracts | P1 · baseline and API fixtures | Cold-start measurement and neutral examples for scene selection, history and delivery |
| Design | P1-01 · actual screen composition | Labeled sparse/dense and narrow/desktop layouts with the waiting-to-inspect interaction |
| Claude Code probe | P5 · Claude CLI and VS Code | Per-surface capability worksheet with original-session evidence |
| Codex probe | P6 · Codex CLI and VS Code | Per-surface capability worksheet with original-session evidence |

After those handoffs, dispatch ready items using the dependency column. Review P7 as the first working cockpit, P7-01 as the first real history release candidate, and P11 as the first live-control release candidate. P12 verifies the distributable.

Use the [P0 kickoff prompt](PLAN.md#p0) to start. Each phase in PLAN.md ends with the literal prompt, Anthropic and OpenAI runner settings, and prerequisites for each direct successor. The coordinator assigns each eligible item once and supplies its integrated base revision and worktree path.

## Log

- 2026-11-27 · planner · Proposed the work packages and dependency schedule.
- 2026-11-27 · planner · Added phase-specific execution briefs and private/browser contracts. Split action dispatch into an independent lane and checked the installed provider tooling.
- 2026-11-27 · contract · P1 · Fixed benchmark revision reporting and the Edge launcher exit, re-verified the contract tests on Node 22.12.0 and handed off for acceptance.
- 2026-11-27 · coordinator · Accepted P1 (re-ran contract tests, 14/14 on Node 22.12.0). Owner asked for one lane at a time. Dispatched P1-01 to a Claude Code subagent in an isolated worktree from base `4e07e03`. Queue after it: P4, P8-01, P5, P6, then dependents as they become eligible.
- 2026-11-27 · coordinator · Accepted P1-01 (design audit passes for all 10 frames, contract test 4/4). P2 and P3 are now eligible. Dispatched P4 to a Claude Code subagent in the main checkout. Queue: P8-01, P5, P6, P2, P3.
- 2026-11-27 · coordinator · Accepted P4 (exit check 30/30, full suite 87/87). Recorded its five history clarifications in CONTRACTS. Reordered the queue to the plan's milestone priority. Dispatched P8. Queue: P2, P3, P8-01, P5, P6.
- 2026-11-27 · coordinator · Accepted P8 (exit check 48/48, full suite 97/97). Recorded operator access and the P8-01 seam in CONTRACTS. Dispatched P2. Queue: P3, P8-01, P5, P6. P7-01 waits for P7.
- 2026-11-27 · coordinator · Accepted P2 (full suite 108/108, harness 64/64). Recorded its additive scene interface and the narrow-width handover in CONTRACTS. Dispatched P3. Queue: P7 (after P3), P8-01, P5, P6.
- 2026-11-27 · coordinator · Accepted P3 (full suite 123/123). Recorded its inspector interface in CONTRACTS. Dispatched P7. Queue: P7-01 (after P7), P8-01, P5, P6.
- 2026-11-27 · shell · Resumed and handed off P7. Verified one SSE stream, zero cockpit assets at startup, responsive layouts and native Iris Xe rendering. P7-01 follows coordinator acceptance.
- 2026-11-28 · owner · P2 · Rejected the 3D scene on first sight ("a game from 20 years ago", wants Iron Man / JARVIS style and a cool opening). Coordinator wrote the visual redo (PLAN "Visual redo": P2-01, O-1, P2-02; decisions V1–V6) and paused visual work. P7 stays handed-off, not accepted. Nothing dispatched until V1–V6 are confirmed.
- 2026-11-28 · owner · V1–V6 confirmed ("confirm and do all of them"). Coordinator dispatched P2-01 to a Claude Code subagent (Opus 5.5 / high) in the main checkout, port 7791. O-1 (owner approves the look) comes before P2-02.
- 2026-11-28 · look · P2-01 · Handed off the hologram look study: prototype in handoffs/design/redo/ (fixture and live /api/state through a proxy on 7791; the HUD sends no CORS headers), 10 stills at 1440×900 on native Iris Xe, opening 2.4 s and skippable, dense orbit p95 33.3 ms. **O-1 now waits on the owner.**
- 2026-11-28 · owner · P2-01 · First look reviewed: "much better". Round 2 asked: (1) structure the 3D world more, (2) make obvious what is linked to what, (3) a smaller centre (this PC) that takes less space. P2-01 back to `in-progress`; V4 relaxed: the prototype may propose layout changes, which P2-02 then carries into layout.mjs. O-1 still open.
- 2026-11-28 · owner · O-1 · Owner approved ("yes") skipping the review stop: when P2-01 round 2 hands off and passes the coordinator screenshot check, O-1 counts as approved, P2-02 is dispatched at once, and 7777 is reinstalled after P2-02 passes its gate. Owner judges the result in the real HUD.
- 2026-11-28 · look · P2-01 · Round 2 handed off: structured orbit layout (redo/orbit-layout.mjs), visible links with lineage highlight, hub at a third of its size; 3 stills re-captured (live now discreet), dense orbit p95 33.6 ms. Unfinished items listed in the handoff for P2-02.
- 2026-11-28 · coordinator · — · Stopped at the owner's request after P2-01 round 2 handed off (not yet checked by a coordinator; O-1 conditional, see the line above). No agents or test servers are running; 7777 runs release wt-4e07e03-20261128. PM handoff: handoffs/PM-2026-11-28.md.
- 2026-11-28 · Codex · P2-02 · Accepted P2-01 and O-1 under the owner's conditional approval after checking the three Round 2 stills. Claimed P2-02 in the main checkout.
- 2026-11-28 · Codex · P2-02 · Handed off the integrated hologram after the functional and native frame-time gates. Reviewed the port 7790 screenshots and installed release `wt-e266db7-20261128-p2-02` on 7777. Health and both Claude hook paths verified. Owner visual review is open.
- 2026-11-28 · dispatch · P8-01 · Handed off the provider-neutral dispatcher. Combined exit gate passed 22/22. Timeout and retry made one fake dispatch, and a stale capability made zero. Signed-window and receipt wiring for P11 is documented in the handoff.
- 2026-11-28 · PM · P8-01 · Accepted after independently re-running 22/22 dispatcher and contract checks. Timeout, retry and reconciliation made one fake dispatch. Native resolution before validation made zero.
- 2026-11-28 · claude · P5 · Handed off the 2.1.332 capability worksheet. P4 recovered both isolated native prompts and login errors. The real VS Code panel opened. No original-session write was acknowledged; P9 has an observed-only boundary.
- 2026-11-28 · PM · P5 · Accepted the worksheet. Independently reproduced native version and missing isolated authentication, both transcript readbacks without cross-markers, and 15/15 reader regressions. Authenticated history and Claude writes remain unverified.
- 2026-11-28 · owner · P2-02 · Explicitly approved the cockpit installed on 7777. P7 is eligible for independent review.
- 2026-11-28 · PM · P6 · Recorded a partial handoff after the assigned worker hit its usage limit. Installed schema and ordinary CLI probe evidence are present. The assigned port was free after the worker stopped.
- 2026-11-28 · PM · P7 · Accepted the shell after re-running the 17 packaging/store/route checks and the complete native Edge smoke. Inspected captures at 1440, 1024 and 390 px. P7-01 is eligible.
- 2026-11-28 · history-ui · P7-01 · Handed off private history in Cards and Cockpit. HTTP passed 13/13 and native Edge verified pairing, expiry, live append, paging, hidden and closed silence, discreet cancellation and cleanup.
- 2026-11-28 · PM · P7-01 · Accepted after 14/14 independent history/access tests with paired Edge and 11/11 packaging/contract checks. Confirmed no private requests on cold entry or in hidden or closed panels. Reviewed the captures and confirmed cleanup.
- 2026-11-28 · codex · P6 · Handed off the Windows CLI, VS Code and connected App Server worksheet. Private Unix socket and loopback WebSocket initialized. P4 recovered 0/0/2/2/3 entries across five genuine rollouts. Signed-out local input acknowledgement and provider delivery are distinguished. P10 has zero verified write kinds.
- 2026-11-28 · PM · — · Paused at the owner's request. P6 is handed off with independent history readback and 29/29 regressions recorded. Neither its remaining review nor P9–P12 was started after the stop. Port 7777 was healthy and reserved test ports were free. [PM handoff](handoffs/PM-2026-11-28-resume.md)
- 2026-11-28 · planner · — · Owner asked for two scene changes before the P6 review: remove the big circle around THIS PC, and bring the vitals into the 3D world. Added P2-03, P2-04 and O-2 (run R-S1) with decisions V7–V11 in PLAN "Scene polish before the P6 review". Nothing dispatched.
- 2026-11-28 · owner · — · Confirmed V7–V11 by sending the R-S1 PM prompt. PM starts R-S1 (P2-03 → P2-04), one agent at a time in the main checkout, port 7790.
- 2026-11-28 · PM · P2-03 · Dispatched to a Claude Code subagent (Sonnet 5.5 / medium) in the main checkout, port 7790, HUD_NO_AUTOINSTALL=1.
- 2026-11-28 · scene · P2-03 · Removed the orbit track, tick ring, radial guides and the floor shader ring; added `handle.orbitObjects()` and a harness check (0 objects at world.orbit.radius). Full suite 154/154. Native 1440×900 live still shows no ellipse around the scene. Two software-WebGL timing checks fail today on the deployed P2-02 build too.
- 2026-11-28 · PM · P2-03 · Accepted after re-running 154/154 suite and 71/71 software harness (orbit objects 0, GPU resources back to zero) and opening the native sparse still (no ellipse). The agent's 2 harness timing failures did not happen on this run. Port 7790 free.
- 2026-11-28 · PM · P2-04 · Dispatched to a Claude Code subagent (Opus 5.5 / high) in the main checkout, port 7790, HUD_NO_AUTOINSTALL=1.
- 2026-11-28 · owner · — · Rule: HUD features must not need changes in the owner's other projects; hook on read-only or remove the feature. PM checked the conversation view: `src/sources/history/` only reads `~/.claude/projects` and `~/.codex/sessions` (no write calls), and pairing tickets live in `%LOCALAPPDATA%/claude-hud/operator`. It stays. P9–P11 must follow the same rule.
- 2026-11-28 · scene · P2-04 · Handed off vitals in the 3D world: hub limit gauges (amber at 70 %), a readout matching the drawer, satellites for outside sources (hidden in discreet), and a Vitals button that focuses the hub with the drawer kept as fallback. Suite 155/155, software harness 83/83 (12 new checks), Edge smoke passed. Native Iris Xe dense orbit p95 17.0 ms with instruments on, opening 2403 ms. The orbit detector now skips the shared link buffer (a false positive on the dense demo). Port 7790 free.
- 2026-11-28 · PM · P2-04 · Accepted the technical gate after re-running 155/155 suite, 83/83 software harness and browser smoke (exit 0), plus native Iris Xe dense p95 17.0 ms and a 2.4 s skippable opening (the frame-capture evidence step needed one re-run). Opened all three stills; dense readout placement and hub-focus overlap noted for the owner. Stopped two leftover headless test Edge processes. Started the 7790 preview: **O-2 waits on the owner.** 7777 untouched.
- 2026-11-28 · owner · O-2 · Approved P2-03 + P2-04 on the 7790 preview ("approve"). PM reinstalls 7777 with the P2-02 deployment recipe.
- 2026-11-28 · PM · O-2 · Reinstalled 7777 as `wt-e266db7-20261128-r-s1` using the P2-02 recipe: selftest 89 pass, 7792 staging assets 200, task switched (stopped the verified p2-02 listener that outlived Stop-ScheduledTask), health ok, 11/11 hooks in each Claude profile on the new hook, live Claude hook events seen. Rollback XML saved. 7790 preview stopped; test ports 7790–7797 free. R-S1 done. Resuming the P6 review.
- 2026-11-28 · PM · P6 · Accepted after re-running every P6 recheck: 474 native schemas, both status probes signed out, verify.cjs PASS (3 correlated local items, 0 real pending requests), history 0/0/2/2/3, stale steer fixture 0 dispatches, 33/33 regressions. 7797 free. P10 is now eligible (observed-only). P9–P12 not started; waiting for the owner.
- 2026-11-30 · PM (inspector-ux session) · FIX-scene · Owner-requested fix outside the phases: the THIS PC card is now closed by default and opens on hub click, with a Close button and Escape. Centring was dropped by the owner. Accepted: hubCard 16/16, suite 179/179, stills checked. Handoff: [FIX-2026-11-30-scene](handoffs/FIX-2026-11-30-scene.md). DESIGN.md hub-readout entry is now out of date.
- 2026-12-02 · Codex · P9, P10 · Accepted the observed-only Claude, Bedrock and Codex adapters after 18 Claude and 11 Codex checks.
- 2026-12-02 · Codex · P11 · Accepted runtime and client integration after 22 control and dispatch checks. Native write capability remains unverified. Started P12.
- 2026-12-02 · Codex · P12 · Archived the combined source in a scratch Git index. Passed the 188-test suite, archived selftest, Edge smoke, paired history and native GPU gates. Deferred the Usage module to reduce startup traffic. Two runs still exceeded the cold-start limit. An early-SSE experiment also exceeded it twice. P12 stays open pending the P7 startup follow-up.
