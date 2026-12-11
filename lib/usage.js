'use strict';

const fs = require('node:fs');
const path = require('node:path');

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const MAX_CACHE_ENTRIES = 2000;

// In-memory cache of parsed usage records per transcript file: path -> { size, mtimeMs, records }
const transcriptUsageCache = new Map();

function normalizeModelId(modelName) {
  if (!modelName || typeof modelName !== 'string') return '';
  let s = modelName.trim().toLowerCase();
  const slashIdx = s.lastIndexOf('/');
  if (slashIdx !== -1 && slashIdx < s.length - 1) {
    s = s.slice(slashIdx + 1);
  }
  return s;
}

function canonicalModelKey(s) {
  return String(s || '').replace(/\./g, '-');
}

function normalizePricingEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const input = Number(entry.input);
  const output = Number(entry.output);
  if (!Number.isFinite(input) || input < 0 || !Number.isFinite(output) || output < 0) {
    return null;
  }
  const cacheReadRaw = entry.cacheRead !== undefined ? Number(entry.cacheRead) : input;
  const cacheRead = Number.isFinite(cacheReadRaw) && cacheReadRaw >= 0 ? cacheReadRaw : input;

  const out = { input, cacheRead, output };

  const lcThresh = Number(entry.longContextThreshold);
  if (Number.isFinite(lcThresh) && lcThresh > 0) {
    out.longContextThreshold = lcThresh;
    const lcIn = Number(entry.longContextInput);
    const lcCache = Number(entry.longContextCacheRead);
    const lcOut = Number(entry.longContextOutput);
    if (Number.isFinite(lcIn) && lcIn >= 0) out.longContextInput = lcIn;
    if (Number.isFinite(lcCache) && lcCache >= 0) out.longContextCacheRead = lcCache;
    if (Number.isFinite(lcOut) && lcOut >= 0) out.longContextOutput = lcOut;
  }

  return out;
}

/**
 * Strictly resolve official / user-configured API pricing for a model.
 * Never guesses rates for unknown codenames or preview models unless explicitly configured.
 */
function resolveModelPricing(modelName, config) {
  const table = config?.costTracking?.modelPricing;
  if (!table || typeof table !== 'object') return null;

  const norm = normalizeModelId(modelName);
  if (!norm) return null;
  const canonNorm = canonicalModelKey(norm);

  const entries = Object.entries(table).map(([rawKey, rawVal]) => ({
    rawKey,
    canonKey: canonicalModelKey(normalizeModelId(rawKey)),
    rawVal,
  })).filter((e) => e.canonKey.length > 0);

  // 1. Exact match first (respects explicit null/false override to disable pricing)
  for (const e of entries) {
    if (canonNorm === e.canonKey) {
      if (e.rawVal === null || e.rawVal === false) return null;
      const parsed = normalizePricingEntry(e.rawVal);
      return parsed ? { ...parsed, matchedKey: e.rawKey } : null;
    }
  }

  // 2. Longest version/date-suffix match (must be followed by '-', '@' or ':')
  entries.sort((a, b) => b.canonKey.length - a.canonKey.length);
  for (const e of entries) {
    if (
      canonNorm.startsWith(`${e.canonKey}-`) ||
      canonNorm.startsWith(`${e.canonKey}@`) ||
      canonNorm.startsWith(`${e.canonKey}:`)
    ) {
      if (e.rawVal === null || e.rawVal === false) return null;
      const parsed = normalizePricingEntry(e.rawVal);
      return parsed ? { ...parsed, matchedKey: e.rawKey } : null;
    }
  }

  return null;
}

function calculateStepCost(step, pricing) {
  if (!pricing) return null;
  const inputTokens = Math.max(0, Number(step.inputTokens) || 0);
  const cacheReadTokens = Math.max(0, Number(step.cacheReadTokens) || 0);
  const outputTokens = Math.max(0, Number(step.outputTokens) || 0);
  const promptTotal = inputTokens + cacheReadTokens;

  const useLong =
    pricing.longContextThreshold > 0 && promptTotal > pricing.longContextThreshold;

  const inRate = useLong && pricing.longContextInput !== undefined ? pricing.longContextInput : pricing.input;
  const cacheRate =
    useLong && pricing.longContextCacheRead !== undefined ? pricing.longContextCacheRead : pricing.cacheRead;
  const outRate =
    useLong && pricing.longContextOutput !== undefined ? pricing.longContextOutput : pricing.output;

  const inputCost = (inputTokens / 1_000_000) * inRate;
  const cacheReadCost = (cacheReadTokens / 1_000_000) * cacheRate;
  const outputCost = (outputTokens / 1_000_000) * outRate;
  const totalCost = inputCost + cacheReadCost + outputCost;
  const noCacheCost = (promptTotal / 1_000_000) * inRate + outputCost;
  const cacheSaved = Math.max(0, noCacheCost - totalCost);

  return {
    totalCost,
    inputCost,
    cacheReadCost,
    outputCost,
    noCacheCost,
    cacheSaved,
  };
}

