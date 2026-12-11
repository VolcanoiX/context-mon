'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { loadConfig } = require('../lib/config');
const {
  resolveModelPricing,
  calculateStepCost,
  computeUsageReport,
  clearUsageCache,
} = require('../lib/usage');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'context-mon-usage-'));
}

test('resolveModelPricing matches strict official models and leaves codenames unpriced', () => {
  const cfg = loadConfig({ CONTEXT_MON_CONFIG: path.join(os.tmpdir(), 'nonexistent-usage-cfg.json') });

  // Exact match
  const pSonnet = resolveModelPricing('claude-sonnet-4', cfg);
  assert.ok(pSonnet);
  assert.equal(pSonnet.input, 3.0);
  assert.equal(pSonnet.cacheRead, 0.3);
  assert.equal(pSonnet.output, 15.0);

  // Version / date suffix + dot/dash equivalence
  const pSonnetDated = resolveModelPricing('anthropic/claude-sonnet-4-5-20250929', cfg);
  assert.ok(pSonnetDated);
  assert.equal(pSonnetDated.matchedKey, 'claude-sonnet-4.5');

  // Longest match wins (gpt-5-mini beats gpt-5)
  const pMini = resolveModelPricing('gpt-5-mini-2025-08-07', cfg);
  assert.ok(pMini);
  assert.equal(pMini.matchedKey, 'gpt-5-mini');
  assert.equal(pMini.input, 0.25);

  // Official Gemini 4 Neon (from aistudio.google.com/docs/pricing) matches variant suffix
  const pNeon = resolveModelPricing('gemini-4-neon-high', cfg);
  assert.ok(pNeon);
  assert.equal(pNeon.matchedKey, 'gemini-4-neon');
  assert.equal(pNeon.input, 3.0);
  assert.equal(pNeon.cacheRead, 0.15);
  assert.equal(pNeon.output, 15.0);

  // Unknown model MUST NOT be guessed
  const pUnknown = resolveModelPricing('custom-experimental-xyz', cfg);
  assert.equal(pUnknown, null);

  // User-configured custom pricing works immediately
  const customCfg = {
    costTracking: {
      enabled: true,
      modelPricing: {
        ...cfg.costTracking.modelPricing,
        'custom-experimental-xyz': { input: 2.0, cacheRead: 0.2, output: 12.0 },
      },
    },
  };
  const pCustom = resolveModelPricing('custom-experimental-xyz', customCfg);
  assert.ok(pCustom);
  assert.equal(pCustom.input, 2.0);
  assert.equal(pCustom.output, 12.0);
});

test('calculateStepCost applies cache discount and long-context tier (>200k)', () => {
  const cfg = loadConfig({ CONTEXT_MON_CONFIG: path.join(os.tmpdir(), 'nonexistent-usage-cfg2.json') });
  const proPricing = resolveModelPricing('gemini-2.5-pro', cfg);

  // Standard tier (<= 200k prompt)
  const std = calculateStepCost(
    { inputTokens: 100_000, cacheReadTokens: 100_000, outputTokens: 10_000 },
    proPricing
  );
  // 0.1 * 1.25 + 0.1 * 0.125 + 0.01 * 10 = 0.125 + 0.0125 + 0.1 = 0.2375
  assert.ok(Math.abs(std.totalCost - 0.2375) < 1e-9);
  // Without cache: 0.2 * 1.25 + 0.1 = 0.35 -> saved 0.1125
  assert.ok(Math.abs(std.cacheSaved - 0.1125) < 1e-9);

  // Long context tier (> 200k prompt)
  const long = calculateStepCost(
    { inputTokens: 150_000, cacheReadTokens: 100_000, outputTokens: 10_000 },
    proPricing
  );
  // 0.15 * 2.5 + 0.1 * 0.25 + 0.01 * 15 = 0.375 + 0.025 + 0.15 = 0.55
  assert.ok(Math.abs(long.totalCost - 0.55) < 1e-9);
});

