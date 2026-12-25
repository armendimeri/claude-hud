# Claude HUD design system

The design reference for the HUD at `/`, the digital cockpit at `/?view=cockpit` and the gallery at `/design`.
They share the foundation tokens in `src/web/styles/foundation.css` and components in `src/web/components`.
The gallery shows the shared components in representative states. Open the cockpit route to review the map and its list.

The HUD also displays Codex sessions. Cards identify the agent, and network details retain the agent and model in
accessible labels even when dense layouts shorten visible text. Provider badges are A (Anthropic), B (Bedrock),
and O (OpenAI). The account quota panel is labeled **Claude account limits** because it uses Claude's cache.

## 1. Direction

A **holographic tactical display**: translucent glass panels over deep space navy, lit by arc-reactor cyan. It is
cinematic in the spirit of film UI, with the discipline of a premium product dashboard.

The page must answer three questions within two seconds, in this order:
1. **Does anything need me?** Red is used for this and nothing else, and it is the only fast, bright motion.
2. **What is running?** Amber (sessions working), violet (subagents), and the live number in the reactor.
3. **What just finished?** Green, briefly: a check that glows for 1.5 s, a pulse travelling back to the parent,
   a `DONE` line in the ticker.

It is meant to look **alive** at rest (decision D14). Motion comes in three layers:

| Layer | What it is | Examples | Off when |
|---|---|---|---|
| 1. Ambient | Not driven by data. Slow (4–12 s cycles), dim, never red. | Reactor rotation and heartbeat, radar sweep, floating nodes, grid shimmer, parallax, drifting particles, panel-edge flicker, glitch on entry, the boot sequence | **EFFECTS** toggle off, or `prefers-reduced-motion` |
| 2. Data | Moves because something happened or is happening. | Sparks for tool calls, flowing dashes to running children, the return pulse, rolling counters, filling rings, the busy scan line, spinners, ticker lines | Never (reduced motion turns it into plain fades) |
| 3. Alert | Needs you, blocked, bounced. | Red breathing (1.6 s), the banner sliding down, the reactor turning red | Never (reduced motion keeps the colour, stops the breathing) |

Layer 2 follows the calm rule: at most three kinds of continuously moving things besides the reactor (flowing
edges or scan lines, spinners, the plan pulse), and at most three flowing edges at once.

## 2. Colour

Each colour has one job. Status is never shown by colour alone: there is always a word and a shape too.

| Token | Value | Job |
|---|---|---|
| `--void` | `#04070d` | Page background |
| `--deep` | `#08111c` | Panel base, tooltip base |
| `--glass` | `rgba(16, 34, 52, .55)` | Panel fill, with `backdrop-filter: blur(14px)` |
| `--arc` | `#29e6ff` | Live, primary, focus |
| `--arc-35` / `--arc-15` / `--arc-06` | `--arc` at 35 / 15 / 6% | Borders and glows / fills / faint washes |
| `--line` | `--arc` at 22% | Hairline borders (1 px) |
| `--amber` | `#ffb547` | Working (busy), waiting |
| `--alert` | `#ff4d5e` | Needs you, blocked, bounced |
| `--ok` | `#4dffa6` | Done, handed off, accepted |
| `--agent` | `#b28cff` | Subagents |
| `--ink` | `#d6f3ff` | Text |
| `--ink-2` | `--ink` at 68% | Secondary text |
| `--ink-3` | `--ink` at 57% | Muted labels and metadata |

Contrast is measured, not guessed. The measured ratios are in §9.

## 3. Type

| Role | Family | Weights | Sizes |
|---|---|---|---|
| Display: wordmark, the reactor number, panel titles | Orbitron | 500, 700 | 13 (panel titles, +0.2em), 18, 24, 34, 56 |
| Labels: uppercase, letter-spacing +0.14em | Rajdhani | 600, 700 | 11, 13 |
| Body | Inter | 400, 600 | 11 (network node titles only), 13, 15 |
| Numbers, tool summaries, the ticker: tabular figures | JetBrains Mono | 400, 600 | 11, 13, 15, 18, 24 |

- The scale is 11 / 13 / 15 / 18 / 24 / 34 / 56 px, nothing else.
- Fonts load from Google Fonts with `display=swap`. Offline fallbacks: `system-ui` for Orbitron, Rajdhani and Inter;
  `Consolas` for JetBrains Mono.
