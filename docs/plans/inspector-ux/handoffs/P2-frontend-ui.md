# P2 `frontend-ui` handoff

**Date:** 2026-11-30 · **State:** handed-off · **Model / effort used:** Sonnet 5.5 / high ·
**Next:** P3

## Summary

The inspector is now a four-row grid (bar, overview, gate/pairing/conversation, docked footer) where only `.insp-log`
scrolls. The overview folds to two lines once the conversation is open, the Wide toggle (400 / 640 px, remembered) and
Back to map are in the bar at every width, Hide conversation returns to the gate through `controller.hide()`, and the
title's focus ring shows only for keyboard opens. An empty `[data-part="log-head"]` slot sits above the scroller for P5.

## Exit gate

- [x] Harness: 400×700 panel with 200 rows, `.insp` `scrollHeight === clientHeight`, only `.insp-log` scrolls.
  `node src/web/inspector/harness/run.mjs --only=shellScroll` → `PASS .insp has no scroll of its own (scrollHeight === clientHeight)`,
  `PASS the log scrolls`, `PASS no other element scrolls` (scenario `shellScroll`, 8 checks).
- [x] Harness: with `capabilities.question` the footer card's bounding box is inside the panel viewport
  (`shellFooter`: `PASS the footer card is inside the panel viewport`; also at the bottom edge, the log still at the
  bottom after the footer appears, a tall footer capped at half the panel).
- [x] Harness: Hide conversation → zero private rows (`.insp-row` and `.insp-log > *` both 0), no canary anywhere in the
  document, gate visible, `inspect().opened === false`, focus on Show conversation, no private read while hidden, the
  pending delivery not aborted and shown as Delivered after re-open (`hideConversation`, 14 checks). Controller
  unit tests: `node --test tests/cockpit-inspector.test.mjs` → 17 of 17 (two new `hide` tests).
- [x] Cockpit at 1440×900: wide mode gives 640 px beside the map; at 1024×768 it overlays. Measured in a demo HUD of my
  own on port 7796 (real Edge, scratch script, not kept in the repo): 1440×900 normal `mode=side panel=400 stage=992`,
  wide `mode=side panel=640 stage=752`; 1024×768 normal `mode=overlay panel=400`, wide `mode=overlay panel=640`;
  390×844 `mode=sheet`. Stills below.
- [x] `node tests/run-all.mjs` exit 0 and `node src/web/inspector/harness/run.mjs` exit 0. See "Final runs" below.
- [x] This handoff, with Lasting knowledge; Review left empty.

### Final runs

