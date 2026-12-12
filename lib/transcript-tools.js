'use strict';

const path = require('node:path');

/**
 * Clean up protojson-encoded string args in transcript tool_calls,
 * where strings often appear doubly-quoted like "\"C:\\\\foo\\\\bar.js\"".
 */
function cleanArgValue(raw) {
  if (raw === null || raw === undefined) return '';
  let str = String(raw);
  if (str.length >= 2 && str.startsWith('"') && str.endsWith('"')) {
    try {
      const parsed = JSON.parse(str);
      if (typeof parsed === 'string') str = parsed;
    } catch {
      str = str.slice(1, -1);
    }
  }
  return str.trim();
}

/**
 * Extract full untruncated detail for a single tool call.
 */
function describeToolCallFull(tc) {
  const name = tc && tc.name ? String(tc.name) : 'tool';
  const args = (tc && tc.args && typeof tc.args === 'object') ? tc.args : {};

  const pathArg = args.Path || args.path || args.file_path || args.AbsolutePath;
  const cmdArg = args.CommandLine || args.command || args.cmd;
  const queryArg = args.query || args.Query || args.Pattern;
  const urlArg = args.url || args.Url || args.URI;

  if (pathArg) {
    return { name, kind: 'path', detail: cleanArgValue(pathArg) };
  }
  if (cmdArg) {
    return { name, kind: 'command', detail: cleanArgValue(cmdArg).replace(/\s+/g, ' ') };
  }
  if (queryArg) {
    return { name, kind: 'query', detail: cleanArgValue(queryArg).replace(/\s+/g, ' ') };
  }
  if (urlArg) {
    return { name, kind: 'url', detail: cleanArgValue(urlArg) };
  }

  for (const [k, v] of Object.entries(args)) {
    const cleaned = cleanArgValue(v).replace(/\s+/g, ' ');
    if (cleaned) {
      const val = cleaned.length > 160 ? cleaned.slice(0, 157) + '...' : cleaned;
      return { name, kind: 'arg', detail: `${k}: ${val}` };
    }
  }

  return { name, kind: 'none', detail: '' };
}

/**
 * Summarize tool calls from a PLANNER_RESPONSE step into a concise human label.
 */
function summarizeToolCalls(toolCalls) {
  if (!Array.isArray(toolCalls) || toolCalls.length === 0) {
    return 'user / model turn';
  }

  const parts = [];
  for (const tc of toolCalls.slice(0, 3)) {
    const info = describeToolCallFull(tc);
    let short = '';
    if (info.kind === 'path') {
      short = path.basename(info.detail) || info.detail;
    } else if (info.kind === 'command') {
      short = info.detail.length > 36 ? info.detail.slice(0, 33) + '...' : info.detail;
    } else if (info.kind === 'query' || info.kind === 'url') {
      short = info.detail.length > 30 ? info.detail.slice(0, 27) + '...' : info.detail;
    }
    parts.push(short ? `${info.name}(${short})` : info.name);
  }

  if (toolCalls.length > 3) {
    parts.push(`+${toolCalls.length - 3}`);
  }

  return parts.join(', ');
}

/**
 * Extract unique file paths touched across tool_calls in the session.
 */
function extractTouchedFiles(plannerSteps) {
  const seen = new Set();
  for (const step of plannerSteps) {
    if (!Array.isArray(step.toolCalls)) continue;
    for (const tc of step.toolCalls) {
      const args = (tc && tc.args && typeof tc.args === 'object') ? tc.args : {};
      const pathArg = args.Path || args.path || args.file_path || args.AbsolutePath;
      if (pathArg) {
        const cleaned = cleanArgValue(pathArg);
        if (cleaned) seen.add(cleaned);
      }
    }
  }
  return Array.from(seen);
}

module.exports = {
  cleanArgValue,
  describeToolCallFull,
  summarizeToolCalls,
  extractTouchedFiles,
};
