# Project observability plugin design

## Purpose

Create a separate Orca Desktop sidebar plugin for the currently open project, based on the approved sidebar mockup at `.superpowers/brainstorm/13545-1797332033/content/sidebar-v5.html`. Use TypeScript and selected functionality from the local Token Pulse project. Its UI and plugin identity are independently authored. Preserve the MIT copyright and permission notice wherever required for reused source.

## Approach

Two approaches were considered: adapt existing functionality into a new plugin, or retain the entire existing plugin and replace its interface. The user chose a new plugin and clarified that existing code should be reused as extensively as useful. Adapt complete working modules and their dependencies when appropriate, removing old plugin branding and unused features. Retain the source project's existing Orca plugin execution model, TypeScript and HTML panel rather than introducing a new framework. Preserve license and attribution notices for reused code.

## Scope and behavior

- **Live:** show current project worktrees and their main agents and nested workers, active and recent. Show per-session provider, model, effort, status, token counts, estimated cost, cache percentage, current and average throughput when available. Show live throughput, active session count and active tokens. Use an explicit unavailable state for missing data; never invent agent relationships or costs. The Routed badge and rationale are future routing indicators and must not suggest real routing happened.
- **Model Routing:** visual only. Show a clearly identified preview or empty state for future routed workers; do not make real recommendations, record routing decisions or present demo data as actual activity. Rationale expands via a dropdown. The future idea of creating categories from similar tasks is deferred.
- **Stats:** project-scoped today/week/month usage, token mix, estimated cost and breakdown by agent, model and worktree, as supported by source data. Switching project updates the scope; unknown project attribution is excluded rather than guessed. Label estimates and unavailable values honestly.
- **Quotas:** show available provider account quota windows and reset times, with provider icons and refresh. Quotas are account-wide and clearly identified as such; they are not project-scoped. Do not invent unavailable quota data.
- **Skills:** show invocation counts by skill, agent, task and worktree where actual invocation evidence and attribution are available. Investigate provider-specific transcript formats and Orca capabilities during planning and implementation; do not treat a mention of a skill as proof of invocation. Show unsupported or unavailable states where evidence is absent. Counts reflect observable invocations, not a claim of complete coverage.
- **Settings:** keep the mockup layout for routing category, provider, model and effort settings. As routing is deferred, present these as inactive preview controls rather than implying they influence workers or are persisted. Actual routing configuration and memory come later.

## Integration and data

Use Orca workspace and agent APIs to resolve the current project, worktrees, sessions and known parent-child relationships. Selectively adapt Token Pulse transcript readers, usage aggregation, pricing and quota logic after checking their dependencies. Host support and transcript formats can vary; display unknown or unavailable data without guessing. Respect the source implementation's provenance and cost semantics. Do not include external sessions in the project view without reliable association. When no project is selected, display a no-project state.

Account quota information and transcript data remain local except for any public pricing endpoints explicitly retained from Token Pulse. Document the concrete file access, capabilities, network endpoints and permissions actually used by the final implementation. Keep the requested access as narrow as the selected features allow; do not assume project-scoped views make account quotas project-specific.

The panel follows the mockup's six tabs and information hierarchy while fitting Orca sidebar widths and the host's light and dark themes. Interactive elements must work at narrow widths, with readable labels, accessible focus and collapsible details. Do not include invented demo data in production views.

## Delivery and verification

Create a standalone Orca plugin with its own manifest, identity, source and usage instructions. Verify host validation and meaningful behavior across project changes, missing data, agent nesting, token and cost aggregation, quota availability and skill attribution as supported. Verify the panel in Orca at a normal sidebar width, including both themes and the mockup's six tabs. If a capability cannot be confirmed, surface the limitation instead of claiming support.

## Deferred

Automatic model and effort selection, worker confirmation flow, routing execution, persisted routing rules and routing memory are outside this first implementation. No publication or installation into the user's running Orca is implied by design approval.