function parseUsageRecordsFromText(content, fallbackTsMs = 0) {
  const records = [];
  if (!content) return records;

  const lines = content.split(/\r?\n/);
  for (const line of lines) {
    if (!line || !line.includes('"PLANNER_RESPONSE"')) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    if (!obj || obj.type !== 'PLANNER_RESPONSE') continue;

    const inputTokens = Math.max(0, Number(obj.input_tokens) || 0);
    const cacheReadTokens = Math.max(0, Number(obj.cache_read_tokens) || 0);
    const outputTokens = Math.max(0, Number(obj.output_tokens) || 0);
    if (inputTokens === 0 && cacheReadTokens === 0 && outputTokens === 0) continue;

    const parsedTs = obj.created_at ? Date.parse(obj.created_at) : NaN;
    const tsMs = Number.isFinite(parsedTs) ? parsedTs : fallbackTsMs;

    records.push({
      tsMs,
      model: obj.model || 'unknown',
      inputTokens,
      cacheReadTokens,
      outputTokens,
    });
  }
  return records;
}

function readTranscriptUsageRecords(transcriptPath) {
  if (!transcriptPath) return [];
  let st;
  try {
    st = fs.statSync(transcriptPath);
    if (!st.isFile()) return [];
  } catch {
    return [];
  }

  const cached = transcriptUsageCache.get(transcriptPath);
  if (cached && cached.size === st.size && cached.mtimeMs === st.mtimeMs) {
    return cached.records;
  }

  let content = '';
  try {
    content = fs.readFileSync(transcriptPath, 'utf8');
  } catch {
    return [];
  }

  const records = parseUsageRecordsFromText(content, st.mtimeMs);
  if (transcriptUsageCache.size >= MAX_CACHE_ENTRIES) {
    transcriptUsageCache.clear();
  }
  transcriptUsageCache.set(transcriptPath, {
    size: st.size,
    mtimeMs: st.mtimeMs,
    records,
  });
  return records;
}

function roundUsd(n) {
  return Number((Number(n) || 0).toFixed(6));
}

function aggregateUsage(records, config) {
  let steps = 0;
  let pricedSteps = 0;
  let unpricedSteps = 0;
  let inputTokens = 0;
  let cacheReadTokens = 0;
  let outputTokens = 0;
  let pricedCostUsd = 0;
  let noCacheCostUsd = 0;
  let cacheSavedUsd = 0;

  const convSet = new Set();
  const byModelMap = new Map();
  const pricingCache = new Map();

  for (const rec of records) {
    steps++;
    if (rec.convId) convSet.add(rec.convId);

    const model = rec.model || 'unknown';
    if (!pricingCache.has(model)) {
      pricingCache.set(model, resolveModelPricing(model, config));
    }
    const pricing = pricingCache.get(model);
    const stepCost = calculateStepCost(rec, pricing);

    inputTokens += rec.inputTokens;
    cacheReadTokens += rec.cacheReadTokens;
    outputTokens += rec.outputTokens;

    let bucket = byModelMap.get(model);
    if (!bucket) {
      bucket = {
        model,
        priced: Boolean(pricing),
        matchedPriceKey: pricing ? pricing.matchedKey : null,
        pricing: pricing
          ? { input: pricing.input, cacheRead: pricing.cacheRead, output: pricing.output }
          : null,
        steps: 0,
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        costUsd: 0,
        noCacheCostUsd: 0,
        cacheSavedUsd: 0,
      };
      byModelMap.set(model, bucket);
    }

    bucket.steps++;
    bucket.inputTokens += rec.inputTokens;
    bucket.cacheReadTokens += rec.cacheReadTokens;
    bucket.outputTokens += rec.outputTokens;
    bucket.totalTokens += rec.inputTokens + rec.cacheReadTokens + rec.outputTokens;

    if (stepCost) {
      pricedSteps++;
      pricedCostUsd += stepCost.totalCost;
      noCacheCostUsd += stepCost.noCacheCost;
      cacheSavedUsd += stepCost.cacheSaved;
      bucket.costUsd += stepCost.totalCost;
      bucket.noCacheCostUsd += stepCost.noCacheCost;
      bucket.cacheSavedUsd += stepCost.cacheSaved;
    } else {
      unpricedSteps++;
    }
  }

  const byModel = Array.from(byModelMap.values())
    .map((b) => ({
      ...b,
      costUsd: b.priced ? roundUsd(b.costUsd) : null,
      noCacheCostUsd: b.priced ? roundUsd(b.noCacheCostUsd) : null,
      cacheSavedUsd: b.priced ? roundUsd(b.cacheSavedUsd) : null,
    }))
    .sort((a, b) => {
      const costDiff = (b.costUsd || 0) - (a.costUsd || 0);
      if (Math.abs(costDiff) > 1e-9) return costDiff;
      return b.totalTokens - a.totalTokens;
    });

  const unpricedModels = byModel.filter((b) => !b.priced).map((b) => b.model);

  return {
    steps,
    conversations: convSet.size,
    inputTokens,
    cacheReadTokens,
    outputTokens,
    totalTokens: inputTokens + cacheReadTokens + outputTokens,
    pricedSteps,
    unpricedSteps,
    hasPricedModels: pricedSteps > 0,
    hasUnpricedModels: unpricedSteps > 0,
    unpricedModels,
    pricedCostUsd: pricedSteps > 0 ? roundUsd(pricedCostUsd) : null,
    noCacheCostUsd: pricedSteps > 0 ? roundUsd(noCacheCostUsd) : null,
    cacheSavedUsd: pricedSteps > 0 ? roundUsd(cacheSavedUsd) : null,
    byModel,
  };
}

