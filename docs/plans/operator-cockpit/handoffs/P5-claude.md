# P5 Claude session capabilities

**Handed off 2026-11-28** · OpenAI GPT 6.2 Astra / high · lane `claude` · reserved loopback port 7796 · `claude-hud` shared checkout on `main` at `e266db7` · next consumer P9.

**Two genuine Claude Code 2.1.332 transcripts passed P4 readback. Zero HUD writes reached an original Claude session.** The native client recorded each supplied marker and its own login error. The editor opened its real Claude panel. The isolated profiles had no authenticated provider, and no permission or structured-question request was issued.

## Feasibility worksheet

Each row is a distinct host and connection mode on Windows. CLI is the installed extension’s native executable. The editor is VS Code 1.148.0 with Anthropic Claude Code 2.1.332. All live probes used a fresh first-party configuration. In the isolated auth checks, `claude auth status --json` returned exit 1 with `loggedIn:false`, `authMethod:none` and `apiProvider:firstParty`. Three enabled built-in plugins supplied agents-md, plugin-authoring and privacy. The approved fakechat example was absent. Organization policy and account entitlement could not be measured.

| Surface and opt-in | Visible history (P4) | Idle follow-up | Active steer | Structured answer | Allow once | Deny | Original-session acknowledgement | Prerequisite or observed limit |
|---|---|---|---|---|---|---|---|---|
| Ordinary native console, no channel (T1) | U, no transcript | U | U | U | U | U | U | Complete interactive onboarding and first-party sign-in in the disposable console. Ordinary launch exposes no proven inbound HUD connection. |
| Ordinary CLI, native print (C1) | **Verified**, marker plus login error | U | U | U | U | U | None | Initial command-line prompt only. Process exited 1. A first-party test login and a supported live transport are needed to test a subsequent turn. |
| Ordinary VS Code Claude panel, no channel (E1) | U, no transcript | U | U | U | U | U | U | Synthetic-folder window was in Restricted Mode. Fresh empty window opened the panel. Use a trusted synthetic workspace and complete native interactive sign-in in the disposable editor profile. |
| Native console with explicit approved-plugin flag (T2) | U, no transcript | U | U | U | U | U | U | Account, permitted channel, installed plugin and its runtime must be available together. Probe launched and stopped before a confirmed registration. |
| CLI print with explicit approved-plugin flag (C2) | **Verified**, distinct marker plus login error | U | U | Disabled in channel print mode | U | U | None | Flag parsed. Fakechat absent, Bun absent from PATH, first-party login missing. Source was the initial CLI argument. No channel delivery occurred. |
| VS Code panel with an explicit external connection | U | U | U | U | U | U | U | No documented per-panel channel launch or attach procedure was found in the native editor reference or installed commands. Requires a supported connection bound to that exact panel and evidence from it. |
| Bedrock CLI or editor | U | U | U | U | U | U | U | No authorized isolated Bedrock configuration or AWS inputs. Anthropic excludes Bedrock from channels. A separate supported transport would need independent verification for controls. |

U means unverified and unavailable to the HUD adapter. Successful provider inference, queued external delivery, redirection of active work, request resolution and resumed work each had zero observations. P4 verification here covers visible history in failed first-party CLI turns only.

## Exit evidence

