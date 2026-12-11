'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { loadConfig } = require('../lib/config');
const { analyzeTranscriptContent } = require('../lib/transcript');
const { createEmptyState } = require('../lib/state');
const { evaluateDetectors, recordToolOutcome } = require('../lib/detectors');
const { formatHookAlerts } = require('../lib/format');

const PLUGIN_ROOT = path.resolve(__dirname, '..');

test('25% and 30% thresholds fire once, debounce, and auto-reset after /compact', () => {
  const cfg = loadConfig({});
  let state = createEmptyState('conv-1');

  // 26% of 200k = 52k
  const m26 = analyzeTranscriptContent(
    JSON.stringify({
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      model: 'claude-sonnet-4',
      input_tokens: 12000,
      cache_read_tokens: 40000,
      output_tokens: 100,
    }),
    cfg
  );

  let res = evaluateDetectors(m26, state, cfg);
  state = res.nextState;
  assert.equal(res.alerts.length, 1);
  assert.equal(res.alerts[0].type, 'threshold_warn');
  assert.equal(res.alerts[0].modelHint, true);

  const fmtWarn = formatHookAlerts(res.alerts, m26, cfg);
  assert.match(fmtWarn.modelSystemMessage, /atomic action/i);
  assert.match(fmtWarn.modelSystemMessage, /\/compact/);
  assert.match(fmtWarn.userMarkdown, /26\.0%/);

  // When modelHintAtWarn is explicitly disabled, 25% sends 0 tokens to the model
  const silentCfg = { ...cfg, notifications: { ...cfg.notifications, modelHintAtWarn: false } };
  const silentRes = evaluateDetectors(m26, createEmptyState('conv-1b'), silentCfg);
  assert.equal(silentRes.alerts[0].modelHint, false);
  assert.equal(formatHookAlerts(silentRes.alerts, m26, silentCfg).modelSystemMessage, '');

  // Second check at 27% -> debounced (no duplicate warn)
  const m27 = analyzeTranscriptContent(
    JSON.stringify({
      step_index: 2,
      type: 'PLANNER_RESPONSE',
      model: 'claude-sonnet-4',
      input_tokens: 4000,
      cache_read_tokens: 50000,
      output_tokens: 100,
    }),
    cfg
  );
  res = evaluateDetectors(m27, state, cfg);
  state = res.nextState;
  assert.equal(res.alerts.length, 0);

  // Hit 31% (62k) -> critical alert with modelHint
  const m31 = analyzeTranscriptContent(
    JSON.stringify({
      step_index: 3,
      type: 'PLANNER_RESPONSE',
      model: 'claude-sonnet-4',
      input_tokens: 12000,
      cache_read_tokens: 50000,
      output_tokens: 100,
    }),
    cfg
  );
  res = evaluateDetectors(m31, state, cfg);
  state = res.nextState;
  assert.equal(res.alerts.length, 1);
  assert.equal(res.alerts[0].type, 'threshold_critical');
  assert.equal(res.alerts[0].modelHint, true);

  const fmtCrit = formatHookAlerts(res.alerts, m31, cfg);
  assert.match(fmtCrit.modelSystemMessage, /\/compact/);
  assert.match(fmtCrit.userMarkdown, /31\.0%/);

  // Drop to 10% (20k) after /compact -> thresholds reset
  const m10 = analyzeTranscriptContent(
    JSON.stringify({
      step_index: 4,
      type: 'PLANNER_RESPONSE',
      model: 'claude-sonnet-4',
      input_tokens: 20000,
      cache_read_tokens: 0,
      output_tokens: 100,
    }),
    cfg
  );
  res = evaluateDetectors(m10, state, cfg);
  state = res.nextState;
  assert.deepEqual(state.triggeredThresholds, []);

  // Grow back to 25.5% -> warn fires again!
  const m25 = analyzeTranscriptContent(
    JSON.stringify({
      step_index: 5,
      type: 'PLANNER_RESPONSE',
      model: 'claude-sonnet-4',
      input_tokens: 11000,
      cache_read_tokens: 40000,
      output_tokens: 100,
    }),
    cfg
  );
  res = evaluateDetectors(m25, state, cfg);
  assert.equal(res.alerts.length, 1);
  assert.equal(res.alerts[0].type, 'threshold_warn');
});

