'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { resolveModelWindow } = require('./config');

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

  // Fallback: pick first concise string arg if available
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

/**
 * Parse transcript.jsonl content string into structured context metrics.
 */
function analyzeTranscriptContent(content, config, fallbackModel = '') {
  const lines = content ? content.split(/\r?\n/) : [];
  const plannerSteps = [];
  let totalLines = 0;
  let currentUserTurnIndex = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    totalLines++;

    const isUser = trimmed.includes('"USER_INPUT"');
    const isPlanner = trimmed.includes('"PLANNER_RESPONSE"');
    if (!isUser && !isPlanner) continue;

    let entry;
    try {
      entry = JSON.parse(trimmed);
    } catch {
      continue;
    }

    if (entry.type === 'USER_INPUT') {
      currentUserTurnIndex++;
      continue;
    }

    if (entry.type !== 'PLANNER_RESPONSE') continue;

    const inputTokens = Number(entry.input_tokens) || 0;
    const cacheReadTokens = Number(entry.cache_read_tokens) || 0;
    const outputTokens = Number(entry.output_tokens) || 0;
    const totalContext = inputTokens + cacheReadTokens;

    if (totalContext <= 0 && outputTokens <= 0) continue;

    plannerSteps.push({
      stepIndex: Number.isFinite(Number(entry.step_index)) ? Number(entry.step_index) : plannerSteps.length,
      userTurnIndex: currentUserTurnIndex > 0 ? currentUserTurnIndex : 1,
      createdAt: entry.created_at || null,
      model: entry.model || fallbackModel || '',
      inputTokens,
      cacheReadTokens,
      outputTokens,
      totalContext,
      cacheHitRate: totalContext > 0 ? cacheReadTokens / totalContext : 0,
      toolCalls: Array.isArray(entry.tool_calls) ? entry.tool_calls : [],
    });
  }

  const warnPct = Number(config.thresholds?.warnPercent ?? 25);
  const criticalPct = Number(config.thresholds?.criticalPercent ?? 30);

  if (plannerSteps.length === 0) {
    const resolved = resolveModelWindow(fallbackModel, config);
    const warnTokens = Math.round(resolved.windowTokens * (warnPct / 100));
    const criticalTokens = Math.round(resolved.windowTokens * (criticalPct / 100));
    return {
      hasData: false,
      model: fallbackModel || 'unknown',
      windowTokens: resolved.windowTokens,
      windowIsEstimated: resolved.isEstimated,
      currentContext: 0,
      inputTokens: 0,
      cacheReadTokens: 0,
      lastOutputTokens: 0,
      totalOutputTokens: 0,
      percent: 0,
      remainingToWarn: warnTokens,
      remainingToCritical: criticalTokens,
      remainingToFull: resolved.windowTokens,
      nextThresholdPct: warnPct,
      remainingToNextThreshold: warnTokens,
      cacheHitRate: 0,
      stepCount: 0,
      userTurnCount: currentUserTurnIndex,
      totalTranscriptLines: totalLines,
      lastStepIndex: -1,
      lastDelta: 0,
      lastDeltaLabel: '',
      avgDeltaPerStep: 0,
      avgDeltaPerUserTurn: 0,
      turnsUntilCritical: null,
      stepsUntilNextThreshold: null,
      userTurnsUntilNextThreshold: null,
      compactedRecently: false,
      peakContext: 0,
      heaviestSteps: [],
      touchedFiles: [],
      steps: [],
    };
  }

  // Compute deltas and attribute each delta to the preceding step's tool calls
  let peakContext = 0;
  let totalOutputTokens = 0;
  let lastCompactIdx = -1;
  const consumers = [];

  for (let i = 0; i < plannerSteps.length; i++) {
    const cur = plannerSteps[i];
    totalOutputTokens += cur.outputTokens;
    if (cur.totalContext > peakContext) peakContext = cur.totalContext;

    if (i === 0) {
      cur.delta = cur.totalContext;
      cur.deltaLabel = 'initial prompt + system context';
      cur.deltaToolCalls = [];
      cur.isCompact = false;
    } else {
      const prev = plannerSteps[i - 1];
      cur.delta = cur.totalContext - prev.totalContext;
      cur.deltaLabel = summarizeToolCalls(prev.toolCalls);
      cur.deltaToolCalls = prev.toolCalls.map(describeToolCallFull);
      // Detect /compact when context drops sharply (> 30% reduction and at least 5k tokens)
      cur.isCompact = prev.totalContext > 0 && cur.delta < -5000 && cur.totalContext < prev.totalContext * 0.7;
      if (cur.isCompact) {
        lastCompactIdx = i;
      }
    }

    if (i > 0 && cur.delta > 0) {
      consumers.push({
        stepIndex: cur.stepIndex,
        delta: cur.delta,
        label: cur.deltaLabel,
        toolCalls: cur.deltaToolCalls,
        createdAt: cur.createdAt,
        afterCompact: i > lastCompactIdx,
      });
    }
  }

  const latest = plannerSteps[plannerSteps.length - 1];
  const prev = plannerSteps.length >= 2 ? plannerSteps[plannerSteps.length - 2] : null;
  const model = latest.model || fallbackModel || 'unknown';
  const resolved = resolveModelWindow(model, config);
  const windowTokens = resolved.windowTokens;
  const percent = windowTokens > 0 ? Number(((latest.totalContext / windowTokens) * 100).toFixed(4)) : 0;

  const warnTokens = Math.round(windowTokens * (warnPct / 100));
  const criticalTokens = Math.round(windowTokens * (criticalPct / 100));
  const remainingToWarn = Math.max(0, warnTokens - latest.totalContext);
  const remainingToCritical = Math.max(0, criticalTokens - latest.totalContext);
  const remainingToFull = Math.max(0, windowTokens - latest.totalContext);

  // Next active threshold: warnPercent (25%) first, then criticalPercent (30%) once warn is passed
  const nextThresholdPct = percent < warnPct ? warnPct : criticalPct;
  const remainingToNextThreshold = percent < warnPct ? remainingToWarn : remainingToCritical;

  // Post-compact active slice for growth averages
  const activeSteps = plannerSteps.slice(Math.max(1, lastCompactIdx + 1));

  // Rolling average growth across last 5 positive planner steps
  const recentStepDeltas = activeSteps
    .map((s) => s.delta)
    .filter((d) => d > 0)
    .slice(-5);

  const avgDeltaPerStep = recentStepDeltas.length > 0
    ? Math.round(recentStepDeltas.reduce((a, b) => a + b, 0) / recentStepDeltas.length)
    : 0;

  // Group positive deltas by userTurnIndex to compute average growth per user message
  const turnGrowthMap = new Map();
  for (const s of activeSteps) {
    if (s.delta <= 0) continue;
    const key = s.userTurnIndex || 1;
    turnGrowthMap.set(key, (turnGrowthMap.get(key) || 0) + s.delta);
  }
  const recentUserTurnDeltas = Array.from(turnGrowthMap.values()).slice(-5);
  const avgDeltaPerUserTurn = recentUserTurnDeltas.length > 0
    ? Math.round(recentUserTurnDeltas.reduce((a, b) => a + b, 0) / recentUserTurnDeltas.length)
    : 0;

  function calcRemainingUnits(remaining, avgDelta) {
    if (remaining === 0) return 0;
    if (avgDelta > 0) return Math.max(1, Math.floor(remaining / avgDelta));
    return null;
  }

  const turnsUntilCritical = calcRemainingUnits(remainingToCritical, avgDeltaPerStep);
  const stepsUntilNextThreshold = calcRemainingUnits(remainingToNextThreshold, avgDeltaPerStep);
  const userTurnsUntilNextThreshold = calcRemainingUnits(remainingToNextThreshold, avgDeltaPerUserTurn);

  // Keep up to 20 heaviest steps in the current (post-compact) segment
  const activeConsumers = lastCompactIdx >= 0
    ? consumers.filter((c) => c.afterCompact)
    : consumers;

  const heaviestSteps = activeConsumers
    .slice()
    .sort((a, b) => b.delta - a.delta)
    .slice(0, 20);

  const userTurnCount = Math.max(currentUserTurnIndex, turnGrowthMap.size);

  return {
    hasData: true,
    model,
    windowTokens,
    windowIsEstimated: resolved.isEstimated,
    currentContext: latest.totalContext,
    inputTokens: latest.inputTokens,
    cacheReadTokens: latest.cacheReadTokens,
    lastOutputTokens: latest.outputTokens,
    totalOutputTokens,
    percent,
    remainingToWarn,
    remainingToCritical,
    remainingToFull,
    nextThresholdPct,
    remainingToNextThreshold,
    cacheHitRate: latest.cacheHitRate,
    prevCacheHitRate: prev ? prev.cacheHitRate : null,
    prevModel: prev ? prev.model : null,
    stepCount: plannerSteps.length,
    userTurnCount,
    totalTranscriptLines: totalLines,
    lastStepIndex: latest.stepIndex,
    lastDelta: latest.delta,
    lastDeltaLabel: latest.deltaLabel,
    avgDeltaPerStep,
    avgDeltaPerUserTurn,
    turnsUntilCritical,
    stepsUntilNextThreshold,
    userTurnsUntilNextThreshold,
    compactedRecently: latest.isCompact,
    peakContext,
    heaviestSteps,
    touchedFiles: extractTouchedFiles(plannerSteps),
    steps: plannerSteps,
  };
}

function analyzeTranscriptFile(transcriptPath, config, fallbackModel = '') {
  if (!transcriptPath || !fs.existsSync(transcriptPath)) {
    return analyzeTranscriptContent('', config, fallbackModel);
  }
  const content = fs.readFileSync(transcriptPath, 'utf8');
  return analyzeTranscriptContent(content, config, fallbackModel);
}

module.exports = {
  cleanArgValue,
  describeToolCallFull,
  summarizeToolCalls,
  analyzeTranscriptContent,
  analyzeTranscriptFile,
};
