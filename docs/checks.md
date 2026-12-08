# Owner checks

## HUD architecture

- [ ] After release approval, perform the Windows task switchover and confirm port 7777, the installed hook path and fresh feed activity. Use the verified previous installation if rollback is needed. [Deployment and rollback](ARCHITECTURE.md#windows-deployment-and-rollback)
- [ ] On a LAN device, open the deployed dashboard. Check that feed and plan updates arrive, clipboard copy works, and the kiosk view stays readable and awake. [HUD 0.3 owner checks](plans/hud-0-3/STATUS.md#p10-documentation-closeout)

## Token history

- [ ] Immediately after a reboot, before launching the HUD, Claude Code or Codex, run `node --expose-gc tests/tools/usage-history-measure.mjs` once from the repository root. Save `coldMs` with the file count, bytes read, warm scan times and RSS that the command prints. [Measurement tool](../tests/tools/usage-history-measure.mjs)

## Operator cockpit P1

- [x] P12 compared the cold baseline and candidate on Iris Xe. The required timing budget remains open. [Native startup runs](plans/operator-cockpit/handoffs/P12.md)
- [ ] Pages not opened in a browser by me: all of them. The Edge smoke wrote screenshots that nobody has reviewed. [Smoke screenshots](../.hud-tmp)

## Operator cockpit P1-01

- [ ] Review the layout frames for taste. Open `docs/plans/operator-cockpit/handoffs/design/frames/<name>.html` in a browser (add `?annot` or `?gray`), or view the PNGs in `handoffs/design/images/`. Regenerate with `node docs/plans/operator-cockpit/handoffs/design/build.mjs` then `render.mjs`. The audit ran offline without the HUD's web fonts, so label widths differ slightly from the live HUD.

## Operator cockpit P4

- [ ] Verify history from successful authenticated Claude Code and Codex turns in disposable profiles. P5 verified two genuine Claude CLI login-error transcripts and confirmed marker isolation. Regression check: `node --test tests/operator-history.test.mjs`. [Claude probe](plans/operator-cockpit/handoffs/P5-claude.md)

## Operator cockpit P8

- [ ] Real LAN device: start a scratch HUD with `HUD_PORT=7788 HUD_OPERATOR_DIR=<temp> node hud.mjs --lan`, pair on this PC with `node hud.mjs operator pair` (same two variables) at `http://127.0.0.1:7788`, then on a phone check that `http://<pc-ip>:7788/` loads and `/api/operator/instance` returns 403.
- [ ] With the scheduled task running, run `node hud.mjs operator pair` in an ordinary terminal and pair. Regression check: `node --test tests/operator-access.test.mjs`.

## Operator cockpit P2

- [ ] On the operator laptop, run `node src/web/cockpit/harness/run-evidence.mjs --native --out=<dir>` and check `results.json` for the chosen renderer and orbit p95. The agent's native run used a headless window on this PC. Regression check: `node --test tests/cockpit-layout.test.mjs`.
- [ ] Design review: in `handoffs/P2/native/dense-1440-selected.png` the selected node in the crowded Ledger cluster overlaps its neighbours.

## Operator cockpit P3

- [x] Reviewed the integrated public inspector in native Edge at desktop and narrow widths with P7. P7-01 owns paired history. [P7 review](plans/operator-cockpit/handoffs/P7.md#review)

## Operator cockpit P2-02

- [x] The owner approved the cockpit installed on port 7777 on 2026-11-28. The integrated cockpit and inspector were checked in native Edge at 1440 × 900 on port 7790. [P2-02 handoff](plans/operator-cockpit/handoffs/P2-02-scene.md)
- [ ] Re-run `node src/web/cockpit/harness/run-evidence.mjs --out=<dir>` (from PowerShell) on a quiet machine. On 2026-11-28 the opening, sustained-orbit and insertion timing checks failed on SwiftShader for both the P2-03 tree and the deployed P2-02 build. Not opened in a browser by the agent: live dense or selected views after P2-03 (only the sparse-live still).

## Operator cockpit P2-04

- [x] The owner approved the O-2 preview with hub gauges and vitals on 2026-11-28. [P2-04 handoff](plans/operator-cockpit/handoffs/P2-04.md#deployment)
- [ ] Satellites have not been seen with real outside-Claude-Code data: this PC reports no external sources, so the live stills have none. They were checked with fixtures (software harness) and the `--demo` server (Edge smoke). Not opened by the agent in an interactive (non-headless) browser: any P2-04 page.

## Operator cockpit P12

- [ ] On the operator laptop, open a dense cockpit and identify the waiting session within two seconds. Automated checks covered the attention row, keyboard navigation and focus return at three widths. [Release evidence](plans/operator-cockpit/handoffs/P12.md)
