# P1 `frontend-ui` handoff

**Date:** 2026-11-30 · **State:** handed-off · **Model / effort used:** Sonnet 5.5 / medium ·
**Next:** P2

## Summary

Demo mode now serves a 29-entry synthetic conversation per session over 90 minutes with one 40-minute pause. The
harness has a `showcase` fixture (29 entries, a gap of 3 records, a stale page) and a `showcase` scenario. The
"before" stills of the unchanged panel are in `.hud-tmp/inspector-ux/p1/`.

## Exit gate

- [x] `node tests/run-all.mjs` passes; `operator-access` unchanged. Result: `# tests 176, # pass 176, # fail 0`, exit 0 (253 s). No assertion changed.
- [x] `node src/web/inspector/harness/run.mjs --only=showcase --shots=.hud-tmp/inspector-ux/p1` exits 0: 5 of 5 checks
  passed, exit 0. (That runner only writes its fixed stills, which I deleted; see Decisions.)
- [x] Before-stills of the current panel with the showcase conversation:
  - `.hud-tmp/inspector-ux/p1/before-showcase-1440x900.png`
  - `.hud-tmp/inspector-ux/p1/before-showcase-1024x768.png`
  - `.hud-tmp/inspector-ux/p1/before-showcase-390x844.png`

  What they show: the log scroller is about 340 px tall at 1440x900 and about 180 px at 390x844 (the overview, the gap
  note and two stacked buttons take the rest), rows carry a role label each, one tool call per row, no code
  formatting, no times, and the 40-minute pause is invisible.
- [x] This handoff, with Lasting knowledge and an empty Review.

## Files changed

| File | New / changed | What |
|---|---|---|
| `src/operator/routes.mjs` | changed | `demoHistory` only: 29 entries from `record.synthetic` (title, tool); 90 min, 40-min pause between minute 60 and 20 before now; last entry keeps "simulated demo history"; cursors unchanged |
| `tests/fixtures/cockpit/private.mjs` | changed (additive) | `histories.showcase` (non-enumerable), `historyPages.stale` |
| `src/web/inspector/harness/harness.mjs` | changed (additive) | `showcaseOverrides()`, scenario `showcase`, `show('showcase')` |
| `docs/plans/inspector-ux/STATUS.md` | changed | my row and a log line |

## Contract as built

- `histories.showcase`: `{ entries[29], before: 'fixture-before-showcase:1', after: 'fixture-after-showcase:29', gap: { records: 3, reasons: { compacted: 1, oversized: 2 } } }`. Entries: 8 user turns (one `/review src/export.mjs` slash command), tool runs of 3 and 5 calls in a row, a Markdown reply with a fenced `js` block and a 3-item list, a 15-line reply, one `truncated: true` reply of 1800+ characters, a 40-minute pause (minute 17 to 57), final entry "Nothing left to do. This is a synthetic conversation for design stills."
- `historyPages.stale`: `{ entries: [], gap: { records: 0, reasons: {}, stale: true } }`.
- `window.harness.show('showcase')` mounts the parent session with the showcase page and opens the conversation.
- Demo `demoHistory` kinds: `user`, `tool`, `assistant`; one `truncated: true` entry; no `gap`.

## Deviations from the plan

None.

## Decisions taken

- `histories.showcase` is a non-enumerable property: `tests/cockpit-contract.test.mjs:66` counts the ids over
  `Object.values(histories)` (9), and an enumerable showcase would break it. Same-shape access (`histories.showcase`) works.
- The stale case lives in `historyPages.stale` (additive, same shape), not in `histories`, for the same reason.
- The gap sits on the showcase page itself so the "before" stills show the current gap note.
- `run.mjs` only screenshots a fixed list and is outside my scope, so the three stills came from a scratch copy of it
  (in the session scratchpad) with only the shot list changed. The repository has no new runner file.

## Known issues

None.

## Out-of-scope findings

- `src/web/inspector/harness/run.mjs` writes only a fixed list of stills (`inspector-1440-question` and so on) whenever
  `--shots` is given, even with `--only=showcase`. A later item could add `showcase` stills there (additive shot list
  entries) so P2-P6 after-stills come from the repo runner. Until then use `window.harness.show('showcase')`.

## Changes to earlier items

None.

## Lasting knowledge

- Demo history is generated, not read: `demoHistory` in `src/operator/routes.mjs` builds entries from
  `record.synthetic` and `clock()`; `operator-access` pins only that the last entry matches `/simulated demo history/`
  and that a cursor read returns no entries. Keep both when changing it.
- Fixture pages that tests iterate over (`Object.values(histories)`) must stay at three; extra design pages go in as
  non-enumerable properties or in `historyPages`.
- Where to put it: PLAN §8 / `docs/DESIGN.md` need nothing; this belongs in the harness comments at close.

## Next agent: start here

Read `.hud-tmp/inspector-ux/p1/before-showcase-*.png`, then
`node src/web/inspector/harness/run.mjs --only=showcase`. To judge changes against the showcase, call
`window.harness.show('showcase')` at 1440x900, 1024x768 and 390x844. In demo mode (port 7796) open any session and
press the conversation button to see the same long history.

## Review


**2026-11-30 · PM · accepted.**
- `node tests/run-all.mjs` (PM re-run, log `.hud-tmp/inspector-ux/p1-review/run-all.log`): `# tests 176 / # pass 176 / # fail 0`, exit 0.
- `node src/web/inspector/harness/run.mjs --only=showcase --shots=.hud-tmp/inspector-ux/p1-review`: 5 of 5 checks passed, exit 0.
- `git diff --stat` touches only `src/operator/routes.mjs` (+29/−6, `demoHistory`), `tests/fixtures/cockpit/private.mjs` (+45, additive), `src/web/inspector/harness/harness.mjs` (+20, additive). `tests/operator-access.test.mjs` is unchanged. All in scope.
- Stills opened: `before-showcase-1440x900.png`, `-1024x768.png`, `-390x844.png`. Each shows today's panel with the showcase conversation: role labels on every row, one tool call per row, the gap note and two stacked buttons above a log that shows only a few rows. They work as the "before" for O-1. P1 claims no §5 problem IDs.
- Not checked: demo mode on port 7796 in a browser (covered by `operator-access` only).
- Follow-up for P2's agent: `harness/run.mjs --shots` ignores `--only`; add `showcase` to its shot list when stills are needed (harness file is in P2 scope).
