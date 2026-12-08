# P3 `frontend-ui` handoff

**Date:** 2026-12-01 (started 2026-11-30) · **State:** handed-off ·
**Model / effort used:** Sonnet 5.5 / high · **Next:** P4-02 (P4-01 only needs P0)

## Summary

The inspector's header is now `overview.mjs`: breadcrumb (project), status and provider and model chips, the title, an attention
strip for a needs-you session (reason, exact tool call, waiting timer, "Answer in VS Code" or "Answer in the session's terminal"),
the card's now line, a facts grid (context, tokens incl. subagents and cache read as the card's meters, then turn, started, last
activity, tools, branch, folder with Copy), the 30-minute activity line and the subagent rows, each a button that opens that
subagent in place. `createEntityCard` (and its `title` attribute) is gone.
**Read this first:** `src/http/assets.mjs` lists the files the real app may serve. `inspector/overview.mjs` was not in it when I finished
the code (the inspector did not open in a real HUD); the line is in the tree now (line 72, added by someone else, I did not touch the file), and the
suite and the Edge smoke below ran with it. P4-01 and P4-02 need the same line for their new files.

## Exit gate

- [x] **Harness checks with the demo-like snapshot.** `node src/web/inspector/harness/run.mjs` exits 0, `224 of 224 checks passed`.
  The seven new scenarios (`overviewAttention`, `overviewFacts`, `overviewShift`, `overviewSubagents`, `overviewStates`,
  `overviewFold`, `overviewFallback`, 68 checks) use fixtures built in `harness.mjs` from the frozen public fixture (a
  Bash call `git push origin main --force-with-lease`, context 82 % of 200k, a token tree, a branch, a folder, three
  subagents). Named checks:
  - `[overviewAttention] the tool name and summary are inside the strip`: PASS (`Bash · git push origin main --force-with-lease` inside `[data-part="attention"]`).
  - `[overviewFacts] 82 % has the amber level, by data and by colour`: PASS (`.m-ctx[data-lvl=warn]`, value colour equals `--amber`).
  - `[overviewFacts] tokens show "incl. subagents"`: PASS (`incl. subagents 81.2k`, own tokens `70.8k`).
  - `[overviewSubagents] clicking a subagent row makes it the inspected entity (inspect().key)`: PASS, key equals the child's tuple; the host's `onSelect` was called once and the panel dispatched one `inspselect`.
  - Against the real demo HUD (scratch tree, see below) the same strip showed `Grep · VatRate in src` and `Answer in VS Code`, and a Cards-overlay click on a subagent row switched the inspector to that subagent (`Subagent of …` link, type shown).
- [x] **The two entrypoint wordings.** `[overviewAttention] a VS Code session is told to answer in VS Code` (`entrypoint: 'claude-vscode'`, PASS),
  `[overviewAttention] any other entrypoint is told to answer in the session's terminal` (`'cli'`, PASS) and
  `[overviewAttention] an unknown entrypoint gets the terminal wording too` (`null`, PASS). Pure rule also unit-tested:
  `node --test tests/cockpit-inspector.test.mjs` includes `overview: where to answer follows the entrypoint (D3)`.
  The line goes away once a question or permission card docks in the footer (`once a question card docks in the footer the "Answer in" line goes`, PASS), because then the HUD can answer.
- [x] **No layout shift, measured.** `[overviewShift] the facts grid height is the same across 10 consecutive store ticks`: PASS. Ten `store.setFrame()` ticks
  advance the clock by 1 s each and change the turn timer, last activity, tokens and tool count (`...really changed what the grid shows`: PASS); the
  facts grid, the attention strip and the whole overview kept one height. The meters sit on fixed columns (value 64 px, note 144 px) and every
  fact value is `white-space: nowrap`, so no number changes the row height.
- [x] **Full suite.** First run `.hud-tmp/inspector-ux/p3/logs/run-all-first.log`: 182 pass, 1 fail (`board.test.mjs: all marks and queue lists turn on and off`,
  a wall-clock test with `HUD_STALLED_MS=3000` that saw `stalled` early while the machine was also running other agents' browsers; unrelated to the inspector,
  `node --test tests/board.test.mjs` alone: 8 of 8). Rerun `.hud-tmp/inspector-ux/p3/logs/run-all.log`: `# tests 183`, `# pass 183`, `# fail 0`, `exit 0` (366 s).
