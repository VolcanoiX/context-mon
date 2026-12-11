#!/usr/bin/env node
'use strict';

const { getStateFilePath, loadState, saveState } = require('../lib/state');
const { recordToolOutcome } = require('../lib/detectors');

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
  const toolName = (input.toolCall && input.toolCall.name) || '';

  const statePath = getStateFilePath({
    artifactDirectoryPath: input.artifactDirectoryPath,
    conversationId: input.conversationId,
    pluginDataDir: process.env.PLUGIN_DATA,
  });

  const state = loadState(statePath, input.conversationId || '');

  // Fast-path: no error and no active streak -> skip disk write
  if (!error && (!state.errorStreak || state.errorStreak.count === 0)) {
    process.stdout.write('{}');
    return;
  }

  const nextState = recordToolOutcome(state, { toolName, error });
  saveState(statePath, nextState);

  process.stdout.write('{}');
}

main().catch(() => {
  process.stdout.write('{}');
});
