# Bold Pilot

An Orca Desktop sidebar plugin for monitoring project agent activity, token usage, estimated cost, skill usage, and account-wide quotas.

## Features

- **Live:** Real-time token throughput (`tok/s`), active/standby agents, nested subagents, and session drill-down views.
- **Stats:** Today, week, and month breakdowns by agent, model, and worktree, including token mix and estimated USD spend.
- **Quotas:** Account-wide 5-hour and weekly quota gauges for Codex, Antigravity, and Claude via `orca account list --json`.
- **Skills:** Tracks skill invocations across Codex, Claude Code, and Antigravity (read-only from Orca's local session database and tool hooks).
- **Status Bar:** Compact summary of today's spend, live throughput, and optional budget/quota warning thresholds.
- **Model Routing & Settings (Preview):** Text size controls in Settings and example layouts for future model routing features.

## Install

_Coming soon._

## Privacy and access

Bold Pilot runs under Orca's `trusted-worker` execution profile and requests the following capabilities in [orca-plugin.json](orca-plugin.json):

- **`workspace:read`**: Reads project/workspace names, branches, paths, terminals, and live agent status to group activity by project and worktree.
- **`agent:read`**: Subscribes to agent status change events (`agent.status.changed`) for real-time updates in the Live tab and status bar.
- **`history:read`**: Reads local session metadata and token usage from supported agent history files (Claude Code, Codex, Gemini CLI, and Antigravity) and Orca's local databases (`agent-session-domain.db`, `orchestration.db`) strictly read-only to compute usage, skill counts, and parent–child relationships. Conversation contents are never logged or exported.
- **`storage:own`**: Caches scanned session summaries, pricing tables, quota snapshots, and skill counters inside the plugin's own storage folder.
- **`settings:own`**: Reads and applies the plugin's own configuration (refresh intervals, budget/quota alert thresholds, and per-agent tracking toggles).

**Network & External Calls:**
- Fetches public model pricing tables from OpenRouter and `models.dev`.
- Runs `orca account list --json` locally to display account quotas.

## Development

Requires Orca `>=1.4.259`:

- `orca plugin dev watch .` — load the plugin in development mode
- `orca plugin test .` — run plugin tests
- `orca plugin validate .` — validate the manifest and plugin structure
