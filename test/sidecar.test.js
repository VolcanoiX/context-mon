'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const { loadConfig } = require('../lib/config');

async function loadSidecarApi() {
  const apiUrl = pathToFileURL(path.resolve(__dirname, '../sidecars/context_panel/api.mjs')).href;
  return import(apiUrl);
}

test('sidecar api getStatusSnapshot returns metrics, history, and honors etag', async () => {
  const api = await loadSidecarApi();
  const tmpAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-sidecar-test-'));
  try {
    const convId = '11111111-2222-3333-4444-555555555555';
    const logsDir = path.join(tmpAppData, 'brain', convId, '.system_generated', 'logs');
    fs.mkdirSync(logsDir, { recursive: true });

    const transcriptPath = path.join(logsDir, 'transcript.jsonl');
    fs.writeFileSync(
      transcriptPath,
      [
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          model: 'claude-sonnet-4',
          input_tokens: 20000,
          cache_read_tokens: 0,
          output_tokens: 150,
          tool_calls: [{ name: 'read_file', args: { Path: '"server.js"' } }],
        }),
        JSON.stringify({
          step_index: 2,
          type: 'PLANNER_RESPONSE',
          model: 'claude-sonnet-4',
          input_tokens: 15000,
          cache_read_tokens: 40000,
          output_tokens: 250,
          tool_calls: [],
        }),
      ].join('\n') + '\n',
      'utf8'
    );

    const cfgPath = path.join(tmpAppData, 'context-mon.json');
    const env = {
      ANTIGRAVITY_SIDECAR_APP_DATA_DIR: tmpAppData,
      CONTEXT_MON_CONFIG: cfgPath,
    };

    const snap1 = api.getStatusSnapshot({ conversationId: convId, env });
    assert.equal(snap1.unchanged, false);
    assert.equal(snap1.hasTranscript, true);
    assert.equal(snap1.metrics.currentContext, 55000);
    assert.equal(snap1.metrics.percent, 27.5);
    assert.equal(snap1.history.length, 2);
    assert.equal(snap1.history[1].delta, 35000);
    assert.ok(snap1.etag);

    // Same etag returns unchanged: true
    const snap2 = api.getStatusSnapshot({ conversationId: convId, etag: snap1.etag, env });
    assert.equal(snap2.unchanged, true);
    assert.equal(snap2.etag, snap1.etag);

    // Updating panel config writes shared config file and busts etag
    const saved = api.updatePanelConfig(
      {
        thresholds: { warnPercent: 20, criticalPercent: 28, hysteresisPercent: 2 },
        notifications: { windowsToast: false },
      },
      env
    );
    assert.equal(saved.ok, true);
    assert.equal(saved.config.thresholds.warnPercent, 20);
    assert.equal(saved.config.notifications.windowsToast, false);

    // Hooks loadConfig sees the exact same updated thresholds
    const hookCfg = loadConfig(env);
    assert.equal(hookCfg.thresholds.warnPercent, 20);
    assert.equal(hookCfg.thresholds.criticalPercent, 28);
    assert.equal(hookCfg.notifications.windowsToast, false);

    // Handoff writes HANDOFF.md into artifact dir
    const hRes = await api.runPanelHandoff({
      conversationId: convId,
      title: 'Test Handoff',
      notes: 'Continue phase 2',
      openChat: false,
      env,
    });
    assert.equal(hRes.ok, true);
    assert.equal(hRes.openedChat, false);
    assert.ok(fs.existsSync(hRes.handoffPath));
    const handoffText = fs.readFileSync(hRes.handoffPath, 'utf8');
    assert.match(handoffText, /Test Handoff/);
    assert.match(handoffText, /Continue phase 2/);

    // Usage snapshot and custom model pricing override + toggle
    assert.equal(snap1.sessionUsage.enabled, true);
    assert.equal(snap1.sessionUsage.hasPricedModels, true);
    assert.ok(snap1.sessionUsage.pricedCostUsd > 0);

    const usage1 = api.getUsageSnapshot({ conversationId: convId, force: true, env });
    assert.equal(usage1.enabled, true);
    assert.equal(usage1.session.steps, 2);
    assert.equal(usage1.periods['30d'].conversations, 1);

    const priceSaved = api.updatePanelConfig(
      {
        costTracking: {
          modelPricing: {
            'gemini-4-neon-high': { input: 2.5, cacheRead: 0.25, output: 12.0 },
          },
        },
      },
      env
    );
    assert.equal(priceSaved.ok, true);
    assert.deepEqual(priceSaved.config.costTracking.modelPricing['gemini-4-neon-high'], {
      input: 2.5,
      cacheRead: 0.25,
      output: 12.0,
    });
    assert.ok(priceSaved.config.userModelPricingKeys.includes('gemini-4-neon-high'));

    const priceDeleted = api.updatePanelConfig({ deleteModelPricingKey: 'gemini-4-neon-high' }, env);
    assert.equal(priceDeleted.ok, true);
    assert.equal(priceDeleted.config.costTracking.modelPricing['gemini-4-neon-high'], undefined);

    api.updatePanelConfig({ costTracking: { enabled: false } }, env);
    const usageOff = api.getUsageSnapshot({ conversationId: convId, force: true, env });
    assert.equal(usageOff.enabled, false);

    // fileGuard settings persist and sync cleanly between panel and hooks
    const fgSaved = api.updatePanelConfig(
      {
        fileGuard: {
          enabled: true,
          enforceReadLimit: true,
          autoSplit: true,
          maxFileTokens: 4000,
          maxReadTokens: 3000,
        },
      },
      env
    );
    assert.equal(fgSaved.ok, true);
    assert.equal(fgSaved.config.fileGuard.autoSplit, true);
    assert.equal(fgSaved.config.fileGuard.maxFileTokens, 4000);
    assert.equal(fgSaved.config.fileGuard.maxReadTokens, 3000);

    const fgHookCfg = loadConfig(env);
    assert.equal(fgHookCfg.fileGuard.autoSplit, true);
    assert.equal(fgHookCfg.fileGuard.maxFileTokens, 4000);
    assert.equal(fgHookCfg.fileGuard.maxReadTokens, 3000);

    // triggerPanelModularSplit invokes agentapi send-message --as-user with conversationId & /modular-split
    const mockOutPath = path.join(tmpAppData, 'mock-agentapi-args.json');
    const mockScriptPath = path.join(tmpAppData, 'mock-agentapi.js');
    fs.writeFileSync(
      mockScriptPath,
      `const fs = require('fs'); fs.writeFileSync(${JSON.stringify(mockOutPath)}, JSON.stringify(process.argv.slice(2)));`,
      'utf8'
    );
    const binDir = path.join(tmpAppData, 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    if (process.platform === 'win32') {
      fs.writeFileSync(
        path.join(binDir, 'agentapi.bat'),
        `@echo off\r\n"${process.execPath}" "${mockScriptPath}" %*\r\n`,
        'utf8'
      );
    } else {
      fs.writeFileSync(
        path.join(binDir, 'agentapi'),
        `#!/bin/sh\n"${process.execPath}" "${mockScriptPath}" "$@"\n`,
        { mode: 0o755 }
      );
    }

    const splitRes = await api.triggerPanelModularSplit({
      conversationId: convId,
      filePath: 'src/ReviewPage.tsx',
      env,
    });
    assert.equal(splitRes.ok, true);
    assert.equal(splitRes.conversationId, convId);
    assert.match(splitRes.prompt, /^\/modular-split /);
    assert.match(splitRes.prompt, /ReviewPage\.tsx/);
    const capturedArgs = JSON.parse(fs.readFileSync(mockOutPath, 'utf8'));
    assert.equal(capturedArgs[0], 'send-message');
    assert.equal(capturedArgs[1], '--as-user');
    assert.equal(capturedArgs[2], convId);
    assert.match(capturedArgs[3], /\/modular-split/);
  } finally {
    fs.rmSync(tmpAppData, { recursive: true, force: true });
  }
});