1. **Version, auth and opt-in.** No standalone `claude` on PATH. The extension’s `resources/native-binary/claude.exe --version` returned `2.1.332`. Help included print and Remote Control and omitted the preview channel flag. The documented opt-in spelling reached normal native startup. Anthropic requires first-party authentication, eligible organization policy where applicable and per-session opt-in. Its official fakechat walkthrough also requires Bun. An organization may restrict the approved plugin list. This probe used the approved-plugin form, with no development override. [Channels and eligibility](https://code.claude.com/docs/en/channels)
2. **Ordinary launches.** The native console received a synthetic marker as an initial argument, stayed open through an eight-second observation and produced no transcript. The native print command returned `type:result`, `subtype:success`, **`is_error:true`**, login required, one recorded turn and USD 0. The VS Code synthetic-folder host reported `isTrusted:false`; the extension manifest declares restricted workspaces unsupported. In the isolated profile’s default empty window, the installed extension activated, `claude-vscode.editor.open` returned, and VS Code reported one Claude webview. Its own log reported webview traffic, native CLI launch and “No authentication”. The harness only opened the stock editor command and inspected tab metadata. No editor prompt was submitted. [Native editor sign-in](https://code.claude.com/docs/en/vs-code) · [VS Code workspace trust](https://code.visualstudio.com/docs/editing/workspaces/workspace-trust)
3. **Explicit launch.** Both the console and print invocations named `--channels plugin:fakechat@claude-plugins-official`. The console stayed open for eight seconds. Print exited 1 with login required, a native session/result identity and USD 0. Neither produced a registered channel. The documented busy-session behavior queues messages for a later turn. Anthropic’s permission relay requires a channel declaring permission support and a verdict carrying the open native request ID. A local native answer can win the race. The channel reference gives no corresponding structured-answer or current-turn steer operation. [Delivery and permission relay](https://code.claude.com/docs/en/channels-reference)
4. **Original-session and history checks.** The scrubbed events below came from separate provider-created files in isolated project roots. P4 opened each file by validated handle. The native user and assistant records shared their file’s session identity. Each page contained its own marker and zero markers from the other surfaces. Each returned one unknown-record gap. The CLI emitted a local login error as an assistant entry. No provider-issued turn ID or pending request ID was observed. No HUD action, receipt, queued delivery, native acknowledgement or resumed activity was available to correlate. No browser or HUD server was needed for this reader check.

| Alias | Native user record, UTC on 2026-11-28 | Native assistant record, UTC | P4 read or local observation, UTC | Scrubbed native evidence |
|---|---|---|---|---|
| C1 | 01:58:42.987 | 01:58:44.782 | 02:03:24.810 | `P5_CLI_COBALT`, then login required. Real user-record UUID present. |
| C2 | 02:01:34.198 | 02:01:35.975 | 02:03:24.816 | `P5_OPTIN_AMBER`, then login required. Real user-record UUID present. |
| E1 | — | — | 02:01:19.894–02:01:28.829 editor observation | One Claude webview, zero native transcripts. E1 labels a window only. |
| T1, T2 | — | — | 02:02:40–02:02:59 console observations | Both initial marker arguments supplied. No transcript, turn or request identity observed. T1 and T2 label processes only. |

## Reproduce and verify

Run from the recorded checkout in PowerShell. The first command reopens the original disposable transcripts read-only, asserts marker isolation, event kinds, missing request evidence and the gap, and emits scrubbed summaries. The remaining commands recheck the installed version and isolated auth, then exercise the existing reader regression suite under the lane’s temporary directory. Expected results are exit 0 from the verifier, both marker checks true, and 15/15 regression tests on Node 22.12.0.

```powershell
$p5 = Join-Path (Get-Location) '.hud-tmp/operator-cockpit/p5'
node (Join-Path $p5 'history.mjs') --check
node (Join-Path $p5 'probe.cjs') version help auth plugins editorVersion editorAuth channelAuth channelPlugins
$env:HUD_NO_AUTOINSTALL = '1'
$env:TEMP = (New-Item -ItemType Directory -Force -Path (Join-Path $p5 'test-temp')).FullName
$env:TMP = $env:TEMP
node --test tests/operator-history.test.mjs
```

The native print commands were equivalent to the following inside the runner’s isolated child environment and synthetic `repo`. Use a separate fresh profile and synthetic markers for a new sample, preserving C1/C2 for independent readback. The runner gives the child a new `CLAUDE_CONFIG_DIR`, home, AppData, XDG and temp roots for each surface. It inherits only OS executable/system variables. Never point this recipe at an existing profile.

```text
claude.exe --print --output-format json --max-turns 1 --tools "" -- "Retain P5_CLI_COBALT. Ask me to choose between teal and ochre, then report the marker."
claude.exe --channels plugin:fakechat@claude-plugins-official --print --output-format json --max-turns 1 --tools "" -- "Retain P5_OPTIN_AMBER. Ask me to choose between teal and ochre, then report the marker."
```

For a live recheck, use a separately authorized first-party test account and an installed, policy-permitted channel in a disposable interactive client. For the editor, open the stock panel in a trusted synthetic workspace. Verify the idle marker in the original session, then try the independent active-turn redirect and a two-choice native question while recording exact native IDs and times. For the two permission cases, select a benign file under the scratch root whose read actually prompts under the existing policy. Record separate request IDs and outcomes for allow once and deny. If the read auto-allows, leave the permission cells unverified. A fresh or resumed client cannot establish continuity with the selected original session.

## P9 boundary and handoff

P9 can implement the existing observed-only capability mapping with zero write kinds, `actionWindow:null`, `pending:[]` and `reason:"observed_only"`. Advertise `history` only when the existing private resolver can serve that selected source. Bedrock and unverified editor targets remain observed-only. No new Claude transport is justified. A future proof needs both a live owned connection and correlated original-session evidence. P11 can use the worksheet and the source links for its compatibility display.

The only P5 delivery paths are this handoff and the P5 row/log in `../STATUS.md`. Local reproduction helpers, private disposable profiles and synthetic files are under the ignored `.hud-tmp/operator-cockpit/p5`. P0 approval and P1’s accepted contract were present. The PM’s existing working-tree edits were preserved. No production file, credential file or deployment was modified. No mocks contributed provider evidence.

Both VS Code test hosts exited 0. Both native console trees were stopped by their recorded owned PID, with exit 0 from the stop and an exited root handle. The print children exited themselves. The final process census found **0** Claude, Code, Chromium or crash-handler processes referencing the scratch path and **0** listeners on 7796. No browser or HUD server was launched. The retained scratch folder is needed to recheck C1/C2.

**Next after PM acceptance:** P9, lane `claude`, Anthropic Opus 5.5 / high or OpenAI GPT 6.2 Astra / high. `Do operator-cockpit/P9. Follow the workflow-run skill.`

## Review

Accepted 2026-11-28 by the PM. Independently ran the version, help, auth and plugin probes for the isolated CLI, editor and channel profiles. Claude CLI 2.1.332 and VS Code 1.148.0 matched. All three profiles reported `loggedIn:false`. The read-only `history.mjs --check` recovered both genuine CLI histories with their own markers and login errors, one unknown-record gap each and zero cross-markers. The P4 suite passed 15/15, and port 7796 was free. P9 will publish observation only, with history when the selected source resolves.
