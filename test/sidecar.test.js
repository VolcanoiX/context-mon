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
  } finally {
    fs.rmSync(tmpAppData, { recursive: true, force: true });
  }
});
