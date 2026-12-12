'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {
  loadGitignoreRules,
  isIgnoredByGitignoreRules,
} = require('./gitignore');
const {
  getFileGuardConfig,
  isBinaryExtension,
  normalizePathKey,
  isExcludedPath,
} = require('./file-guard-paths');

const MAX_SCAN_FILES = 5000;

/**
 * Scan a directory recursively for project files exceeding `fileGuard.maxFileTokens`.
 */
function scanWorkspaceLargeFiles(rootDir, config, { limitTokens, inspectFileSize } = {}) {
  const fg = getFileGuardConfig(config);
  const threshold = Number(limitTokens) > 0 ? Number(limitTokens) : fg.maxFileTokens;
  const resolvedRoot = path.resolve(rootDir || process.cwd());
  const oversized = [];
  let scannedCount = 0;

  function walk(dir, relDir, inheritedRules) {
    if (scannedCount >= MAX_SCAN_FILES) return;
    const localRules = loadGitignoreRules(dir, relDir);
    const activeRules = localRules.length > 0 ? [...inheritedRules, ...localRules] : inheritedRules;

    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (scannedCount >= MAX_SCAN_FILES) return;
      const fullPath = path.join(dir, entry.name);
      const relPath = path.relative(resolvedRoot, fullPath).replace(/\\/g, '/');

      if (isExcludedPath(relPath, fg.excludePatterns)) {
        continue;
      }

      const isDir = entry.isDirectory();
      if (activeRules.length > 0 && isIgnoredByGitignoreRules(relPath, isDir, activeRules)) {
        continue;
      }

      if (isDir) {
        walk(fullPath, relPath, activeRules);
        continue;
      }
      if (!entry.isFile()) continue;
      if (isBinaryExtension(fullPath)) continue;

      scannedCount++;
      const info = inspectFileSize(fullPath, { fastSkipBelowTokens: threshold });
      if (!info || info.fastSkipped) continue;
      if (info.estimatedTokens > threshold) {
        oversized.push({
          filePath: fullPath,
          relPath,
          bytes: info.bytes,
          lines: info.lines,
          estimatedTokens: info.estimatedTokens,
          ratio: Number((info.estimatedTokens / threshold).toFixed(2)),
        });
      }
    }
  }

  walk(resolvedRoot, '', []);
  oversized.sort((a, b) => b.estimatedTokens - a.estimatedTokens);

  return {
    rootDir: resolvedRoot,
    thresholdTokens: threshold,
    scannedCount,
    truncated: scannedCount >= MAX_SCAN_FILES,
    files: oversized,
  };
}

/**
 * Remove a file from fileGuard `notifiedFiles` and `pendingEvents` once it is split, shrunk, or deleted.
 */
function clearFileGuardEntry(state, filePath) {
  const key = normalizePathKey(filePath);
  if (!key || !state || !state.fileGuard) {
    return { nextState: state, changed: false };
  }

  const curNotified = state.fileGuard.notifiedFiles || {};
  const curPending = Array.isArray(state.fileGuard.pendingEvents)
    ? state.fileGuard.pendingEvents
    : [];

  const hadNotified = Object.prototype.hasOwnProperty.call(curNotified, key);
  const nextPending = curPending.filter((ev) => normalizePathKey(ev && ev.filePath) !== key);
  const hadPending = nextPending.length !== curPending.length;

  if (!hadNotified && !hadPending) {
    return { nextState: state, changed: false };
  }

  const nextNotified = { ...curNotified };
  delete nextNotified[key];

  return {
    changed: true,
    nextState: {
      ...state,
      fileGuard: {
        pendingEvents: nextPending,
        notifiedFiles: nextNotified,
      },
    },
  };
}

/**
 * Re-validate tracked fileGuard entries against actual files on disk.
 * Removes deleted, excluded, or shrunk (<= maxFileTokens) files and refreshes live token counts.
 */
function reconcileFileGuardState(state, config, inspectFileSize) {
  if (!state || !state.fileGuard) {
    return { nextState: state, changed: false };
  }

  const fg = getFileGuardConfig(config);
  const curNotified = state.fileGuard.notifiedFiles || {};
  const curPending = Array.isArray(state.fileGuard.pendingEvents)
    ? state.fileGuard.pendingEvents
    : [];

  let changed = false;
  const nextNotified = {};

  for (const [key, entry] of Object.entries(curNotified)) {
    if (!entry || typeof entry !== 'object') {
      changed = true;
      continue;
    }
    const targetPath = entry.filePath || key;
    if (!targetPath || isExcludedPath(targetPath, fg.excludePatterns)) {
      changed = true;
      continue;
    }
    const info = inspectFileSize(targetPath, { fastSkipBelowTokens: fg.maxFileTokens });
    if (!info || info.fastSkipped || info.estimatedTokens <= fg.maxFileTokens) {
      changed = true;
      continue;
    }
    if (Number(entry.lastTokens) !== info.estimatedTokens) {
      changed = true;
      nextNotified[key] = {
        ...entry,
        lastTokens: info.estimatedTokens,
      };
    } else {
      nextNotified[key] = entry;
    }
  }

  const nextPending = [];
  for (const ev of curPending) {
    const targetPath = ev && ev.filePath;
    if (!targetPath) {
      changed = true;
      continue;
    }
    const limit = ev.kind === 'read_clamped' || ev.kind === 'read_denied'
      ? fg.maxReadTokens
      : fg.maxFileTokens;
    const info = inspectFileSize(targetPath, { fastSkipBelowTokens: limit });
    if (!info || info.fastSkipped || info.estimatedTokens <= limit) {
      changed = true;
      continue;
    }
    nextPending.push(ev);
  }

  if (!changed) {
    return { nextState: state, changed: false };
  }

  return {
    changed: true,
    nextState: {
      ...state,
      fileGuard: {
        pendingEvents: nextPending,
        notifiedFiles: nextNotified,
      },
    },
  };
}

module.exports = {
  scanWorkspaceLargeFiles,
  clearFileGuardEntry,
  reconcileFileGuardState,
};
