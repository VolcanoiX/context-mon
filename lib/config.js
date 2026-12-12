'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PLUGIN_ROOT = path.resolve(__dirname, '..');
const DEFAULT_CONFIG_PATH = path.join(PLUGIN_ROOT, 'config.default.json');

function readJsonSafe(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function deepMerge(base, override) {
  if (!override || typeof override !== 'object' || Array.isArray(override)) {
    return base;
  }
  const out = { ...base };
  for (const [key, val] of Object.entries(override)) {
    if (
      val &&
      typeof val === 'object' &&
      !Array.isArray(val) &&
      base[key] &&
      typeof base[key] === 'object' &&
      !Array.isArray(base[key])
    ) {
      out[key] = deepMerge(base[key], val);
    } else if (val !== undefined) {
      out[key] = val;
    }
  }
  return out;
}

function getUserConfigPath(env = process.env) {
  if (env.CONTEXT_MON_CONFIG) {
    return env.CONTEXT_MON_CONFIG;
  }
  return path.join(os.homedir(), '.gemini', 'config', 'context-mon.json');
}

function saveUserConfig(partialOrFullConfig, env = process.env) {
  const targetPath = getUserConfigPath(env);
  const existing = readJsonSafe(targetPath) || {};
  const merged = deepMerge(existing, partialOrFullConfig);
  delete merged._meta;
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(merged, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, targetPath);
  return { path: targetPath, config: loadConfig(env) };
}

function deleteUserModelPricing(modelKey, env = process.env) {
  const targetPath = getUserConfigPath(env);
  const existing = readJsonSafe(targetPath) || {};
  if (existing.costTracking && existing.costTracking.modelPricing && Object.prototype.hasOwnProperty.call(existing.costTracking.modelPricing, modelKey)) {
    delete existing.costTracking.modelPricing[modelKey];
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    const tmpPath = `${targetPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(existing, null, 2) + '\n', 'utf8');
    fs.renameSync(tmpPath, targetPath);
  }
  return { path: targetPath, config: loadConfig(env) };
}

function loadConfig(env = process.env) {
  const defaults = readJsonSafe(DEFAULT_CONFIG_PATH) || {
    thresholds: { warnPercent: 25, criticalPercent: 30, hysteresisPercent: 3 },
    detectors: {
      heavyStepTokens: 10000,
      errorLoopCount: 3,
      cacheMissMinContext: 20000,
      cacheMissDropBelow: 0.2,
      cacheMissPrevMin: 0.5,
    },
    notifications: {
      chatBanner: true,
      windowsToast: true,
      modelHintAtWarn: true,
      modelHintAtCritical: true,
      modelHintOnErrorLoop: true,
    },
    fileGuard: {
      enabled: true,
      enforceReadLimit: true,
      autoSplit: false,
      maxFileTokens: 3500,
      maxReadTokens: 3500,
      excludePatterns: [
        'node_modules',
        '.git',
        'dist',
        'build',
        'coverage',
        'package-lock.json',
        'yarn.lock',
        'pnpm-lock.yaml',
        '*.jsonl',
        '*.log',
        '*.min.js',
        '*.min.css',
        '*.map',
        '*.svg',
      ],
    },
    costTracking: {
      enabled: true,
      modelPricing: {},
    },
    modelWindows: { default: 200000 },
  };

  const userConfigPath = getUserConfigPath(env);
  const userOverrides = readJsonSafe(userConfigPath);
  const merged = deepMerge(defaults, userOverrides);

  return {
    ...merged,
    _meta: {
      pluginRoot: PLUGIN_ROOT,
      defaultConfigPath: DEFAULT_CONFIG_PATH,
      userConfigPath,
      hasUserOverrides: Boolean(userOverrides),
      userModelPricingKeys: Object.keys(userOverrides?.costTracking?.modelPricing || {}),
    },
  };
}

/**
 * Resolve passport context window size for a given model name.
 * Uses exact match first, then longest prefix match, then `default`.
 */
function resolveModelWindow(modelName, config) {
  const windows = (config && config.modelWindows) || {};
  const fallback = Number(windows.default) || 200000;

  if (!modelName || typeof modelName !== 'string') {
    return { windowTokens: fallback, matchedKey: 'default', isEstimated: true };
  }

  const normalized = modelName.trim().toLowerCase();
  const entries = Object.entries(windows)
    .filter(([k, v]) => k !== 'default' && Number(v) > 0)
    .map(([k, v]) => [k.toLowerCase(), Number(v)]);

  // 1. Exact match
  for (const [key, tokens] of entries) {
    if (normalized === key) {
      return { windowTokens: tokens, matchedKey: key, isEstimated: false };
    }
  }

  // 2. Longest prefix match (or substring match if prefixed with provider/)
  entries.sort((a, b) => b[0].length - a[0].length);
  for (const [key, tokens] of entries) {
    if (normalized.startsWith(key) || normalized.includes(`/${key}`) || normalized.includes(key)) {
      return { windowTokens: tokens, matchedKey: key, isEstimated: false };
    }
  }

  return { windowTokens: fallback, matchedKey: 'default', isEstimated: true };
}

module.exports = {
  PLUGIN_ROOT,
  DEFAULT_CONFIG_PATH,
  getUserConfigPath,
  loadConfig,
  saveUserConfig,
  deleteUserModelPricing,
  resolveModelWindow,
  deepMerge,
};
