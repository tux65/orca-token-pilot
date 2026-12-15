# Antigravity Skill Tracking Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show observed Antigravity skill loads with reliable session, worktree and worker attribution when available.

**Architecture:** Read Orca's session journal database read-only, normalize completed skill file reads, and persist the cutoff and deduplicated observations in plugin storage. Map session identifiers to existing Orca metadata and retain explicit unknown or unavailable states.

**Tech Stack:** TypeScript, Orca trusted-worker API, existing Node runtime and plugin storage.

**Spec:** `docs/superpowers/specs/2026-12-15-antigravity-skill-tracking-design.md`

## Global Constraints

- Preserve existing UI style, Codex and Claude tracking, and existing provider configuration.
- Count only completed skill file reads observed since activation; do not infer use from conversation text.
- Open Orca's database read-only. Store minimal metadata; do not store prompts or tool outputs.
- Identify workers only with evidence; surface incomplete attribution and unavailable sources.
- Avoid new foundational technology or dependencies without user approval.

## Review Focus

- Repeated revisions and restarts must not duplicate calls (Task 1).
- A call that completes after first observation must count once (Task 1).
- A missing or changed database must show unavailable, not zero (Tasks 1 and 2).
- Identical worktree paths shared by workers must not merge their identities (Tasks 1 and 2).
- A live database lock or transient storage failure must be recoverable without losing calls (Tasks 1 and 2).

### Task 1: Read and normalize Antigravity observations

**Files:** Create `src/antigravity-skills.ts`, `src/antigravity-skills.test.ts`; modify `src/node-builtins.d.ts` only as needed.

**Interfaces:** Provide `scanAntigravitySkills(databasePath, state, now)` returning observations, updated state and source availability. Each observation carries session ID, stable call ID, timestamp, skill name and any verified producer/parent identity. State stores cutoff and deduplication information.

- [ ] Establish an available read-only SQLite access mechanism in the existing runtime; if none exists without adding foundational technology, stop and report the constraint before choosing a dependency.
- [ ] Build isolated database fixtures containing completed, failed, pending, repeated-revision and pre-cutoff calls, plus unrelated messages and skill mentions.
- [ ] Test that only actual completed `read_file` calls for `skills/<name>/SKILL.md` after the cutoff count; a pending call becoming completed counts once; failures and prompts do not count.
- [ ] Test restart/replay deduplication, separate workers sharing a worktree, missing columns, locked database and retry after failure.
- [ ] Implement the read-only scanner, bounded incremental reads and stable call deduplication; retain only required metadata.
- [ ] Run `orca plugin test .` and require exit status 0.

### Task 2: Connect observations to Skills

**Files:** Modify `src/worker.ts`, `src/protocol.ts`, `src/panel/app.ts`, `README.md`; add relevant tests beside these files.

**Interfaces:** Consume `scanAntigravitySkills`; expose observations with worktree, task and worker only when session metadata proves the association, plus source availability in the dashboard snapshot.

- [ ] Test same-worktree distinct agents, missing parent/session metadata, failed storage followed by retry, unavailable database, disabled provider and preservation of existing Codex/Claude counts.
- [ ] Initialize and persist a first-enable cutoff and deduplication state atomically with observations in plugin-owned storage; do not advance durable cursors when persistence fails.
- [ ] Match session IDs to existing workspace/session metadata. Distinguish verified worker/parent identities from unknown; never infer identity solely from cwd.
- [ ] Merge Antigravity observations into the existing Skills view without token/performance metrics or duplicate source counts; display unavailable/partial state when applicable.
- [ ] Document the source, skill-read interpretation, supported surfaces, fallback behavior and limitations.
- [ ] Run `orca plugin test .` and `orca plugin validate .`, requiring exit status 0 for each.

### Task 3: Verify actual behavior

**Files:** No product changes unless verification reveals a defect.

- [ ] Start an Orca Hydrogen Low worker and have it read a known skill. Inspect the plugin snapshot for exactly one matching observation and correct worktree.
- [ ] Run a nested worker test and compare actual journal identifiers to the displayed worker association. If unavailable, explicitly report the limitation.
- [ ] Verify restart does not duplicate the observation and past events before cutoff are absent.
- [ ] Inspect the Skills panel visually if access permits; otherwise report that limitation.
- [ ] Run the complete plugin test suite and manifest validation once after final fixes.
