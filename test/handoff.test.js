'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  resolveModelTierAlias,
  buildModelCandidates,
  createHandoffConversation,
} = require('../lib/handoff');

test('resolveModelTierAlias maps neon/pro, hydrogen/flash, and lite models accurately', () => {
  assert.equal(resolveModelTierAlias('gemini-4-neon-high'), 'pro');
  assert.equal(resolveModelTierAlias('gemini-4-carbon'), 'pro');
  assert.equal(resolveModelTierAlias('gemini-3.1-pro'), 'pro');
  assert.equal(resolveModelTierAlias('gemini-4-hydrogen'), 'flash');
  assert.equal(resolveModelTierAlias('gemini-3.8-flash'), 'flash');
  assert.equal(resolveModelTierAlias('gemini-3.5-flash-lite'), 'flash_lite');
});

test('buildModelCandidates orders exact model, stripped variant, tier alias, and default', () => {
  assert.deepEqual(
    buildModelCandidates('gemini-4-neon-high'),
    ['gemini-4-neon-high', 'gemini-4-neon', 'pro', '']
  );
  assert.deepEqual(buildModelCandidates('unknown'), ['']);
});

test('createHandoffConversation sends active model and falls back cleanly on 400 rejection', async () => {
  const sentBodies = [];
  const mockFetch = async (_url, opts) => {
    const body = JSON.parse(opts.body);
    sentBodies.push(body);
    if (body.model === 'gemini-4-neon-high') {
      return { ok: false, status: 400, text: async () => 'unknown model id' };
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ conversation: { id: 'new-conv-123' } }),
    };
  };

  const res = await createHandoffConversation({
    handoffPath: 'C:/tmp/HANDOFF.md',
    handoffContent: '# Handoff',
    title: 'Continue',
    model: 'gemini-4-neon-high',
    env: { ANTIGRAVITY_LS_ADDRESS: 'localhost:5387', ANTIGRAVITY_CSRF_TOKEN: 'tok' },
    fetchImpl: mockFetch,
  });

  assert.equal(res.conversation.id, 'new-conv-123');
  assert.deepEqual(
    sentBodies.map((b) => b.model),
    ['gemini-4-neon-high', 'gemini-4-neon']
  );
});
