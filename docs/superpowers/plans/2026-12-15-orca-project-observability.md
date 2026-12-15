# Orca Project Observability Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a separate Orca sidebar plugin implementing the approved six-tab design and project-scoped observability.

**Architecture:** Reuse working Token Pulse TypeScript data collection, parsing, pricing, quota and aggregation code extensively, keeping needed dependencies together. Create a distinct manifest, panel and branding; adapt host integration and project filters while keeping routing inactive.

**Tech Stack:** TypeScript, Orca trusted-worker plugin API, HTML/CSS.

**Spec:** `docs/superpowers/specs/2026-12-15-orca-project-observability-design.md`

## Global Constraints

- Reuse existing code as extensively as useful; preserve MIT notices and required attribution.
- Remove old plugin branding, identifiers, commands, assets and unused functionality from the new plugin, except legally required attribution.
- Model Routing and routing Settings are visual previews only; do not claim routing is active.
- Filter project data by reliable project/worktree association; account quotas are account-wide.
- Show unsupported or unknown data honestly, including skill evidence and unpriced costs.
- Respect the approved mockup, normal Orca sidebar widths and light/dark themes.
- Do not commit unless the user asks.

## Review Focus

- Missing or changing project context must not mix in other projects.
- Unmatched parent agents and missing transcript metadata must remain unguessed.
- Missing pricing, provider quotas and unsupported skill events must be labeled unavailable.
- Reused code must retain its license notice while user-facing old branding is removed.
- Narrow sidebar widths and both themes must keep controls usable.

### Task 1: Establish plugin and reused data layer

**Files:** Create `orca-plugin.json`, `src/worker.ts`, `src/protocol.ts`, supporting `src/*.ts`, `tsconfig.json`, `LICENSE`, `README.md` and necessary assets.

- [ ] Inspect source dependencies, manifest capabilities, project/worktree APIs and local Orca plugin interface. Select a distinct English plugin identity and copy/adapt complete applicable data modules, preserving source attribution.
- [ ] Register the new panel and worker under the new identity; retain only capabilities and public pricing requests required by selected behavior.
- [ ] Implement reliable current-project session selection, reset on context changes and explicit no-project state. Retain parent relationships only when supported by evidence.
- [ ] Inspect available project association paths and unresolved cases.

### Task 2: Live, Stats and Quotas

**Files:** Create `src/panel/index.html`, `src/panel/app.ts`, `src/panel/styles.css` and adapted supporting panel modules.

- [ ] Implement six-tab shell matching `sidebar-v5.html`; use Orca theme colors and responsive layout.
- [ ] Connect Live to project-scoped worktree/agent data, including nested workers, token metrics, cost, cache and throughput. Display missing fields without fabricated values.
- [ ] Connect Stats periods and agent/model/worktree breakdowns to project-scoped aggregates. Label estimates and missing prices.
- [ ] Connect account-wide Quotas and refresh to the reused quota layer; indicate unavailable quota data and account scope.
- [ ] Ensure the implementation supports normal sidebar widths, project switching, both themes, unavailable data and provider quotas.

### Task 3: Skills and routing previews

**Files:** Modify `src/worker.ts`, `src/protocol.ts`, relevant parsers and panel files; create focused skill parsing modules if needed.

- [ ] Inspect provider transcript formats and Orca capabilities for evidence of actual skill invocation, association with agent/task/worktree, and repeat count. Define supported providers based on evidence; never infer invocation from mentions.
- [ ] Render verified counts, agents, task titles and filters. Surface unsupported or incomplete coverage and no-data states.
- [ ] Render Model Routing empty/preview view and collapsed rationale style, without fabricated routing history. Render category settings as inactive preview controls with no persisted or effective routing rules.
- [ ] Ensure preview states do not imply routing occurred and document observable skill coverage.

### Task 4: Final integration and documentation

**Files:** Modify `README.md`, `orca-plugin.json`, reused source notices, panel files as needed.

- [ ] Document install/development instructions, source attribution, data sources, permissions, pricing network requests, supported skill coverage and routing limitations.
- [ ] Search source, manifest, UI, commands and assets for old plugin identity; retain only required attribution and relevant third-party references.
- [ ] Review the final implementation against the approved design and report any known limitations.
