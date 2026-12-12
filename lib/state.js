'use strict';

const fs = require('node:fs');
const path = require('node:path');

function getStateFilePath({ artifactDirectoryPath, conversationId, pluginDataDir }) {
  if (artifactDirectoryPath) {
    return path.join(artifactDirectoryPath, 'scratch', '.context_mon_state.json');
  }
  if (pluginDataDir && conversationId) {
    const safeId = String(conversationId).replace(/[^a-zA-Z0-9_-]/g, '_');
    return path.join(pluginDataDir, 'state', `${safeId}.json`);
  }
  return null;
}

function createEmptyState(conversationId = '') {
  return {
    conversationId,
    triggeredThresholds: [],
    lastEvaluatedStepIndex: -1,
    lastHeavyAlertStepIndex: -1,
    lastCacheMissStepIndex: -1,
    errorStreak: {
      toolName: '',
      errorKey: '',
      count: 0,
      alertedAtCount: 0,
      lastError: '',
      updatedAt: null,
    },
    fileGuard: {
      pendingEvents: [],
      notifiedFiles: {},
    },
    updatedAt: null,
  };
}

function loadState(stateFilePath, conversationId = '') {
  const empty = createEmptyState(conversationId);
  if (!stateFilePath || !fs.existsSync(stateFilePath)) {
    return empty;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(stateFilePath, 'utf8'));
    if (conversationId && parsed.conversationId && parsed.conversationId !== conversationId) {
      return empty;
    }
    return {
      ...empty,
      ...parsed,
      triggeredThresholds: Array.isArray(parsed.triggeredThresholds)
        ? parsed.triggeredThresholds
        : [],
      errorStreak: {
        ...empty.errorStreak,
        ...(parsed.errorStreak || {}),
      },
      fileGuard: {
        pendingEvents: Array.isArray(parsed.fileGuard?.pendingEvents)
          ? parsed.fileGuard.pendingEvents
          : [],
        notifiedFiles:
          parsed.fileGuard?.notifiedFiles && typeof parsed.fileGuard.notifiedFiles === 'object'
            ? { ...parsed.fileGuard.notifiedFiles }
            : {},
      },
    };
  } catch {
    return empty;
  }
}

function saveState(stateFilePath, state) {
  if (!stateFilePath) return false;
  try {
    const dir = path.dirname(stateFilePath);
    fs.mkdirSync(dir, { recursive: true });
    const payload = {
      ...state,
      updatedAt: new Date().toISOString(),
    };
    const tmpPath = `${stateFilePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmpPath, stateFilePath);
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  getStateFilePath,
  createEmptyState,
  loadState,
  saveState,
};
