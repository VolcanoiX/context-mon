'use strict';

const path = require('node:path');
const { isPathGitignoredInWorkspace } = require('./gitignore');

const DEFAULT_EXCLUDE_PATTERNS = [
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
];

const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.avif', '.tiff',
  '.pdf', '.mp3', '.mp4', '.wav', '.ogg', '.webm', '.mov', '.avi', '.mkv', '.flac',
  '.zip', '.tar', '.gz', '.tgz', '.7z', '.rar', '.bz2', '.xz',
  '.exe', '.dll', '.so', '.dylib', '.wasm', '.bin', '.obj', '.o', '.a', '.lib',
  '.ttf', '.otf', '.woff', '.woff2', '.eot',
  '.db', '.sqlite', '.sqlite3', '.parquet', '.pyc', '.class', '.jar',
]);

function getFileGuardConfig(config) {
  const raw = (config && config.fileGuard) || {};
  const maxFileTokens = Math.max(500, Number(raw.maxFileTokens ?? 3500) || 3500);
  const maxReadTokens = Math.max(500, Number(raw.maxReadTokens ?? maxFileTokens) || 3500);
  const excludePatterns = Array.isArray(raw.excludePatterns) && raw.excludePatterns.length > 0
    ? raw.excludePatterns.map((p) => String(p).trim()).filter(Boolean)
    : DEFAULT_EXCLUDE_PATTERNS;

  return {
    enabled: raw.enabled !== false,
    enforceReadLimit: raw.enforceReadLimit !== false,
    autoSplit: Boolean(raw.autoSplit),
    maxFileTokens,
    maxReadTokens,
    excludePatterns,
  };
}

/**
 * Estimate token count for a string, accounting for ASCII code vs non-ASCII (e.g. Cyrillic/CJK).
 */
function estimateTokens(text) {
  if (!text) return 0;
  let ascii = 0;
  let nonAscii = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) <= 0x7f) {
      ascii++;
    } else {
      nonAscii++;
    }
  }
  return Math.ceil(ascii / 3.8 + nonAscii / 1.5);
}

function isBinaryExtension(filePath) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  return Boolean(ext && BINARY_EXTENSIONS.has(ext));
}

function normalizePathKey(filePath) {
  if (!filePath) return '';
  const resolved = path.resolve(String(filePath));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isInsideWorkspace(filePath, workspacePaths) {
  if (!filePath || !Array.isArray(workspacePaths) || workspacePaths.length === 0) {
    return false;
  }
  const target = normalizePathKey(filePath);
  for (const ws of workspacePaths) {
    if (!ws) continue;
    const base = normalizePathKey(ws);
    if (target === base) return true;
    const rel = path.relative(base, target);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      return true;
    }
  }
  return false;
}

function toDisplayRelativePath(filePath, workspacePaths) {
  if (!filePath) return '';
  const resolved = path.resolve(String(filePath));
  if (Array.isArray(workspacePaths)) {
    for (const ws of workspacePaths) {
      if (!ws) continue;
      if (isInsideWorkspace(resolved, [ws])) {
        const rel = path.relative(path.resolve(ws), resolved);
        if (rel) return rel.replace(/\\/g, '/');
      }
    }
  }
  return path.basename(resolved);
}

function globToRegex(pattern) {
  const escaped = String(pattern)
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`, 'i');
}

function isExcludedPath(filePath, excludePatterns = DEFAULT_EXCLUDE_PATTERNS) {
  if (!filePath) return true;
  const normalized = String(filePath).replace(/\\/g, '/');
  const segments = normalized.split('/').filter(Boolean);
  const baseName = segments[segments.length - 1] || '';

  for (const rawPattern of excludePatterns) {
    const pattern = String(rawPattern || '').trim().replace(/\\/g, '/');
    if (!pattern) continue;

    if (pattern.includes('*') || pattern.includes('?')) {
      const re = globToRegex(pattern);
      if (re.test(baseName) || re.test(normalized)) {
        return true;
      }
      if (segments.some((seg) => re.test(seg))) {
        return true;
      }
    } else {
      const lowerPat = pattern.toLowerCase();
      if (baseName.toLowerCase() === lowerPat) return true;
      if (segments.some((seg) => seg.toLowerCase() === lowerPat)) return true;
    }
  }
  return false;
}

function isRefactorCandidate(filePath, workspacePaths, config) {
  if (!filePath) return false;
  if (isBinaryExtension(filePath)) return false;
  const fg = getFileGuardConfig(config);
  if (isExcludedPath(filePath, fg.excludePatterns)) return false;
  if (Array.isArray(workspacePaths) && workspacePaths.length > 0) {
    if (!isInsideWorkspace(filePath, workspacePaths)) return false;
    for (const ws of workspacePaths) {
      if (ws && isInsideWorkspace(filePath, [ws])) {
        if (isPathGitignoredInWorkspace(filePath, ws)) return false;
        break;
      }
    }
  }
  return true;
}

/**
 * Extract target file path from common Antigravity file tool arguments.
 */
function extractToolFilePath(args) {
  if (!args || typeof args !== 'object') return '';
  const raw =
    args.Path ||
    args.path ||
    args.TargetFile ||
    args.AbsolutePath ||
    args.filePath ||
    '';
  return typeof raw === 'string' ? raw.trim() : '';
}

module.exports = {
  DEFAULT_EXCLUDE_PATTERNS,
  BINARY_EXTENSIONS,
  getFileGuardConfig,
  estimateTokens,
  isBinaryExtension,
  normalizePathKey,
  isInsideWorkspace,
  toDisplayRelativePath,
  globToRegex,
  isExcludedPath,
  isRefactorCandidate,
  extractToolFilePath,
};
