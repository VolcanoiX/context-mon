---
name: modular-split
description: Analyze oversized project files exceeding the context-mon token budget (default 3,500 tokens / ~300-350 lines) and split them into clean, cohesive modules so future file reads stay lightweight. Triggered by /modular-split, when the user asks to split/modularize large files, or automatically by Context Monitor when fileGuard.autoSplit is enabled.
---

# Modular Split (`/modular-split`)

Keep project files modular and context-friendly so reading any single source file stays within the configured token budget (`fileGuard.maxFileTokens`, default **3 500 tokens** ≈ 300–350 lines).

Resolve the plugin CLI at `%USERPROFILE%\.gemini\config\plugins\context-mon\scripts\cli.js` (or `../../scripts/cli.js` relative to this `SKILL.md`).

## Step 1: Identify Oversized Files (Zero-Token Scan)

If the user did not name a specific file, scan the workspace locally first (do **not** open large files blindly just to measure them):

```powershell
node "$env:USERPROFILE\.gemini\config\plugins\context-mon\scripts\cli.js" scan --dir "."
```

Optional flags: `--limit <tokens>` to override the configured threshold, `--json` for structured output. The scanner automatically respects project `.gitignore` files (root and nested) as well as `fileGuard.excludePatterns`.

## Step 2: Inspect Structure Without Blowing Context

For the target file (or top 1–3 files selected):
- Never dump a huge monolith in one read if you only need its outline.
- Read the file in bounded slices (`StartLine` / `EndLine`, staying ≤ `maxReadTokens`, default 3 500 tokens per chunk) or inspect function/class/section headings first to map natural boundaries.

## Step 3: Design Clean Module Boundaries

Follow these engineering rules:
1. **Target size per module:** keep each resulting module under `fileGuard.maxFileTokens` (ideally **150–320 lines / 1.5k–3.2k tokens**).
2. **Cohesion over arbitrary slicing:** split by clear responsibility (e.g., types/schemas, pure helpers/formatters, state/store, API/IO, UI components/sections, sub-handlers) — **never** cut a file mechanically at line 300 or fragment it into dozens of tiny 20-line files.
3. **Preserve public contracts:** keep existing exported symbols, CLI entrypoints, or HTML/CSS hooks working (use barrel re-exports in the original entry file when other files import from it, or update all callers cleanly).
4. **Never refactor non-modular files:** skip lock-files (`package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`), logs, `.jsonl`, minified/generated bundles, vendored assets, and fixture dumps. If such a file is large, rely on chunked reading or targeted scripts instead.

## Step 4: Confirm vs. Execute

- **Manual trigger** (user ran `/modular-split` or asked to analyze large files):
  - Present a concise breakdown table: oversized file(s) with estimated tokens/lines, plus the proposed target modules and responsibilities.
  - If the user asked only to analyze or didn't explicitly ask to edit right away, confirm the split plan before moving code. If they explicitly asked to split a specific file right now, proceed directly.
- **Automatic trigger** (Context Monitor `autoSplit` hint after `write_file` / `edit_file`):
  - Finish the current atomic edit first so the codebase is in a consistent state.
  - Perform the modular split directly for the oversized file you were just editing, keeping the refactor tightly scoped to that file and its immediate imports.

## Step 5: Verify Integrity & Sync Documentation

After splitting:
1. Check all updated imports/exports and references across the workspace.
2. **Update existing project documentation (if present):** search for references to the split file or project/module layout in existing docs (e.g. `README.md`, `ARCHITECTURE.md`, `docs/`, `AGENTS.md`, `CLAUDE.md`, etc.) and update file paths, module trees, and component descriptions to reflect the new modular structure. Do **not** invent new documentation files if the project has none, and keep updated docs concise.
3. Run the project's existing tests, typecheck, or build command to confirm zero regressions.
4. Re-run `scan` on the modified area to confirm every resulting module is now under the token threshold, and report a brief before/after summary (including any updated docs).