- [x] **Harness** `node src/web/inspector/harness/run.mjs`: `224 of 224 checks passed`, exit 0 (also inside the suite as `inspector DOM scenarios pass in headless Edge`).
- [x] **Edge smoke** `HUD_NO_AUTOINSTALL=1 node tests/browser-smoke.mjs` in the repo: 46 `pass` lines, `exit 0` (`.hud-tmp/inspector-ux/p3/logs/smoke.log`; no flake hit). It includes the cockpit inspector checks that read `.insp-vitals` and `.insp-now`. An earlier run in a scratch copy of the tree (with the `assets.mjs` line added there) also exited 0.
- [x] **Stills** in `.hud-tmp/inspector-ux/p3/` (see the table). Taken from the harness fixtures and from a demo HUD on port 7796; no real transcript.
- [x] Handoff written, Review left empty.

## Problems fixed and the still that shows each

Stills are in `.hud-tmp/inspector-ux/p3/` (1440×900 unless the name says otherwise; `-wide` is the 640 px panel at 1440×900; `-390-` is the phone sheet at 390×844;
`before/` holds the pre-P3 harness stills; `demo/` holds stills from the real demo HUD).

| ID | Fixed by | Still | Check |
|---|---|---|---|
| H1 which command is waiting | attention strip: alert icon, reason, tool name and summary in mono wrapped on its own line, waiting timer, "Answer in …", red frame | `inspector-1440-ov-needs.png`, `inspector-390-ov-needs.png`, `demo/demo-cockpit-1440x900.png` (real demo: `Grep · VatRate in src`); before: `before/inspector-1440-question.png` | `overviewAttention` |
| H2 the now line is styled like any line | the card's `nowLine` (tool icon, needs-you red, agents violet, fresh green, timers) | `inspector-1440-ov-working.png` (Edit icon, amber), `inspector-1440-ov-agents.png` (violet, "2 subagents running"), `inspector-1440-ov-ended.png` | `overviewStates`, `overviewFold` |
| H3 context is a bare "82 %" | context meter with bar, amber level at 82 %, `164k of 200k` | `inspector-1440-ov-needs.png` (amber 82 %), `inspector-1440-ov-working.png` (45 %, not amber) | `overviewFacts`, `overviewStates` |
| H4 tokens disagree with the card | token meter with "incl. subagents 81.2k", cache read meter | `inspector-1440-ov-needs.png`, `inspector-1440-ov-ended.png` | `overviewFacts` |
| H5 no time facts | Turn (running or last), Started (clock and age), Last activity, Tools, tabular numbers, fixed heights | `inspector-1440-ov-needs.png`, `inspector-1440-ov-agents.png` (last turn 1:12) | `overviewFacts`, `overviewShift` |
| H6 subagents invisible, parent plain text | `subList` rows as keyboard buttons; "Subagent of [parent]" link | `inspector-1440-ov-agents.png` (3 rows), `inspector-1440-ov-sub.png`, `inspector-390-ov-sub.png`, `demo/demo-cards-session-1440x900.png` and `demo/demo-cards-sub-390x844.png` (real demo) | `overviewSubagents` |
| H7 model, branch, folder crammed | model · effort chip beside the provider chip; Branch and Folder (last two parts) facts, Copy | `inspector-1440-ov-needs.png`, `inspector-1440-ov-needs-wide.png` | `overviewFacts` |
| H8 (kept) focus ring only for keyboard opens | unchanged from P2 | P2's stills | `focusRing` still passes |

Other stills: `inspector-1440-ov-needs-terminal.png` (terminal wording), `inspector-1440-ov-needs-wide.png`, `inspector-1440-ov-sub-wide.png`
(640 px panel), `inspector-1440-ov-folded.png` and `inspector-390-ov-folded.png` (conversation open, folded to status, title and now line),
`inspector-390-ov-agents.png`.

## Files changed

