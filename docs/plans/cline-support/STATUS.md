# Cline support status

**Proposed · 2026-12-03** · [Implementation plan](PLAN.md)

## Board

| ID | Item | Agent | Depends on | Model / effort | State | Since | Handoff | Notes |
|---|---|---|---|---|---|---|---|---|
| P1 | Verify Cline artifacts and define fixtures | engineer | | high | todo | | | Start with VS Code 4.1.28 |
| P2 | Discover and publish top-level tasks | engineer | P1 | high | todo | | | First live snapshot and SSE slice |
| P3 | Project verified spawned agents | engineer | P2 | high | todo | | | Validate native lineage and lifecycle |
| P4 | Label and exercise the dashboard views | frontend-ui | P2 | medium | todo | | | Use synthetic child coverage until P3 lands |
| P5 | Enable paired read-only conversation history | engineer | P3 | high | todo | | | Reuse the existing inspector API |
| P6 | Verify the packaged build and document support | qa-release | P4, P5 | high | todo | | | Include real Cline checks and measured overhead |

## Log

- 2026-12-03 · Plan written against the working tree and the local Cline VS Code SDK storage. Local child lifecycle and CLI/Desktop formats remain to be verified.
