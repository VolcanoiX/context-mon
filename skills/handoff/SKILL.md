---
name: handoff
description: Create a compact, high-signal HANDOFF.md summary of the current session and immediately open a fresh Antigravity chat with that handoff pre-loaded. Triggered by the /handoff slash command or when the user asks to hand off and transition to a new chat.
---

# Session Handoff (`/handoff`)

When the user runs `/handoff` (optionally followed by extra focus notes or a custom title), immediately execute a complete 1-step Handoff and create a fresh Antigravity conversation — **do not ask for confirmation first**, because invoking `/handoff` explicitly requests creating the handoff and opening the new chat right away.

Resolve the plugin CLI script at `%USERPROFILE%\.gemini\config\plugins\context-mon\scripts\cli.js` (or `../../scripts/cli.js` relative to this `SKILL.md`).

## Procedure

1. **Capture session telemetry** (single fast local command, zero network calls):
   ```powershell
   node "$env:USERPROFILE\.gemini\config\plugins\context-mon\scripts\cli.js" status --json
   ```

2. **Write `<Artifact Directory Path>/HANDOFF.md`** (use `write_file` with `Overwrite: true`, no `ArtifactMetadata` needed unless presenting as an artifact). Keep it compact and high-signal so the new chat starts clean (~1–2% context):
   - **Цель и текущий статус:** what we are building/fixing, what is already completed and verified, what remains.
   - **Ключевые файлы и решения:** only the file paths, architectural choices, and constraints needed to continue without re-reading the old transcript.
   - **Следующий конкретный шаг:** the exact first action for the new chat (incorporating any user note passed after `/handoff`).
   - **Телеметрия:** source conversation ID, active model, context `%` at handoff, and touched files.

3. **Create the new conversation immediately** with the handoff pre-loaded:
   ```powershell
   node "$env:USERPROFILE\.gemini\config\plugins\context-mon\scripts\cli.js" handoff --file "<Artifact Directory Path>/HANDOFF.md" --title "<Short Descriptive Title>" --open-chat
   ```
   - Try sandboxed first; if the sandbox blocks the local HTTP request to `ConversationService`, rerun only this command with `BypassSandbox: true`.
   - Pass a clear, concise Russian or English title matching the user's language (e.g., `Context Monitor — продолжение`).

4. **Reply concisely** in the user's language with:
   - A clickable link to switch straight into the fresh chat: `[<Title>](conversation://<new-conversation-id>)`
   - A clickable link to the saved `[HANDOFF.md](file:///...)`
   - A 1–2 line confirmation of what next step is queued in the new chat.
