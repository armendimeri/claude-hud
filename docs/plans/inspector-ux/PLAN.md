# Session inspector UX pass

Status: **proposed** · Written 2026-11-30 · Checked against the code 2026-11-30 · Phased plan: agents start in
[STATUS.md](STATUS.md), not here.

## 1. Goal

When a developer opens an agent in the Cockpit (or from Cards and Network, which share the same panel), the
inspector answers four questions in this order, without scrolling:

1. **Does it need me, and for what exactly?** The reason, the exact command or question, how long it has waited,
   and where to answer it.
2. **What is it doing right now?** The current tool with its icon, summary and timer.
3. **How is it doing?** Context used against its window, tokens including subagents, the current turn's time, its
   activity over the last 30 minutes, and its subagents, each one click away.
4. **What happened?** A conversation that reads like a work log: grouped by turn, with times, tool runs folded into
   one line, readable Markdown and code, long messages folded, and the live tail at the bottom.

**Out of scope:**
- Any change to the history or capabilities wire contract (`docs/plans/operator-cockpit/CONTRACTS.md`). Tool
  output, thinking and tool results stay hidden as that contract says. Everything here is built from data the panel
  already receives.
- The behaviour of provider actions (answering, allowing, steering). That belongs to operator-cockpit P9 and P10.
  This plan only restyles the existing cards.
- The 3D scene, the attention row, the dashboard's session card.
- Search across conversations, export, keyboard navigation between entities (follow-ups, §8).

## 2. What exists

| Area | Finding | Consequence |
|---|---|---|
| One shared panel | `src/web/inspector/panel.mjs` (`mountInspector`, `createEntityCard`) is mounted by `src/web/components/inspector-slot.mjs` for the Cockpit (`src/web/views/cockpit-page.mjs:104` host `.cp-insp`) and for Cards and Network (`.insp-host` in `src/web/styles/cockpit.css:5`). | Every fix lands in all three views at once. The verify item checks all three. |
| Header is a text dump | `createEntityCard` (`panel.mjs:34-73`) renders status, provider, title, one 11 px meta line, one "now" line and one 11 px line `Context 82% · Tokens 68.4k`. | Overview problems H1–H8 in §5.1. |
| The session card is richer | `createSessionComponents` (`src/web/components/sessions.mjs:159`) already has `nowLine()` (tool icon, needs-you reason **plus** tool summary, timers), `contextMeter`, `tokenMeter`, `cacheMeter`, `subList`, and the 30-minute activity line. It returns `{ contextMeter, tokenMeter, cacheMeter, sessionCard, compactRow, subList }` (`:355`); `nowLine` is internal. | The overview reuses these instead of re-drawing them. `nowLine` gets exported additively. The factory needs `lifetime, motion, now, timing, effects`, which the slot must pass in. |
| Public data the panel ignores | `sessionView` (`src/domain/sessions.mjs:74-105`) sends `effort`, `cwd`, `entrypoint`, `startedAt`, `lastActivityAt`, `tools` (count), `startedBy`, `tokensTree`, `pulse`, `turn {startedAt, lastMs}`, `context {used, window, pct}` and `subagents[]` (each with `state`, `type`, `description`, `tokens`, `context`, `currentTool`). | All overview facts in D2 are already in the snapshot. No server change. |
| History entries | Entries are `{id, at, kind: user|assistant|tool, text, truncated?}` (`src/sources/history/reader.mjs:110`). Tool text is `"<Name> · <summary>"` (`claude.mjs:86`, `codex.mjs:27`). Assistant text is Markdown. Slash commands arrive as `/name args` (`claude.mjs:31`). | Times, tool names and Markdown can all be shown client-side. `splitTool()` splits on the first `" · "`. |
| `at` is never shown | `rowEl` (`panel.mjs:159-165`) uses only `kind` and `text`. | No times, no turns, no sense of pace (C2). |
| Double truncation marker | The reader appends `" … [truncated]"` to the text (`reader.mjs:25`, `:111`) and the panel adds a `(truncated)` span (`panel.mjs:163`). | C7. |
| Nested scrolling | `.insp` scrolls (`src/web/inspector/inspector.css:2`, `overflow-y: auto`) and so does `.insp-log` (`:38`). The interaction cards sit below the log (`panel.mjs:137`). | L1, L2: the composer and permission cards can be off-screen while the log has its own scroll bar. |
| Row cap | The controller keeps at most 200 rows (`src/web/inspector/state.mjs:54`) and pages of 40 (`reader.mjs:21`). | Turn grouping works on the loaded window only; a turn cut at the top is marked "earlier messages not loaded". |
| Gaps | `gap` is `{records, reasons}` with reasons `compacted`, `malformed`, `oversized`, `overflow`, `unknown` (CONTRACTS line 57). The panel says only "N records could not be shown" (`panel.mjs:227-231`). Gaps are per page, not positioned. | N3: plain-language reasons now; positioned markers need a contract change (follow-up). |
| Jargon | `REASONS` (`state.mjs:24-29`): "Follow-up unavailable · observed only", "this surface cannot be controlled from the HUD". | N4. |
| Read-only client | `createOperatorClient` returns `readOnly: true` (`src/web/inspector/client.mjs:59`), so interaction cards never render in the real app today; they render in the harness. | I1–I4 are styled and checked in the harness. P9/P10 will turn them on. |
| Width | `INSPECTOR_WIDTH = 400`, `MAP_MIN_BESIDE = 640` (`cockpit-page.mjs:18-19`), grid column `400px` (`cockpit.css:71`). | About 45 characters per line in the log. L3 adds a wide mode. |
| Focus ring on open | `card.title.focus()` on mount (`panel.mjs:491`) draws the cyan `:focus-visible` box (`inspector.css:16`) around the title even after a mouse click (seen in `.hud-tmp/p7-final-edge/smoke-coverage-cockpit-inspector-1440x900.png`). | H8. |
| Demo history | `demoHistory` (`src/operator/routes.mjs:112-124`) returns 3 entries. `tests/operator-access.test.mjs:661` asserts the last entry matches `/simulated demo history/`. | Nobody can review the conversation design without pairing to a real transcript. P1 adds a rich synthetic conversation; the last entry keeps that phrase. |
| Harness | `src/web/inspector/harness/run.mjs` serves the isolated panel on an OS-assigned port in a throwaway Edge profile with fixture clients from `tests/fixtures/cockpit/private.mjs`; `--shots=<dir>` saves stills. `tests/cockpit-inspector.test.mjs` runs it. | Every item proves its work with harness scenarios and stills, never on port 7777. |
| Design system | `docs/DESIGN.md`: colour has one job each (§2), type scale 11/13/15/18/24 only (§3), 4 px grid (§4), tool→icon map (§5), status never by colour alone (§2), card now-line and meter rules (§8 Session card). | The inspector follows the session card's rules, so the same state looks the same everywhere. |
| Shared file with another plan | operator-cockpit P9/P10 (todo) will edit `panel.mjs` interaction code. | This plan's items that touch `panel.mjs` don't run while P9 or P10 is `in-progress` (Always rule). |

