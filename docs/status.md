# Status

*Last updated 2026-12-25 after the sleeping-agent and Usage range work.*

## The project in one paragraph

Claude HUD is a local Node 22 dashboard for Claude Code and Codex sessions, plans and activity.
It serves live and synthetic state over HTTP and SSE.

## Where things stand

- **OpenCode support (2026-12-08, working tree).** OpenCode sessions are read read-only from `~/.local/share/opencode/opencode.db` (allowlisted tables only). They appear in Cockpit, Cards and Network with child sessions as subagents, busy/idle/ended, question "needs you", tokens, paired history, and the Usage page. Local-model tokens (for example `qwen-local`) stay out of Tokens today and Usage. Node 22.12 needs `--experimental-sqlite` (autostart adds it). Checks: 193 tests, the selftest and two Edge smoke passes. [README](../README.md#opencode)
- The 3D cockpit's THIS PC card is closed by default. Click the hub to open it, or use the Close button or Escape to close it. [Design rules](DESIGN.md#cockpit)
- The working tree's **Usage page** (`/?view=usage`, also opened from the *Tokens today* vital) shows 7 days, 30 days or all time of token use by model. Both totals count a Claude message once per session folder. Independent verification found zero differences and matched today's live vital. The native suite passed 184 tests, the selftest passed 89 checks, and dense later SSE frames peaked at 28,937 B. Ten consecutive Edge smokes passed, followed by three fresh passes on the revised metering source. [P4 verification](plans/token-history-followups/handoffs/P4-qa-release.md)
- Port 7777 serves release `wt-e266db7-20261128-r-s1` (P2-02 look plus P2-03 no orbit track, P2-04 vitals at the hub and P7-01 conversations). The packaged selftest passed 89 checks; the working tree passed 155 tests, 83 software WebGL checks and the browser smoke; dense orbit p95 17.0 ms on Iris Xe. Rollback: `rollback/task-before-wt-e266db7-20261128-r-s1.xml`. [P2-04 handoff](plans/operator-cockpit/handoffs/P2-04.md#deployment)
- The PM accepted the provider-neutral action dispatcher after re-running 22 checks. Timeout and retry produced one fake-provider dispatch, and a stale request produced zero. [P8-01 handoff](plans/operator-cockpit/handoffs/P8-01-dispatch.md)
- The Claude Code probe verified reader access to two genuine login-error transcripts. Authenticated replies and writes remain unverified. [P5 handoff](plans/operator-cockpit/handoffs/P5-claude.md)
- The owner accepted P2-02. The PM accepted P7 after 17 passing checks, a full native Edge smoke and review of the cockpit at three widths. [P7 review](plans/operator-cockpit/handoffs/P7.md#review)
- Cards and Cockpit load paired history on demand in the working tree. The PM reran 14 history and access checks including native Edge, and 11 packaging and contract checks. [P7-01 review](plans/operator-cockpit/handoffs/P7-01-history-ui.md#review)
- The architecture refactor is verified on `hud-architecture`. The staged build passed
  89 self-checks, 68 integration and unit tests, 15 follow-up CLI and contract tests,
  and 15 Edge layouts. [Architecture guide](ARCHITECTURE.md)
- The final live comparison measured 0.617% mean CPU and 87.75 MB peak RSS.
  Dense SSE reached 29,014 B per later state frame. The passing 30-run hook batch
  measured +10.41 ms p95. The evidence includes the slower repeat batches.
  [P10 verification](plans/hud-architecture/handoffs/P10-review.md#final-verification)

## Active plans

- Cline dashboard support is proposed. The plan covers local SDK session discovery, spawned agents and paired read-only history. [Plan and implementation board](plans/cline-support/PLAN.md)
- Token usage history by model closed on 2026-11-30 with all items accepted. [Original board](plans/token-history/STATUS.md)
- Token history follow-ups closed on 2026-12-02 with all items accepted. The post-reboot cold-disk measurement is an owner check. [Follow-ups board](plans/token-history-followups/STATUS.md)
- Operator cockpit accepted through P11. Claude, Bedrock and Codex expose observation and supported local history. P12 is partial because the packaged cold-start measurements exceed the 5% budget. [Implementation board](plans/operator-cockpit/STATUS.md)
- Session inspector UX pass: **in progress**. P0 (D1–D15; D15, a pinned Last prompt strip, was added by the owner on 2026-11-30), P1 and P2 are accepted. P3 (overview) is `partial`: bounce 1's fixes are visible in the stills, but the Edge smoke failed twice after them and wasn't diagnosed. Next: re-check P3, then P4-01. [Board](plans/inspector-ux/STATUS.md)
- HUD 0.3 release verification is deferred. [HUD 0.3 board](plans/hud-0-3/STATUS.md)
- The workflow standard awaits the P4 close in this repository. [Workflow board](plans/agent-workflow/STATUS.md)

## What is next

- P7 owns the shared startup path. P12 resumes on a packaged revision that meets the cold-start budget. [Verification handoff](plans/operator-cockpit/handoffs/P12.md)

## Waiting on you

- Inspector UX: say how to continue P3 (re-run the smoke and accept, or bounce 2), then the run goes on to P4-01. [Board](plans/inspector-ux/STATUS.md)
- Real LAN device and authenticated provider checks remain open. [Owner checks](checks.md)

## The last session

Operator cockpit (2026-12-02)

- Accepted the observed-only provider adapters and private runtime integration. Cards and Cockpit read supported local conversations after pairing.
- The extracted candidate passed 89 self-checks, the full Edge smoke and six paired checks. The checkout passed all 188 tests. Iris Xe dense orbit measured 16.8 ms p95 and the scene released all contexts on close.
- Deferring Usage saved one request and approximately 25 KB. The repeated packaged run measured median +5.57% and p95 +22.47%, so P12 stays open. [Release verification](plans/operator-cockpit/handoffs/P12.md)