test('heavy step and cache miss detectors fire once per step and ignore model switch', () => {
  const cfg = loadConfig({});
  let state = createEmptyState('conv-2');

  const transcript = [
    JSON.stringify({
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      model: 'gemini-4-neon-high',
      input_tokens: 5000,
      cache_read_tokens: 20000, // 80% cache hit
      output_tokens: 100,
      tool_calls: [{ name: 'read_file', args: { Path: '"huge-dump.json"' } }],
    }),
    JSON.stringify({
      step_index: 2,
      type: 'PLANNER_RESPONSE',
      model: 'gemini-4-neon-high',
      input_tokens: 37000,
      cache_read_tokens: 2000, // 5% cache hit, +14k delta
      output_tokens: 100,
    }),
  ].join('\n');

  const m = analyzeTranscriptContent(transcript, cfg);
  let res = evaluateDetectors(m, state, cfg);
  state = res.nextState;
  const types = res.alerts.map((a) => a.type).sort();
  assert.deepEqual(types, ['cache_miss', 'heavy_step']);

  // Re-evaluating same stepIndex does not re-fire
  res = evaluateDetectors(m, state, cfg);
  assert.equal(res.alerts.length, 0);
});

test('tool error loop detector fires at 3 errors, resets on success', () => {
  const cfg = loadConfig({});
  let state = createEmptyState('conv-3');
  const emptyMetrics = analyzeTranscriptContent('', cfg);

  state = recordToolOutcome(state, { toolName: 'run_command', error: 'exit status 1' });
  state = recordToolOutcome(state, { toolName: 'run_command', error: 'exit status 1' });
  let res = evaluateDetectors(emptyMetrics, state, cfg);
  assert.equal(res.alerts.length, 0);

  state = recordToolOutcome(state, { toolName: 'run_command', error: 'exit status 1' });
  res = evaluateDetectors(emptyMetrics, state, cfg);
  state = res.nextState;
  assert.equal(res.alerts.length, 1);
  assert.equal(res.alerts[0].type, 'error_loop');
  assert.equal(res.alerts[0].count, 3);
  assert.equal(res.alerts[0].modelHint, true);

  // Same count does not re-fire
  res = evaluateDetectors(emptyMetrics, state, cfg);
  assert.equal(res.alerts.length, 0);

  // Success resets streak
  state = recordToolOutcome(state, { toolName: 'run_command', error: '' });
  assert.equal(state.errorStreak.count, 0);
});

test('hook scripts end-to-end produce strict valid protojson output', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'context-mon-test-'));
  try {
    const transcriptPath = path.join(tmpDir, 'transcript.jsonl');
    const artifactDir = path.join(tmpDir, 'artifacts');

    fs.writeFileSync(
      transcriptPath,
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        model: 'claude-sonnet-4',
        input_tokens: 15000,
        cache_read_tokens: 47000, // 62k / 200k = 31%
        output_tokens: 200,
      }) + '\n',
      'utf8'
    );

    const payload = JSON.stringify({
      conversationId: 'test-conv-e2e',
      transcriptPath,
      artifactDirectoryPath: artifactDir,
      modelName: 'claude-sonnet-4',
      invocationNum: 0,
      initialNumSteps: 2,
      hookEventName: 'PreInvocation',
    });

    const proc = spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'hooks', 'on-invocation.js')], {
      input: payload,
      encoding: 'utf8',
      env: { ...process.env, CONTEXT_MON_DISABLE_TOAST: '1' },
    });

    assert.equal(proc.status, 0);
    const out = JSON.parse(proc.stdout);
    assert.ok(Array.isArray(out.injectSteps));
    assert.equal(out.injectSteps.length, 1);
    assert.ok(out.injectSteps[0].systemMessage.metadata.user_markdown.includes('31.0%'));
    assert.ok(out.injectSteps[0].systemMessage.systemMessage.includes('/compact'));

    // Second invocation with no change returns {}
    const proc2 = spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'hooks', 'on-invocation.js')], {
      input: payload,
      encoding: 'utf8',
      env: { ...process.env, CONTEXT_MON_DISABLE_TOAST: '1' },
    });
    assert.equal(proc2.status, 0);
    assert.deepEqual(JSON.parse(proc2.stdout), {});

    // PostToolUse hook returns {}
    const toolProc = spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'hooks', 'on-post-tool.js')], {
      input: JSON.stringify({
        conversationId: 'test-conv-e2e',
        artifactDirectoryPath: artifactDir,
        toolCall: { id: 't1', name: 'run_command', args: {} },
        error: 'command failed',
      }),
      encoding: 'utf8',
    });
    assert.equal(toolProc.status, 0);
    assert.deepEqual(JSON.parse(toolProc.stdout), {});
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