## 3. Decisions

Proposed defaults, confirmed by the owner in STATUS.md (P0) before P1 starts. ★ = changes what users see or what
the numbers are.

| # | Topic | Proposal | Why |
|---|---|---|---|
| D1 | Scope | The shared inspector only: layout, overview, conversation, its states and copy, a restyle of the interaction cards, a rich demo conversation. No wire-contract change, no action behaviour. Items P1–P6, verify P7, owner look O-1, close P8. | Everything fixable with the data the panel already has. |
| D2 ★ | Overview | Summary first: breadcrumb (project › session › subagent, each a link), status tag, provider badge, model · effort chip, title; an **attention strip** when it needs you; the now line from the session card (tool icon, name, summary, timer); a two-column **facts grid**: Context (meter, amber from 70 %, red from 90 %, "164k of 200k"), Tokens (incl. subagents), Cache read, Turn (running time, or the last turn's duration), Started, Last activity, Tools, Branch, Folder; the 30-minute activity line; the **subagent list** (running first, each row opens that subagent here). A subagent shows "Parent: <title>" as a link. | The developer's first questions are answered before they open anything private. Reusing the card's components keeps one look per state. |
| D3 ★ | Where to answer | When it needs you and the HUD can't answer, the strip names the place: "Answer in VS Code" when `entrypoint` is `claude-vscode`, otherwise "Answer in the session's terminal". | Today the panel tells you something is wrong but not where to fix it. |
| D4 ★ | Layout | The panel becomes three regions: a compact header, the conversation (the **only** scroller), and a footer docked at the bottom for the interaction cards. With the conversation open, the overview folds to a two-line summary with a "Details" toggle. A **wide** toggle in the bar switches 400 ↔ 640 px when the map keeps at least `MAP_MIN_BESIDE` beside it (else it overlays), remembered in `prefs`. "Back to map" shows at every width. | One scroll bar, actions always reachable, readable line length for conversations. |
| D5 ★ | Turns | The log groups entries into turns: a turn starts at each of your prompts. Each turn has a header with the clock time (`HH:MM`) and its duration (last `at` − first `at`). A separator shows when 30 minutes or more pass between entries ("2 h later"). Rows no longer repeat a YOU / ASSISTANT / TOOL label. Your prompts get a tinted block; replies are plain text; slash commands show as a mono chip. | A developer scans by turn ("what did I ask, what did it do"). Times show pace and stalls. |
| D6 ★ | Tool runs | Two or more tool calls in a row fold into one line: icon strip + "6 tools · Read 3 · Edit 2 · Bash 1"; one click expands to the single-line rows (icon, name, summary, mono). A single tool call shows as one row. The newest group of a running turn stays expanded. | Tool runs are most of the rows today and push the replies out of view. |
| D7 ★ | Markdown | Assistant text is rendered as a safe subset: paragraphs, headings (as bold lines, no size jump), bullet and numbered lists, inline code, fenced code blocks (mono, horizontal scroll, language label), bold, italic, blockquotes, and links. `http`/`https` links open in a new tab with `rel="noopener noreferrer"`; anything else stays text. No images, no raw HTML, no tables in v1 (shown as mono text). Built with `createElement` and `textContent` only. | Code and lists are unreadable as raw Markdown, and the panel's rule "provider text only via textContent" must still hold. |
| D8 ★ | Long messages | A message taller than 12 lines folds with "Show more" / "Show less". A truncated entry shows one marker: "Cut at 8 KB. The full text is in the native session." Each message has a Copy button (clipboard, local). | Keeps the log scannable; one honest marker instead of two. |
| D9 ★ | Live tail and paging | "Load earlier messages" moves inside the log as its first row. "Jump to latest" floats at the bottom of the log with a count ("3 new"). When the session is working, a live row at the end shows the current tool or "Working" with its timer (public data, not private). A "Messages only" toggle hides tool runs. A "Hide conversation" button returns to the gate and drops the private rows, as discreet mode does. | The bottom of the log is where the developer looks for "now"; hiding private text shouldn't need closing the panel. |
| D10 ★ | States and copy | One inline status component (icon + word + colour) for every note: reconnecting, loading, empty, partial, error, read-only. Gap reasons in plain words (compacted: "Claude Code compacted earlier turns; they aren't shown"; oversized: "A record over the size limit was skipped"; malformed/unknown: "Some records couldn't be read"; overflow: "More records than one page could scan"). `REASONS` rewritten in user words (list in §5.4). The pairing command gets a Copy button. | Status is never colour alone (DESIGN §2), and wording follows what the developer recognises. |
| D11 | Subagent links in the log | An `Agent`/`Task` tool row links to the subagent when exactly one subagent in the public snapshot has that description; otherwise it stays plain. | Useful drill-down with no false links; no contract change. |
| D12 ★ | Demo conversation | Demo mode returns about 30 synthetic entries per session: several turns, a tool run, Markdown with a code block and a list, a long reply, a truncated one, a slash command. The last entry still contains "simulated demo history". The harness gets the same fixture plus a gap and a stale case. Never reads a transcript. | The design can be reviewed in demo mode and in stills without pairing. |
| D13 | Interaction cards | Restyle only: the permission card gets the alert label, icon and waiting timer; "Allow once" is the primary button, "Deny" the secondary; question choices and the composer follow the same spacing; delivery rows get the time. No change to what is sent or when. | P9/P10 own the behaviour; the look can be ready before them. |
| D14 | Process | PM-run, one agent at a time (no parallel lanes). Port 7796 for any HUD instance, harness on OS-assigned ports, temp profile, `HUD_NO_AUTOINSTALL=1`, port 7777 never touched, nothing committed or deployed. Items touching `panel.mjs` don't start while operator-cockpit P9 or P10 is `in-progress`. | Matches how the last two plans ran and avoids conflicting edits in the shared tree. |
| D15 ★ | Last prompt | With the conversation open, a **Last prompt** strip is pinned at the top of the log region (outside the scroller, `data-part="last-prompt"`): label `LAST PROMPT · HH:MM · <relative>`, the first 2 lines of the newest `user` entry in the loaded rows (textContent, Markdown not rendered), "Show all" expands it in place, "Go to turn" scrolls that turn's header into view. For a subagent the label reads `TASK FROM PARENT`. Hidden when no `user` entry is loaded (no guess), removed with the private rows on Hide conversation and discreet mode. No server change. | Added by the owner on 2026-11-30: what was last asked should be readable without scrolling the log. The text is private, so it lives behind the conversation gate (D1, no contract change). |

## 4. Contract

What more than one item relies on. If the code and this section disagree, fix the code or record the deviation in
the handoff.

**Regions (P2 builds, P3–P6 fill).** Inside `section.insp`:

```
.insp-bar        breadcrumb (P3 fills), Wide toggle, Back to map, Close
.insp-overview   P3; data-folded="true|false" when the conversation is open
.insp-gate       Show conversation + privacy note (unchanged copy)
.insp-pair       unchanged form
.insp-conv       header row (Messages only, Hide conversation) + .insp-log (the only scroll container)
.insp-footer     docked; holds .insp-interaction (cards, notices, reason, deliveries)
```

`section.insp` is a CSS grid `grid-template-rows: auto auto 1fr auto` with `overflow: hidden`; only `.insp-log`
has `overflow-y: auto`. The host keeps setting the width; `cockpit-page.mjs` reads `data-width="wide|normal"`
from the panel root through a new optional `onWidth(width)` callback.

**Log model (P4-02 builds, P5 consumes).** New pure module `src/web/inspector/log-model.mjs`:

```js
splitTool(text) -> { name, summary }                 // first " · ", name 'Tool' when empty
buildLog(rows, { gapMs = 30 * 60_000, olderAvailable }) -> Block[]
// Block, each with a stable `key` derived from row ids (never an index):
//   { type: 'turn',  key, at, endAt, partial }      // partial: the turn's prompt is above the loaded window
//   { type: 'time',  key, label }                   // "2 h later"
//   { type: 'user',  key, row, command }            // command: '/name args' or null
//   { type: 'reply', key, row }
//   { type: 'tools', key, rows, counts }            // counts: [[name, n], ...] by first appearance
//   { type: 'tool',  key, row }                     // a single tool call
```

Blocks keep source order. A block's `key` doesn't change when newer or older rows are added around it, so the
renderer can keep scroll position by key.

**Markdown (P4-01 builds, P4-02 uses).** New module `src/web/inspector/markdown.mjs`:

```js
renderMarkdown(text, doc = document) -> DocumentFragment   // D7 subset, never throws, linear time
```

No `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `DOMParser` or `document.write` anywhere under
`src/web/inspector/` (a grep in the verify item). Provider text never goes into an attribute except an `href` that
passed the `http`/`https` check, and never into `console`.

**Overview components (P3).** `createSessionComponents` additionally returns `nowLine`. `inspector-slot.mjs`
passes an optional `components` object to `mountInspector`; when it's absent (harness, older hosts) the overview
falls back to plain text, so the harness keeps working.

**Controller (P2).** `state.mjs` gains `hide()`: aborts reads, drops history, capabilities, drafts, notices and
deliveries for the current entity, sets `opened = false`. It never cancels a delivery in flight (same rule as
`submit`).

**Test hooks.** New elements carry `data-part="<name>"` (for example `data-part="attention"`, `"facts"`,
`"turn"`, `"tools"`, `"live"`, `"jump"`) so harness checks don't depend on class names or text.

## 5. Problems and fixes, by element

Each problem has an ID; the items in §6 name the IDs they fix.

### 5.1 Overview (header) · P3

| ID | Problem | Evidence | Fix |
|---|---|---|---|
| H1 | When a session needs you, the now line says "Permission: Bash · 2:24" but drops **which** command, though `currentTool.summary` is in the snapshot. The card on the dashboard shows it. | `panel.mjs:61-62` vs `sessions.mjs` `nowLine()` | Attention strip (`data-part="attention"`): alert icon, reason in `--alert`, the tool name and summary in mono on its own line, the waiting timer, and D3's "Answer in …" line. Red frame per DESIGN §8 needs-you. |
| H2 | The most important line is styled like every other line: no icon, no colour, same 13 px mono for "Permission: Bash" and "Read · src/app.mjs". | `panel.mjs:39`, `inspector.css:20` | Reuse the card's `nowLine` (icon by tool, needs-you red, agents violet, fresh green, timers). |
| H3 | Context is a bare "82 %" in 11 px grey, though DESIGN says amber from 70 %; no absolute numbers, no meter. | `panel.mjs:70` | Facts grid row with `contextMeter` ("164k of 200k", amber ≥ 70, red ≥ 90). |
| H4 | Tokens show the session's own headline only; the card shows "incl. subagents". The two views disagree for the same session. | `panel.mjs:69` vs `sessions.mjs:90` | `tokenMeter` with `tokens` and `tokensTree`, plus `cacheMeter` for cache read. |
| H5 | No time facts: when it started, when it last did something, how long the current turn has run, how long the last one took. | `sessionView` sends `startedAt`, `lastActivityAt`, `turn` | Facts: Turn, Started, Last activity, Tools (count); tabular numbers with reserved width. |
| H6 | Subagents are invisible in the panel. To inspect one you go back to the map. A subagent's parent is plain text. | `panel.mjs:57` | Subagent list (`subList` rows, running first, folding per DESIGN §8), each row a button that calls the host's `select`. Breadcrumb and "Parent:" are links. |
| H7 | Project, model and branch are crammed in one 11 px line; effort and folder are missing. | `panel.mjs:57-58` | Model · effort as a chip next to the provider badge; Branch and Folder (last two path parts, Copy button) as facts. |
| H8 | Opening the panel by mouse draws a bright focus box around the title. | `panel.mjs:491`, `inspector.css:16`, P7 still | Keep focus on the title for screen readers, but show the ring only when the open came from the keyboard (`data-opened-by="keyboard"` set by the host from the triggering event; default `pointer` hides the ring). |

### 5.2 Layout · P2

| ID | Problem | Evidence | Fix |
|---|---|---|---|
| L1 | Two scroll bars: the panel and the log both scroll; wheel scrolling switches between them unpredictably. | `inspector.css:2`, `:38` | Grid regions (§4); only `.insp-log` scrolls. |
| L2 | The composer and permission cards render under the log and can be below the fold, exactly when the developer must act. | `panel.mjs:137` | Docked `.insp-footer`; when a card appears, the footer gets the alert frame and the log keeps its position. Max footer height 50 % with its own scroll as a last resort. |
| L3 | 400 px gives about 45 characters per line; code and long replies wrap badly. | `cockpit-page.mjs:18`, `cockpit.css:71` | Wide toggle (D4), 640 px, remembered; `layoutInspector()` uses the current width. |
| L4 | With the conversation open, the header still takes about 180 px of a short side panel. | P7 still | Overview folds to two lines (status + title, now line) with a "Details" toggle; unfolds automatically when it starts needing you. |
| L5 | "Back to map" exists only on phones; at desktop the only way out is a bare × at the far right. | `inspector.css:9-10` | Back to map at every width (icon + word at ≥ 600 px), × stays. |
| L6 | No way to hide private text without closing the whole panel. | `panel.mjs:89-94` | "Hide conversation" (D9) using `controller.hide()`. |

### 5.3 Conversation · P4-01, P4-02

| ID | Problem | Evidence | Fix |
|---|---|---|---|
| C1 | Every row repeats an uppercase YOU / ASSISTANT / TOOL label: a run of ten tool calls is ten labelled rows. | `panel.mjs:160-162` | No per-row labels; roles shown by form (D5): your prompt is a tinted block with "You" once in the turn header, replies are plain, tools are mono single lines. |
| C2 | No times at all although every entry has `at`. You can't tell a 10-second turn from a 2-hour stall. | `panel.mjs:159-165` | Turn headers with `HH:MM` and duration; time separators ≥ 30 min (D5). |
| C3 | No structure: the log is a flat list, so "what did I ask and what did it do about it" means reading every row. | `panel.mjs:173-199` | `buildLog()` turns (§4). |
| C4 | Tool runs dominate the log and push replies out of view. | `claude.mjs:86` one entry per `tool_use` | Fold runs (D6) with icons from `toolIcon()` (`format.mjs:39`). |
| C5 | Markdown shows raw: `**bold**`, backtick fences, `- ` lists, `#` headings, all in proportional pre-wrap text. Code is unreadable. | `inspector.css:43` `.insp-text { white-space: pre-wrap }` | `renderMarkdown()` (D7); code blocks in JetBrains Mono 13/20, `overflow-x: auto`, language label. |
| C6 | An 8 KB reply fills the whole log. | `reader.mjs:21` `entryBytes` | Fold over 12 lines (D8). |
| C7 | Truncated entries show two markers: "… [truncated]" in the text and "(truncated)" after it. | `reader.mjs:25`, `panel.mjs:163` | Strip the trailing `" … [truncated]"` when `row.truncated` and show the one D8 marker. |
| C8 | No way to copy a command, a path or a reply. | — | Copy button per message and per code block (`navigator.clipboard.writeText` in the click, fall back to selecting the text). |
| C9 | An `Agent` call doesn't lead to the subagent it started. | — | D11 link. |
| C10 | Your prompts are marked only by a 2 px cyan left border, so prompts and replies look alike when scanning. | `inspector.css:40` | Tinted block (`--arc-06`, hairline `--line`), 13/20 Inter. Slash commands as a mono chip. |

### 5.4 Navigation and states · P5

| ID | Problem | Evidence | Fix |
|---|---|---|---|
| N1 | "Load earlier messages" and "Jump to latest" sit together **above** the log; "Jump to latest" belongs at the bottom, where the new messages are. It gives no count. | `panel.mjs:102-116`, `:134` | Load earlier as the log's first row; Jump to latest floats at the bottom-right of the log with "N new" (`data-part="jump"`). |
| N2 | The log ends at the last private entry even while the agent is working; "now" is only in the header. | — | Live row (`data-part="live"`) from public `currentTool` / status, with the timer, removed when idle. |
| N3 | "3 records could not be shown" with no reason, though the reasons are counted. | `panel.mjs:227-231` | Plain reasons (D10), one line per reason with its count; "Load a fresh page" stays. |
| N4 | Read-only and error copy is internal jargon. | `state.mjs:24-29` | `observed_only` → "Read-only. The HUD can show this session but can't send to it yet." · `unsupported_surface` → "Read-only. This kind of session can't be controlled from the HUD." · `disconnected` → "Lost contact with the session. Live actions are paused." · `unavailable` → "Sending isn't available for this session." |
| N5 | Every note (reconnecting, loading, error, partial, read-only, discarded draft) is the same grey or amber 13 px sentence; errors are colour only. | `inspector.css:22-25` | One status component: icon + word label (LOADING, PAUSED, ERROR, PARTIAL, READ-ONLY) + sentence + optional action. |
| N6 | No way to read just the conversation without tool rows. | — | "Messages only" toggle (D9), remembered per page load only. |
| N7 | The pairing command must be retyped or selected by hand. | `panel.mjs:131` | Copy button next to the command. |
| N8 | What you last asked is only visible by scrolling back through the log to your prompt. | Owner request 2026-11-30 | Pinned Last prompt strip (D15), with Show all and Go to turn; `TASK FROM PARENT` for a subagent. |

### 5.5 Interaction cards · P6

| ID | Problem | Evidence | Fix |
|---|---|---|---|
| I1 | The permission card has a red border but no label, icon or timer; it doesn't say it is the thing blocking the agent. | `panel.mjs:328-330`, `inspector.css:49` | NEEDS YOU label + alert icon + timer, operation in mono, scope below. |
| I2 | "Allow once" and "Deny" look identical. | `panel.mjs:320` | Allow once primary (`--arc` fill), Deny secondary (outline). Order unchanged. |
| I3 | Delivery rows have no time; several sends look the same. | `panel.mjs:405-407` | `HH:MM:SS` (`fmtClock`) per row. |
| I4 | The composer has no hint for the Ctrl+Enter shortcut. | `panel.mjs:357-361` | "Ctrl+Enter to send" note under the field. |

## 6. Items and runs

| ID | Agent | Scope: files it may change | Model / effort | Size |
|---|---|---|---|---|
| P0 | human | The Decisions checklist in STATUS.md | — | — |
| P1 | `frontend-ui` | `src/operator/routes.mjs` (`demoHistory` only), `tests/fixtures/cockpit/private.mjs` (additive), `src/web/inspector/harness/harness.mjs` (additive scenario), `tests/operator-access.test.mjs` (only if an assertion must follow D12) | Sonnet 5.5 / medium | S |
| P2 | `frontend-ui` | `src/web/inspector/panel.mjs` (skeleton, mount, close), `src/web/inspector/state.mjs` (`hide()`), `src/web/inspector/inspector.css`, `src/web/styles/cockpit.css` (inspector rules), `src/web/views/cockpit-page.mjs` (`layoutInspector`, width), `src/web/components/inspector-slot.mjs`, `src/web/components/preferences.mjs` (one key), `src/web/inspector/harness/harness.mjs`, `tests/cockpit-inspector.test.mjs` | Sonnet 5.5 / high | M |
| P3 | `frontend-ui` | new `src/web/inspector/overview.mjs`, `src/web/inspector/panel.mjs` (replace `createEntityCard` use), `src/web/components/sessions.mjs` (export `nowLine`, additive), `src/web/components/inspector-slot.mjs` (pass `components`), `src/web/inspector/inspector.css`, harness, `tests/cockpit-inspector.test.mjs` | Sonnet 5.5 / high | M |
| P4-01 | `frontend-ui` | new `src/web/inspector/markdown.mjs`, new `tests/inspector-markdown.test.mjs` | Opus 5.5 / high | S |
| P4-02 | `frontend-ui` | new `src/web/inspector/log-model.mjs`, new `tests/inspector-log-model.test.mjs`, `src/web/inspector/panel.mjs` (`rowEl`, `renderLog`), `src/web/inspector/inspector.css`, harness, `tests/cockpit-inspector.test.mjs` | Opus 5.5 / high | L |
| P5 | `frontend-ui` | `src/web/inspector/panel.mjs` (`renderConversation`, notes, pairing), `src/web/inspector/state.mjs` (`REASONS` only), `src/web/inspector/inspector.css`, harness, `tests/cockpit-inspector.test.mjs`, `tests/browser-smoke.mjs` (additive checks) | Sonnet 5.5 / high | M |
| P6 | `frontend-ui` | `src/web/inspector/panel.mjs` (`permissionCard`, `questionCard`, `composerCard`, delivery rows: markup and classes only), `src/web/inspector/inspector.css`, harness | Sonnet 5.5 / medium | S |
| P7 | `qa-release` | Its handoff; one-line fixes it records | Sonnet 5.5 / high | M |
| O-1 | owner | Looks at the P7 stills and says yes or lists changes | — | — |
| P8 | PM | `docs/status.md`, `docs/DESIGN.md` (new Inspector component entry), `docs/checks.md`, this plan's board | — | S |

No lanes: every item runs alone, in board order (D14). The PM accepts each item before dispatching the next.

**P1** Design fixtures
- **Read:** §2 rows "History entries" and "Demo history", D12, `src/operator/routes.mjs:112-124`,
  `tests/fixtures/cockpit/private.mjs`.
- **Do:** D12. Rewrite `demoHistory` to build about 30 entries from the session's synthetic record (titles and
  tools already in `record.synthetic`), timestamps spread over the last 90 minutes with one 40-minute pause; the last
  entry keeps "simulated demo history". Add `histories.showcase` to the fixture (same shape, plus a page with
  `gap: {records: 3, reasons: {compacted: 1, oversized: 2}}`) and a harness scenario `showcase` that mounts it and
  saves a still.
