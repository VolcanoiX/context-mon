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

  // Persist state when metrics advanced or alerts fired
  if (
    alerts.length > 0 ||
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

  const showBanner = Boolean(config.notifications?.chatBanner && formatted.userMarkdown);
  const hasModelHint = Boolean(formatted.modelSystemMessage);

  if (!showBanner && !hasModelHint) {
    process.stdout.write('{}');
    return;
  }

  const stepPayload = {
    systemMessage: formatted.modelSystemMessage || '',
  };
  if (showBanner) {
    stepPayload.metadata = {
      user_markdown: formatted.userMarkdown,
    };
  }

  const output = {
    injectSteps: [
      {
        systemMessage: stepPayload,
      },
    ],
  };

  process.stdout.write(JSON.stringify(output));
}

main().catch(() => {
  process.stdout.write('{}');
});
