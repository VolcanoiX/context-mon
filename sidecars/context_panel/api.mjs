import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import {
  fileSig,
  getCachedLibSig,
  getUiVersion,
  getUsageCacheEpoch,
  isValidConversationId,
  loadLibsFresh,
  locateConversationFiles,
  resolveAppDataDirs,
} from './api/discovery.mjs';
import {
  runPanelHandoff,
  triggerPanelModularSplit,
  triggerTestToast,
  updatePanelConfig,
} from './api/actions.mjs';

let cachedUsageScan = null;
const USAGE_SCAN_TTL_MS = 10000;

export {
  isValidConversationId,
  resolveAppDataDirs,
  locateConversationFiles,
  updatePanelConfig,
  runPanelHandoff,
  triggerTestToast,
  triggerPanelModularSplit,
};

function computeTrackedFileGuardSig(state, config) {
  const fg = config?.fileGuard || {};
  const parts = [String(fg.enabled !== false), String(fg.maxFileTokens ?? 3500)];
  const tracked = new Set();
  const notified = state?.fileGuard?.notifiedFiles;
  if (notified && typeof notified === 'object') {
    for (const [key, entry] of Object.entries(notified)) {
      const target = (entry && entry.filePath) || key;
      if (target) tracked.add(target);
    }
  }
  const pending = state?.fileGuard?.pendingEvents;
  if (Array.isArray(pending)) {
    for (const ev of pending) {
      if (ev && ev.filePath) tracked.add(ev.filePath);
    }
  }
  for (const fp of Array.from(tracked).sort()) {
    parts.push(`${fp}=${fileSig(fp)}`);
  }
  return parts.join(';');
}

function buildStatusEtag({ located, uiVersion, statePath, config, state }) {
  const sigInput = [
    located.conversationId,
    uiVersion,
    getCachedLibSig(),
    fileSig(located.transcriptPath),
    fileSig(statePath),
    fileSig(config._meta.userConfigPath),
    computeTrackedFileGuardSig(state, config),
  ].join('|');
  return createHash('sha256').update(sigInput).digest('hex').slice(0, 24);
}

export function getStatusSnapshot({ conversationId = '', etag = '', env = process.env } = {}) {
  const { configMod, transcriptMod, stateMod, usageMod, fileGuardMod } = loadLibsFresh();
  const config = configMod.loadConfig(env);
  const located = locateConversationFiles(conversationId, env);
  const statePath = stateMod.getStateFilePath({
    artifactDirectoryPath: located.artifactDir,
    conversationId: located.conversationId,
    pluginDataDir: env.PLUGIN_DATA,
  });
  const uiVersion = getUiVersion();
  let state = stateMod.loadState(statePath, located.conversationId);

  let nextEtag = buildStatusEtag({ located, uiVersion, statePath, config, state });

  if (etag && etag === nextEtag) {
    return { unchanged: true, etag: nextEtag, uiVersion, conversationId: located.conversationId };
  }

  // Re-validate tracked oversized files against live disk sizes so split/deleted files clear immediately
  const reconciled = fileGuardMod.reconcileFileGuardState(state, config);
  if (reconciled.changed) {
    state = reconciled.nextState;
    if (statePath && existsSync(statePath)) {
      stateMod.saveState(statePath, state);
    }
    nextEtag = buildStatusEtag({ located, uiVersion, statePath, config, state });
  }

  const metrics = transcriptMod.analyzeTranscriptFile(located.transcriptPath, config);
  const sessionUsage = usageMod.computeSessionUsage(located.transcriptPath, located.conversationId, config);

  // Compact history series for SVG sparkline (cap to last 60 planner steps)
  const history = (metrics.steps || []).slice(-60).map((s) => ({
    stepIndex: s.stepIndex,
    totalContext: s.totalContext,
    percent: metrics.windowTokens > 0 ? Number(((s.totalContext / metrics.windowTokens) * 100).toFixed(2)) : 0,
    delta: s.delta,
    cacheHitPct: Math.round((s.cacheHitRate || 0) * 100),
    label: s.deltaLabel,
    isCompact: Boolean(s.isCompact),
  }));

  return {
    unchanged: false,
    etag: nextEtag,
    uiVersion,
    conversationId: located.conversationId,
    artifactDir: located.artifactDir,
    hasTranscript: Boolean(located.transcriptPath && existsSync(located.transcriptPath)),
    metrics: {
      ...metrics,
      steps: undefined,
    },
    sessionUsage,
    history,
    state,
    config: {
      thresholds: config.thresholds,
      detectors: config.detectors,
      notifications: config.notifications,
      fileGuard: config.fileGuard,
      costTracking: config.costTracking,
      userModelPricingKeys: config._meta.userModelPricingKeys || [],
      modelWindows: config.modelWindows,
      userConfigPath: config._meta.userConfigPath,
    },
  };
}

export function getUsageSnapshot({ conversationId = '', force = false, env = process.env, nowMs } = {}) {
  const { configMod, usageMod } = loadLibsFresh();
  const config = configMod.loadConfig(env);
  if (config.costTracking?.enabled === false) {
    return {
      enabled: false,
      userConfigPath: config._meta.userConfigPath,
    };
  }

  const located = locateConversationFiles(conversationId, env);
  const appDataDirs = resolveAppDataDirs(env);
  const cacheKey = [
    getUsageCacheEpoch(),
    located.conversationId,
    fileSig(located.transcriptPath),
    fileSig(config._meta.userConfigPath),
    appDataDirs.join(';'),
  ].join('|');

  const now = nowMs ?? Date.now();
  if (
    !force &&
    nowMs === undefined &&
    cachedUsageScan &&
    cachedUsageScan.key === cacheKey &&
    now - cachedUsageScan.at < USAGE_SCAN_TTL_MS
  ) {
    return cachedUsageScan.data;
  }

  const report = usageMod.computeUsageReport({
    currentTranscriptPath: located.transcriptPath,
    currentConversationId: located.conversationId,
    appDataDirs,
    config,
    nowMs: now,
  });

  const data = {
    ...report,
    conversationId: located.conversationId,
    userConfigPath: config._meta.userConfigPath,
    userModelPricingKeys: config._meta.userModelPricingKeys || [],
  };

  if (nowMs === undefined) {
    cachedUsageScan = { key: cacheKey, at: now, data };
  }
  return data;
}