- **Exit gate:**
  - [ ] `node tests/run-all.mjs` passes; `operator-access` still passes unchanged or the one changed assertion is quoted in the handoff.
  - [ ] `node src/web/inspector/harness/run.mjs --only=showcase --shots=.hud-tmp/inspector-ux/p1` exits 0.
  - [ ] Before-stills of the current panel with the showcase conversation at 1440×900, 1024×768, 390×844 in `.hud-tmp/inspector-ux/p1/` (these are the "before" for the owner).
  - [ ] Handoff `handoffs/P1-frontend-ui.md`.

**P2** Panel shell and layout · fixes L1–L6, H8
- **Read:** §4 Regions and Controller, §5.2, H8, `panel.mjs:84-145`, `inspector.css`, `cockpit-page.mjs:382-390`.
- **Do:** the grid regions, the docked footer, the fold/unfold of the overview region (content stays the current
  card until P3), Wide toggle with `prefs` key `inspWidth`, Back to map at every width, `controller.hide()` and the
  Hide conversation button, keyboard-only focus ring.
- **Exit gate:**
  - [ ] Harness check: in a 400×700 panel with 200 rows, `.insp` `scrollHeight === clientHeight` and only `.insp-log` scrolls.
  - [ ] Harness check: with the `question` capability fixture, the footer card's bounding box is inside the panel's viewport.
  - [ ] Harness check: Hide conversation → zero private rows in the DOM, gate visible, `inspect().opened === false`; a pending delivery still resolves.
  - [ ] Cockpit at 1440×900: wide mode gives 640 px beside the map; at 1024×768 it overlays (screenshot both).
  - [ ] Full suite and `node src/web/inspector/harness/run.mjs` exit 0.
  - [ ] Handoff `handoffs/P2-frontend-ui.md` with stills at three widths.

