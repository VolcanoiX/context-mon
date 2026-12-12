#!/usr/bin/env node
'use strict';

const { loadConfig } = require('../lib/config');
const { getStateFilePath, loadState, saveState } = require('../lib/state');
const { evaluateReadFileGuard } = require('../lib/file-guard');
const { recordFileGuardEvent } = require('../lib/detectors');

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
    process.stdout.write('{"decision":"allow"}');
    return;
  }

  let input;
  try {
    input = raw.trim() ? JSON.parse(raw) : {};
  } catch {
    process.stdout.write('{"decision":"allow"}');
    return;
  }

  const toolName = String(input.toolCall?.name || '').toLowerCase();
  if (toolName !== 'read_file' && toolName !== 'view_file') {
    process.stdout.write('{"decision":"allow"}');
    return;
  }

  const config = loadConfig(process.env);
  const workspacePaths = Array.isArray(input.workspacePaths) ? input.workspacePaths : [];
  const guard = evaluateReadFileGuard(input.toolCall?.args || {}, config, workspacePaths);

  if (guard.action === 'allow') {
    process.stdout.write('{"decision":"allow"}');
    return;
  }

  // Record event in conversation state so PreInvocation can display a compact 0-token banner
  try {
    const statePath = getStateFilePath({
      artifactDirectoryPath: input.artifactDirectoryPath,
      conversationId: input.conversationId,
      pluginDataDir: process.env.PLUGIN_DATA,
    });
    if (statePath && guard.stats) {
      const state = loadState(statePath, input.conversationId || '');
      const { nextState, changed } = recordFileGuardEvent(
        state,
        {
          kind: guard.action === 'deny' ? 'read_denied' : 'read_clamped',
          toolName,
          filePath: guard.stats.filePath,
          relPath: guard.stats.relPath,
          startLine: guard.stats.startLine,
          safeEndLine: guard.stats.safeEndLine,
          sliceTokens: guard.stats.sliceTokens,
          estimatedTokens: guard.stats.estimatedTotalTokens,
          lines: guard.stats.estimatedTotalLines,
          maxReadTokens: guard.stats.maxReadTokens,
          maxFileTokens: guard.stats.maxFileTokens,
          isCandidate: guard.stats.isCandidate,
        },
        config
      );
      if (changed) {
        saveState(statePath, nextState);
      }
    }
  } catch {
    // State persistence errors must never block tool guard result
  }

  if (guard.action === 'deny') {
    process.stdout.write(
      JSON.stringify({
        decision: 'deny',
        reason: guard.reason,
      })
    );
    return;
  }

  process.stdout.write(
    JSON.stringify({
      decision: 'allow',
      overwrite: guard.overwrite,
    })
  );
}

main().catch(() => {
  process.stdout.write('{"decision":"allow"}');
});
