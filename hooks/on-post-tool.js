#!/usr/bin/env node
'use strict';

const { loadConfig } = require('../lib/config');
const { getStateFilePath, loadState, saveState } = require('../lib/state');
const { recordToolOutcome, recordFileGuardEvent } = require('../lib/detectors');
const {
  getFileGuardConfig,
  extractToolFilePath,
  isRefactorCandidate,
  toDisplayRelativePath,
  inspectFileSize,
  normalizePathKey,
  clearFileGuardEntry,
} = require('../lib/file-guard');

const EDIT_TOOLS = new Set([
  'write_file',
  'edit_file',
  'write_to_file',
  'replace_file_content',
  'multi_replace_file_content',
]);

const READ_TOOLS = new Set(['read_file', 'view_file']);

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function main() {
  let raw = '';
  try {
    raw = await readStdin();
  } catch {
    process.stdout.write('{}');
    return;
  }

  let input;
  try {
    input = raw.trim() ? JSON.parse(raw) : {};
  } catch {
    process.stdout.write('{}');
    return;
  }

  const error = input.error ? String(input.error).trim() : '';
  const toolName = String((input.toolCall && input.toolCall.name) || '').toLowerCase();

  const statePath = getStateFilePath({
    artifactDirectoryPath: input.artifactDirectoryPath,
    conversationId: input.conversationId,
    pluginDataDir: process.env.PLUGIN_DATA,
  });

  const state = loadState(statePath, input.conversationId || '');
  let nextState = state;
  let dirty = false;

  // 1. Track consecutive tool errors (or reset active streak on success)
  if (error || (state.errorStreak && state.errorStreak.count > 0)) {
    nextState = recordToolOutcome(nextState, { toolName, error });
    dirty = true;
  }

  // 2. Track oversized workspace files after successful write/edit (or read when read-limit is off)
  if (!error && (EDIT_TOOLS.has(toolName) || READ_TOOLS.has(toolName))) {
    const config = loadConfig(process.env);
    const fg = getFileGuardConfig(config);
    const isEdit = EDIT_TOOLS.has(toolName);
    const shouldCheckRead = READ_TOOLS.has(toolName) && !fg.enforceReadLimit;

    if (fg.enabled && (isEdit || shouldCheckRead)) {
      const filePath = extractToolFilePath(input.toolCall?.args || {});
      const workspacePaths = Array.isArray(input.workspacePaths) ? input.workspacePaths : [];

      if (filePath && isRefactorCandidate(filePath, workspacePaths, config)) {
        const info = inspectFileSize(filePath, { fastSkipBelowTokens: fg.maxFileTokens });
        if (info && !info.fastSkipped && info.estimatedTokens > fg.maxFileTokens) {
          const res = recordFileGuardEvent(
            nextState,
            {
              kind: isEdit ? 'edit' : 'read_large',
              toolName,
              filePath,
              relPath: toDisplayRelativePath(filePath, workspacePaths),
              estimatedTokens: info.estimatedTokens,
              lines: info.lines,
              limitTokens: fg.maxFileTokens,
              isCandidate: true,
            },
            config
          );
          if (res.changed) {
            nextState = res.nextState;
            dirty = true;
          } else {
            const key = normalizePathKey(filePath);
            const existing = key && nextState.fileGuard?.notifiedFiles?.[key];
            if (existing && Number(existing.lastTokens) !== info.estimatedTokens) {
              nextState = {
                ...nextState,
                fileGuard: {
                  ...nextState.fileGuard,
                  notifiedFiles: {
                    ...nextState.fileGuard.notifiedFiles,
                    [key]: {
                      ...existing,
                      lastTokens: info.estimatedTokens,
                      filePath,
                      relPath: toDisplayRelativePath(filePath, workspacePaths),
                      updatedAt: new Date().toISOString(),
                    },
                  },
                },
              };
              dirty = true;
            }
          }
        } else if (isEdit) {
          const cleared = clearFileGuardEntry(nextState, filePath);
          if (cleared.changed) {
            nextState = cleared.nextState;
            dirty = true;
          }
        }
      } else if (filePath && isEdit) {
        const cleared = clearFileGuardEntry(nextState, filePath);
        if (cleared.changed) {
          nextState = cleared.nextState;
          dirty = true;
        }
      }
    }
  }

  if (dirty) {
    saveState(statePath, nextState);
  }

  process.stdout.write('{}');
}

main().catch(() => {
  process.stdout.write('{}');
});
