'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadConfig, resolveModelWindow } = require('../lib/config');
const { analyzeTranscriptContent, cleanArgValue } = require('../lib/transcript');

function makeLine(obj) {
  return JSON.stringify(obj);
}

test('cleanArgValue unwraps doubly-quoted protojson strings', () => {
  assert.equal(cleanArgValue('"C:\\\\repo\\\\src\\\\index.js"'), 'C:\\repo\\src\\index.js');
  assert.equal(cleanArgValue('plain.txt'), 'plain.txt');
});

test('resolveModelWindow matches exact, prefix, and default fallback', () => {
  const cfg = loadConfig({});
  const g4 = resolveModelWindow('gemini-4-neon-high', cfg);
  assert.equal(g4.windowTokens, 1000000);
  assert.equal(g4.isEstimated, false);

  const claude = resolveModelWindow('claude-sonnet-4-5', cfg);
  assert.equal(claude.windowTokens, 200000);
  assert.equal(claude.isEstimated, false);

  const unk = resolveModelWindow('mystery-model-x', cfg);
  assert.equal(unk.windowTokens, 200000);
  assert.equal(unk.isEstimated, true);
});

test('analyzeTranscriptContent computes metrics, heaviest steps, cache hit, and forecast', () => {
  const cfg = loadConfig({});
  const lines = [
    makeLine({ step_index: 0, type: 'USER_INPUT', content: 'hi' }),
    '{broken-json-line-ignored',
    makeLine({
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      model: 'claude-sonnet-4',
      input_tokens: 10000,
      cache_read_tokens: 0,
      output_tokens: 300,
      tool_calls: [{ name: 'read_file', args: { Path: '"D:\\\\proj\\\\big.log"' } }],
    }),
    makeLine({
      step_index: 3,
      type: 'PLANNER_RESPONSE',
      model: 'claude-sonnet-4',
      input_tokens: 15000,
      cache_read_tokens: 10000,
      output_tokens: 400,
      tool_calls: [{ name: 'run_command', args: { CommandLine: '"npm test"' } }],
    }),
    makeLine({
      step_index: 5,
      type: 'PLANNER_RESPONSE',
      model: 'claude-sonnet-4',
      input_tokens: 5000,
      cache_read_tokens: 25000,
      output_tokens: 250,
      tool_calls: [],
    }),
  ].join('\n');

  const m = analyzeTranscriptContent(lines, cfg);
  assert.equal(m.hasData, true);
  assert.equal(m.windowTokens, 200000);
  assert.equal(m.currentContext, 30000);
  assert.equal(m.percent, 15);
  assert.equal(m.remainingToCritical, 30000); // 30% of 200k = 60k -> 30k left
  assert.equal(m.remainingToFull, 170000);
  assert.equal(m.totalOutputTokens, 950);
  assert.equal(m.stepCount, 3);
  assert.equal(Math.round(m.cacheHitRate * 100), 83);

  // Step 3 grew by +15k (from read_file(big.log)), step 5 grew by +5k (from run_command(npm test))
  assert.equal(m.heaviestSteps.length, 2);
  assert.equal(m.heaviestSteps[0].delta, 15000);
  assert.match(m.heaviestSteps[0].label, /read_file\(big\.log\)/);
  assert.equal(m.heaviestSteps[0].toolCalls[0].name, 'read_file');
  assert.equal(m.heaviestSteps[0].toolCalls[0].detail, 'D:\\proj\\big.log');
  assert.equal(m.heaviestSteps[1].delta, 5000);
  assert.match(m.heaviestSteps[1].label, /run_command\(npm test\)/);

  // At 15% (< 25%), next threshold is 25% (50k -> 20k remaining)
  assert.equal(m.nextThresholdPct, 25);
  assert.equal(m.remainingToNextThreshold, 20000);
  // avgDeltaPerStep = (15000 + 5000) / 2 = 10000 -> 2 steps until 25%, 3 steps until 30%
  assert.equal(m.avgDeltaPerStep, 10000);
  assert.equal(m.stepsUntilNextThreshold, 2);
  assert.equal(m.turnsUntilCritical, 3);
  // All 20k growth happened in 1 user turn -> avgDeltaPerUserTurn = 20000 -> 1 user message until 25%
  assert.equal(m.avgDeltaPerUserTurn, 20000);
  assert.equal(m.userTurnsUntilNextThreshold, 1);
});

test('analyzeTranscriptContent detects /compact and scopes heaviest steps to post-compact segment', () => {
  const cfg = loadConfig({});
  const lines = [
    makeLine({
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      model: 'claude-sonnet-4',
      input_tokens: 60000,
      cache_read_tokens: 0,
      output_tokens: 200,
      tool_calls: [{ name: 'read_file', args: { Path: '"huge.txt"' } }],
    }),
    makeLine({
      step_index: 2,
      type: 'PLANNER_RESPONSE',
      model: 'claude-sonnet-4',
      input_tokens: 10000,
      cache_read_tokens: 5000,
      output_tokens: 150,
      tool_calls: [{ name: 'read_file', args: { Path: '"small.js"' } }],
    }),
    makeLine({
      step_index: 3,
      type: 'PLANNER_RESPONSE',
      model: 'claude-sonnet-4',
      input_tokens: 3000,
      cache_read_tokens: 15000,
      output_tokens: 100,
      tool_calls: [],
    }),
  ].join('\n');

  const m = analyzeTranscriptContent(lines, cfg);
  assert.equal(m.currentContext, 18000);
  assert.equal(m.heaviestSteps.length, 1);
  assert.equal(m.heaviestSteps[0].delta, 3000);
  assert.match(m.heaviestSteps[0].label, /small\.js/);
});