test('transcript analyzer immediately reflects /compact CHECKPOINT before next planner step', () => {
  const { analyzeTranscriptContent } = require('../lib/transcript');
  const cfg = loadConfig({ CONTEXT_MON_CONFIG_PATH: path.join(os.tmpdir(), 'nonexistent-cm-cfg.json') });

  const beforeNextTurn = [
    JSON.stringify({ step_index: 1, type: 'USER_INPUT' }),
    JSON.stringify({ step_index: 2, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-high', input_tokens: 20000, cache_read_tokens: 0, output_tokens: 500 }),
    JSON.stringify({ step_index: 50, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-high', input_tokens: 3000, cache_read_tokens: 260000, output_tokens: 800 }),
    JSON.stringify({ step_index: 51, type: 'USER_INPUT', content: '/compact' }),
    JSON.stringify({ step_index: 52, type: 'CHECKPOINT', input_tokens: 2700, cache_read_tokens: 260000, output_tokens: 4500 }),
  ].join('\n');

  const mPending = analyzeTranscriptContent(beforeNextTurn, cfg);
  assert.equal(mPending.compactedPending, true);
  assert.equal(mPending.compactedRecently, true);
  assert.equal(mPending.preCompactContext, 263000);
  assert.ok(mPending.currentContext < 50000, `expected post-compact estimate < 50k, got ${mPending.currentContext}`);
  assert.ok(mPending.percent < 5, `expected post-compact percent < 5%, got ${mPending.percent}`);
  assert.equal(mPending.heaviestSteps.length, 0);
  assert.equal(mPending.steps[mPending.steps.length - 1].isCompact, true);

  const afterNextTurn = beforeNextTurn + '\n' +
    JSON.stringify({ step_index: 54, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-high', input_tokens: 25400, cache_read_tokens: 0, output_tokens: 300 });

  const mResolved = analyzeTranscriptContent(afterNextTurn, cfg);
  assert.equal(mResolved.compactedPending, false);
  assert.equal(mResolved.compactedRecently, true);
  assert.equal(mResolved.currentContext, 25400);
});
