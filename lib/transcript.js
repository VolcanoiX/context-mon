'use strict';

const fs = require('node:fs');
const { resolveModelWindow } = require('./config');
const {
  cleanArgValue,
  describeToolCallFull,
  summarizeToolCalls,
  extractTouchedFiles,
} = require('./transcript-tools');

/**
 * Parse transcript.jsonl content string into structured context metrics.
 */
function analyzeTranscriptContent(content, config, fallbackModel = '') {
  const lines = content ? content.split(/\r?\n/) : [];
  const plannerSteps = [];
  let totalLines = 0;
  let currentUserTurnIndex = 0;
  let lastCheckpoint = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    totalLines++;

    const isUser = trimmed.includes('"USER_INPUT"');
    const isPlanner = trimmed.includes('"PLANNER_RESPONSE"');
    const isCheckpoint = trimmed.includes('"CHECKPOINT"');
    if (!isUser && !isPlanner && !isCheckpoint) continue;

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

    if (entry.type === 'CHECKPOINT') {
      const cpInput = Number(entry.input_tokens) || 0;
      const cpCache = Number(entry.cache_read_tokens) || 0;
      const cpOutput = Number(entry.output_tokens) || 0;
      const cpTotal = cpInput + cpCache;
      const cpStepIndex = Number.isFinite(Number(entry.step_index))
        ? Number(entry.step_index)
        : totalLines;
      lastCheckpoint = {
        stepIndex: cpStepIndex,
        createdAt: entry.created_at || null,
        inputTokens: cpInput,
        cacheReadTokens: cpCache,
        outputTokens: cpOutput,
        totalContext: cpTotal,
        afterPlannerIdx: plannerSteps.length - 1,
      };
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
      compactedPending: false,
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
        plannerIdx: i,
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

  // Detect a fresh /compact CHECKPOINT recorded after the last PLANNER_RESPONSE
  // so the monitor immediately reflects compaction before the next user message.
  const compactedPending = Boolean(
    lastCheckpoint &&
    lastCheckpoint.afterPlannerIdx === plannerSteps.length - 1 &&
    lastCheckpoint.stepIndex > latest.stepIndex
  );

  let effectiveContext = latest.totalContext;
  let effectiveInputTokens = latest.inputTokens;
  let effectiveCacheReadTokens = latest.cacheReadTokens;
  let effectiveCacheHitRate = latest.cacheHitRate;
  let effectiveStepIndex = latest.stepIndex;
  let effectiveDelta = latest.delta;
  let effectiveDeltaLabel = latest.deltaLabel;
  let preCompactContext = null;

  if (compactedPending) {
    preCompactContext = latest.totalContext;
    const baseSystem = Math.min(plannerSteps[0].totalContext || 20000, 25000);
    const estFromSummary = baseSystem + (lastCheckpoint.outputTokens || 4000);
    const estContext = (lastCheckpoint.totalContext > 0 && lastCheckpoint.totalContext < latest.totalContext * 0.7)
      ? lastCheckpoint.totalContext
      : Math.min(latest.totalContext, estFromSummary);
    effectiveContext = estContext;
    effectiveInputTokens = estContext;
    effectiveCacheReadTokens = 0;
    effectiveCacheHitRate = 0;
    effectiveStepIndex = lastCheckpoint.stepIndex;
    effectiveDelta = estContext - latest.totalContext;
    effectiveDeltaLabel = '/compact (оценка до след. шага)';
    lastCompactIdx = plannerSteps.length;
    plannerSteps.push({
      stepIndex: lastCheckpoint.stepIndex,
      userTurnIndex: currentUserTurnIndex > 0 ? currentUserTurnIndex : latest.userTurnIndex,
      createdAt: lastCheckpoint.createdAt,
      model,
      inputTokens: estContext,
      cacheReadTokens: 0,
      outputTokens: lastCheckpoint.outputTokens || 0,
      totalContext: estContext,
      cacheHitRate: 0,
      toolCalls: [],
      delta: effectiveDelta,
      deltaLabel: effectiveDeltaLabel,
      deltaToolCalls: [],
      isCompact: true,
      isCheckpointEstimate: true,
    });
  }

  const percent = windowTokens > 0 ? Number(((effectiveContext / windowTokens) * 100).toFixed(4)) : 0;

  const warnTokens = Math.round(windowTokens * (warnPct / 100));
  const criticalTokens = Math.round(windowTokens * (criticalPct / 100));
  const remainingToWarn = Math.max(0, warnTokens - effectiveContext);
  const remainingToCritical = Math.max(0, criticalTokens - effectiveContext);
  const remainingToFull = Math.max(0, windowTokens - effectiveContext);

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
  const activeConsumers = compactedPending
    ? []
    : lastCompactIdx >= 0
      ? consumers.filter((c) => c.plannerIdx > lastCompactIdx)
      : consumers;

  const heaviestSteps = activeConsumers
    .slice()
    .sort((a, b) => b.delta - a.delta)
    .slice(0, 20)
    .map(({ plannerIdx, ...rest }) => rest);

  const userTurnCount = Math.max(currentUserTurnIndex, turnGrowthMap.size);

  return {
    hasData: true,
    model,
    windowTokens,
    windowIsEstimated: resolved.isEstimated,
    currentContext: effectiveContext,
    inputTokens: effectiveInputTokens,
    cacheReadTokens: effectiveCacheReadTokens,
    lastOutputTokens: latest.outputTokens,
    totalOutputTokens,
    percent,
    remainingToWarn,
    remainingToCritical,
    remainingToFull,
    nextThresholdPct,
    remainingToNextThreshold,
    cacheHitRate: effectiveCacheHitRate,
    prevCacheHitRate: prev ? prev.cacheHitRate : null,
    prevModel: prev ? prev.model : null,
    stepCount: compactedPending ? plannerSteps.length - 1 : plannerSteps.length,
    userTurnCount,
    totalTranscriptLines: totalLines,
    lastStepIndex: effectiveStepIndex,
    lastDelta: effectiveDelta,
    lastDeltaLabel: effectiveDeltaLabel,
    avgDeltaPerStep,
    avgDeltaPerUserTurn,
    turnsUntilCritical,
    stepsUntilNextThreshold,
    userTurnsUntilNextThreshold,
    compactedRecently: compactedPending || latest.isCompact,
    compactedPending,
    preCompactContext,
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
