<p align="center">
  <img src="docs/branding/readme-icon-mint.png" width="132" alt="Token Pilot logo">
</p>

<h1 align="center">Token <span style="color:#18d99d">Pilot</span></h1>

<p align="center"><strong>See what your agents use and what it costs, right inside Orca.</strong></p>

<p align="center">
  Orca Desktop <strong>1.4.274+</strong> · <a href="LICENSE">MIT license</a>
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#dashboard">Dashboard</a> ·
  <a href="#permissions-and-data">Permissions</a> ·
  <a href="#develop">Develop</a>
</p>

<p align="center">
  <img src="docs/images/showcase/live.png" width="830" alt="Live token throughput, estimated cost, and agents grouped by worktree">
</p>

## Install

Open a terminal in your local Token Pilot checkout and run:

```sh
orca plugin install .
```

Review the access Orca displays and run the approval command it prints. Open **Token Pilot** in Orca’s right sidebar, or run:

```sh
orca plugin open local.token-pilot --panel dashboard
```

## Dashboard

- **Live:** Follow tokens per second, active and recent agents grouped by worktree, and session details.
- **Stats:** See daily, weekly, and monthly token usage and estimated cost by agent, model, or worktree.
- **Quotas:** Switch between used and remaining capacity for available Codex, Claude Code, and Antigravity quota windows.
- **Skills:** See skill invocations with worktree and task details where available. Use **View all** for the full list.
- **Settings:** Choose Orca, Dark, or Light and adjust text size. Reset project statistics and skill counters separately.
- **Status bar:** See the active project, daily usage, estimated cost, and quota warnings.

![Quota dashboard showing Used and Remaining as complementary percentages, with provider reset windows](docs/images/showcase/quotas.png)

![Skills dashboard showing invocation counts, worktree details, and View all](docs/images/showcase/skills.png)

*The images use sample project and account data.*

## Permissions and data

![Token Pilot’s five permissions and why they are needed, plus local data and pricing details](docs/images/showcase/permissions.png)

[Click for permission details and data handling](docs/permissions.md).

### Coverage

Usage depends on the records each provider exposes. Token and cost estimates use supported local Codex, Claude Code, Antigravity, and Gemini CLI sessions. Skill counts cover observable Codex, Claude Code, and Antigravity activity with project attribution. Provider quotas are account-wide, and cost estimates depend on available pricing.

## Develop

```sh
orca plugin dev watch .
orca plugin test .
orca plugin validate .
```
