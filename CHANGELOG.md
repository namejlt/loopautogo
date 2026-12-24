# Changelog

## 0.2.1 — 2026-12-24

- **Real Codex CLI fixes**: `codex exec` now receives `--config approval_policy="never"` so non-interactive
  workers do not try to ask a human and reject their own commands; it also gets `--add-dir <attempt artifact dir>`
  as an extra writable root so contract deliverables can be collected instead of silently falling back to stdout.
- **Realistic coding-task timeout**: default node timeout raised from 900s to 1800s after a real Codex world-map
  build needed slightly over 15 minutes for its first comprehensive pass. Still configurable 10–7200s per
  plan/node. Claude Code and DSH additionally receive the per-attempt artifact directory via `--add-dir`.
- Added Codex argv regression test; verified with a second real Codex run: builder finished first attempt,
  wrote required `implementation.md`, and reporter wrote `delivery.md`; no approval-request rejection warnings.
- Recorded real-CLI validation in `docs/VALIDATION.md` with the generated live world-map evidence.
- Documentation consolidated to current project design, release and validation only; historical research/review snapshots removed.

## 0.2.0 — 2026-12-24

- **Chat launch**: added a native `conversation.input.left` control that opens loopautogo with the current
  DeepSeek conversation and prefilled creation dialog. Only user/assistant text blocks are imported.
- **Ten R&D templates**: standard, quick, bugfix, feature-spec, review-only, test-hardening, refactor,
  release-ready, security-audit and docs-maintenance. Templates include parallel read-only reviewers,
  explicit upstream context wiring, rejection targets and gate checklists.
- **Stronger human gates**: each gate may declare checklist and `requireComment`; approving a gate that
  requires a rationale is enforced by the engine/bridge, not just disabled in the UI.
- **Reusable custom templates**: validated CRUD persisted in `templates.json`, placeholder instantiation
  (`{{goal}}`, `{{title}}`, `{{conversation}}`), frozen plan/run snapshots, max 50 templates/64 KiB,
  script nodes forbidden, built-ins read-only. Available through RPC, model tools and Settings UI.
- **Safety/robustness**: gate-only fields rejected even when empty on non-gates; duplicate checklist items
  rejected; cancellation ownership retained longer under load and no premature root-kill can orphan children.

## 0.1.0 — 2026-12-24

- Initial public `loopautogo` DSH plugin: conversation-to-DAG planning, Claude Code/Codex/OpenCode/DSH
  adapters, mock executor, durable parallel scheduler, human approval/rework gates, pause/resume/cancel/retry,
  artifacts/report, redaction, native management UI, DSH Plugin Market format-1 index.