- Numbers use `font-variant-numeric: tabular-nums` and reserve their width (`min-width` in `ch`), so they never
  jump while they change.

## 4. Space, shape, depth

- **Space:** a 4 px grid. Panel padding 20 px. Gaps 16 px inside a column, 24 px between page regions on wide
  screens. An icon or glyph sits 8 px from its word (4 px inside a chip).
  - **Allowed off the grid:** centring (auto margins, an absolutely centred icon), the wordmark's letter-spacing
    compensation, and 2 px optical nudges: an icon aligned to a 20 px line, the 4 px flow strip centred on its edge,
    the segmented control's inset, the token split line under its bar. A computed-style audit of the page finds
    nothing else.
- **Shape:** panels have 12 px cut corners (top left and bottom right) drawn with `clip-path`, a 1 px hairline that
  follows the cut, and 2 px corner brackets in `--arc` at 60%. Chips and toggles are pills. One component never
  mixes rounded and cut corners.
- **Depth:** three layers only.
  1. **Background:** a hex grid at 4%, a radial vignette, scanlines at 3%; with effects on, also the shimmer band,
     the particles and parallax.
  2. **Panels:** glass, an inner glow, `0 0 40px` of `--arc` at 6%.
  3. **Floating:** tooltips, the node card and the pinned card: `--deep` at 97% (at 94% the text behind showed
     through), a stronger glow, a 1 px `--arc-35` border. The needs-you banner sits in the page flow, not over the
     panels.

## 5. Icons

Inline SVG drawn for this project, on a 24-unit grid with a **1.5 px stroke** (`vector-effect:
non-scaling-stroke`), round caps and joins, no fills. No icon fonts, no emoji. The set: terminal, file, edit,
search, web, agent, plan, bell, voice, sound, effects, tool, network, cards, branch, check, alert, close, pin,
chevron, clock.

Tool names map to icons: `Bash` / `PowerShell` → terminal; `Read` → file; `Edit` / `Write` / `NotebookEdit` →
edit; `Grep` / `Glob` → search; `WebFetch` / `WebSearch` → web; `Agent` / `Task` → agent; `TodoWrite` /
`ExitPlanMode` → plan; anything else → tool.

## 6. Motion

- Durations 150–400 ms for state changes; easing `cubic-bezier(.2, .8, .2, 1)`.
- Only `transform`, `opacity`, `stroke-dashoffset` and `filter` animate. Never layout.
- A card enters by scaling from 0.98 with a fade (220 ms). A status colour cross-fades (300 ms). A card leaving
  collapses (200 ms).
- **Boot**, once per page load, at most 1.6 s, skipped by any click or key, skipped entirely with effects off or
  reduced motion: the grid fades in, the reactor rings draw on, the panels unfold from their corner brackets 60 ms
  apart, the numbers count up from 0, and "SYSTEMS ONLINE" types into the ticker.
- **Reduced motion:** rotation, scanning, dashes, the ambient layer and the boot are off; state changes are plain
  fades; alerts keep their colour without breathing.
- **In-flight plan items:** the pulse and flowing edges stop with EFFECTS off or reduced motion. The cyan count
  and amber mark badges stay visible.

## 7. Sound and voice

Both off by default, toggled in the top bar, remembered in the browser.
- **Sound:** synthesized with Web Audio, each under 120 ms, a different pitch per event type, at most one every
  300 ms.