**P3** Overview · fixes H1–H8 (H8 styling done in P2)
- **Read:** §2 rows "The session card is richer" and "Public data", D2, D3, §4 Overview components, §5.1,
  `sessions.mjs:159-355`, DESIGN §8 Session card and Subagent rows.
- **Do:** `overview.mjs` exporting `createOverview({ components, onSelect })` with `set(entity, serverTime,
  snapshot)`; attention strip, now line, facts grid, activity line, subagent list, breadcrumb, parent link; text
  fallback when `components` is absent.
- **Exit gate:**
  - [ ] Harness checks with the demo snapshot: needs-you entity shows the tool summary inside `[data-part="attention"]`; context 82 % has the amber level; tokens show "incl. subagents"; clicking a subagent row changes `inspect().key` to that subagent.
  - [ ] "Answer in VS Code" appears for a VS Code `entrypoint` and the terminal wording otherwise (two fixture cases).
  - [ ] No layout shift: the facts grid's height doesn't change across 10 consecutive store ticks (measured).
  - [ ] Full suite, harness, `HUD_NO_AUTOINSTALL=1 node tests/browser-smoke.mjs` exit 0.
  - [ ] Handoff with stills: needs-you, working, agents working, subagent, ended.

**P4-01** Safe Markdown renderer · fixes C5
- **Read:** D7, §4 Markdown.
- **Do:** `renderMarkdown()` and its tests. Hostile inputs at least: `<script>`, `<img onerror>`, `javascript:` and
  `data:` links, nested emphasis 10,000 deep, an unclosed fence, 8 KB of backticks, CRLF, a link whose text is a
  URL.
