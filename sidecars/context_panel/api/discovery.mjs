import { createHash } from 'node:crypto';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PANEL_DIR = resolvePath(__dirname, '..');
const LIB_DIR = resolvePath(__dirname, '../../../lib');
const require = createRequire(import.meta.url);

const LIB_FILES = [
  'config.js',
  'transcript-tools.js',
  'transcript.js',
  'state.js',
  'notify.js',
  'format-cli.js',
  'format.js',
  'handoff.js',
  'usage.js',
  'gitignore.js',
  'file-guard-paths.js',
  'file-guard-scan.js',
  'file-guard.js',
  'detectors.js',
];

const UI_FILES = [
  'index.html',
  'views/overview.html',
  'views/usage.html',
  'views/settings.html',
  'styles/base.css',
  'styles/overview.css',
  'styles/tabs.css',
  'ui/core.js',
  'ui/widgets.js',
  'ui/overview.js',
  'ui/usage.js',
  'ui/settings.js',
  'app.js',
];

let cachedLibSig = '';
let cachedLibs = null;
let usageCacheEpoch = 0;

export function fileSig(filePath) {
  if (!filePath) return 'none';
  try {
    const st = statSync(filePath);
    return `${st.size}:${Math.floor(st.mtimeMs)}`;
  } catch {
    return 'missing';
  }
}

export function getUiVersion() {
  return createHash('sha256')
    .update(UI_FILES.map((f) => fileSig(join(PANEL_DIR, f))).join('|'))
    .digest('hex')
    .slice(0, 12);
}

export function getUsageCacheEpoch() {
  return usageCacheEpoch;
}

export function invalidateUsageCache() {
  usageCacheEpoch++;
}

export function getCachedLibSig() {
  return cachedLibSig;
}

export function loadLibsFresh() {
  const sig = LIB_FILES.map((f) => fileSig(join(LIB_DIR, f))).join('|');
  if (cachedLibs && sig === cachedLibSig) return cachedLibs;

  for (const f of LIB_FILES) {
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
    fileGuardMod: require(join(LIB_DIR, 'file-guard.js')),
  };
  cachedLibSig = sig;
  usageCacheEpoch++;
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
