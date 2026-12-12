import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  invalidateUsageCache,
  isValidConversationId,
  loadLibsFresh,
  locateConversationFiles,
  resolveAppDataDirs,
} from './discovery.mjs';

function buildPublicConfigSlice(cfg) {
  return {
    thresholds: cfg.thresholds,
    detectors: cfg.detectors,
    notifications: cfg.notifications,
    fileGuard: cfg.fileGuard,
    costTracking: cfg.costTracking,
    userModelPricingKeys: cfg._meta.userModelPricingKeys || [],
    modelWindows: cfg.modelWindows,
  };
}

export function updatePanelConfig(body = {}, env = process.env) {
  const patch = {};

  if (body.thresholds && typeof body.thresholds === 'object') {
    patch.thresholds = {};
    const warn = Number(body.thresholds.warnPercent);
    const crit = Number(body.thresholds.criticalPercent);
    const hyst = Number(body.thresholds.hysteresisPercent);
    if (Number.isFinite(warn) && warn >= 1 && warn <= 95) patch.thresholds.warnPercent = warn;
    if (Number.isFinite(crit) && crit >= 1 && crit <= 99) patch.thresholds.criticalPercent = crit;
    if (Number.isFinite(hyst) && hyst >= 0 && hyst <= 20) patch.thresholds.hysteresisPercent = hyst;
  }

  if (body.detectors && typeof body.detectors === 'object') {
    patch.detectors = {};
    const heavy = Number(body.detectors.heavyStepTokens);
    const errLoop = Number(body.detectors.errorLoopCount);
    const cmMin = Number(body.detectors.cacheMissMinContext);
    const cmDrop = Number(body.detectors.cacheMissDropBelow);
    if (Number.isFinite(heavy) && heavy >= 1000) patch.detectors.heavyStepTokens = Math.round(heavy);
    if (Number.isFinite(errLoop) && errLoop >= 1 && errLoop <= 20) patch.detectors.errorLoopCount = Math.round(errLoop);
    if (Number.isFinite(cmMin) && cmMin >= 1000) patch.detectors.cacheMissMinContext = Math.round(cmMin);
    if (Number.isFinite(cmDrop) && cmDrop >= 0.01 && cmDrop <= 0.95) patch.detectors.cacheMissDropBelow = cmDrop;
  }

  if (body.notifications && typeof body.notifications === 'object') {
    patch.notifications = {};
    for (const k of ['chatBanner', 'windowsToast', 'modelHintAtWarn', 'modelHintAtCritical', 'modelHintOnErrorLoop']) {
      if (typeof body.notifications[k] === 'boolean') {
        patch.notifications[k] = body.notifications[k];
      }
    }
  }

  if (body.fileGuard && typeof body.fileGuard === 'object') {
    patch.fileGuard = {};
    for (const k of ['enabled', 'enforceReadLimit', 'autoSplit']) {
      if (typeof body.fileGuard[k] === 'boolean') {
        patch.fileGuard[k] = body.fileGuard[k];
      }
    }
    const maxFile = Number(body.fileGuard.maxFileTokens);
    const maxRead = Number(body.fileGuard.maxReadTokens);
    if (Number.isFinite(maxFile) && maxFile >= 500 && maxFile <= 50000) {
      patch.fileGuard.maxFileTokens = Math.round(maxFile);
    }
    if (Number.isFinite(maxRead) && maxRead >= 500 && maxRead <= 50000) {
      patch.fileGuard.maxReadTokens = Math.round(maxRead);
    }
  }

  const { configMod } = loadLibsFresh();

  if (typeof body.deleteModelPricingKey === 'string' && body.deleteModelPricingKey.trim()) {
    const keyToDelete = body.deleteModelPricingKey.trim();
    const res = configMod.deleteUserModelPricing(keyToDelete, env);
    invalidateUsageCache();
    return {
      ok: true,
      userConfigPath: res.path,
      config: buildPublicConfigSlice(res.config),
    };
  }

  if (body.costTracking && typeof body.costTracking === 'object') {
    patch.costTracking = {};
    if (typeof body.costTracking.enabled === 'boolean') {
      patch.costTracking.enabled = body.costTracking.enabled;
    }
    if (body.costTracking.modelPricing && typeof body.costTracking.modelPricing === 'object') {
      const cleanedPricing = {};
      for (const [rawKey, rawVal] of Object.entries(body.costTracking.modelPricing)) {
        const key = String(rawKey || '').trim();
        if (!key) continue;
        if (rawVal === null || rawVal === false) {
          cleanedPricing[key] = null;
          continue;
        }
        if (rawVal && typeof rawVal === 'object') {
          const input = Number(rawVal.input);
          const output = Number(rawVal.output);
          const cacheRead = rawVal.cacheRead !== undefined ? Number(rawVal.cacheRead) : input;
          if (
            Number.isFinite(input) && input >= 0 &&
            Number.isFinite(output) && output >= 0 &&
            Number.isFinite(cacheRead) && cacheRead >= 0
          ) {
            cleanedPricing[key] = { input, cacheRead, output };
          }
        }
      }
      if (Object.keys(cleanedPricing).length > 0) {
        patch.costTracking.modelPricing = cleanedPricing;
      }
    }
  }

  const saved = configMod.saveUserConfig(patch, env);
  invalidateUsageCache();
  return {
    ok: true,
    userConfigPath: saved.path,
    config: buildPublicConfigSlice(saved.config),
  };
}

