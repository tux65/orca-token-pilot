# Permissions and data

Token Pilot runs as a **trusted Orca worker** with the access of your local user account. Orca asks for approval before enabling it. The [manifest](../orca-plugin.json) declares these five capabilities:

| Permission | Why Token Pilot asks for it |
| --- | --- |
| `workspace:read` | Identifies the selected project and worktrees, and associates usage with their workspace paths. |
| `agent:read` | Reads agent identity and activity so the Live panel and status bar can follow running sessions. |
| `history:read` | Reads agent session metadata for history, counts, and project attribution. The worker also reads supported local transcript files and Orca databases for token usage and observable skill invocations. |
| `storage:own` | Keeps usage caches, rate tables, quota snapshots, skill counts, and reset timestamps in Token Pilot’s local storage. |
| `settings:own` | Reads the plugin’s refresh intervals, budget and quota thresholds, and per-agent tracking switches. |

Quota refresh runs `orca account list --json` on your machine to read account and quota metadata. Pricing refresh makes requests to [OpenRouter](https://openrouter.ai/) and [models.dev](https://models.dev/) for public rate tables. Those pricing requests contain no transcripts, prompts, workspace paths, or account details.

[Back to the README](../README.md#permissions-and-data)
