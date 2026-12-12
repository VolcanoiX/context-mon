---
name: context-monitor
description: Inspect current session context window usage, heaviest context consumers, prompt cache hit rate, remaining turn forecast, manage context-mon thresholds, and run 1-step Session Handoff into a new Antigravity chat. Use when the user asks about context usage, token limits, heaviest steps, cache misses, context-mon settings, or wants a handoff summary / new chat transfer.
---

# Context Monitor (`context-mon`)

Use this skill to report live context window telemetry for the current conversation, open the live Context Monitor side pane, tune `context-mon` thresholds, or perform a clean 1-step Handoff to a new conversation.

When the plugin is enabled and running, you can offer a one-click pill to open the live side pane: `[Context](sidecar://context-mon/context_panel/)`.

Resolve the plugin directory from this skill file's grandparent directory (`../..` relative to `skills/context-monitor/SKILL.md`), or use `%USERPROFILE%\.gemini\config\plugins\context-mon`.

## 1. Inspect Context Status & Heaviest Steps

Run the CLI script (reads local `transcript.jsonl`, zero external calls):

```powershell
node "$env:USERPROFILE\.gemini\config\plugins\context-mon\scripts\cli.js" status
```

For machine-readable JSON (including `touchedFiles` and exact step deltas):

```powershell
node "$env:USERPROFILE\.gemini\config\plugins\context-mon\scripts\cli.js" status --json
```

Present a concise summary to the user:
- Current fill percentage and tokens (`current / modelWindow`), remaining tokens to `30%` and `100%`.
- Prompt Cache Hit Rate and estimated turns remaining until `30%`.
- Top context consumers (which file reads / commands added the most tokens).
- If context is `>= 25%`, mention `/compact` or **Handoff** as an option.

## 2. 1-Step Smart Handoff (New Chat Transfer)

When the user asks for a Handoff (or after a `30%` alert):

1. Run `status --json` to capture exact model, token telemetry, `touchedFiles`, and `heaviestSteps`.
2. Write a compact, high-signal `HANDOFF.md` into the current conversation's artifact directory (`<Artifact Directory Path>/HANDOFF.md`) covering:
   - **Goal & Status:** what we are building/fixing, what is done, what remains.
   - **Key Files & Decisions:** only files and design choices needed to continue without re-reading the whole history.
   - **Next Concrete Step:** the exact first action for the fresh chat.
   - **Telemetry:** source conversation ID, model, context `%` at handoff.
3. Ask the user (unless they already explicitly asked to open a new chat immediately) whether to open a new chat with this handoff right now.
4. To launch the fresh conversation with the handoff automatically pre-loaded via `ConversationService`:

```powershell
node "$env:USERPROFILE\.gemini\config\plugins\context-mon\scripts\cli.js" handoff --file "<Artifact Directory Path>/HANDOFF.md" --title "<Short Handoff Title>" --open-chat
```

If the sandbox blocks the local HTTP call to `ConversationService`, rerun only that command with `BypassSandbox: true`. When created, return a clickable link `[<Title>](conversation://<new-conversation-id>)` and a link to `HANDOFF.md`.

## 3. View or Tune Thresholds (`config.json`)

Show active configuration and user config path:

```powershell
node "$env:USERPROFILE\.gemini\config\plugins\context-mon\scripts\cli.js" config
```

Initialize an editable user config file (if one does not exist yet):

```powershell
node "$env:USERPROFILE\.gemini\config\plugins\context-mon\scripts\cli.js" config --init
```

Key editable settings:
- `thresholds.warnPercent` (default `25`), `thresholds.criticalPercent` (default `30`), `thresholds.hysteresisPercent` (default `3`).
- `detectors.heavyStepTokens` (default `10000`), `detectors.errorLoopCount` (default `3`), `detectors.cacheMissDropBelow` (default `0.2`).
- `notifications`: `chatBanner`, `windowsToast`, `modelHintAtWarn`, `modelHintAtCritical`, `modelHintOnErrorLoop`.
- `fileGuard`: `enabled` (default `true`), `enforceReadLimit` (default `true`, clamps `read_file` via `PreToolUse` to `maxReadTokens`), `autoSplit` (default `false`; when `true`, instructs the model to run `/modular-split` after editing/creating oversized workspace files), `maxFileTokens` (default `3500`), `maxReadTokens` (default `3500`), `excludePatterns`. Run `node "$env:USERPROFILE\.gemini\config\plugins\context-mon\scripts\cli.js" scan --dir "."` to list oversized files.
- `costTracking.enabled` (default `true`) and `costTracking.modelPricing`: official/custom API pricing (`input`, `cacheRead`, `output` per 1M tokens). Run `node "$env:USERPROFILE\.gemini\config\plugins\context-mon\scripts\cli.js" usage` for API-equivalent spend across session / 5h / today / 7d / 30d.
- `modelWindows`: passport context window sizes by model name or prefix.
