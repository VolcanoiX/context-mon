#!/usr/bin/env node
'use strict';

const { loadConfig } = require('../lib/config');
const { analyzeTranscriptFile } = require('../lib/transcript');
const { getStateFilePath, loadState, saveState } = require('../lib/state');
const { evaluateDetectors } = require('../lib/detectors');
const { formatHookAlerts } = require('../lib/format');
const { sendWindowsToast } = require('../lib/notify');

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

  const config = loadConfig(process.env);
  const statePath = getStateFilePath({
    artifactDirectoryPath: input.artifactDirectoryPath,
    conversationId: input.conversationId,
    pluginDataDir: process.env.PLUGIN_DATA,
  });

  const state = loadState(statePath, input.conversationId || '');
  const metrics = analyzeTranscriptFile(input.transcriptPath, config, input.modelName || '');

  const { alerts, nextState } = evaluateDetectors(metrics, state, config);

  // Persist state when metrics advanced, pending fileGuard events drained, or alerts fired
  const hadPendingFileGuard = (state.fileGuard?.pendingEvents?.length || 0) > 0;
  if (
    alerts.length > 0 ||
    hadPendingFileGuard ||
    nextState.lastEvaluatedStepIndex !== state.lastEvaluatedStepIndex ||
    nextState.triggeredThresholds.length !== state.triggeredThresholds.length
  ) {
    saveState(statePath, nextState);
  }

  if (alerts.length === 0) {
    process.stdout.write('{}');
    return;
  }

  const formatted = formatHookAlerts(alerts, metrics, config);

  if (config.notifications?.windowsToast && formatted.toastTitle) {
    sendWindowsToast(formatted.toastTitle, formatted.toastBody);
  }

  // Note: Do NOT attach `systemMessage.metadata` (e.g. `metadata.user_markdown`):
  // Antigravity's Go hook runner (`utils.scrubMessage` in proto_utils.go:34) panics with
  // "type mismatch: cannot convert string to message" on any non-empty map<string, string>
  // field in hook output, which drops the entire `injectSteps` payload.
  const hasModelHint = Boolean(formatted.modelSystemMessage);
  if (!hasModelHint) {
    process.stdout.write('{}');
    return;
  }

  const output = {
    injectSteps: [
      {
        systemMessage: {
          systemMessage: formatted.modelSystemMessage,
        },
      },
    ],
  };

  process.stdout.write(JSON.stringify(output));
}

main().catch(() => {
  process.stdout.write('{}');
});
