# Changelog

## 0.3.1 — 2026-12-27

- **Read-only isolation**: Git read nodes run in a disposable independent local clone (single-branch,
  `--no-hardlinks`, no remote back to the source), never a detached worktree sharing the source git-dir.
  Shared/non-Git read nodes use a disposable snapshot with a path/type/size/mtime manifest. At completion the
  clone checks working tree (including ignored files), HEAD/commits and refs; both modes discard the view and
  fail changed attempts with `READ_ONLY_VIOLATION` before any `revise` shortcut. This detects ordinary local
  tool writes; it is not an OS security sandbox against a hostile script that targets the source path directly.
- **Safe rework and manual rejection**: manual and automatic rewind reset the target **and all downstream
  nodes** (the `resetIds` Set is now honored), remove stale downstream contributions from integration, and
  rerun them from the rewound state. Unrelated merged writers are replayed so parallel deliverables survive.
  Replay is fail-safe: on error the integration tree returns to its prior HEAD, no gate decision is written
  and task state is not reset. Merge records are retained for audit and reconstruction.
- **Fair global scheduling, cancellation and gate serialization**: `maxParallel` remains a hard global cap across
  independent runs. A central synchronous drain keeps a process-local FIFO of runs with eligible ready work;
  a grantee rejoins the tail if still eligible, and newly arriving runs queue behind older waiters. Once an
  older waiter is queued and remains eligible it cannot be repeatedly bypassed by new arrivals while slots are
  released. A lone eligible run may use all remaining local headroom. This is cooperative scheduling, not
  preemption, a persisted lease, a latency SLA or cross-host fairness. Cancel, retry, delete, approve/reject and
  finalization share a per-run critical section. A pending cancel blocks new starts; process termination is
  awaited after committing the cancelled state. Reject and automatic rework can no longer revive a cancelled
  run or launch its reset nodes.
- **Failure accounting and retry routing**: failed or timed-out CLI attempts retain provider-reported usage and
  count toward budgets; OpenCode multi-step usage accumulates. Manual retry reopens conditional branches that
  were skipped only because their source failed and retires stale skipped artifacts.
- **Real local Codex acceptance**: the explicit opt-in script `scripts/real-codex-acceptance.mjs` (not part of
  `npm test`) exercises a fresh temporary Git repository through a real Codex write node, a read-only Codex
  reviewer in the disposable clone, and the engine's human-gate path. The script automatically calls
  `approveGate` when it observes `waiting_approval`; this is an approval-API smoke check with no person in the
  loop, not evidence of human participation. Local `codex-cli 0.179.0` completed both model calls in one
  attempt with reported usage accounted, collected contract artifacts, and fast-forwarded the clean fixture to
  the integration commit.
- **Cleanup, reporting, storage and resume**: explicit `deleteRun` force-cleans succeeded-but-unmerged private
  worktrees/branches and surfaces cleanup failure for retry; final-report tables have matching headers; atomic
  writes no longer fall back to unsafe direct overwrite and fail visibly when rename retries exhaust; session
  IDs resume only on the same provider and stale bindings are cleared when the provider changes.
- **Tests**: `test/v04-hardening.test.js` now has 26 top-level production-hardening tests (including FIFO
  grant order, queueing of dynamic arrivals, same-file downstream rewind, concurrent-cancel and read-clone
  ref/HEAD-boundary cases); the full suite reports **118 / 118 passing** on Windows after the index refresh.
  Details and remaining production boundaries are recorded in `docs/VALIDATION.md` and `docs/PRODUCTION_AUDIT.md`.

## 0.3.0 — 2026-12-26

- **Package/distribution naming**: npm/bundle package is now `dsh-loopautogo` (DSH ecosystem `dsh-` convention),
  while product/display name, model tool, slot keys, RPC route and data directory stay `loopautogo`.
- **P0 isolation and continuity**: Git worktree per run and per write node/script with a serialized merge
  lock, own-change checkpoint attribution, fast-forward on successful approval, dirty/no-fast-forward branch
  retention, explicit shared fallback, conflict checkpoints preserving private branches/worktrees, cleanup
  only on delete. Automatic checkpoints and manual `createCheckpoint`.
- **P0 live/resume**: streaming stdout/stderr into bounded `liveLog`, `node/live` activity and 3s heartbeat,
  separate idle timeout (default 300s) + total timeout (1800s), CLI session-id capture and resume flags for
  Claude/Codex/OpenCode/DSH; runner streams mock output too.
- **P0 structured review**: `loopautogo-result` protocol (`pass|revise|fail|human`, findings/checks/route),
  fail/human errors, bounded automatic rework back to `feedbackTo` with findings injected into prompts,
  session resume and audit history; manual gate still user-only.
- **P1 routing**: conditional edges (`when.route`) and default edge, skipped statuses, `joinRule`
  `all_success` / `none_failed_min_one_success`, route labels in prompts.
- **P1 templates**: reusable parameters schema/defaults/required, single-pass substitution, incrementing
  template version, UI JSON parameter editor, RPC/tool variables.
- **P1 gates and metrics**: mandatory checklist acknowledgements persisted as evidence, token usage /
  estimate, per-run token budget pause and explicit resume override, run metrics, redacted copyable
  diagnostics with trace id, worktree/checkpoint/verdict UI and header pending reminder.
- **Tests**: 11 new continuity/worktree/RPC tests; total 92. Real DSH UI v0.3 settings/templates verified.
  New real Codex run could not generate because third-party CC Switch upstream returned 503/no usable accounts;
  existing 0.2.1 real Codex world-map and contract evidence remains applicable to adapter basics.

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