| File | New / changed | What |
|---|---|---|
| `src/web/inspector/overview.mjs` | new | `createOverview`, `createOverviewComponents`, `folderLabel`, `answerWhere` |
| `src/web/inspector/panel.mjs` | changed | `createEntityCard` removed; the overview replaces it; `components` and `onSelect` options; `inspselect` event; three-step fold; `setCanAnswer` from the footer alert; 1 s timer tick; re-exports `createOverviewComponents` |
| `src/web/components/sessions.mjs` | changed (additive, CRLF kept) | `createSessionComponents` also returns `nowLine` |
| `src/web/components/inspector-slot.mjs` | changed (CRLF kept) | builds the card components per mounted panel through `module.createOverviewComponents` and passes `components`; closes them with the panel |
| `src/web/inspector/inspector.css` | changed | P3 block (breadcrumb, strip, now line, facts, activity, subagents), folded rule extended, `data-more` rule, overview row cap before the conversation opens |
| `src/web/inspector/harness/harness.mjs` | changed (additive) | loads `sessions.css` and `chrome.css`; `mount` builds the components like the slot (pass `components: null` for the text fallback); fixtures `ovSession/ovFrame/ovStore`; seven scenarios; `show('ov-…')` kinds |
| `src/web/inspector/harness/run.mjs` | changed (additive) | 13 `--shots` entries |
| `tests/cockpit-inspector.test.mjs` | changed | two pure tests (`answerWhere`, `folderLabel`); Edge test expects at least 200 checks and the seven scenarios |
| `docs/plans/inspector-ux/STATUS.md` | changed | my row, Questions row 1, log line |

## Contract as built

- `createOverview({ components = null, onSelect = () => {}, now = null, lifetime = null })` returns
  `{ el, title, set(entity, serverTime, snapshot, ...), setCanAnswer(bool), tick(), destroy() }`. `el` is `.insp-card[data-part="card"]`, `title` the
  `h2.insp-title` (focus target). `set` ignores the 3rd argument today (the entity already carries the session).
- `createOverviewComponents({ now }) -> { components, close }` with `components = { nowLine, contextMeter, tokenMeter, cacheMeter, subList, activityLine, tickTimers }`.
  The panel module re-exports it. The kit uses a quiet motion stub (no glitch, no fly-in) and never touches the page's `rm` and `fx` classes.
- `mountInspector` options added: `components`, `onSelect(selection)`. The root dispatches a bubbling `inspselect` (`detail.selection`).
- Test hooks (`data-part`): `card`, `breadcrumb`, `attention`, `answer-where`, `now`, `facts`, `meters`, `ctx`, `tokens`, `cache` (fallback only), `turn`, `started`,
  `last`, `ended`, `tools`, `type`, `branch`, `folder`, `activity`, `subagents`. Classes: `.insp-now` wraps the card's `.now`; `.insp-meta` carries "Subagent of [link]";
  `.insp-vitals` is a screen-reader sentence (`Context 82% · Tokens 70.8k`).
- Overview fold, on `.insp-overview`: `data-folded` (`true` = status, title, now line), `data-more` (`false` = only the attention strip under status and title;
  `true` = everything). Conversation closed: folded false, more true. Conversation open: folded; a needs-you sets folded false, more false; Details sets more true; a second
  Details click folds. aria-expanded on Details is `data-more`.

## Deviations from the plan

- **Breadcrumb is the project only**, not project › session › subagent with links. The entity is the title right below it, and the subagent's parent link is
  the "Subagent of [parent]" line under that title; showing both as links repeated the same text twice in 40 px. The project cannot be a link (the panel has no
  host action for it). The breadcrumb sits in the overview, not in the bar: the bar has no room at 400 px next to Back to map, Wide and ×. The bar spacer lost its empty `data-part="breadcrumb"`.
- ~~Subagent rows are in the card's order, not running first.~~ Fixed in Bounce 1: the inspector passes `{ runningFirst: true }`; the card keeps its order.
- ~~Context stays amber at 90 %.~~ Fixed in Bounce 1: red from 90 % in the inspector only (the dashboard card keeps amber; follow-up for O-1).
- **A needs-you unfolds only the strip** (`data-more=false`), not the whole overview. The whole unfolded overview does not fit a 700 px panel with the log and broke the P2 check "no other element scrolls"; Details adds the rest.

## Decisions taken

- Card components are built per mounted panel by `createOverviewComponents` and live in `overview.mjs` (one code path for the slot and the harness). The harness mounts with them by default, so every older scenario now runs the production header.
- The reused components set `data-tip` tooltips from provider text (tool summary, subagent description). `scrub()` removes every `data-tip` and `data-tip-if` in the overview after each update; summaries wrap instead of truncating. A harness check scans every attribute for the title, summary, branch, folder and subagent descriptions: none.
- Model chip text is `Claude Code · opus 5.5 · high` (or `Codex …`) as on the card; the provider badge is drawn here without the card's `data-tip` (it carried the raw model id).
- "Answer in …" shows while the HUD cannot answer (no question or permission card in the footer): driven by `setFooterAlert`, so it shows before the conversation opens and in today's read-only app.
- Timers: the overview's own `data-since` / `data-age` spans share the card's attributes; the panel ticks them every second and the components' `tickTimers` redraws the activity line each minute.
- Copy: `navigator.clipboard.writeText` in the click; if refused, the folder text is selected and the button's label says so. Since Bounce 1 it is an icon button (32 px drawn, 44 px hit area), see below.
- The overview's own scroller is a last resort: before the conversation opens it may use the panel minus 120 px for the gate; with the conversation open and Details on, 45 %.