export async function runPanelHandoff({
  conversationId = '',
  title = 'Session Handoff',
  notes = '',
  openChat = false,
  env = process.env,
} = {}) {
  const { configMod, transcriptMod, handoffMod } = loadLibsFresh();
  const config = configMod.loadConfig(env);
  const located = locateConversationFiles(conversationId, env);
  const metrics = transcriptMod.analyzeTranscriptFile(located.transcriptPath, config);

  const content = handoffMod.buildHandoffTemplate(metrics, {
    conversationId: located.conversationId,
    title,
    notes,
  });

  const outPath = join(located.artifactDir || homedir(), 'HANDOFF.md');
  handoffMod.writeHandoffFile(outPath, content);

  if (!openChat) {
    return { ok: true, handoffPath: outPath, openedChat: false };
  }

  const inheritedModel =
    metrics.model && metrics.model !== 'unknown' ? metrics.model : '';
  const created = await handoffMod.createHandoffConversation({
    handoffPath: outPath,
    handoffContent: content,
    title: title || 'Session Handoff',
    model: inheritedModel,
    env,
  });
  const newConversationId = created?.conversation?.id || created?.id || '';
  return {
    ok: true,
    handoffPath: outPath,
    openedChat: true,
    newConversationId,
  };
}

export function triggerTestToast() {
  const { notifyMod } = loadLibsFresh();
  const sent = notifyMod.sendWindowsToast(
    'Context Monitor — тест уведомления',
    'Боковая панель и Windows Toast работают корректно.'
  );
  return { ok: sent };
}

function resolveAgentApiCommand(env = process.env) {
  if (env.ANTIGRAVITY_AGENTAPI_EXE && existsSync(env.ANTIGRAVITY_AGENTAPI_EXE)) {
    return { command: env.ANTIGRAVITY_AGENTAPI_EXE, prefixArgs: ['agentapi'] };
  }
  if (env.ANTIGRAVITY_AGENTAPI_BIN) {
    return { command: env.ANTIGRAVITY_AGENTAPI_BIN, prefixArgs: [] };
  }

  const appDataDirs = resolveAppDataDirs(env);
  const batCandidates = [];
  for (const dir of appDataDirs) {
    batCandidates.push(join(dir, 'bin', process.platform === 'win32' ? 'agentapi.bat' : 'agentapi'));
  }
  batCandidates.push(
    join(homedir(), '.gemini', 'antigravity', 'bin', process.platform === 'win32' ? 'agentapi.bat' : 'agentapi')
  );

  for (const candidate of batCandidates) {
    if (!existsSync(candidate)) continue;
    if (process.platform === 'win32' && candidate.toLowerCase().endsWith('.bat')) {
      try {
        const content = readFileSync(candidate, 'utf8');
        const match = content.match(/"([^"]+\.exe)"\s+agentapi/i);
        if (match && existsSync(match[1])) {
          return { command: match[1], prefixArgs: ['agentapi'] };
        }
      } catch {
        // fallback to running candidate directly
      }
      return { command: 'cmd.exe', prefixArgs: ['/c', candidate] };
    }
    return { command: candidate, prefixArgs: [] };
  }

  return { command: 'agentapi', prefixArgs: [] };
}

/**
 * Trigger the /modular-split skill directly in the active conversation via `agentapi send-message --as-user`.
 */
export async function triggerPanelModularSplit({
  conversationId = '',
  filePath = '',
  env = process.env,
} = {}) {
  const located = locateConversationFiles(conversationId, env);
  const targetConvId = located.conversationId || conversationId;
  if (!isValidConversationId(targetConvId)) {
    throw new Error('Активный чат не определён — невозможно отправить команду /modular-split.');
  }

  const cleanFile = typeof filePath === 'string' ? filePath.trim() : '';
  const prompt = cleanFile
    ? `/modular-split Проанализируй большой файл "${cleanFile}" по скиллу modular-split и предложи план его модульного разделения.`
    : '/modular-split Просканируй проект на большие файлы по скиллу modular-split (с учётом .gitignore) и предложи план их модульного разделения.';

  const { command, prefixArgs } = resolveAgentApiCommand(env);
  const args = [...prefixArgs, 'send-message', '--as-user', targetConvId, prompt];

  await new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // ignore
      }
      reject(new Error('agentapi send-message timed out'));
    }, 15000);

    child.stdout?.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr?.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        reject(new Error((stderr || stdout || `agentapi exited with code ${code}`).trim().slice(0, 300)));
      }
    });
  });

  return {
    ok: true,
    conversationId: targetConvId,
    filePath: cleanFile,
    prompt,
  };
}