test('computeUsageReport aggregates session, 5h, today, 7d, 30d across chats and respects enabled flag', () => {
  clearUsageCache();
  const tmp = makeTempDir();
  const appData = path.join(tmp, 'antigravity');
  const nowMs = Date.parse('2026-12-11T15:00:00Z');

  function writeChat(convId, lines) {
    const dir = path.join(appData, 'brain', convId, '.system_generated', 'logs');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'transcript.jsonl');
    fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf8');
    return file;
  }

  // Current chat: 1 priced step 1h ago + 1 unpriced custom model step 30m ago
  const curFile = writeChat('conv-current', [
    {
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      created_at: new Date(nowMs - 1 * 3600 * 1000).toISOString(),
      model: 'claude-sonnet-4',
      input_tokens: 100_000,
      cache_read_tokens: 900_000,
      output_tokens: 10_000,
    },
    {
      step_index: 2,
      type: 'PLANNER_RESPONSE',
      created_at: new Date(nowMs - 30 * 60 * 1000).toISOString(),
      model: 'custom-experimental-xyz',
      input_tokens: 50_000,
      cache_read_tokens: 50_000,
      output_tokens: 5_000,
    },
  ]);

  // Older chat: 1 step 3 days ago (in 7d and 30d, not 5h or today)
  writeChat('conv-3d', [
    {
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      created_at: new Date(nowMs - 3 * 24 * 3600 * 1000).toISOString(),
      model: 'gpt-5',
      input_tokens: 200_000,
      cache_read_tokens: 0,
      output_tokens: 20_000,
    },
  ]);

  // Ancient chat: 45 days ago (excluded from 30d)
  writeChat('conv-45d', [
    {
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      created_at: new Date(nowMs - 45 * 24 * 3600 * 1000).toISOString(),
      model: 'gpt-5',
      input_tokens: 1_000_000,
      cache_read_tokens: 0,
      output_tokens: 100_000,
    },
  ]);

  const cfg = loadConfig({ CONTEXT_MON_CONFIG: path.join(tmp, 'user-cfg.json') });
  const report = computeUsageReport({
    currentTranscriptPath: curFile,
    currentConversationId: 'conv-current',
    appDataDirs: [appData],
    config: cfg,
    nowMs,
  });

  assert.equal(report.enabled, true);

  // Session: claude-sonnet-4 = 0.1*3 + 0.9*0.3 + 0.01*15 = 0.3 + 0.27 + 0.15 = 0.72; gemini-4-neon-high unpriced
  assert.equal(report.session.steps, 2);
  assert.equal(report.session.hasPricedModels, true);
  assert.equal(report.session.hasUnpricedModels, true);
  assert.deepEqual(report.session.unpricedModels, ['custom-experimental-xyz']);
  assert.equal(report.session.pricedCostUsd, 0.72);
  assert.equal(report.session.totalTokens, 1_115_000);

  // 5h matches current chat only
  assert.equal(report.periods['5h'].conversations, 1);
  assert.equal(report.periods['5h'].pricedCostUsd, 0.72);

  // 7d includes conv-3d: gpt-5 = 0.2*1.25 + 0.02*10 = 0.25 + 0.20 = 0.45 -> total 1.17
  assert.equal(report.periods['7d'].conversations, 2);
  assert.equal(report.periods['7d'].pricedCostUsd, 1.17);

  // 30d excludes 45d chat
  assert.equal(report.periods['30d'].conversations, 2);
  assert.equal(report.periods['30d'].pricedCostUsd, 1.17);

  // Disabled flag returns immediately
  const disabledCfg = { ...cfg, costTracking: { ...cfg.costTracking, enabled: false } };
  const offReport = computeUsageReport({
    currentTranscriptPath: curFile,
    currentConversationId: 'conv-current',
    appDataDirs: [appData],
    config: disabledCfg,
    nowMs,
  });
  assert.equal(offReport.enabled, false);

  fs.rmSync(tmp, { recursive: true, force: true });
});
