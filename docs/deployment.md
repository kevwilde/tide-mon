---
type: reference
title: Deployment
description: How TideMon is served — GitHub Pages static frontend, local FastAPI dev server, and the LFS concern
tags: [deploy, github-pages, ci]
verified: 2026-08-05
sources: [.github/workflows/deploy.yml, run.sh, main.py]
---

Two deployment modes:

- **Static frontend on GitHub Pages** — `.github/workflows/deploy.yml` uploads `static/` only. Because there is no backend on Pages, the client (`static/app.js`) builds tide info **locally** using the JS mirror (`tide-utils.js`) → reason the dual implementation exists.
- **Local FastAPI dev/preview** — `./run.sh` serves the full backend (`main.py`) on `:8000` with `/api/*` endpoints.

Landmine: a push to GitHub previously failed against the **size limit** on a large asset. Any large addition needs **Git LFS** or pruning before pushing; confirm repo push health before big changes.