- `node tests/run-all.mjs` (log `.hud-tmp/inspector-ux/p2/run-all.log`): `# tests 181`, `# pass 181`, `# fail 0`, exit 0 (305 s). P1's run was 176; two of the difference are my `hide` unit tests, the rest I did not trace (the tree holds other plans' uncommitted work). I changed no existing assertion except the Edge test's minimum check count (90 to 140).
- `node src/web/inspector/harness/run.mjs --shots=.hud-tmp/inspector-ux/p2/raw` (log `.hud-tmp/inspector-ux/p2/harness.log`): `156 of 156 checks passed`, exit 0.
- Privacy grep `grep -rnE "innerHTML|outerHTML|insertAdjacentHTML|DOMParser|document\.write" src/web/inspector src/web/components/inspector-slot.mjs` (harness excluded): no match.
- Not run: `tests/browser-smoke.mjs` (not in this item's gate). Processes: my demo HUD on 7796 and every Edge profile were stopped (checked by command line); port 7777 was only read by `netstat`.

## Problems fixed and the still that shows each

All stills are in `.hud-tmp/inspector-ux/p2/` (the "before" for the showcase conversation is P1's
`.hud-tmp/inspector-ux/p1/before-showcase-*.png`). Scroll bars are hidden in the headless captures, so L1 is shown by
the harness numbers, not by a still.

| ID | Fixed by | Still that shows it | Number / check |
|---|---|---|---|
| L1 two scroll bars | grid regions; only `.insp-log` scrolls, `.insp` and the hosts (`.cp-insp`, `.insp-host`) are `overflow: hidden` | `after-showcase-1440x900.png` (one scroll region under the bar) | harness `shellScroll`; real cockpit: `.insp` scrollHeight === clientHeight, log 3645 / 387 px |
| L2 composer and cards below the fold | docked `.insp-footer` with alert frame and the words "Needs your answer" / "Needs your decision"; log keeps its place | `after-showcase-question-1440x900.png` (question card at the bottom edge, red top frame and label) | harness `shellFooter` |
| L3 400 px too narrow | Wide toggle, `prefs.inspWidth`, `layoutInspector()` uses 640 | `after-cockpit-wide-1440x900.png` (640 beside the map), `after-cockpit-wide-1024x768.png` (640 overlay), `after-showcase-wide-1440x900.png`, `after-showcase-wide-1024x768.png`, `after-cards-overlay-wide-1440x900.png` | harness `wideToggle`; cockpit numbers above |
| L4 header takes 180 px | overview folds to status + title and the now line; Details toggle; unfolds when it starts needing you | `after-cockpit-1440x900.png` (folded, 2 lines) vs `after-cockpit-gate-1440x900.png` (full) and `after-cockpit-needs-1440x900.png` (auto-unfolded) | harness `foldOverview` (folded height ≤ 100 px against 160+ full) |
| L5 Back to map only on phones | icon + word at every width, first in the bar; × stays last | `after-showcase-1440x900.png`, `after-cockpit-1440x900.png`, `after-showcase-390x844.png` | harness `backToMap` |
| L6 no way to hide private text | Hide conversation above the log, `controller.hide()` | `after-showcase-1440x900.png` (button), `after-showcase-hidden-1440x900.png` (the gate afterwards, no rows) | harness `hideConversation`, unit tests |
| H8 focus box on mouse open | ring only when `data-opened-by="keyboard"` | `after-focus-pointer-1440x900.png` vs `after-focus-keyboard-1440x900.png` | real Edge with focus emulation: pointer open → `outline-style: none`; keyboard open (Tab to the attention row, Enter) → `solid 2px` |

Other stills: `after-showcase-1024x768.png`, `after-showcase-390x844.png`, `after-cockpit-1024x768.png`,
`after-cockpit-390x844.png`, `after-cards-overlay-1440x900.png`. `raw/` holds the harness runner's own output.

## Files changed

| File | New / changed | What |
|---|---|---|
| `src/web/inspector/panel.mjs` | changed | skeleton (`.insp-bar`, `.insp-overview`, `.insp-footer`, conversation head, `log-head` slot), Wide toggle, Details fold, Hide button, footer alert, stick-to-bottom on footer change, `openedBy`, `onWidth`, `select(next, {openedBy})`, clears rows when not opened |
| `src/web/inspector/state.mjs` | changed | `hide()` |
| `src/web/inspector/inspector.css` | changed | grid shell, bar buttons, overview fold, footer, log head, focus ring rule; type sizes 11/13/15 only, 4 px grid |
| `src/web/styles/cockpit.css` | changed | `--insp-w` (400/640) for the side column and the overlay; `.cp-insp` and `.insp-host` `overflow: hidden`; `.insp-host` wide via `:has` |
| `src/web/views/cockpit-page.mjs` | changed | `inspWidth`, `INSPECTOR_WIDE`, `inspwidth` listener, `layoutInspector()` width, `main[data-width]` |
| `src/web/components/inspector-slot.mjs` | changed | passes `openedBy` (from `:focus-visible` on the opener) and `onWidth` |
| `src/web/inspector/harness/harness.mjs` | changed (additive) | `mount` resets the width pref, default `onWidth`, `readOnly` option; scenarios `shellScroll`, `shellFooter`, `hideConversation`, `wideToggle`, `backToMap`, `foldOverview`, `focusRing`; `show()` kinds `showcase-real`, `showcase-wide`, `showcase-hidden`, `showcase-question` |
| `src/web/inspector/harness/run.mjs` | changed (additive) | seven showcase entries in the `--shots` list |
| `tests/cockpit-inspector.test.mjs` | changed | two `hide` tests; the Edge test now expects at least 140 checks |
| `docs/plans/inspector-ux/STATUS.md` | changed | my row and a log line |

`src/web/components/preferences.mjs` needed no change: `prefs` is a generic get/set, the key is `inspWidth`.

## Contract as built

- Regions inside `section.insp` (grid rows `auto fit-content(45%) minmax(0, 1fr) fit-content(50%)`, `overflow: hidden`):
  `.insp-bar` (`data-part="bar"`: Back `data-part="back"`, `data-part="breadcrumb"` spacer for P3, Wide `data-part="wide"`,
  Close), `.insp-overview` (`data-part="overview"`, `data-folded="true|false"`; holds `.insp-card`, Details
  `data-part="fold"`, `.insp-conn`), `.insp-gate`, `.insp-pair`, `.insp-conv` (head row `data-part="conv-head"` with Hide
  `data-part="hide"`, then state, history actions, `[data-part="log-head"]`, `.insp-log`), `.insp-footer`
  (`data-part="footer"`, `data-alert="true"`, `data-part="footer-alert"`, wraps `.insp-interaction`). Gate, pairing and
  conversation share grid row 3; footer is hidden while the conversation is closed.
- Root attributes: `data-mode` (side|sheet), `data-width` (normal|wide), `data-opened-by` (pointer|keyboard).
- `mountInspector(host, { ..., openedBy, onWidth })`; handle `select(next, { openedBy })`. The panel also dispatches a
  bubbling `inspwidth` event (`detail.width`) on its root. `prefs` key `inspWidth` = `"normal" | "wide"`.
- `controller.hide()` as PLAN §4, with the delivery rule under Decisions.
- The empty `[data-part="log-head"]` is `display: none` while empty and is the previous sibling of `.insp-log`.

## Deviations from the plan

- The footer row is `fit-content(50%)` and the overview row `fit-content(45%)` (PLAN: `auto auto 1fr auto`), to implement
  "max footer height 50 %" and to keep the log a usable size once P3 grows the overview. Both scroll on their own only as a
  last resort.
- `onWidth` reaches the panel through `slot.open` but `actions.inspect` in `components/page.mjs` (outside my scope)
  does not forward unknown options, so the Cockpit listens for the `inspwidth` event instead. See Out-of-scope.

## Decisions taken

- **Details toggle lives in the overview**, Wide and Back in the bar: the bar would not fit Back, Details, Wide and ×
  at 400 px.
- **Back to map shows icon and word at every width**, including below 600 px (PLAN said word from 600 px up); the
  existing sheet check needs the word at 390.
- **Wide is hidden in the sheet** (it is full width). In the overlay it is available whenever the viewport is 600 px or wider.
- **Wide when the map would get too small:** `layoutInspector()` treats 640 like 400: beside the map only if
  `width - 640 - 16 >= MAP_MIN_BESIDE`, else overlay. At 1440 it is beside (map 752 px).
- **hide() keeps unsettled deliveries** (`pending`, `delivery-unknown`) and drops settled ones, drafts of this entity,
  history, capabilities and notices. Dropping an unknown delivery would remove "Check status" and invite a second send.
- **Keyboard-only focus ring:** the slot decides `openedBy` from `opener.matches(':focus-visible')` at open time
  (the control that opened the panel still has focus), because `page.mjs` does not pass the triggering event. Pressing
  Tab inside the panel also turns the ring on. The rule is `outline` on
  `.insp[data-opened-by=keyboard] .insp-title:focus` and nowhere else.
- **The footer says why it is red** with an icon and a word ("Needs your answer" / "Needs your decision"). P6 may merge
  it into the card's NEEDS YOU label.
- **A reader at the bottom stays at the bottom** when the footer appears or grows (`render()` pins before and after
  `renderInteraction()`; a ResizeObserver covers host resizes). A reader higher up keeps `scrollTop`.
- **Harness stills:** `showcase-real` is the showcase as the real app serves it today (read-only client, busy session,
  folded overview); `showcase-question` is the needs-you case. `--shots` still ignores `--only` (PM decision, additive
  shot-list entries only).
- **Focus-ring harness check** reads the computed outline when the page has focus and the stylesheet rules otherwise:
  headless Edge has no system focus, so `:focus` never matches there. The real-focus proof is the cockpit run above.

## Known issues

- Log head rows (gap note, Load a fresh page, Load earlier messages, Hide conversation) still stack above the log and
  take about 190 px at 390 px in the showcase; P5 (N1, N3) moves them. In the cockpit at 1024×768 the log is 203 px and
  at 390×844 it is 137 px.
- At 390 px the Cockpit's sheet (`.cp-main[data-insp=sheet] > .cp-insp { top: 112px }`) starts below the list and is only
  about 440 px tall; that placement is the cockpit's choice, left as is.

## Out-of-scope findings

- `src/web/components/page.mjs` `actions.inspect` forwards only `host, opener, onClose, focusFallback`; forwarding
  `onWidth` would let the dashboard host use the callback instead of CSS `:has` (the overlay widens through
  `.insp-host:has(> .insp[data-width="wide"])`).
- `createEntityCard` (`panel.mjs`) writes the session title into a `title` attribute: provider text in an attribute,
  against the plan's rule. P3 replaces the card; make sure it does not carry over.
- `docs/checks.md` was not touched (outside my scope). Every page I changed was opened in Edge (harness, demo cockpit,
  Cards overlay); the Network overlay was not opened (same `.insp-host`).

## Changes to earlier items

None.

## Lasting knowledge

- **One scroller.** `.insp`, `.cp-insp` and `.insp-host` are `overflow: hidden`; only `.insp-log` scrolls. A new region
  must take a grid row of `.insp`; never add `overflow: auto` to a region. Check with `.insp` `scrollHeight === clientHeight`.
  Belongs in `docs/DESIGN.md` (Inspector entry, P8).
- **Width.** `prefs.inspWidth` (`normal|wide`), `--insp-w` on `.cp-main`, the `inspwidth` event, `onWidth`. The panel owns
  the choice, the host owns placement.
- **Headless Edge has no focus:** `:focus` and `:focus-visible` do not match without `Emulation.setFocusEmulationEnabled`.
  Harness checks about focus rings read the stylesheet instead; use the emulation flag in scratch scripts. Belongs in the
  harness header comment at close.
- **Hide conversation** is not close: the selection stays, the controller keeps serving the entity, unsettled deliveries
  are kept.
- Files in this area have mixed line endings in the working tree (`inspector-slot.mjs` and `cockpit.css` are CRLF, the
  rest LF); edit in place and keep each file's endings.

## Next agent: start here

Read `.hud-tmp/inspector-ux/p2/after-showcase-1440x900.png` and `after-cockpit-1440x900.png`, then
`node src/web/inspector/harness/run.mjs --only=shellScroll,shellFooter,foldOverview`. P3 fills `.insp-overview` (replace
`createEntityCard`; keep `data-folded` working: folded shows status + title and the now line, so give those elements
stable parts) and the `data-part="breadcrumb"` slot in the bar. The folded rule is CSS on `.insp-overview[data-folded=true]`
in `inspector.css`. For stills use `window.harness.show('showcase-real' | 'showcase-wide' | 'showcase-question' | 'showcase-hidden')`.

## Review


**2026-11-30 · PM · accepted.**
- `node tests/run-all.mjs` (PM re-run, `.hud-tmp/inspector-ux/p2-review/run-all.log`): `# tests 181 / # pass 181 / # fail 0`, exit 0.
- `node src/web/inspector/harness/run.mjs --only=shellScroll`: 8 of 8. `--only=shellFooter`: 9 of 9. `--only=hideConversation`: **13 of 13** (the handoff says 14; every check that ran passed, and the count difference is noted, not blocking).
- `node --test tests/cockpit-inspector.test.mjs`: 17 of 17. Privacy grep (`innerHTML|outerHTML|insertAdjacentHTML|DOMParser|document.write`, harness excluded) over `src/web/inspector`: no match.
- Stills checked against each claim:
  - L1: shown by numbers. The PM reran the harness check.
  - L2: `after-showcase-question-1440x900.png` shows the question card docked, with the red top rule and "Needs your answer" (icon + word).
  - L3: `after-cockpit-wide-1440x900.png` shows the panel 640 px beside the map.
  - L4: `after-cockpit-wide-1440x900.png` and `after-showcase-390x844.png` show the header folded to status + title + now line.
  - L5: Back to map with icon + word at 1440, 1024 and 390.
  - L6: Hide conversation is present (the gate after hiding is proven by the harness).
  - H8: `after-focus-pointer` has no ring and `after-focus-keyboard` has the cyan ring on the title.
- At 390 px everything reads with nothing clipped.
- Not re-run by the PM: the Edge smoke (not in this gate). Network overlay not opened.
- Carried forward:
  - P3 must not keep `createEntityCard`'s `title` attribute (provider text in an attribute).
  - P5 (owner of D9/N1 placement) should reclaim the full-width Hide conversation row, e.g. into the bar or the folded overview line. With the gap note and two load buttons, it costs about 190 px at 390.
  - Owner/P7 finding: the cockpit sheet at 390×844 starts at `top: 112px` below the list and leaves the log about 137 px. That was outside the P2 gate and is unchanged.
