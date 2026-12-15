# Antigravity skill tracking

## Intent
Show observed skill use by Orca Antigravity agents in the existing Skills view, including worktree and worker where reliably identifiable. Preserve the current Live-inspired design and existing Codex and Claude tracking.

## Approaches
- Read Orca's local agent session database read-only: the observed structured chat record contains the completed read_file call, input path, call ID and session ID. This is the selected approach; the database is an internal, version-dependent format.
- Rely on Orca's agent.tool.after hook: preferable as a public mechanism, but no event was observed for the tested Antigravity chat tool call. Revisit when supported.
- Gemini CLI AfterTool: a separate agent integration, not evidence for Antigravity chat; outside this change.

## Behavior
Track only calls observed after tracking is first enabled. Count an Antigravity tool call when a completed read_file call's actual input identifies a skills/<name>/SKILL.md file. A file read is an observable skill load, not proof the skill instructions were followed. Do not count user messages, assistant prose, installed skills, or failed/incomplete calls. Deduplicate using stable session and tool-call identifiers; account for database revisions and restarts. Do not double-count a call through another source.

Use the Orca session and workspace metadata to associate calls to tasks and worktrees. Investigate actual subagent records; show worker or parent relationships only when identifiers prove them. Otherwise show unavailable. Do not infer identity from cwd alone. Keep the existing Skills layout; display skill, use count, task/agent and worktree when available. Do not add token or performance metrics.

## Data and resilience
Open the existing Orca SQLite database strictly read-only; never modify its schema or files. Persist the activation cutoff, deduplication/cursor state and minimal event metadata in plugin-owned storage. Handle database busy, unavailable, schema changes, missing fields, and oversized storage without fabricating zero usage; surface an unavailable or partial-coverage state. Avoid storing tool output, prompts or unrelated conversation contents. Preserve the existing provider configurations.

## Verification
Test cutoff, completed versus failed calls, duplicate revisions, restart and retries, missing schema, and session/worktree attribution using isolated fixtures. Test a real Hydrogen skill read and confirm it appears in the plugin. Run a real worker test to validate parent and worker identification when possible; explicitly disclose any unverified attribution. Validate the plugin and visually check the existing Skills layout where access permits.