- **Exit gate:**
  - [ ] `node --test tests/inspector-markdown.test.mjs` passes, every hostile case asserting no element other than the D7 set and no `href` outside `http`/`https`.
  - [ ] 8 KB worst-case input renders in under 20 ms (measured, number in the handoff).
  - [ ] `grep -rnE "innerHTML|outerHTML|insertAdjacentHTML|DOMParser|document\.write" src/web/inspector` finds nothing.
  - [ ] Handoff.

**P4-02** Conversation log · fixes C1–C4, C6–C10
- **Read:** D5, D6, D8, D11, §4 Log model, §5.3, `panel.mjs:154-199` (scroll anchoring), the P4-01 handoff.
- **Do:** `log-model.mjs` and its tests; replace `rowEl`/`renderLog` with a block renderer keyed by `block.key`
  that keeps today's scroll rules (stick to bottom when at bottom, keep the anchor when reading above, unread flag);
  Markdown for replies; folds; copy buttons; agent links.
- **Exit gate:**
  - [ ] `node --test tests/inspector-log-model.test.mjs` passes: turn split, partial first turn, 30-min separator, tool folding counts, keys stable when a newer and an older page are merged.
  - [ ] The existing harness scroll checks (`historyRows` and the anchoring scenarios) pass unchanged.
  - [ ] New harness check: reading 300 px above the bottom, a newer page arrives → `scrollTop` moves by less than 2 px and Jump to latest appears.
  - [ ] Showcase stills at three widths, both widths of the panel.
  - [ ] Full suite, harness, Edge smoke exit 0. Handoff.

