---
title: TideMon — PRD Addendum
created: 2026-08-05
---

# PRD Addendum — TideMon

Supplementary material to `prd.md`. Kept separate so the PRD body stays lean.

## Cross-Cutting NFRs
- **Reliability**: External RWS APIs can change schema silently → isolate all fetching behind tested adapters (no tests yet — see epic-01).
- **Timezone**: RWS returns Amsterdam-zone strings; treat as-is (CE(S)T), never assume UTC.
- **Accuracy priority**: real flow data > sinusoidal estimates > astronomical.

## Constraints and Guardrails
- **Cost**: No paid external tier; RWS public APIs only. No DB/persistence (stateless per request).
- **Deployment**: GitHub Pages serves static only; FastAPI backend is local/homelab only for now.

## Platform
- Responsive web (mobile-first in the field), vanilla JS + Alpine + Chart.js, no build step. MVP targets the static Pages deploy + local backend preview.

## Risks
- **Dual Python/JS implementation** (see `ARCHITECTURE-SPINE.md` AD-1) — highest ongoing risk.
- **Repo size / GitHub push limit** — needs LFS or pruning (see `deployment.md`).
- **No tests** on a timezone/float-heavy codebase — regression risk until epic-01 ships.

## Decision provenance / prior context
- This PRD supersedes an earlier non-canonical BRIEF/PLAN/STATUS set (2026-08-05) that did not follow BMAD v6 artifact conventions. See `docs/.memlog.md`.