- **Voice:** browser speech synthesis, short and butler-like ("FidiaCRM needs your approval", "Phase P3 handed
  off", "All agents idle"), queued so announcements never overlap, at most one every 4 s.
- **Notifications:** asked for on the first click of the bell. Sent only while the tab is hidden: a session needs
  you; a subagent failed; a plan phase is blocked, bounced or handed off.

## 8. Components

As built. Each entry says what the component shows, its states, and which motion layer moves it: 1 ambient, 2 data,
3 alert (§1). `/design` shows each one in each state.

### Page

- **Layout:**
  - **≥ 1440 px:** three columns (3 / 6 / 3 of 12) over a full-width feed. The page fits one screen, and each panel
    scrolls on its own.
  - **1024–1439 px:** the left column (reactor, vitals, externals) stays in view (sticky, with its own scroll) while
    the sessions and plans stack on the right.
  - **< 900 px:** one column, and a mini reactor with the running count moves into the top bar.
  - **< 600 px:** the top bar wraps onto two rows.
- **Boot** (layer 1, at most 1.6 s, once per load): as §6.
- **States:**
  - **Live.**
  - **Empty:** "No active sessions · systems nominal" and an idle reactor.
  - **Reconnecting:** an amber light and an in-flow notice with the age of the last update and "Retry now".
    The last known state stays readable.
  - **Down:** 10 s after the stream was lost. The light turns red and the bar says "HUD server not answering".
  - **An error in one panel:** shown in that panel only, with its message and Retry.

### Kiosk display

`?kiosk` uses the network view and enlarges body text to 18 px. The top-bar toggles, session view switch and
feed collapse control are hidden. At TV widths the page fits the viewport and panels handle their own overflow.
The oldest needs-you session in view is pinned automatically. When it clears, the next waiting session takes
its place. From 800 px of map width the pinned card stands beside the map, so it covers no node. Where supported, the page requests a screen wake lock again when it becomes visible.

### Top bar

- **Left:** the wordmark with a small reactor glyph that turns (layer 1), then "Claude · *host*".
- **Centre:** the clock (tabular), the date, the uptime.
- **Chips:** DEMO, and HOOKS OFF when the hooks are missing in any watched Claude Code folder.
- **Stream light:** Live (cyan, steady), Reconnecting (amber, blinking 1 s), Down (red), Connecting.
- **Toggles:** EFFECTS, voice, sound and notifications. Each is a 32 px round icon button with a label and a
  tooltip; pressed shows a filled cyan ring.
- **Cockpit:** the labeled entry stays visible on phones. The display and notification controls move to the second row.

### Needs-you banner

- Sits in the page flow under the top bar, never over the panels.
- **One row:** the NEEDS YOU glyph and word, project, title, reason and time waiting form the session button.
  The dismiss button hides the alert until that session asks again.
- **Several waiting:** the oldest shows, and a "+n more" pill expands the list.
- **Motion:** it slides down in 320 ms on arrival, and the red left edge breathes on a 1.6 s cycle (layer 3).
- **Narrow:** the status word and the title always stay. Under 900 px the project gets at most a quarter of the row.
  Under 600 px the banner has two lines: the title, then project, a short reason ("Allow Bash", "Question") and the time.

### Warnings

Amber rows sit below the red needs-you rows in the same banner area. Each names the project or Claude account
and the reason. The session's warning text opens its card or network node. Dismissal lasts while the alert ID
is active. Context has separate 80% and 90% steps; the 90% row replaces the 80% one. A new ID is announced through the existing sound, voice
and notification settings. Long-tool, silent-subagent and account-limit warnings use the same amber treatment.

### While you were away

A cyan-edged card below the banners shows the number of completed turns, finished agents, board item changes and
needs-you events in the retained feed since the page went away. The needs-you list names the project and reason
for each request. On return after five minutes hidden or disconnected, the page fetches fresh state. The close
button dismisses the summary until the next qualifying absence.

### Project focus

Project names in the network, session cards, plan cards and feed are controls. Choosing one filters all three
panels, including the plan work queue and feed header. The active project appears as a removable chip in the
Sessions header. Choose the same project again, remove the chip or press Escape to clear it. The address reflects
the current focus in `?project=`. The feed keeps its recent history across focus changes, and the page filters
session and plan lists before reconciling them.

### VS Code window

On `localhost` and `127.0.0.1`, sessions with a VS Code entrypoint and a working folder show an **Open in VS Code**
link in the full card and pinned network card. Compact rows use the same icon with an accessible label. The link
uses the working folder's `vscode://file/` URL with individually encoded path segments.

### Arc reactor and vitals

- **Reactor** (232 px; 200 px on screens under 960 px tall):
  - the outer ring has one segment per open session, coloured by state, needs-you first; a session that reads
    "Agents working" counts with busy (amber);
  - the inner ring has 12 slots that fill with running subagents;
  - the centre number is the agents working (busy and needs-you sessions plus running subagents), rolling.
  - **Modes:** idle (no sessions, 50%), calm (sessions open, none working), live, alert (red, breathing 1.6 s).
  - **Layer 1:** the three rings turn at different speeds and directions. A heartbeat every 4–8 s, faster with more
    running, and none during an alert.
- **Vitals:** a label over a number, with a line under it.
  - Need you: red above 0, and "+ 2 plans" when plan boards wait too.
  - Sessions: busy · idle. A session that reads "Agents working" counts as busy, here and in every other count
    (`countSessions` in [selectors.mjs](../src/web/data/selectors.mjs) is the only place that counts).
  - Subagents: running · finished, with "n failed" in red on its own line when some did. Finished counts the sessions the network draws (open ones, plus ended ones for
    15 minutes).
  - Plans: in progress, of the total.
  - Tokens today: in · out · write, and cache read counted apart. The label links to the Usage page (not in kiosk).
  - Account limits: the 5-hour and weekly bars with their percent and reset time, hidden when Claude Code has cached
    none.
- **Odometers:** the digits roll (300 ms, at most every 1.5 s) in fixed-width slots, so numbers never jump.

### Externals (D12)

Shown only when there are rows. Each row: the provider badge, the app or model, the tokens, the time window ("INGEST
… to 23:25"), and a DELAYED tag on CloudWatch rows. A failing source shows one error line.

### Cockpit

The cockpit uses a cyan holographic scene with project platforms, parent and child links, and
screen-space labels. Waiting sessions keep their request icon and status word. The scene opens
with a skippable sequence of at most 2.5 seconds. Reduced motion and EFFECTS off skip the opening.
The HTML session list, inspector, and exit control also work when the scene is unavailable.

The phone toolbar keeps project scope, connection status and counts visible. Plans, Vitals, Effects and Discreet
have distinct icons and text labels. Session titles lead each list row, with status beneath and elapsed time at the
right. The inspector opens as a sheet above the list. Exiting while discreet opens a modal confirmation that keeps
keyboard focus inside and initially focuses **Stay discreet**.

With Effects on, ambient motion targets 24 frames per second while the cockpit is visible.
The opening and camera movement use the display's animation frames. Live changes can redraw
immediately, and rendering pauses while the tab is hidden.

The **THIS PC** hub shows Claude account gauges. Click the hub to open its vitals card.
Close it with the Close button or Escape. The Vitals button focuses the hub in 3D and opens
the existing drawer in list-only layouts. Discreet display masks names and hides conversation
and external source details.

### Usage (token history)

Motion: only the 300 ms refresh dim (layer 2), off with reduced motion; no ambient layer. A full page at `/?view=usage` ([usage.mjs](../src/web/views/usage.mjs), [usage.css](../src/web/styles/usage.css)):
the token history of Claude Code, Codex and OpenCode, read on demand from `GET /api/usage/history?range=7d|30d|all`.

- **Entry and exit:** the *Tokens today* label on the vitals is a link (underlined in `--arc-35`, text `--ink-2`). Kiosk
  shows the label without a link. The page's Dashboard button (a drawn arrow and the word) goes back the way the other
  page views do.
- **Tabs:** 7 days · 30 days · All time, a real tab list (←/→, Home, End) under the title. The choice is in the address
  (`&range=`), so a reload keeps it. Changing the tab adds no history entry. A range already read shows at once and refreshes behind.
- **Bar:** Dashboard, "Updated hh:mm:ss" (the server's `generatedAt`), and a 44 px Refresh button. The page fetches
  when it mounts, on Refresh and every 5 minutes while it is open. A refresh keeps the page on screen at 60% opacity:
  no skeleton, no jump.
- **Heading:** "Token usage", the period ("1 Nov 2026 to 30 Nov 2026 · 30 local days · Claude Code and Codex"), on All
  time a line that says it covers only the transcripts still on this PC, and one line per source the HUD could not read ("No data from Codex: …"). An unreadable source is a note, never an error.
- **Total = input + output + cache write**, as on the vital. Cache read is always shown apart and is not part of
  any share.
- **Summary tiles** (vitals type: a label, a 24 px mono number, an 11 px mono line): the range's total (exact count and cache
  read below), Today (in · out · write · cache read), Daily average (over all days of the range, with the number of days
  with usage), Busiest day, Top model (provider and share below). Compact numbers (`fmtTok`) on the tiles; the exact count
  sits on the line below or in the tables.
- **Chart:** hand-written SVG, oldest first, one column per day; All time draws weeks past about three
  months, and then months, each stacked by model with the range's top 5 models plus Other. The table under it uses the same step. Bars at most 24 px wide, a 2 px gap between stacked parts, a 4 px round on the top end only, square at
  the baseline. Hairline grid in `--arc-15`, baseline `--arc-35`, ticks in 11 px mono `--ink-2` with clean compact
  values ("10M"). Day labels walk back from Today at least 56 px apart. 260 px tall, 200 px under 560 px wide. A
  legend above lists the series in stack order (bottom first).
- **Series colours** (chart only; text stays in the inks). Slots go by the rank in the range, bottom of the stack first:

  | Slot | Hex | From |
  |---|---|---|
  | 1 | `#0ea5c4` | `--arc`, stepped into the chart band |
  | 2 | `#8f6cf0` | `--agent`, stepped |
  | 3 | `#c88a3a` | bronze (no status uses it) |
  | 4 | `#d455a0` | magenta |
  | 5 | `#3f7bff` | blue |
  | Other | `#6b7a86` | neutral grey |

  Checked with the dataviz palette validator against `--deep`: lightness 0.48–0.70, chroma ≥ 0.10 (Other is grey on
  purpose), adjacent pairs CVD ΔE ≥ 11.2, normal vision ΔE ≥ 18.8, contrast ≥ 3:1. Red, amber and green keep their
  status jobs and are never a series. The HUD has one theme (dark), so there is no light set.
- **Tooltip and keys:** the floating-layer look (`--deep` at 97%, cut corners). Hover or focus a column: the day, the
  total (large) with its exact count, one row per model with a line key, value and share, then cache read apart. The
  chart is one tab stop; ←/→ move between days, Home/End jump to the ends, Escape hides the tooltip. The focused
  column shows a 2 px `--arc` ring; the hovered one lifts with an `--arc-06` wash. Each column's accessible name holds
  the same text, and the tables hold every value, so nothing is behind a hover.
- **Model table:** model (the series key, the short name, the full id under it in mono), total, share (one decimal,
  "<0.1%" for tiny non-zero shares), input, output, cache write, cache read and provider, and a total row. The answer
  comes first, so a phone shows it without scrolling. Phones drop the full id. Two rows with the same short name add the provider ("opus 5.5 · Bedrock").
- **Per-day (week, month) table:** newest first: day, total, input, output, cache write, cache read and the day's top model. Days
  without usage are dimmed to `--ink-3`.
- **Tables** use exact integers in tabular mono, right-aligned. Under about 1000 px they scroll sideways inside their
  panel, the first column stays in place, and a shade marks the edge that has more columns. The page itself never scrolls sideways.
- **States:** loading and empty, each naming the range, error (the
  route's message and Try again; after a failed refresh the last numbers stay, with the time they are from).
- **Discreet display:** the page shell shows its masked card instead of the page. If discreet turns on while the page
  is open, the numbers and model names are hidden and no fetch runs.

### Inspector

One session or subagent in full, opened from a card, a row, a node or a banner ([src/web/inspector/](../src/web/inspector/)).

- **Place:** from 1440 px it docks in the Plans column (400 px, or 640 px when widened) and covers nothing. At 900–1439 px
  it lies over the right edge, below the top bar, and the banners give it room. Under 600 px it is full screen.
- **First:** what the session needs, with **Answer in VS Code**, then its facts. The back button names where it goes.

### Activity page

`/?view=activity`: every session by state, with the same words, glyphs and type scale as the dashboard. Times use the
24-hour clock.

### Session card (up to 8 open sessions)

- **Header:** project, branch, age, tool count, status tag.
- **Title:** Inter 15/600, truncating with a tooltip. Next to it, the chips: model · effort, the provider badge
  (ANTHROPIC solid, BEDROCK dashed) and "Started by …" (click goes to that session).
- **Now line:** one of:
  - the current tool's icon, name, summary and timer;
  - the needs-you reason in red with its timer;
  - "Working between tools";
  - "Idle for 17m";
  - "Just finished", in green for 90 s;
  - "Agents working · 1 subagent running", in violet with the agent icon.
- **Meters:**
  - tokens: output, cache write and input segments, the number, and "incl. subagents";
  - cache read, kept apart;
  - context: amber from 70%, "—" when the window is unknown, "used of window".
- **Activity:** a small cyan SVG line plots the latest 30 minutes of output tokens per minute, with a flat
  baseline when there is no output. The window advances locally through quiet minutes. The last turn's duration
  appears beside the line when known. Network node details use the same component.
- **Subagent rows:** below.
- **States:**
  - busy: an amber scan line runs along the top edge (layer 2);
  - needs you: a red frame and a breathing inner glow (layer 3);
  - idle;
  - agents working: idle, with a subagent still running. The status tag reads AGENTS WORKING with the running
    glyph, in violet (`--agent`), and the card's accent is violet. It is a page state only: the API keeps its four
    statuses and adds `agentsRunning`, and the page shows this wherever it would say Idle (card, compact row, node,
    node card);
  - ended: collapsed to its header, title and a one-line summary, and sorted last.
- **Motion:**
  - enter: scale from 0.98 with a 220 ms fade, plus a short glitch (layer 1);
  - state change: a 300 ms cross-fade;
  - reorder: slides into place (FLIP, 300 ms).
- **Narrow:** under 560 px the model column and the age drop. Under 380 px the subagent tokens drop.

### Subagent rows

- **One row:** a glyph, the type in violet and the description, model, tokens, context %, and the state with its time.
  A click or Enter opens the Inspector on it.
- **States:** Running (spinning ring), Done (check), **Asleep** (crescent, muted: silent for 10 minutes with no open tool,
  or 30 minutes with one), Stopped (muted) and **Failed** (a cross in a circle, red). An asleep subagent does not count as
  running anywhere, and goes back to Running with its next message.
- **Indenting:** by depth, 20 px per level with an elbow line, for 3 levels. Deeper ones fold into "+n more, deeper".
- **Folding:** finished ones beyond the newest 4 fold into "+n earlier finished" ("ended" when some did not finish).
  Failed ones never fold.
- **Finish:** the ring closes into a check that glows green for 1.5 s.

### Compact rows (more than 8 open sessions)

- **One 32 px line:**
  - status tag;
  - project;
  - title (the widest column);
  - provider letter (A, B dashed, ?);
  - what it is doing: the tool and summary, the short needs-you reason, "1 subagent running" when its agents are
    working, "for 17m" when idle, "5m ago" when ended;
  - tokens;
  - context %;
  - "+n" running subagents.
- **Needs you:** a red tint and a breathing left edge.
- **Actions:** a click opens the Inspector. Inspect and Open in VS Code sit at the end of the row and show on hover or
  focus.
- **Narrow:** at panel widths of 720 px and below, the model column and the needs-you timer move out of the row.
  The banner and the full card show the timer. At 560 px and below, the title and its controls take the first line.
  Status, tokens and context sit below.

### More below

- **What it is:** a slim bar at the bottom of a panel that scrolls (sessions, plans, the left column). It says what
  is out of sight.
  - Sessions: "3 MORE BELOW · 1 busy · 1 idle · 1 ended", each state as a word in its colour.
  - Plans: how many need you, and the projects.
  - Left column: the panel names.
- **Out of sight:** a card counts once less than about 48 px of it shows.
- **Click:** scrolls the first hidden item up.
- **Behaviour:** it takes no space and hides at the end of the list. It has no motion, and repaints only on scroll,
  resize and render.

### Network: who started whom

- **Layout:** a radial tree.
  - The hub is in the centre, labelled with the machine name (and "· *project*" when there is only one).
  - Sessions sit on the inner ring, grouped by project, in start order, so a change of state never moves a node.
  - Each group has a faint arc with end ticks, and its project name along the arc where there is room.
  - Subagents go on outer rings, one per depth. They fan out only as far as they need, about 64 px of ring per leaf
    (a finished leaf counts half), so a tree stays next to its parent.
  - On a crowded ring every other session steps outwards.
  - The depth rings with tick marks are the radar scope.
- **Node face:** a hexagon.
  - The status glyph is in the centre, the same one as on the cards.
  - The context ring is drawn only together with its number.
  - The provider letter is a tag on the rim.
  - Size = tokens, on a square-root scale over a 3× range. A needs-you node is never in the bottom 60% of sizes.
- **Node states:**
  - busy: amber, with a spinner;
  - needs you: red, with a breathing glow (layer 3);
  - idle: cyan;
  - agents working (an idle session with a running subagent): violet, with the running glyph and no spinner;
  - ended: dashed and dimmed, with the letter still readable;
  - running subagent: violet, with a spinner;
  - finished subagent: green, at 80%;
  - asleep and stopped subagents: muted, with the crescent or stop glyph;
  - failed subagent: red, with the cross; it never folds;
  - satellite: "+n" finished (or "ended") subagents, dashed; a click expands it.
- **Labels:** the title (or subagent type) and "model · context · tokens".
  - They sit on the side away from the hub.
  - They never cover another node, another label, the hub or the panel edge.
  - They keep last frame's place while it still fits.
  - **When crowded** (more than 12 nodes, or nodes under 70 px apart): a short title (18 characters) with "context ·
    tokens", or only the context number.
  - A node that needs you always keeps a short name, is never dimmed and is drawn on top.
  - Project names are placed after the node labels. A project name that finds no free stretch of arc is left to the
    node cards.
- **Edges:**
  - spokes run from the hub to each session, tinted by state;
  - parent → child edges are thin violet lines;
  - "launched by" is a double line, with no flow.
- **Motion, layer 2:**
  - dots flow along the edges to running children (the 3 newest only);
  - on each tool call a packet runs down the edge and the node ripples;
  - when a subagent finishes, a bright pulse travels from the child to its parent and the check glows;
  - nodes slide to new places in 450 ms.
- **Motion, layer 1:** the radar sweeps every 8 s and each node pings as it passes; the nodes float.
- **Interaction:**
  - **Hover or focus:** lights the path to the hub. The node's card docks in a corner that covers neither the node
    nor anything that needs you.
  - **Click:** pins the node: a full session card with "Show in cards" and "Unpin", on the side away from needs-you
    nodes.
  - **Keys:** the arrow keys move between nodes, Enter pins, Escape unpins.
- **Density:** a parent keeps its 3 newest finished subagents in view, and older ones fold into a satellite. Above
  40 nodes every finished one folds.
- **Key:** along the bottom, only the states, provider letters and lines that are on the map now. The map keeps that space
  free. Under 560 px wide or 400 px high a **Key** button opens it over the map instead.
- **Height:** at 900–1100 px wide the map takes the height that still leaves the first plan title above the fold. Under
  560 px it grows with more than 14 nodes, up to 640 px.
- **Empty:** the hub and "No active sessions · systems nominal".
- **Default view:** the network when any open session has subagents, the cards otherwise. Windows under 600 px wide
  with more than 8 open sessions get the cards. The switch is remembered, and `?view=` overrides it.

### Plan graph

- **One card per board:**
  - **Header:** the project, a WORKING chip with the number of linked active agents, a NEEDS YOU chip, the
    state the board itself declares, and "done / total".
  - **Then:** the title, the graph, the questions and decisions waiting (2 lines each), the runs as chips, and the
    last log line.
- **Graph:**
  - laid out from "waits for", left to right when it fits, top to bottom when not, with circuit-style elbow edges;
  - a hexagon per phase (a diamond for an owner input), with the id inside (a bigger shape for ids over 4
    characters) and the agent below.
- **Badges:** a check for accepted or done, an arrow for handed off, "!" for blocked, a return arrow for bounced, and
  pause bars for partial.
- **States:** todo is dashed. In-progress and in-flight items pulse with flowing incoming edges. A cyan badge
  counts active agents on the item. Small amber badges use distinct symbols for **Board not updated**,
  **Stalled**, and **Started early**, with the full labels in the node's accessible name and details.
- **Node details:** hover or focus to preview the state, agent, model, dependencies, notes, linked agents, marks,
  and up to three recent changes. Select the node or run to open a card with buttons that jump to each linked
  session. Session cards, compact rows, subagent rows and network node cards show **On _ID_ · _plan title_**.
- **Order of boards:** owner attention, linked active agents, in-progress items, most recent change, then project
  and title.

### Work queue

Five buttons sit in one horizontal row at the top of Plans, even at 390 px. Each opens its list in place with
the project, plan, item ID, title, model and effort when available. Needs you shows owner inputs and the work
they unlock. In flight offers a jump per active agent. Ready shows the project folder and Copy action, with a
selected prompt and **Press Ctrl+C** feedback when the browser can't copy it. To accept lists handoffs and
Drift spells out the amber marks. An empty list keeps its count at zero and states what is empty when opened.

### Quiet boards

One collapsed **+N quiet boards** control follows the active boards. It groups finished boards and boards
unchanged for 14 days without linked active agents or owner attention. Expansion is saved in browser
preferences. With no boards, Plans shows its empty message.

### Feed

- **Three lines** in mono: the time, a tag, the project and the text.
  - Tags: TOOL (cyan), AGENT (violet), NEEDS YOU (red), DONE (green), PLAN (ink), SESSION (ink-2).
- **Motion:** the newest line slides in at the top (300 ms).
- **Updates:** the same session's next tool call updates its line (×n).
- **Hover:** pauses the feed ("Paused · n new").
- **Header:**
  - LAST DONE: the newest finish, from the feed or from the state, or "Nothing has finished yet";
  - the collapse chevron, always at the right.
- **Collapsed:** one line with the newest event.
- **Accessibility:** `aria-live="polite"`.

### Floating layer

- **What:** tooltips (from `data-tip`; with `data-tip-if="trunc"` only when the text is truncated), the network
  node card, and the pinned card.
- **Look:** `--deep` at 97%, a 1 px `--arc-35` border, a stronger glow, and cut corners.

## 9. Measurements

Measured on the final P2 build (round 3) with Playwright driving headless Edge 156 on the hardware GPU (RTX 3080 Ti,
120 Hz).

- **Overflow:** no page-level horizontal overflow on any page (demo, 24-session demo, `/design`, live) at 1440×900,
  1024×768 or 390×844. Every truncation has a tooltip, or (network node labels) a hover card.
- **Contrast**, on that build: body and secondary text measured at least 4.5:1 against the rendered pixels behind
  them, and the previous 42% `--ink-3` token reached a low of 3.65:1. The current 57% token raises contrast for muted
  labels. Keep stale data and labels readable during reconnects. An ended node dims its shape while its provider
  letter stays legible.
- **Idle CPU**, live page at 1440×900, 30 s with no input:

  | Effects | Renderer main thread | Whole browser (one core) | Whole machine (32 threads) |
  |---|---|---|---|
  | Off | 0.3% | 21% | 0.67% |
  | On | 0.3% | 23% | 0.73% |

  Almost all of it is GPU compositing at 120 Hz; a 60 Hz screen does roughly half the frames. Under constant
  simulated activity (`--demo` pushes state about 4 times a second) the main thread is busier: 5.5% / 6.8% (effects
  off / on), 7.9% for the 24-session demo, 1.1–1.6% of the machine. The first P2 build measured 5.4–9.1% on the main
  thread *at rest*, with 120 layouts a second, caused by SVG `stroke-dashoffset` loops (flows and the plan pulse).
  Rule since then: **no infinite animation on SVG internals**; continuous motion is an HTML element animating
  `transform` or `opacity` (flows are strips of dots that slide, the plan pulse is an overlay).
- **Frames:** 119 fps, p99 8.5 ms, no long tasks, on the demo, the 24-session demo and the live page.
- **Cockpit with Effects on:** on Iris Xe at 1440 × 900 and DPR 1, the quiet dense fixture went from 60.0 to
  24.0 frames per second. Renderer main-thread time fell from 43.5% to 12.3% of one core over eight seconds.
  This samples the browser's renderer task time and scene renders. Reproduce with
  `node src/web/cockpit/harness/run-evidence.mjs --native --only=ambient`.
- **Motion inventory:** no animation touches anything but `transform`, `opacity`, `stroke-dashoffset` and
  `filter`. With reduced motion nothing runs an infinite animation. The 2D dashboard has no animation-frame
  loop at rest. Its "more below" bar repaints in one frame after a render.