## Known issues

- In the real Cockpit at 1440×900 the panel is about 630 px tall; a whole overview (strip, meters, facts, activity, subagents) is about 650 px, so it scrolls inside its region by about 70 px before the conversation is opened (`demo/demo-cockpit-1440x900.png` shows the Folder row cut). At the 390 sheet it scrolls more. The log is not affected.
- The "Output · 30 min" row and the token split line (`in … · out …`) are the cheapest rows to drop if the owner wants a shorter header; the split line is already hidden.
- The "Subagent of [parent]" link is an inline text link (24 px); Copy has a 44 px hit area. P7's target-size pass should treat the inline link as a text link.

## Out-of-scope findings

- **`src/http/assets.mjs`:** needed `[ASSET_PREFIX + 'inspector/overview.mjs', JS],`; it is there now (not my edit). Without it `/assets/inspector/overview.mjs` is 404 and the inspector never opens in a real HUD. P4-01 and P4-02 need their new files listed the same way.
- `src/web/components/sessions.mjs` `subTree`: a running-first sort at each level (one line) would complete H6's "running first" for the card and the inspector alike.
- `src/web/components/page.mjs` `actions.inspect` still forwards only `host, opener, onClose, focusFallback`; the Cockpit listens for `inspselect` (not yet wired in `cockpit-page.mjs`), so after a click on a subagent row inside the panel the map's selection ring does not follow.
- `tests/browser-smoke.mjs` reads `.insp-vitals` and `.insp-now`; both still exist (the first is now a screen-reader sentence). A later pass can read `[data-part="facts"]` instead.
- Process: I started the demo HUD once without `HUD_PORT`, so it bound `127.0.0.1:7777` next to the owner's `0.0.0.0:7777` for about ten seconds before I stopped it by PID (the `--port` flag does not exist; the port comes from `HUD_PORT`). The owner's HUD was not stopped or touched, and kept its PID (24772) throughout; my first report said the PID changed, which was wrong. From now on I start my own HUD only with `HUD_PORT=7796`.

## Changes to earlier items

None. P2's `foldOverview` and `shellScroll` checks pass unchanged.

## Lasting knowledge

- **Every new web module must be listed in `src/http/assets.mjs`** or it 404s in the real app while the harness (which serves the repo directly) still passes. Belongs in `docs/ARCHITECTURE.md` or the new-file checklist at close.
- **Reused card components carry provider text in `data-tip`.** Anything that reuses them outside the dashboard must scrub those attributes; the inspector rule is "no provider text in attributes".
- **Never `createMotion()` for a second consumer:** closing it removes the page's `rm` and `fx` classes. The overview uses a stub.
- The card components rely on page stylesheets (`sessions.css`, `foundation.css`, `chrome.css`); the harness page loads them from `harness.mjs`. Their `@container` narrowing rules do not apply in the panel (no container), so the panel sets its own placement in `inspector.css`.
- A PowerShell/bash gotcha: `\b` inside a JS string passed through the shell becomes a backspace; patch scripts with regex literals belong in a file.

## Next agent: start here

Read `.hud-tmp/inspector-ux/p3/inspector-1440-ov-needs.png` and `inspector-1440-ov-agents.png`, then `src/web/inspector/overview.mjs` (350 lines, one `set()`).
Run `node src/web/inspector/harness/run.mjs --only=overviewAttention,overviewFacts,overviewShift,overviewSubagents,overviewStates,overviewFold,overviewFallback`;
stills with `window.harness.show('ov-needs' | 'ov-needs-terminal' | 'ov-working' | 'ov-agents' | 'ov-sub' | 'ov-ended' | 'ov-folded')` (add `-wide` for the 640 px panel).
P4-02: the log goes under `.insp-conv`; the overview already folds when it opens; a subagent row in the log can call the same `selectFromOverview` path (`inspselect`). List your new modules in `assets.mjs` first.

## Bounce 1 fixes (partial)

Review items 1 to 3 (D2 decisions), worked on 2026-12-01. Scope as before plus the additive option in `sessions.mjs`. **The owner stopped the work early.**
State: all three fixes are coded and checked by the harness and the suite. The Edge smoke is **not green and not verified** after these changes (see Gates). Nothing was left half-edited.

