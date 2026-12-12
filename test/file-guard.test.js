'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { loadConfig } = require('../lib/config');
const {
  estimateTokens,
  evaluateReadFileGuard,
  scanWorkspaceLargeFiles,
  isRefactorCandidate,
} = require('../lib/file-guard');

const PLUGIN_ROOT = path.resolve(__dirname, '..');

function makeCodeLines(count, lineBody = 'const value = computeMetric(inputData, options);') {
  return Array.from({ length: count }, (_, i) => `// line ${i + 1}\n${lineBody}`).join('\n') + '\n';
}

test('estimateTokens accounts for ASCII code vs Cyrillic density', () => {
  const ascii = 'function hello(name) { return "hello " + name; }';
  const cyrillic = 'Привет мир, это тестовая строка на русском языке для проверки токенов';
  assert.ok(estimateTokens(ascii) > 5 && estimateTokens(ascii) < 30);
  // Cyrillic should yield higher token density per character than ASCII
  assert.ok(estimateTokens(cyrillic) / cyrillic.length > estimateTokens(ascii) / ascii.length);
});

test('evaluateReadFileGuard clamps full reads, allows bounded slices, and denies giant single-line files', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-fg-unit-'));
  try {
    const cfg = loadConfig({});
    const smallFile = path.join(tmpDir, 'small.js');
    const bigFile = path.join(tmpDir, 'big.js');
    const minifiedFile = path.join(tmpDir, 'bundle.min.js');
    const imgFile = path.join(tmpDir, 'pic.png');

    fs.writeFileSync(smallFile, 'console.log("hi");\n', 'utf8');
    // ~600 pairs = 1200 lines -> ~10k+ tokens (> 3500)
    fs.writeFileSync(bigFile, makeCodeLines(600), 'utf8');
    fs.writeFileSync(minifiedFile, 'a=1;'.repeat(8000), 'utf8');
    fs.writeFileSync(imgFile, Buffer.alloc(40000, 1));

    // 1. Small file -> allow
    assert.equal(evaluateReadFileGuard({ Path: smallFile }, cfg, [tmpDir]).action, 'allow');

    // 2. Binary extension -> allow
    assert.equal(evaluateReadFileGuard({ Path: imgFile }, cfg, [tmpDir]).action, 'allow');

    // 3. Large file full read -> overwrite StartLine/EndLine
    const clamped = evaluateReadFileGuard({ Path: bigFile }, cfg, [tmpDir]);
    assert.equal(clamped.action, 'overwrite');
    assert.equal(clamped.overwrite.StartLine, 1);
    assert.ok(clamped.overwrite.EndLine > 50 && clamped.overwrite.EndLine < 1200);
    assert.ok(clamped.stats.sliceTokens <= 3500);
    assert.equal(clamped.stats.isCandidate, true);

    // 4. Bounded slice within budget -> allow
    const bounded = evaluateReadFileGuard(
      { Path: bigFile, StartLine: 1, EndLine: 50 },
      cfg,
      [tmpDir]
    );
    assert.equal(bounded.action, 'allow');

    // 5. ByteOffset continuation -> allow
    const byteCont = evaluateReadFileGuard(
      { Path: bigFile, ByteOffset: 10000 },
      cfg,
      [tmpDir]
    );
    assert.equal(byteCont.action, 'allow');

    // 6. Single-line minified huge file -> deny with reason
    const denied = evaluateReadFileGuard({ Path: minifiedFile }, cfg, [tmpDir]);
    assert.equal(denied.action, 'deny');
    assert.match(denied.reason, /single-read budget|exceeds/i);
    assert.equal(denied.stats.isCandidate, false);

    // 7. Disabled -> allow
    const offCfg = { ...cfg, fileGuard: { ...cfg.fileGuard, enforceReadLimit: false } };
    assert.equal(evaluateReadFileGuard({ Path: bigFile }, offCfg, [tmpDir]).action, 'allow');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('scanWorkspaceLargeFiles finds oversized source files and skips excluded patterns', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-fg-scan-'));
  try {
    const cfg = loadConfig({});
    fs.mkdirSync(path.join(tmpDir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'node_modules', 'pkg'), { recursive: true });

    fs.writeFileSync(path.join(tmpDir, 'src', 'monolith.js'), makeCodeLines(500), 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'src', 'small.js'), 'module.exports = {};\n', 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'node_modules', 'pkg', 'huge.js'), makeCodeLines(500), 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'transcript.jsonl'), makeCodeLines(500), 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'package-lock.json'), makeCodeLines(500), 'utf8');

    const res = scanWorkspaceLargeFiles(tmpDir, cfg);
    assert.equal(res.files.length, 1);
    assert.equal(res.files[0].relPath, 'src/monolith.js');
    assert.ok(res.files[0].estimatedTokens > 3500);
    assert.equal(isRefactorCandidate(path.join(tmpDir, 'transcript.jsonl'), [tmpDir], cfg), false);
    assert.equal(isRefactorCandidate(path.join(tmpDir, 'src', 'monolith.js'), [tmpDir], cfg), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('scanWorkspaceLargeFiles and isRefactorCandidate respect root and nested .gitignore rules', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-fg-gitignore-'));
  try {
    const cfg = loadConfig({});
    fs.mkdirSync(path.join(tmpDir, 'generated'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'src', 'nested'), { recursive: true });

    fs.writeFileSync(
      path.join(tmpDir, '.gitignore'),
      [
        '# comment',
        'generated/',
        '*.gen.ts',
        '!keep.gen.ts',
        '/root-only.js',
      ].join('\n') + '\n',
      'utf8'
    );
    fs.writeFileSync(path.join(tmpDir, 'src', '.gitignore'), 'local-cache.js\n', 'utf8');

    const ignoredDirFile = path.join(tmpDir, 'generated', 'big.js');
    const ignoredGlobFile = path.join(tmpDir, 'src', 'schema.gen.ts');
    const negatedFile = path.join(tmpDir, 'src', 'keep.gen.ts');
    const anchoredRootIgnored = path.join(tmpDir, 'root-only.js');
    const anchoredSubKept = path.join(tmpDir, 'src', 'root-only.js');
    const nestedIgnored = path.join(tmpDir, 'src', 'nested', 'local-cache.js');
    const normalFile = path.join(tmpDir, 'src', 'app.js');

    for (const f of [
      ignoredDirFile,
      ignoredGlobFile,
      negatedFile,
      anchoredRootIgnored,
      anchoredSubKept,
      nestedIgnored,
      normalFile,
    ]) {
      fs.writeFileSync(f, makeCodeLines(500), 'utf8');
    }

    const res = scanWorkspaceLargeFiles(tmpDir, cfg);
    const found = res.files.map((f) => f.relPath).sort();
    assert.deepEqual(found, ['src/app.js', 'src/keep.gen.ts', 'src/root-only.js']);

    assert.equal(isRefactorCandidate(ignoredDirFile, [tmpDir], cfg), false);
    assert.equal(isRefactorCandidate(ignoredGlobFile, [tmpDir], cfg), false);
    assert.equal(isRefactorCandidate(anchoredRootIgnored, [tmpDir], cfg), false);
    assert.equal(isRefactorCandidate(nestedIgnored, [tmpDir], cfg), false);
    assert.equal(isRefactorCandidate(negatedFile, [tmpDir], cfg), true);
    assert.equal(isRefactorCandidate(anchoredSubKept, [tmpDir], cfg), true);
    assert.equal(isRefactorCandidate(normalFile, [tmpDir], cfg), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('E2E hooks: PreToolUse read clamp, manual banner mode, autoSplit mode, and deduplication', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-fg-e2e-'));
  try {
    const wsDir = path.join(tmpDir, 'workspace');
    const artifactDir = path.join(tmpDir, 'artifacts');
    const cfgPath = path.join(tmpDir, 'context-mon.json');
    const transcriptPath = path.join(tmpDir, 'transcript.jsonl');
    fs.mkdirSync(wsDir, { recursive: true });
    fs.mkdirSync(artifactDir, { recursive: true });

    const bigCodePath = path.join(wsDir, 'big-module.js');
    const bigLogPath = path.join(tmpDir, 'transcript.jsonl');
    fs.writeFileSync(bigCodePath, makeCodeLines(550), 'utf8');
    fs.writeFileSync(bigLogPath, makeCodeLines(550), 'utf8');

    // Manual mode (autoSplit: false)
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({
        fileGuard: {
          enabled: true,
          enforceReadLimit: true,
          autoSplit: false,
          maxFileTokens: 3500,
          maxReadTokens: 3500,
        },
      }),
      'utf8'
    );

    const env = {
      ...process.env,
      CONTEXT_MON_CONFIG: cfgPath,
      CONTEXT_MON_DISABLE_TOAST: '1',
    };

    // 1. PreToolUse clamps read_file on external .jsonl log
    const preLog = spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'hooks', 'on-pre-tool.js')], {
      input: JSON.stringify({
        conversationId: 'conv-fg-1',
        artifactDirectoryPath: artifactDir,
        workspacePaths: [wsDir],
        toolCall: { id: 't1', name: 'read_file', args: { Path: bigLogPath } },
      }),
      encoding: 'utf8',
      env,
    });
    assert.equal(preLog.status, 0);
    const preLogOut = JSON.parse(preLog.stdout);
    assert.equal(preLogOut.decision, 'allow');
    assert.equal(preLogOut.overwrite.StartLine, 1);
    assert.ok(preLogOut.overwrite.EndLine > 50);

    // PreInvocation returns {} for read clamp (no metadata map that panics Antigravity scrubMessage, 0 model tokens)
    const inv1 = spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'hooks', 'on-invocation.js')], {
      input: JSON.stringify({
        conversationId: 'conv-fg-1',
        artifactDirectoryPath: artifactDir,
        transcriptPath: '',
        workspacePaths: [wsDir],
        hookEventName: 'PreInvocation',
      }),
      encoding: 'utf8',
      env,
    });
    assert.equal(inv1.status, 0);
    assert.deepEqual(JSON.parse(inv1.stdout), {});

    // 2. PostToolUse after write_file in manual mode -> 0 model tokens ({}), recorded in state for side panel
    const postManual = spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'hooks', 'on-post-tool.js')], {
      input: JSON.stringify({
        conversationId: 'conv-fg-1',
        artifactDirectoryPath: artifactDir,
        workspacePaths: [wsDir],
        toolCall: { id: 't2', name: 'write_file', args: { Path: bigCodePath } },
      }),
      encoding: 'utf8',
      env,
    });
    assert.equal(postManual.status, 0);

    const inv2 = spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'hooks', 'on-invocation.js')], {
      input: JSON.stringify({
        conversationId: 'conv-fg-1',
        artifactDirectoryPath: artifactDir,
        transcriptPath: '',
        workspacePaths: [wsDir],
        hookEventName: 'PreInvocation',
      }),
      encoding: 'utf8',
      env,
    });
    assert.deepEqual(JSON.parse(inv2.stdout), {});

    // 3. Switch to autoSplit: true and edit the same file -> upgrades banner -> auto instruction (no metadata map!)
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({
        fileGuard: {
          enabled: true,
          enforceReadLimit: true,
          autoSplit: true,
          maxFileTokens: 3500,
          maxReadTokens: 3500,
        },
      }),
      'utf8'
    );

    spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'hooks', 'on-post-tool.js')], {
      input: JSON.stringify({
        conversationId: 'conv-fg-1',
        artifactDirectoryPath: artifactDir,
        workspacePaths: [wsDir],
        toolCall: { id: 't3', name: 'edit_file', args: { Path: bigCodePath } },
      }),
      encoding: 'utf8',
      env,
    });

    const inv3 = spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'hooks', 'on-invocation.js')], {
      input: JSON.stringify({
        conversationId: 'conv-fg-1',
        artifactDirectoryPath: artifactDir,
        transcriptPath: '',
        workspacePaths: [wsDir],
        hookEventName: 'PreInvocation',
      }),
      encoding: 'utf8',
      env,
    });
    const inv3Out = JSON.parse(inv3.stdout);
    assert.equal(inv3Out.injectSteps[0].systemMessage.metadata, undefined);
    assert.match(inv3Out.injectSteps[0].systemMessage.systemMessage, /modular-split/);

    // 4. Repeat edit on same file without >30% growth -> deduplicated (returns {})
    spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'hooks', 'on-post-tool.js')], {
      input: JSON.stringify({
        conversationId: 'conv-fg-1',
        artifactDirectoryPath: artifactDir,
        workspacePaths: [wsDir],
        toolCall: { id: 't4', name: 'edit_file', args: { Path: bigCodePath } },
      }),
      encoding: 'utf8',
      env,
    });
    const inv4 = spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'hooks', 'on-invocation.js')], {
      input: JSON.stringify({
        conversationId: 'conv-fg-1',
        artifactDirectoryPath: artifactDir,
        transcriptPath: '',
        workspacePaths: [wsDir],
        hookEventName: 'PreInvocation',
      }),
      encoding: 'utf8',
      env,
    });
    assert.deepEqual(JSON.parse(inv4.stdout), {});
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
