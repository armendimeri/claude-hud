# P2-02 scene handoff

**Date** 2026-11-28 · **State** Accepted · **Runner** Codex API session · **Owner review** Approved on port 7777

## Summary

The cockpit now draws the Round 2 orbit with a compact PC hub, tiered subagents, screen-width relationship links and lineage highlighting. The map fits beside the existing inspector. The opening lasts 2.4 seconds and has a replay control. Effects off and reduced motion provide a still view with on-demand rendering.

## Exit gate

- `node tests/run-all.mjs` passed 133/133, including the headless Edge inspector tests. The suite log is `.hud-tmp/p2-02/full-suite.log`.
- The software WebGL harness passed 70/70 on SwiftShader. It measured a 2,410 ms opening, kept the waiting label clear at 390 × 844, and released all 15 tested WebGL contexts. Graphics resource counts returned to zero. Run `node src/web/cockpit/harness/run-evidence.mjs --out=.hud-tmp/p2-02/software`.
- Native Iris Xe Direct3D11 orbit passed at 1920 × 1200, DPR 1. The eight-second dense orbit measured 17.0 ms p95 across 480 frames. CPU draw p95 was 7.7 ms. The clean run held full quality. Sustained frame pressure then moved quality from 0 to 3, reducing bloom resolution, disabling MSAA and hiding dust. See `.hud-tmp/p2-02/native/results-opening+nativeOrbit.json`.
- The native opening finished in 2,407 ms. The harness verified click and key skipping, reduced motion and Effects off. It captured four intermediate opening frames.
- The dashboard made zero cockpit or 3D asset requests at startup. The integrated cockpit used one SSE stream and opened the inspector without a private request. Checked the native 1440 × 900 cockpit and inspector screenshots from `http://127.0.0.1:7790/?view=cockpit`. Evidence is in `.hud-tmp/p2-02/preview/`.

## Deployment

Built `%LOCALAPPDATA%/Claude HUD/releases/wt-e266db7-20261128-p2-02` from the working tree. The packaged selftest passed 89 checks. The 7792 demo returned HTTP 200 for health, the cockpit page and both Three.js modules plus their license.

The first task switch found the previous Node listener still bound to 7777 and restored the task from its XML. The retry exported `rollback/task-before-wt-e266db7-20261128-p2-02-retry.xml`, stopped the task and the verified orphaned HUD listener, registered the staged entry with `autostart on --lan`, and started the task. Port 7777 returned healthy with the new cockpit assets. All 11 HUD hook entries in each of `~/.claude/settings.json` and `~/.claude-bedrock/settings.json` point to the new release.

## Contract as built

The scene exports the CONTRACTS `mountScene(host, {store, actions, motion, signal})` and retains the optional loader and debug methods. The same pointer and accessible list selection callbacks drive the existing inspector. The route, history and private client remain on their existing paths.

## Files changed

- `src/web/cockpit/` contains the layout, scene, bloom pass, styling and harness. `src/http/assets.mjs` serves the bloom module.
- `src/web/styles/cockpit.css` applies cut-corner glass to the chrome. `src/web/views/cockpit-page.mjs` adds the Effects toggle.
- `tests/cockpit-layout.test.mjs` verifies orbit geometry and stable slots. `tests/browser-smoke.mjs` counts the WebGL canvas separately from the 2D leader overlay.

## Decisions taken

- Ported the prototype's bloom and composite in `src/web/cockpit/post.mjs` using the existing vendored Three.js. The allowlist serves it only through the lazy scene import.
- Batched the link strips in one mesh. Their width, flow and lineage state are independent shader attributes. Endpoint offsets keep links attached as visible platforms re-space.
- Kept existing camera limits and reset target. Local member and child slots remain stable as the projects re-space. Platforms with more than 36 unfolded sessions extend the slot ring pattern.
- Reserved room for the hub and project labels before placing node labels. The hub caption can move to a free side. Project labels use outward offsets or omit their count line when space is tight. Waiting labels keep priority.
- Added Effects to the cockpit toolbar using the existing preference. The opening has an independent deadline so a slow software frame cannot extend its active state beyond the animation.

## Lasting knowledge

The native benchmark needs an Iris Xe Direct3D11 renderer string and measures real frame intervals during a dense orbit. The software harness verifies lifecycle and behavior on SwiftShader. Run them serially when recording timing. Three.js sprites use shared default geometry, so the scene assigns all of its sprites one scene-owned clone and disposes it on exit or context loss.

## Review

On 2026-11-28 the owner replied “Approve P2-02” to the visual acceptance request for `http://127.0.0.1:7777/?view=cockpit`. The PM had confirmed that 7777 was healthy and served the same scene bytes as the working-tree P2-02. The technical evidence above and the owner approval complete P2-02. P7 proceeds to independent review.