| Fix | State | Files changed since the bounce |
|---|---|---|
| 1 H3 red from 90 % | done | `src/web/inspector/inspector.css` |
| 2 H6 running first | done | `src/web/components/sessions.mjs` (additive option, default off), `src/web/inspector/overview.mjs` (passes it) |
| 3 Folder Copy icon | done | `src/web/inspector/overview.mjs`, `src/web/inspector/inspector.css` |
| Checks and stills | done | `src/web/inspector/harness/harness.mjs`, `src/web/inspector/harness/run.mjs` (one shot entry), `tests/cockpit-inspector.test.mjs` (two scenario names added to the required list) |

| # | Fix | Evidence |
|---|---|---|
| 1 H3 red from 90 % | `inspector.css` colours `.insp-meters .m-ctx[data-lvl=hot]` (number and bar) and the text-fallback fact with `--alert`. The meter already sets `data-lvl=hot` from 90 % (`ctxLevel`), so no JS change; the percentage text stays the non-colour cue. The rules are scoped to `.insp-meters` / `.insp-fact`, so the dashboard card is unchanged. 82 % stays amber. | Harness `overviewContext` (5 checks): 92 % has `data-lvl=hot`, text `92%` and `184k of 200k`; number and bar colour equal `--alert`; 82 % amber (number and bar); exactly 90 % is red; a plain `.meters .m-ctx[data-lvl=hot] .mv` outside the inspector stays `--amber`; the text fallback is red at 92 %. Still: `.hud-tmp/inspector-ux/p3/inspector-1440-ov-ctx-red.png`. |
| 2 H6 running first | `sessions.mjs`: `subTree(subs, rootId, runningFirst = false)` and `subList().update(subs, rootId, plans, { runningFirst = false } = {})`. With the option on, at each level a branch that has a running subagent (itself or below) sorts before a branch with none, then by start time, so children stay under their parent. Default off keeps today's order (+8 / -5 lines, CRLF kept). `overview.mjs` passes `{ runningFirst: true }`. | Harness `overviewSubOrder` (4 checks) on a nested set (done d1, done p with running child c, running r): default order `d1,p,c,r` (unchanged), `{ runningFirst: false }` the same, `{ runningFirst: true }` `p,c,r,d1`; the inspector's rows read `running,running,done`. `overviewSubagents` now asserts that too. Still: `inspector-1440-ov-agents.png` (Review export and Write csv tests running, Check lint rules done last). |
| 3 Folder Copy | An icon button in the folder value's line: `aria-label="Copy folder path"`, 44 px square (the hit area) with a 32 px ring drawn by `::before`, negative block margins so the row keeps its height. The copy glyph is drawn locally in `overview.mjs` to the DESIGN §5 rules (24 grid, 1.5 px stroke, no fill) because `ICONS` in `status.mjs` has no copy icon; adding it there is a follow-up. Clipboard behaviour kept; feedback is a check glyph and an updated `aria-label` ("Copied folder path", or "Folder path selected, press Ctrl+C" when the clipboard is refused) for 1.5 s. | Harness `overviewFacts`: named "Copy folder path" with no text; 44×44 box and a 32×32 `::before`; centred on the value's line (within 2 px) and to its right; label and glyph change after a click; label back after 1.5 s. Stills: `inspector-1440-ov-needs.png`, `inspector-390-ov-needs.png`. |

Corrections: the owner's 7777 HUD kept PID 24772 throughout (no restart; an earlier report of mine said the PID changed, which was wrong). The 10-second loopback bind on 7777 by my first demo HUD (started without `HUD_PORT`) stays recorded as a process incident. The `assets.mjs` line came with the owner's commit `1e80ed0`, not from P3.

Not verified: the dashboard card in a real browser after the `sessions.mjs` change (covered only by the `overviewSubOrder` default-order check, the suite, and the smoke runs before the change); the privacy grep; the Edge smoke (above). No HUD, Edge profile or test run of mine is still running.

