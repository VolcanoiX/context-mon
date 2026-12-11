'use strict';

/**
 * Normalize an error message into a stable short key for loop grouping.
 */
function normalizeErrorKey(errorMsg) {
  if (!errorMsg) return '';
  return String(errorMsg)
    .toLowerCase()
    .replace(/\b0x[0-9a-f]+\b/g, '<hex>')
    .replace(/\b\d+\b/g, '<n>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

/**
 * Update tool error streak state from PostToolUse hook input.
 */
function recordToolOutcome(state, { toolName, error }) {
  const next = {
    ...state,
    errorStreak: { ...state.errorStreak },
  };

  if (!error) {
    // Successful tool call resets error streak if it's the same tool or any success breaks consecutive loop
    next.errorStreak = {
      toolName: '',
      errorKey: '',
      count: 0,
      alertedAtCount: 0,
      lastError: '',
      updatedAt: new Date().toISOString(),
    };
    return next;
  }

  const normalizedTool = String(toolName || 'tool');
  const errStr = String(error).trim();
  const errKey = normalizeErrorKey(errStr);

  const sameTool = next.errorStreak.toolName === normalizedTool;
  const sameError = next.errorStreak.errorKey && next.errorStreak.errorKey === errKey;

  if (sameTool || sameError) {
    next.errorStreak.count = (next.errorStreak.count || 0) + 1;
    next.errorStreak.toolName = normalizedTool;
    next.errorStreak.errorKey = errKey;
    next.errorStreak.lastError = errStr.slice(0, 240);
    next.errorStreak.updatedAt = new Date().toISOString();
  } else {
    next.errorStreak = {
      toolName: normalizedTool,
      errorKey: errKey,
      count: 1,
      alertedAtCount: 0,
      lastError: errStr.slice(0, 240),
      updatedAt: new Date().toISOString(),
    };
  }

  return next;
}

/**
 * Evaluate all detectors against current metrics and state.
 * Returns { alerts, nextState } where alerts is an array of structured alert objects.
 */
function evaluateDetectors(metrics, state, config) {
  const alerts = [];
  const nextState = {
    ...state,
    triggeredThresholds: Array.isArray(state.triggeredThresholds)
      ? [...state.triggeredThresholds]
      : [],
    errorStreak: { ...(state.errorStreak || {}) },
  };

  const warnPct = Number(config.thresholds?.warnPercent ?? 25);
  const criticalPct = Number(config.thresholds?.criticalPercent ?? 30);
  const hysteresis = Number(config.thresholds?.hysteresisPercent ?? 3);

  const heavyStepTokens = Number(config.detectors?.heavyStepTokens ?? 10000);
  const errorLoopCount = Number(config.detectors?.errorLoopCount ?? 3);
  const cacheMissMinContext = Number(config.detectors?.cacheMissMinContext ?? 20000);
  const cacheMissDropBelow = Number(config.detectors?.cacheMissDropBelow ?? 0.2);
  const cacheMissPrevMin = Number(config.detectors?.cacheMissPrevMin ?? 0.5);

  if (metrics.hasData) {
    // 1. Auto-reset thresholds if context dropped (e.g., after /compact)
    nextState.triggeredThresholds = nextState.triggeredThresholds.filter((t) => {
      if (metrics.compactedRecently) return false;
      return metrics.percent >= (t - hysteresis);
    });

    // 2. Threshold checks (check critical first so jumping straight from 20% -> 32% fires critical cleanly)
    const triggeredSet = new Set(nextState.triggeredThresholds);

    if (criticalPct > 0 && metrics.percent >= criticalPct && !triggeredSet.has(criticalPct)) {
      triggeredSet.add(criticalPct);
      // Mark warn as already covered too so it doesn't double-fire alongside critical
      if (warnPct > 0 && warnPct < criticalPct) triggeredSet.add(warnPct);
      alerts.push({
        type: 'threshold_critical',
        threshold: criticalPct,
        toast: true,
        modelHint: Boolean(config.notifications?.modelHintAtCritical),
      });
    } else if (warnPct > 0 && metrics.percent >= warnPct && !triggeredSet.has(warnPct)) {
      triggeredSet.add(warnPct);
      alerts.push({
        type: 'threshold_warn',
        threshold: warnPct,
        toast: true,
        modelHint: config.notifications?.modelHintAtWarn !== false,
      });
    }

    nextState.triggeredThresholds = Array.from(triggeredSet).sort((a, b) => a - b);

    // 3. Heavy step detector (once per stepIndex, skipping initial step 0)
    if (
      heavyStepTokens > 0 &&
      metrics.stepCount >= 2 &&
      metrics.lastStepIndex > (nextState.lastHeavyAlertStepIndex ?? -1) &&
      metrics.lastDelta >= heavyStepTokens
    ) {
      nextState.lastHeavyAlertStepIndex = metrics.lastStepIndex;
      alerts.push({
        type: 'heavy_step',
        delta: metrics.lastDelta,
        label: metrics.lastDeltaLabel,
        toast: false,
        modelHint: false,
      });
    }

    // 4. Cache Miss detector (once per stepIndex, same model, not after /compact)
    const sameModel = !metrics.prevModel || metrics.prevModel === metrics.model;
    if (
      metrics.stepCount >= 2 &&
      !metrics.compactedRecently &&
      sameModel &&
      metrics.lastStepIndex > (nextState.lastCacheMissStepIndex ?? -1) &&
      metrics.currentContext >= cacheMissMinContext &&
      metrics.prevCacheHitRate !== null &&
      metrics.prevCacheHitRate >= cacheMissPrevMin &&
      metrics.cacheHitRate < cacheMissDropBelow
    ) {
      nextState.lastCacheMissStepIndex = metrics.lastStepIndex;
      alerts.push({
        type: 'cache_miss',
        prevRate: metrics.prevCacheHitRate,
        currentRate: metrics.cacheHitRate,
        toast: false,
        modelHint: false,
      });
    }

    nextState.lastEvaluatedStepIndex = metrics.lastStepIndex;
  }

  // 5. Tool error loop detector (from PostToolUse errorStreak)
  const streak = nextState.errorStreak;
  if (
    errorLoopCount > 0 &&
    streak.count >= errorLoopCount &&
    streak.count > (streak.alertedAtCount || 0)
  ) {
    // Alert at 3, then again if it keeps looping at 6, 9, ...
    const shouldAlert =
      (streak.alertedAtCount || 0) === 0 ||
      (streak.count - (streak.alertedAtCount || 0)) >= errorLoopCount;

    if (shouldAlert) {
      nextState.errorStreak.alertedAtCount = streak.count;
      alerts.push({
        type: 'error_loop',
        toolName: streak.toolName,
        count: streak.count,
        lastError: streak.lastError,
        toast: true,
        modelHint: Boolean(config.notifications?.modelHintOnErrorLoop),
      });
    }
  }

  return { alerts, nextState };
}

module.exports = {
  normalizeErrorKey,
  recordToolOutcome,
  evaluateDetectors,
};
