# Session inspector UX pass: status

How the agents building [the inspector UX pass](PLAN.md) pass work to each other. Agents follow the `workflow-run`
skill (`~/.claude/workflow/STANDARD.md`). Every agent reads this file first and updates it last.

## Board

| ID | Item | Agent | Depends on | Model / effort | State | Since | Handoff | Notes |
|---|---|---|---|---|---|---|---|---|
| P0 | Decisions | human | — | — | done | 2026-11-30 | — | all D1–D14 accepted as proposed |
| P1 | Design fixtures and before-stills | `frontend-ui` | P0 | Sonnet 5.5 / medium | accepted | 2026-11-30 | [P1](handoffs/P1-frontend-ui.md) | D12 |
| P2 | Panel shell and layout | `frontend-ui` | P1 | Sonnet 5.5 / high | accepted | 2026-11-30 | [P2](handoffs/P2-frontend-ui.md) | L1–L6, H8 · not while operator-cockpit P9/P10 in-progress |
| P3 | Overview | `frontend-ui` | P2 | Sonnet 5.5 / high | partial | 2026-12-01 | [P3](handoffs/P3-frontend-ui.md) | H1–H7 · breadcrumb is the project only, subagent order is the card's (not running first), 90 % stays amber: see handoff Deviations · bounce 1 wrapped up early by owner: H3 red, H6 running-first and folder Copy icon are coded and pass harness 237/237 and suite 183/183; the Edge smoke failed twice after them (not diagnosed), so it is not verified |
| P4-01 | Safe Markdown renderer | `frontend-ui` | P0 | Opus 5.5 / high | todo | | | C5 · new files only; PM runs it after P3 |
| P4-02 | Conversation log | `frontend-ui` | P3, P4-01 | Opus 5.5 / high | todo | | | C1–C4, C6–C10 |
| P5 | Navigation and states | `frontend-ui` | P4-02 | Sonnet 5.5 / high | todo | | | N1–N8 (N8 = D15, added 2026-11-30) |
| P6 | Interaction cards restyle | `frontend-ui` | P5 | Sonnet 5.5 / medium | todo | | | I1–I4 · blocked while operator-cockpit P9/P10 in-progress |
| P7 | Independent verification | `qa-release` | P6 | Sonnet 5.5 / high | todo | | | PLAN §7 |
| O-1 | Look at the P7 stills | owner | P7 | — | todo | | — | unlocks P8 |
| P8 | Close | PM | P7, O-1 | — | todo | | — | `workflow-close` |

## Decisions (P0)

Tick each, or write the change next to it. P1 starts when every box is ticked. Details in PLAN §3.

- [x] **D1** Scope: the shared inspector only; no wire-contract change, no action behaviour; P1–P6, verify, owner look, close
- [x] **D2 ★** Summary-first overview: breadcrumb, attention strip, card now line, facts grid (context meter, tokens incl. subagents, cache, turn, started, last activity, tools, branch, folder), activity line, clickable subagent list
- [x] **D3 ★** Needs-you says where to answer: "Answer in VS Code" (`claude-vscode`) or "Answer in the session's terminal"
- [x] **D4 ★** Three regions with one scroller (the log), docked footer for actions, overview folds when the conversation is open, Wide toggle 400 ↔ 640 px (remembered), Back to map at every width
- [x] **D5 ★** Log grouped by turn with `HH:MM` and duration, 30-minute separators, no per-row role labels, tinted prompts, slash commands as chips
- [x] **D6 ★** Two or more tool calls in a row fold into one line with icons and counts; newest group of a running turn stays open
- [x] **D7 ★** Safe Markdown subset (no images, no HTML, no tables in v1), `http`/`https` links only, textContent only
- [x] **D8 ★** Fold messages over 12 lines; one truncation marker; Copy per message and code block
- [x] **D9 ★** Load earlier inside the log, floating "Jump to latest · N new", live "now" row, Messages only toggle, Hide conversation
- [x] **D10 ★** One status component (icon + word + colour) for every note; plain-language gap reasons and read-only copy; Copy on the pairing command
- [x] **D11** Agent rows link to the subagent only when exactly one description matches
- [x] **D12 ★** Demo mode gets a ~30-entry synthetic conversation per session; harness gets the same plus gap and stale cases
- [x] **D13** Interaction cards: restyle only (label, timer, primary Allow once, secondary Deny, delivery times, Ctrl+Enter hint)
- [x] **D14** PM-run, one agent at a time, port 7796, 7777 untouched, nothing committed, pause when operator-cockpit P9/P10 run
- [x] **D15 ★** Last prompt strip pinned at the top of the log once the conversation is open ("TASK FROM PARENT" for a subagent), Show all, Go to turn; no server change (owner, 2026-11-30)

## Always

- The working tree holds the owner's uncommitted operator-cockpit and token-history work. Never run `git stash`,
  `checkout`, `reset`, `restore`, `clean`, `add` or `commit`. Edit only your item's scope, additively in shared files.
- Never stop, restart or rebuild the HUD on port 7777. A HUD of your own runs on port 7796 with
  `HUD_NO_AUTOINSTALL=1` and a temporary profile; the harness uses OS-assigned ports.
- Before an item that changes `src/web/inspector/panel.mjs` starts, check
  [the operator-cockpit board](../operator-cockpit/STATUS.md): if P9 or P10 is `in-progress`, set the item
  `blocked` with a Questions row.
- Provider text is written with `textContent` only, never into attributes (except a checked `http`/`https` href),
  never into logs, handoffs or stills of real transcripts. Stills use demo mode or fixtures only.
- Every new colour, size and spacing comes from `docs/DESIGN.md` tokens and scales (11/13/15/18/24 px, 4 px grid).
  Status is never shown by colour alone.
