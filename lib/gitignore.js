'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * Compile a single gitignore glob pattern (without leading `!` or trailing `/`)
 * into a RegExp matching a forward-slash relative path.
 */
function compileGitignoreRegex(pattern, anchored) {
  let out = '';
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i];
    if (ch === '\\' && i + 1 < pattern.length) {
      out += pattern[i + 1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      i += 2;
      continue;
    }
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        const prevSlash = i === 0 || pattern[i - 1] === '/';
        const nextSlash = pattern[i + 2] === '/';
        if (prevSlash && nextSlash) {
          out += '(?:.*/)?';
          i += 3;
          continue;
        }
        out += '.*';
        i += 2;
        continue;
      }
      out += '[^/]*';
      i++;
      continue;
    }
    if (ch === '?') {
      out += '[^/]';
      i++;
      continue;
    }
    if (ch === '[') {
      const closeIdx = pattern.indexOf(']', i + 1);
      if (closeIdx > i + 1) {
        let cls = pattern.slice(i + 1, closeIdx);
        if (cls.startsWith('!')) cls = '^' + cls.slice(1);
        out += `[${cls}]`;
        i = closeIdx + 1;
        continue;
      }
    }
    out += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    i++;
  }

  const flags = process.platform === 'win32' ? 'i' : '';
  if (anchored) {
    return new RegExp(`^${out}$`, flags);
  }
  return new RegExp(`(?:^|/)${out}$`, flags);
}

/**
 * Parse .gitignore text into ordered rule objects scoped to `baseRelDir` ('' for repo root).
 */
function parseGitignore(content, baseRelDir = '') {
  if (!content || typeof content !== 'string') return [];
  const normBase = String(baseRelDir || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const rules = [];

  for (const rawLine of content.split(/\r?\n/)) {
    // Strip unescaped trailing spaces
    const line = rawLine.replace(/(?<!\\)[ \t]+$/, '');
    if (!line || line.startsWith('#')) continue;

    let pattern = line;
    let negated = false;
    if (pattern.startsWith('!')) {
      negated = true;
      pattern = pattern.slice(1);
    } else if (pattern.startsWith('\\#') || pattern.startsWith('\\!')) {
      pattern = pattern.slice(1);
    }

    if (!pattern) continue;

    let dirOnly = false;
    if (pattern.endsWith('/') && !pattern.endsWith('\\/')) {
      dirOnly = true;
      pattern = pattern.slice(0, -1);
    }
    if (!pattern) continue;

    const hadLeadingSlash = pattern.startsWith('/');
    if (hadLeadingSlash) {
      pattern = pattern.slice(1);
    }
    const anchored = hadLeadingSlash || pattern.includes('/');

    try {
      const regex = compileGitignoreRegex(pattern, anchored);
      rules.push({ baseRelDir: normBase, negated, dirOnly, regex });
    } catch {
      // Ignore malformed patterns gracefully
    }
  }

  return rules;
}

/**
 * Load `.gitignore` from a directory if present. Returns [] if absent or unreadable.
 */
function loadGitignoreRules(dirPath, baseRelDir = '') {
  try {
    const giPath = path.join(dirPath, '.gitignore');
    if (!fs.existsSync(giPath)) return [];
    const st = fs.statSync(giPath);
    if (!st.isFile() || st.size > 512 * 1024) return [];
    return parseGitignore(fs.readFileSync(giPath, 'utf8'), baseRelDir);
  } catch {
    return [];
  }
}

/**
 * Evaluate a relative path (forward slashes, relative to scan root) against stacked gitignore rules.
 */
function isIgnoredByGitignoreRules(relPath, isDir, rules) {
  if (!relPath || !Array.isArray(rules) || rules.length === 0) return false;
  const norm = String(relPath).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!norm) return false;

  let ignored = false;
  for (const rule of rules) {
    if (rule.dirOnly && !isDir) continue;

    let target = norm;
    if (rule.baseRelDir) {
      const prefix = `${rule.baseRelDir}/`;
      const normLower = process.platform === 'win32' ? norm.toLowerCase() : norm;
      const prefLower = process.platform === 'win32' ? prefix.toLowerCase() : prefix;
      if (!normLower.startsWith(prefLower)) continue;
      target = norm.slice(prefix.length);
    }

    if (rule.regex.test(target)) {
      ignored = !rule.negated;
    }
  }
  return ignored;
}

/**
 * Check if an absolute file path is ignored by any `.gitignore` along the ancestor chain
 * inside `workspaceRoot`.
 */
function isPathGitignoredInWorkspace(filePath, workspaceRoot) {
  if (!filePath || !workspaceRoot) return false;
  const resolvedRoot = path.resolve(workspaceRoot);
  const resolvedFile = path.resolve(filePath);
  const rel = path.relative(resolvedRoot, resolvedFile).replace(/\\/g, '/');
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;

  const segments = rel.split('/').filter(Boolean);
  if (segments.length === 0) return false;

  // Collect rules from root down through each parent directory, checking directory ignores as we descend
  const stackedRules = [];
  let curDir = resolvedRoot;
  let curBase = '';

  for (let i = 0; i < segments.length; i++) {
    const newRules = loadGitignoreRules(curDir, curBase);
    if (newRules.length > 0) {
      stackedRules.push(...newRules);
    }

    const prefixPath = segments.slice(0, i + 1).join('/');
    const isLast = i === segments.length - 1;
    if (stackedRules.length > 0 && isIgnoredByGitignoreRules(prefixPath, !isLast, stackedRules)) {
      return true;
    }

    if (!isLast) {
      curDir = path.join(curDir, segments[i]);
      curBase = prefixPath;
    }
  }

  return false;
}

module.exports = {
  parseGitignore,
  loadGitignoreRules,
  isIgnoredByGitignoreRules,
  isPathGitignoredInWorkspace,
};