**P5** Navigation and states · fixes N1–N8
- **Read:** D9, D10, D15, §5.4, `panel.mjs:201-253`, `state.mjs:24-30`.
- **Do:** as §5.4.
- **Exit gate:**
  - [ ] Harness checks per state (loading, empty, error, partial with each gap reason, stale, reconnecting, read-only): the status component shows an icon and a word label, not colour alone.
  - [ ] Jump to latest shows the right count after two newer pages; live row appears for a busy entity and disappears when it goes idle.
  - [ ] Messages only hides every `[data-part="tools"]` and `[data-part="tool"]` and keeps scroll position.
  - [ ] Last prompt (D15): the strip shows the newest `user` entry's first 2 lines and time, stays visible while the log scrolls, Go to turn brings that turn header into view, it updates when a newer page brings a newer prompt, reads `TASK FROM PARENT` for a subagent, is absent with no `user` entry loaded, and leaves the DOM on Hide conversation.
  - [ ] Full suite, harness, Edge smoke exit 0. Handoff with stills of each state.

**P6** Interaction cards restyle · fixes I1–I4
- **Read:** D13, §5.5, `panel.mjs:255-411`. Check the operator-cockpit board first: if P9 or P10 is `in-progress`, set this item `blocked` with a Questions row.
- **Do:** markup and CSS only; no change to `command()`, `submit`, drafts or `update()` logic.
- **Exit gate:**
  - [ ] The harness interaction scenarios pass unchanged (they are the behaviour proof).
  - [ ] Stills of question, permission, composer, delivery-unknown at 400 and 640 px.
  - [ ] `git diff --stat` shows only the files in scope. Handoff.

