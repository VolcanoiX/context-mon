'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const {
  normalizePathKey,
  clearFileGuardEntry,
  reconcileFileGuardState,
} = require('../lib/file-guard');
const { createEmptyState, loadState, saveState } = require('../lib/state');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeLargeContent(lines = 450) {
  return Array.from({ length: lines }, (_, i) => `export function item_${i}() { return "value_${i}_padding_text"; }`).join('\n');
}

test('clearFileGuardEntry removes file from notifiedFiles and pendingEvents', () => {
  const fp = path.join(os.tmpdir(), 'demo-big.js');
  const key = normalizePathKey(fp);
  const state = createEmptyState('conv-1');
  state.fileGuard.notifiedFiles[key] = { lastMode: 'banner', lastTokens: 5000, filePath: fp };
  state.fileGuard.pendingEvents.push({ kind: 'edit', filePath: fp, estimatedTokens: 5000 });

  const { nextState, changed } = clearFileGuardEntry(state, fp);
  assert.equal(changed, true);
  assert.deepEqual(nextState.fileGuard.notifiedFiles, {});
  assert.deepEqual(nextState.fileGuard.pendingEvents, []);
});

test('reconcileFileGuardState drops shrunk/deleted files and updates live token counts', () => {
  const dir = makeTempDir('cm-reconcile-');
  try {
    const shrunkFile = path.join(dir, 'shrunk.js');
    const deletedFile = path.join(dir, 'deleted.js');
    const stillBigFile = path.join(dir, 'still-big.js');

    fs.writeFileSync(shrunkFile, 'const x = 1;\n', 'utf8');
    fs.writeFileSync(stillBigFile, makeLargeContent(420), 'utf8');

    const state = createEmptyState('conv-2');
    state.fileGuard.notifiedFiles[normalizePathKey(shrunkFile)] = {
      lastMode: 'banner',
      lastTokens: 6000,
      filePath: shrunkFile,
    };
    state.fileGuard.notifiedFiles[normalizePathKey(deletedFile)] = {
      lastMode: 'banner',
      lastTokens: 5500,
      filePath: deletedFile,
    };
    state.fileGuard.notifiedFiles[normalizePathKey(stillBigFile)] = {
      lastMode: 'banner',
      lastTokens: 9999,
      filePath: stillBigFile,
    };

    const config = { fileGuard: { enabled: true, maxFileTokens: 3500 } };
    const res = reconcileFileGuardState(state, config);
    assert.equal(res.changed, true);

    const remainingKeys = Object.keys(res.nextState.fileGuard.notifiedFiles);
    assert.deepEqual(remainingKeys, [normalizePathKey(stillBigFile)]);
    const updatedEntry = res.nextState.fileGuard.notifiedFiles[normalizePathKey(stillBigFile)];
    assert.ok(updatedEntry.lastTokens > 3500 && updatedEntry.lastTokens !== 9999);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('sidecar getStatusSnapshot invalidates ETag and clears banner when tracked file shrinks on disk', async () => {
  const root = makeTempDir('cm-sidecar-fg-');
  try {
    const convId = 'conv-fg-refresh-01';
    const artifactDir = path.join(root, 'brain', convId);
    const logsDir = path.join(artifactDir, '.system_generated', 'logs');
    const scratchDir = path.join(artifactDir, 'scratch');
    fs.mkdirSync(logsDir, { recursive: true });
    fs.mkdirSync(scratchDir, { recursive: true });

    const transcriptPath = path.join(logsDir, 'transcript.jsonl');
    fs.writeFileSync(
      transcriptPath,
      JSON.stringify({
        stepIndex: 1,
        type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
        usage: { model: 'gemini-3.1-pro', inputTokens: 10000, cacheReadTokens: 20000, outputTokens: 500 },
      }) + '\n',
      'utf8'
    );

    const bigFile = path.join(root, 'monolith.js');
    fs.writeFileSync(bigFile, makeLargeContent(450), 'utf8');

    const statePath = path.join(scratchDir, '.context_mon_state.json');
    const state = createEmptyState(convId);
    const key = normalizePathKey(bigFile);
    state.fileGuard.notifiedFiles[key] = {
      lastMode: 'banner',
      lastTokens: 7000,
      filePath: bigFile,
      relPath: 'monolith.js',
    };
    saveState(statePath, state);

    const apiUrl = pathToFileURL(path.join(__dirname, '..', 'sidecars', 'context_panel', 'api.mjs')).href;
    const { getStatusSnapshot } = await import(apiUrl);
    const env = {
      ...process.env,
      ANTIGRAVITY_SIDECAR_APP_DATA_DIR: root,
      CONTEXT_MON_CONFIG: path.join(root, 'context-mon.json'),
    };

    const snap1 = getStatusSnapshot({ conversationId: convId, env });
    assert.equal(snap1.unchanged, false);
    assert.equal(Object.keys(snap1.state.fileGuard.notifiedFiles).length, 1);

    // Same file on disk -> ETag matches
    const snapUnchanged = getStatusSnapshot({ conversationId: convId, etag: snap1.etag, env });
    assert.equal(snapUnchanged.unchanged, true);

    // Shrink the file on disk (simulating /modular-split) without touching transcript/state
    fs.writeFileSync(bigFile, 'module.exports = { ok: true };\n', 'utf8');

    const snap2 = getStatusSnapshot({ conversationId: convId, etag: snap1.etag, env });
    assert.equal(snap2.unchanged, false, 'ETag must invalidate when tracked oversized file shrinks');
    assert.deepEqual(snap2.state.fileGuard.notifiedFiles, {});

    // Verify cleaned state was persisted
    const persisted = loadState(statePath, convId);
    assert.deepEqual(persisted.fileGuard.notifiedFiles, {});

    // Next poll with new ETag stabilizes
    const snap3 = getStatusSnapshot({ conversationId: convId, etag: snap2.etag, env });
    assert.equal(snap3.unchanged, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
