import { createHash } from 'node:crypto';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const LIB_DIR = resolvePath(__dirname, '../../lib');
const require = createRequire(import.meta.url);

let cachedLibSig = '';
let cachedLibs = null;
let cachedUsageScan = null;
const USAGE_SCAN_TTL_MS = 10000;

function fileSig(filePath) {
  if (!filePath) return 'none';
  try {
    const st = statSync(filePath);
    return `${st.size}:${Math.floor(st.mtimeMs)}`;
  } catch {
    return 'missing';
  }
}

function getUiVersion() {
  return createHash('sha256')
    .update(
      ['index.html', 'styles.css', 'app.js']
        .map((f) => fileSig(join(__dirname, f)))
        .join('|')
    )
    .digest('hex')
    .slice(0, 12);
}

function loadLibsFresh() {
  const libFiles = ['config.js', 'transcript.js', 'state.js', 'notify.js', 'format.js', 'handoff.js', 'usage.js'];
  const sig = libFiles.map((f) => fileSig(join(LIB_DIR, f))).join('|');
  if (cachedLibs && sig === cachedLibSig) return cachedLibs;

  for (const f of libFiles) {
    try {
      const resolved = require.resolve(join(LIB_DIR, f));
      delete require.cache[resolved];
    } catch {
      // ignore
    }
  }

  cachedLibs = {
    configMod: require(join(LIB_DIR, 'config.js')),
    transcriptMod: require(join(LIB_DIR, 'transcript.js')),
    stateMod: require(join(LIB_DIR, 'state.js')),
    notifyMod: require(join(LIB_DIR, 'notify.js')),
    handoffMod: require(join(LIB_DIR, 'handoff.js')),
    usageMod: require(join(LIB_DIR, 'usage.js')),
  };
  cachedLibSig = sig;
  cachedUsageScan = null;
  return cachedLibs;
}

const SAFE_CONV_RE = /^[a-zA-Z0-9_-]{4,128}$/;

export function isValidConversationId(id) {
  return typeof id === 'string' && SAFE_CONV_RE.test(id);
}