**P7** Independent verification: §7. **O-1** The owner looks at the stills. **P8** The PM closes the plan with
`workflow-close`.

## 7. Verification

The verify item (P7) re-runs everything itself:

- `node tests/run-all.mjs`, `node hud.mjs selftest`, `node src/web/inspector/harness/run.mjs`, 3 full
  `HUD_NO_AUTOINSTALL=1 node tests/browser-smoke.mjs` runs (note any known flake from the token-history follow-ups
  P3 by name).
- The privacy grep from §4 over `src/web/inspector`, and a harness check that discreet mode still closes the panel
  and leaves no private text in the DOM.
- Keyboard pass in the harness: open by keyboard shows the focus ring, Tab reaches Back, Wide, Details, Messages
  only, Hide, each fold, each Copy, Load earlier, Jump to latest, the footer; Escape closes; focus returns to the
  opener.
- Contrast of every new text colour against its background, measured (DESIGN §9 method).
- Stills: the cockpit inspector at 1440×900 (normal and wide), 1024×768, 390×844 for needs-you, working, a
  subagent and the showcase conversation; Cards and Network overlay once each. Saved to
  `.hud-tmp/inspector-ux/p7/` and listed for O-1.
- Stream size unchanged (the plan adds no snapshot fields): later dense frame ≤ 30,000 B.
- Port 7777 untouched (PID and uptime through read-only `GET /api/health`).

## 8. Follow-ups

- Positioned gap markers ("compacted here") need the history contract to return gap positions.
- Tool results and errors in the log need the contract to allow a redacted result status.
- Search inside a conversation; keyboard shortcuts to move between entities (j/k).
- Tables in Markdown.
- A per-turn token figure needs per-message usage in the history entries.
