# Project workflow

- Use Orca for all worker agents. The coordinator owns planning, architecture, data integrity, task boundaries and integration; delegate bounded work with clear ownership and verify results. Do not substitute provider-native subagents for Orca workers.
- Workers must not do their own planning; planning is done by the orchestrator, and workers only execute the assigned work.
- Keep progress updates brief and report only important developments; do not over-report routine steps since the user monitors open workers directly.
- Before dispatch or integration, inspect Git status and active work. Preserve uncommitted changes and existing worktrees; do not automatically commit, merge, push, reset or discard work.
- In a Git worktree, `.git` points to the main repository outside the workspace sandbox, so `git` commands fail inside the sandbox; run `git` commands with `BypassSandbox: true`.
- Use Orca's version-matched orchestration skill for dispatch, monitoring, handoff and recovery. Verify the available model catalog and supported effort values before launching; use the exact advertised model ID and effort syntax.
- Before starting a worker, check for an existing open worker with a compatible task and use it for closely related work when practical. Do not start a new worker for every new request.
- Prefer one worker for related bounded changes. Parallelize only independent work with separate file ownership. Keep worker briefs concise and self-contained; ask for changed paths, actual check results and blockers.

## Model routing

- Follow `MODEL_ROUTING.local.md` when present. It is local configuration and must not be committed or pushed. If unavailable, ask before choosing an unspecified model.

## Implementation and verification

- This repository is an Orca plugin. Follow its existing TypeScript, worker, panel and manifest conventions; do not change foundational technology without asking the user.
- Reuse the existing UI design system and components. Preserve the existing visual design unless the user requests a change; verify visual changes in Orca when possible.
- Review changed paths and relevant behavior before integration. Tests should protect concrete failure risks, especially data integrity, tracking attribution, duplicate events, storage recovery and agent lifecycle. Avoid tests that merely mirror implementation or cover trivial presentation.
- Use `orca plugin test .` and `orca plugin validate .` when relevant. Run appropriate final checks once after implementation; repeat only after a fix or material change. Report actual exit statuses and limitations.
- Use one final verification owner. Skip a separate reviewer for small isolated changes; for larger work use one read-only Orca reviewer with a bounded brief. Do not rerun checks solely to duplicate successful verification.
- Preserve privacy: read only data needed for the feature; never log credentials, prompts or unrelated conversation content. Treat unavailable data explicitly and do not infer usage or agent identity without evidence.
- Ensure any new localization keys are translated in every `lib/l10n/app_*.arb` file if such files exist; propagate semantic changes to every locale.
- Use English for technical identifiers, workflow names, branches and worktrees. Communicate with the user in their chosen language. Keep progress updates concise and report meaningful findings, checks and limitations.
- Ask before implementation when a requirement or non-obvious tradeoff remains unclear. Follow explicit user instructions over project defaults.
