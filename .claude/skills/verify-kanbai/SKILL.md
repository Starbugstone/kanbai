---
name: verify-kanbai
description: Prove a KanbAI change works the way a user sees it. Launches a disposable built `kanbai serve` on the in-memory fake forge, drives the web UI with scripted Playwright journeys (backlog, task screen, Kanban, sprint start and close, reports, repositories, reviews, the scrum poker room with several players) or runs `kanbai` CLI commands against the same seed, and keeps screenshots, ARIA snapshots, API logs and CLI transcripts as evidence. Use after a change to screens, routes, services or CLI commands, when asked to verify, check in the real app, or prove a journey.
---

# Verify KanbAI

Read `.agents/skills/verify-kanbai/SKILL.md` at the repository root and follow it. That file is
the skill, shared with Codex. Edit it there, and keep the description above the same as its own.