function safeReaddir(dir) {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

export function resolveAppDataDirs(env = process.env) {
  const override = env.ANTIGRAVITY_SIDECAR_APP_DATA_DIR;
  if (override) {
    const clean = override.trim();
    if (clean === override && isAbsolute(clean) && existsSync(join(clean, 'brain'))) {
      return [resolvePath(clean)];
    }
    return [];
  }

  const dataDir = env.ANTIGRAVITY_EXECUTABLE_DATA_DIR;
  if (dataDir) {
    for (let d = dataDir; d !== dirname(d); d = dirname(d)) {
      if (basename(d) !== 'sidecar_data') continue;
      const appData = dirname(d);
      return existsSync(join(appData, 'brain')) ? [appData] : [];
    }
  }

  const root = join(homedir(), '.gemini');
  const preferred = ['antigravity', 'antigravity-ide', 'antigravity-cli'];
  const discovered = new Set();
  for (const name of preferred) {
    const candidate = join(root, name);
    if (existsSync(join(candidate, 'brain'))) discovered.add(candidate);
  }
  for (const name of safeReaddir(root).sort()) {
    const candidate = join(root, name);
    if (existsSync(join(candidate, 'brain'))) discovered.add(candidate);
  }
  return Array.from(discovered);
}

export function locateConversationFiles(conversationId, env = process.env) {
  const appDataDirs = resolveAppDataDirs(env);

  if (isValidConversationId(conversationId)) {
    for (const appData of appDataDirs) {
      const artifactDir = join(appData, 'brain', conversationId);
      const transcriptPath = join(artifactDir, '.system_generated', 'logs', 'transcript.jsonl');
      if (existsSync(transcriptPath) || existsSync(artifactDir)) {
        return { conversationId, artifactDir, transcriptPath, appData };
      }
    }
    if (appDataDirs.length > 0) {
      const artifactDir = join(appDataDirs[0], 'brain', conversationId);
      const transcriptPath = join(artifactDir, '.system_generated', 'logs', 'transcript.jsonl');
      return { conversationId, artifactDir, transcriptPath, appData: appDataDirs[0] };
    }
  }

  // Fallback for standalone mode without conversationId: pick most recently updated transcript
  let newest = null;
  for (const appData of appDataDirs) {
    const brainRoot = join(appData, 'brain');
    for (const entry of safeReaddir(brainRoot)) {
      if (!isValidConversationId(entry)) continue;
      const artifactDir = join(brainRoot, entry);
      const transcriptPath = join(artifactDir, '.system_generated', 'logs', 'transcript.jsonl');
      try {
        const st = statSync(transcriptPath);
        if (st.isFile() && (!newest || st.mtimeMs > newest.mtimeMs)) {
          newest = { conversationId: entry, artifactDir, transcriptPath, appData, mtimeMs: st.mtimeMs };
        }
      } catch {
        // skip directories without transcript
      }
    }
  }

  return newest || { conversationId: conversationId || '', artifactDir: '', transcriptPath: '', appData: '' };
}

export function getStatusSnapshot({ conversationId = '', etag = '', env = process.env } = {}) {
  const { configMod, transcriptMod, stateMod, usageMod } = loadLibsFresh();
  const config = configMod.loadConfig(env);
  const located = locateConversationFiles(conversationId, env);
  const statePath = stateMod.getStateFilePath({
    artifactDirectoryPath: located.artifactDir,
    conversationId: located.conversationId,
    pluginDataDir: env.PLUGIN_DATA,
  });
  const uiVersion = getUiVersion();

  const sigInput = [
    located.conversationId,
    uiVersion,
    cachedLibSig,
    fileSig(located.transcriptPath),
    fileSig(statePath),
    fileSig(config._meta.userConfigPath),
  ].join('|');
  const nextEtag = createHash('sha256').update(sigInput).digest('hex').slice(0, 24);

  if (etag && etag === nextEtag) {
    return { unchanged: true, etag: nextEtag, uiVersion, conversationId: located.conversationId };
  }

  const metrics = transcriptMod.analyzeTranscriptFile(located.transcriptPath, config);
  const state = stateMod.loadState(statePath, located.conversationId);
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

export function updatePanelConfig(body = {}, env = process.env) {
  const patch = {};

  if (body.thresholds && typeof body.thresholds === 'object') {
    patch.thresholds = {};
    const warn = Number(body.thresholds.warnPercent);
    const crit = Number(body.thresholds.criticalPercent);
    const hyst = Number(body.thresholds.hysteresisPercent);
    if (Number.isFinite(warn) && warn >= 1 && warn <= 95) patch.thresholds.warnPercent = warn;
    if (Number.isFinite(crit) && crit >= 1 && crit <= 99) patch.thresholds.criticalPercent = crit;
    if (Number.isFinite(hyst) && hyst >= 0 && hyst <= 20) patch.thresholds.hysteresisPercent = hyst;
  }

  if (body.detectors && typeof body.detectors === 'object') {
    patch.detectors = {};
    const heavy = Number(body.detectors.heavyStepTokens);
    const errLoop = Number(body.detectors.errorLoopCount);
    const cmMin = Number(body.detectors.cacheMissMinContext);
    const cmDrop = Number(body.detectors.cacheMissDropBelow);
    if (Number.isFinite(heavy) && heavy >= 1000) patch.detectors.heavyStepTokens = Math.round(heavy);
    if (Number.isFinite(errLoop) && errLoop >= 1 && errLoop <= 20) patch.detectors.errorLoopCount = Math.round(errLoop);
    if (Number.isFinite(cmMin) && cmMin >= 1000) patch.detectors.cacheMissMinContext = Math.round(cmMin);
    if (Number.isFinite(cmDrop) && cmDrop >= 0.01 && cmDrop <= 0.95) patch.detectors.cacheMissDropBelow = cmDrop;
  }

  if (body.notifications && typeof body.notifications === 'object') {
    patch.notifications = {};
    for (const k of ['chatBanner', 'windowsToast', 'modelHintAtWarn', 'modelHintAtCritical', 'modelHintOnErrorLoop']) {
      if (typeof body.notifications[k] === 'boolean') {
        patch.notifications[k] = body.notifications[k];
      }
    }
  }

  const { configMod } = loadLibsFresh();

  if (typeof body.deleteModelPricingKey === 'string' && body.deleteModelPricingKey.trim()) {
    const keyToDelete = body.deleteModelPricingKey.trim();
    const res = configMod.deleteUserModelPricing(keyToDelete, env);
    cachedUsageScan = null;
    return {
      ok: true,
      userConfigPath: res.path,
      config: {
        thresholds: res.config.thresholds,
        detectors: res.config.detectors,
        notifications: res.config.notifications,
        costTracking: res.config.costTracking,
        userModelPricingKeys: res.config._meta.userModelPricingKeys || [],
        modelWindows: res.config.modelWindows,
      },
    };
  }

  if (body.costTracking && typeof body.costTracking === 'object') {
    patch.costTracking = {};
    if (typeof body.costTracking.enabled === 'boolean') {
      patch.costTracking.enabled = body.costTracking.enabled;
    }
    if (body.costTracking.modelPricing && typeof body.costTracking.modelPricing === 'object') {
      const cleanedPricing = {};
      for (const [rawKey, rawVal] of Object.entries(body.costTracking.modelPricing)) {
        const key = String(rawKey || '').trim();
        if (!key) continue;
        if (rawVal === null || rawVal === false) {
          cleanedPricing[key] = null;
          continue;
        }
        if (rawVal && typeof rawVal === 'object') {
          const input = Number(rawVal.input);
          const output = Number(rawVal.output);
          const cacheRead = rawVal.cacheRead !== undefined ? Number(rawVal.cacheRead) : input;
          if (
            Number.isFinite(input) &&
            input >= 0 &&
            Number.isFinite(output) &&
            output >= 0 &&
            Number.isFinite(cacheRead) &&
            cacheRead >= 0
          ) {
            cleanedPricing[key] = { input, cacheRead, output };
          }
        }
      }
      if (Object.keys(cleanedPricing).length > 0) {
        patch.costTracking.modelPricing = cleanedPricing;
      }
    }
  }

  const saved = configMod.saveUserConfig(patch, env);
  cachedUsageScan = null;
  return {
    ok: true,
    userConfigPath: saved.path,
    config: {
      thresholds: saved.config.thresholds,
      detectors: saved.config.detectors,
      notifications: saved.config.notifications,
      costTracking: saved.config.costTracking,
      userModelPricingKeys: saved.config._meta.userModelPricingKeys || [],
      modelWindows: saved.config.modelWindows,
    },
  };
}

export async function runPanelHandoff({
  conversationId = '',
  title = 'Session Handoff',
  notes = '',
  openChat = false,
  env = process.env,
} = {}) {
  const { configMod, transcriptMod, handoffMod } = loadLibsFresh();
  const config = configMod.loadConfig(env);
  const located = locateConversationFiles(conversationId, env);
  const metrics = transcriptMod.analyzeTranscriptFile(located.transcriptPath, config);

  const content = handoffMod.buildHandoffTemplate(metrics, {
    conversationId: located.conversationId,
    title,
    notes,
  });

  const outPath = join(located.artifactDir || homedir(), 'HANDOFF.md');
  handoffMod.writeHandoffFile(outPath, content);

  if (!openChat) {
    return { ok: true, handoffPath: outPath, openedChat: false };
  }

  const created = await handoffMod.createHandoffConversation({
    handoffPath: outPath,
    handoffContent: content,
    title: title || 'Session Handoff',
    env,
  });
  const newConversationId = created?.conversation?.id || created?.id || '';
  return {
    ok: true,
    handoffPath: outPath,
    openedChat: true,
    newConversationId,
  };
}

export function triggerTestToast() {
  const { notifyMod } = loadLibsFresh();
  const sent = notifyMod.sendWindowsToast(
    'Context Monitor — тест уведомления',
    'Боковая панель и Windows Toast работают корректно.'
  );
  return { ok: sent };
}