function getStartOfLocalDayMs(nowMs) {
  const d = new Date(nowMs);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function computeSessionUsage(transcriptPath, conversationId, config) {
  if (config?.costTracking?.enabled === false) {
    return { enabled: false };
  }
  const raw = readTranscriptUsageRecords(transcriptPath);
  const tagged = raw.map((r) => ({ ...r, convId: conversationId || 'current' }));
  return {
    enabled: true,
    ...aggregateUsage(tagged, config),
  };
}

function safeReaddir(dir) {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

/**
 * Compute full usage report for the current session + all local conversations
 * across 5h, today, 7d, and 30d windows.
 */
function computeUsageReport({
  currentTranscriptPath = '',
  currentConversationId = '',
  appDataDirs = [],
  config = {},
  nowMs = Date.now(),
} = {}) {
  if (config?.costTracking?.enabled === false) {
    return { enabled: false };
  }

  const cutoff5h = nowMs - 5 * HOUR_MS;
  const cutoffToday = getStartOfLocalDayMs(nowMs);
  const cutoff7d = nowMs - 7 * DAY_MS;
  const cutoff30d = nowMs - 30 * DAY_MS;

  const sessionRecords = [];
  const records5h = [];
  const recordsToday = [];
  const records7d = [];
  const records30d = [];

  const seenPaths = new Set();
  const candidates = [];

  if (currentTranscriptPath) {
    const resolvedCur = path.resolve(currentTranscriptPath);
    seenPaths.add(resolvedCur);
    candidates.push({
      transcriptPath: resolvedCur,
      convId: currentConversationId || path.basename(path.resolve(path.dirname(resolvedCur), '..', '..')),
      isCurrent: true,
    });
  }

  for (const appData of appDataDirs) {
    const brainRoot = path.join(appData, 'brain');
    for (const entry of safeReaddir(brainRoot)) {
      const tPath = path.resolve(brainRoot, entry, '.system_generated', 'logs', 'transcript.jsonl');
      if (seenPaths.has(tPath)) continue;
      seenPaths.add(tPath);
      candidates.push({
        transcriptPath: tPath,
        convId: entry,
        isCurrent: entry === currentConversationId,
      });
    }
  }

  let scannedConversations = 0;

  for (const cand of candidates) {
    let st;
    try {
      st = fs.statSync(cand.transcriptPath);
      if (!st.isFile()) continue;
    } catch {
      continue;
    }

    // Fast skip for inactive chats older than 30 days (unless it is the current conversation)
    if (!cand.isCurrent && st.mtimeMs < cutoff30d) {
      continue;
    }

    scannedConversations++;
    const recs = readTranscriptUsageRecords(cand.transcriptPath);
    for (const r of recs) {
      const item = { ...r, convId: cand.convId };
      if (cand.isCurrent) {
        sessionRecords.push(item);
      }
      if (r.tsMs >= cutoff30d) {
        records30d.push(item);
        if (r.tsMs >= cutoff7d) records7d.push(item);
        if (r.tsMs >= cutoffToday) recordsToday.push(item);
        if (r.tsMs >= cutoff5h) records5h.push(item);
      }
    }
  }

  return {
    enabled: true,
    generatedAt: new Date(nowMs).toISOString(),
    scannedConversations,
    session: aggregateUsage(sessionRecords, config),
    periods: {
      '5h': aggregateUsage(records5h, config),
      today: aggregateUsage(recordsToday, config),
      '7d': aggregateUsage(records7d, config),
      '30d': aggregateUsage(records30d, config),
    },
  };
}

function clearUsageCache() {
  transcriptUsageCache.clear();
}

module.exports = {
  normalizeModelId,
  resolveModelPricing,
  calculateStepCost,
  parseUsageRecordsFromText,
  readTranscriptUsageRecords,
  aggregateUsage,
  computeSessionUsage,
  computeUsageReport,
  clearUsageCache,
};