Gates after the fixes:
- Harness `node src/web/inspector/harness/run.mjs`: `237 of 237 checks passed`, exit 0 (was 224; +13: overviewContext 6, overviewSubOrder 4, overviewFacts +3 where two old Copy checks became five).
- `node tests/run-all.mjs`: `# tests 183`, `# pass 183`, `# fail 0`, exit 0 (`.hud-tmp/inspector-ux/p3/logs/run-all-b1.log`, 287 s).
- `HUD_NO_AUTOINSTALL=1 node tests/browser-smoke.mjs`: **not verified, two runs failed.** Run 1 (`logs/smoke-b1.log`): exit 1 after 31 passes, `AssertionError: Escape hides the tooltip` in `checkUsage` (`browser-smoke.mjs:917`, the Usage page; the phrase also appears in `docs/plans/token-history/handoffs/P2.md`, but I did not confirm it is the board's known flaky check, and it does not touch the inspector). Run 2 (`logs/smoke-b1-rerun.log`): exit 1 after 38 passes, the last being "late module responses…", with no error text in the log; the check after it is the inspector fallback check. I did not diagnose it, so I cannot say whether it is a flake or caused by this bounce. The smoke passed (exit 0, 46 passes) before the bounce fixes, on the same tree otherwise (`logs/smoke.log`, also the PM's re-run).
- Privacy grep after the bounce fixes: **not re-run** (the code added uses `h()`, `s()` and `textContent` only; no `innerHTML` was written).
- Re-taken stills in `.hud-tmp/inspector-ux/p3/`: `inspector-1440-ov-agents.png`, `inspector-1440-ov-needs.png`, `inspector-390-ov-needs.png`, `inspector-1440-ov-ctx-red.png`.

## Review


**2026-12-01 · PM · bounced (1 of 2).**
- Gate commands re-run by the PM, all pass:
  - `node src/web/inspector/harness/run.mjs`: 224 of 224.
  - `node tests/run-all.mjs`: `# tests 183 / # pass 183 / # fail 0` (`.hud-tmp/inspector-ux/p3-review/run-all.log`).
  - `HUD_NO_AUTOINSTALL=1 node tests/browser-smoke.mjs`: exit 0, 46 pass lines (`p3-review/smoke.log`).
- Port 7777: the owner's HUD is the same PID 24772 seen at session start, uptime 53,310 s via `GET /api/health`. It did not restart; the handoff's "PID changed" is wrong. The 10 s loopback bind on 7777 is recorded as a process incident.
- `assets.mjs`: the overview line came with the owner's commit `1e80ed0` (2026-11-30 19:18), not from P3.
- Stills checked:
  - H1 fixed: strip with command, timer and "Answer in VS Code", also in the demo HUD.
  - H2 fixed.
  - H4 fixed.
  - H5 fixed.
  - H7 fixed (chip, branch, folder).
- Why bounced. These are D2 decisions the owner accepted:
  1. **H3 incomplete:** D2/H3 say context is red from 90 %. Nothing goes red. Add it in the inspector only (overview sets a level, `inspector.css` uses `--alert`; the percent text stays the non-colour cue). The dashboard card stays as is; noted as a follow-up for O-1.
  2. **H6 incomplete:** D2/H6 say running first. `inspector-1440-ov-agents.png` lists the done row above two running rows. The PM widens scope for this: an **additive, default-off** option in `sessions.mjs` `subList`/`subTree` (e.g. `{ runningFirst: true }`), so the dashboard card order does not change.
  3. **Design:** the folder Copy is a full-size 44 px text pill floating beside the path (`inspector-1440-ov-needs.png`, `-390-`). Make it a compact DESIGN icon button (copy icon, `aria-label="Copy folder path"`, 32 px with a 44 px hit area) on the folder value's line.
- Accepted deviations, to show at O-1:
  - the breadcrumb is the project only;
  - needs-you unfolds only the strip;
  - the overview scrolls in its own region before the conversation opens;
  - the map's selection ring doesn't follow a subagent click (`inspselect` is the hook).

**2026-12-01 · PM · after bounce 1 (wrapped up early by the owner): stays `partial`.**
- Seen in `inspector-1440-ov-ctx-red.png`, all three bounce fixes are visibly done:
  - 92 % is red (number and bar);
  - the running subagent is listed above the done one;
  - the folder Copy is a compact icon button on the value's line.
- PM privacy grep after the fixes: no match. Ports: only the owner's 7777 (PID 24772) is listening.
- Not verified: the Edge smoke. It failed twice after the fixes: `Escape hides the tooltip` on the Usage page (`browser-smoke.mjs:917`), and a silent exit after "late module responses". It passed before the fixes. The PM did not re-run the harness or the suite after bounce 1.
- To accept P3: run `HUD_NO_AUTOINSTALL=1 node tests/browser-smoke.mjs` 3 times. If it fails, find out whether the `sessions.mjs` `runningFirst` change or the overview is involved. Bounce 2 is the last one before escalation (effort, then model).