- Never read credential files. Never change files outside this repository.
- Personas: [.claude/agents/](../../../.claude/agents/). Handoffs from `workflow/templates/handoff.md`, saved as
  `handoffs/<ID>-<agent>.md`, with before/after stills in `.hud-tmp/inspector-ux/<ID>/`.

## Questions

| # | Item | Question | Recommended | Answer |
|---|---|---|---|---|
| 1 | P3 | `src/http/assets.mjs` serves only listed files. The new `src/web/inspector/overview.mjs` is not listed, so in the real app it is a 404, `panel.mjs` fails to import and the inspector never opens (Cockpit, Cards, Network). The file is outside P3's scope. May the PM add the line? P4-01 (`markdown.mjs`) and P4-02 (`log-model.mjs`) will need the same. | Yes: add `[ASSET_PREFIX + 'inspector/overview.mjs', JS],` after the `inspector/state.mjs` line in `src/http/assets.mjs` (one line each for the P4 files later). Verified in a scratch copy of the tree with that single line: the demo cockpit and the Cards overlay open the inspector with the new overview. | Already in HEAD: the owner's commit `1e80ed0` (2026-11-30) added the overview line. PM grants P4-01 and P4-02 one `assets.mjs` line each for their new modules. |

## Log

- 2026-11-30 · planner · — · Plan written from a UX review of the inspector (code, the P7 stills at 1440×900 and
  390×844). Persona `frontend-ui` added to `.claude/agents/`. Waiting on P0.
- 2026-11-30 · owner · P0 · All decisions D1–D14 accepted as proposed (asked by the PM). P1 unblocked.
- 2026-11-30 · frontend-ui · P1 · Handed off: 29-entry demo history, `histories.showcase` + `historyPages.stale`, harness scenario `showcase`, before-stills at three sizes in `.hud-tmp/inspector-ux/p1/`.
- 2026-11-30 · PM · P1 · Accepted: suite 176/176 and showcase harness 5/5 re-run by the PM, diff in scope, three before-stills checked.
- 2026-11-30 · owner · — · Scope added: D15 Last prompt strip (pinned, behind the conversation gate), problem N8, built in P5. Chosen over sticky turn prompts and over a public-snapshot field.
- 2026-11-30 · frontend-ui · P2 · Handed off: grid shell with one scroller, docked footer, overview fold, Wide toggle (`inspWidth`), Back to map at every width, `controller.hide()` and Hide conversation, keyboard-only title ring, empty `log-head` slot for P5; 7 new harness scenarios, stills in `.hud-tmp/inspector-ux/p2/`.
- 2026-11-30 · PM · P2 · Accepted: suite 181/181, shellScroll 8/8, shellFooter 9/9, hideConversation 13/13 (handoff said 14), cockpit-inspector 17/17, privacy grep clean; L1–L6 and H8 checked in stills. Carried forward: title attribute (P3), Hide row space (P5), 390 sheet height (P7/owner).
- 2026-12-01 · frontend-ui · P3 · Handed off: `overview.mjs` (attention strip, now line, facts grid, activity, subagent rows as buttons, text fallback), `createEntityCard` and its `title` attribute removed, `nowLine` exported, slot passes `components`; 7 new harness scenarios (224 of 224 checks), suite 183/183 (one `board.test.mjs` timing flake in the first run, passes alone and on rerun), Edge smoke exit 0; stills in `.hud-tmp/inspector-ux/p3/`. Deviations: breadcrumb is the project only, subagent rows in the card's order, context stays amber at 90 %.
- 2026-12-01 · PM · P3 · Bounced (1 of 2): gates pass (harness 224/224, suite 183/183, smoke exit 0), but D2 gaps: no red at 90 % (H3), subagents not running first (H6), folder Copy is a 44 px pill. Scope widened: additive default-off running-first option in sessions.mjs.
- 2026-12-01 · frontend-ui · P3 · Bounce 1 wrapped up early by owner: red from 90 % (inspector.css), `{ runningFirst }` option in `sessions.mjs` used by the overview, folder Copy as a 32 px icon button with a 44 px hit area; harness 237 of 237, suite 183/183; Edge smoke exit 1 twice (Usage tooltip check, then an undiagnosed stop after "late module responses"), not verified. Row set to partial.

## Kickoff

| Item or run | Open Claude Code in | Model | Effort |
|---|---|---|---|
| PM (dispatches P1 → P8 one at a time) | `claude-hud` | Opus 5.5 | high |

> You are the PM for `docs/plans/inspector-ux`. Read STATUS.md, then PLAN.md (§3 decisions, §4 contract, §5 the
> problem list by element). Follow the workflow-run skill. Run the next eligible item with its agent from
> `.claude/agents/` (`frontend-ui` for P1–P6, `qa-release` for P7) through the Agent tool, at the model and effort
> on its board row, **one at a time, never in parallel**, in board order (P4-01 runs after P3 even though it only
> depends on P0). Give each agent: the item ID, its PLAN §6 block, the §5 problem IDs it fixes, its file scope, and
> the Always rules. Before dispatching an item that touches `panel.mjs`, check the operator-cockpit board for P9 or
> P10 `in-progress` and stop if so. When an agent hands off, accept or bounce it yourself before the next one:
> re-run every exit-gate command, open its stills and check each §5 problem ID it claims against them (is the
> problem visibly gone, does the new element follow `docs/DESIGN.md`, does it read at 390 px), and write the
> verdict in the handoff's Review section and on the board. Bounce at most twice per item, then escalate one step
> (effort, then model) per STANDARD §10. Stop at O-1: list the P7 stills for the owner and wait. After the owner
> says yes, run P8 with the workflow-close skill. Never commit, never touch port 7777, end with the STANDARD §11
> report.
