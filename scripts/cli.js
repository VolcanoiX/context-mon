#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { loadConfig, DEFAULT_CONFIG_PATH } = require('../lib/config');
const { analyzeTranscriptFile } = require('../lib/transcript');
const { getStateFilePath, loadState } = require('../lib/state');
const { formatCliStatus, formatCliUsage, formatCliScan, formatTokens } = require('../lib/format');
const { scanWorkspaceLargeFiles } = require('../lib/file-guard');
const { computeUsageReport } = require('../lib/usage');
const { sendWindowsToast } = require('../lib/notify');
const {
  buildHandoffTemplate,
  writeHandoffFile,
  createHandoffConversation,
} = require('../lib/handoff');

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        args[key] = true;
      } else {
        args[key] = next;
        i++;
      }
    } else {
      args._.push(token);
    }
  }
  return args;
}

function resolveTranscriptAndArtifactDir(args) {
  if (args.transcript) {
    const tPath = path.resolve(args.transcript);
    const artifactDir = args['artifact-dir']
      ? path.resolve(args['artifact-dir'])
      : path.resolve(path.dirname(tPath), '..', '..');
    return { transcriptPath: tPath, artifactDir, conversationId: process.env.ANTIGRAVITY_CONVERSATION_ID || '' };
  }

  const convId = args['conversation-id'] || process.env.ANTIGRAVITY_CONVERSATION_ID || '';
  const home = os.homedir();

  if (convId) {
    const products = ['antigravity', 'antigravity-ide', 'antigravity-cli'];
    for (const prod of products) {
      const artifactDir = path.join(home, '.gemini', prod, 'brain', convId);
      const tPath = path.join(artifactDir, '.system_generated', 'logs', 'transcript.jsonl');
      if (fs.existsSync(tPath)) {
        return { transcriptPath: tPath, artifactDir, conversationId: convId };
      }
    }
  }

  return { transcriptPath: '', artifactDir: '', conversationId: convId };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0] || 'status';
  const config = loadConfig(process.env);

  if (cmd === 'status' || cmd === 'top') {
    const { transcriptPath, artifactDir, conversationId } = resolveTranscriptAndArtifactDir(args);
    const metrics = analyzeTranscriptFile(transcriptPath, config, args.model || '');
    const statePath = getStateFilePath({
      artifactDirectoryPath: artifactDir,
      conversationId,
      pluginDataDir: process.env.PLUGIN_DATA,
    });
    const state = loadState(statePath, conversationId);

    if (args.json) {
      const payload = {
        transcriptPath,
        conversationId,
        metrics: { ...metrics, steps: undefined },
        state,
        thresholds: config.thresholds,
      };
      console.log(JSON.stringify(payload, null, 2));
      return;
    }

    if (cmd === 'top') {
      const limit = Math.max(1, Number(args.limit) || 5);
      if (!metrics.hasData || metrics.heaviestSteps.length === 0) {
        console.log('Нет данных о шагах транскрипта.');
        return;
      }
      console.log(`Топ-${Math.min(limit, metrics.heaviestSteps.length)} пожирателей контекста (${metrics.model}):`);
      metrics.heaviestSteps.slice(0, limit).forEach((item, idx) => {
        console.log(`  ${idx + 1}. +${formatTokens(item.delta).padEnd(7)} [step ${item.stepIndex}] ${item.label}`);
      });
      return;
    }

    console.log(formatCliStatus(metrics, state, config));
    return;
  }

  if (cmd === 'usage') {
    const { transcriptPath, conversationId } = resolveTranscriptAndArtifactDir(args);
    const home = os.homedir();
    const appDataDirs = ['antigravity', 'antigravity-ide', 'antigravity-cli']
      .map((p) => path.join(home, '.gemini', p))
      .filter((d) => fs.existsSync(path.join(d, 'brain')));
    const report = computeUsageReport({
      currentTranscriptPath: transcriptPath,
      currentConversationId: conversationId,
      appDataDirs,
      config,
    });
    if (args.json) {
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    const period = typeof args.period === 'string' ? args.period : 'all';
    console.log(formatCliUsage(report, period));
    return;
  }

  if (cmd === 'handoff') {
    const { transcriptPath, artifactDir, conversationId } = resolveTranscriptAndArtifactDir(args);
    const metrics = analyzeTranscriptFile(transcriptPath, config, args.model || '');

    let handoffPath = args.file ? path.resolve(args.file) : '';
    let content = '';

    if (handoffPath && fs.existsSync(handoffPath)) {
      content = fs.readFileSync(handoffPath, 'utf8');
    } else {
      content = buildHandoffTemplate(metrics, {
        conversationId,
        title: args.title || '',
        notes: args.notes || '',
      });
      const outPath = args.out
        ? path.resolve(args.out)
        : path.join(artifactDir || process.cwd(), 'HANDOFF.md');
      handoffPath = writeHandoffFile(outPath, content);
      console.log(`Handoff saved: ${handoffPath}`);
    }

    if (args['open-chat']) {
      const inheritedModel =
        args.model ||
        (metrics.model && metrics.model !== 'unknown' ? metrics.model : '');
      const created = await createHandoffConversation({
        handoffPath,
        handoffContent: content,
        title: args.title || 'Session Handoff',
        model: inheritedModel,
        env: process.env,
      });
      const newId = created?.conversation?.id || created?.id || '';
      console.log(JSON.stringify({ ok: true, handoffPath, conversationId: newId }, null, 2));
    }
    return;
  }

  if (cmd === 'config') {
    const userPath = config._meta.userConfigPath;
    if (args.init) {
      if (fs.existsSync(userPath)) {
        console.log(`User config already exists: ${userPath}`);
      } else {
        fs.mkdirSync(path.dirname(userPath), { recursive: true });
        fs.copyFileSync(DEFAULT_CONFIG_PATH, userPath);
        console.log(`Created user config: ${userPath}`);
      }
      return;
    }
    console.log(JSON.stringify(config, null, 2));
    return;
  }

  if (cmd === 'scan') {
    const targetDir = args.dir || args._[1] || process.cwd();
    const limitTokens = args.limit ? Number(args.limit) : undefined;
    const report = scanWorkspaceLargeFiles(targetDir, config, { limitTokens });
    if (args.json) {
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    console.log(formatCliScan(report));
    return;
  }

  if (cmd === 'test-toast') {
    const sent = sendWindowsToast(
      'Context Monitor — тест уведомления',
      'Windows Toast уведомления работают корректно.'
    );
    console.log(sent ? 'Toast triggered.' : 'Toast skipped (non-Windows or disabled).');
    return;
  }

  console.error(`Unknown command: ${cmd}`);
  console.error('Usage: node scripts/cli.js <status|top|usage|scan|handoff|config|test-toast> [options]');
  process.exitCode = 1;
}

main().catch((err) => {
  console.error(err.message || String(err));
  process.exitCode = 1;
});
