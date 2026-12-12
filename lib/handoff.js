'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { formatTokens, formatPercent } = require('./format');

/**
 * Build a starter HANDOFF.md template pre-populated with live session telemetry.
 */
function buildHandoffTemplate(metrics, { conversationId = '', title = '', notes = '' } = {}) {
  const now = new Date().toISOString();
  const filesList = (metrics.touchedFiles || [])
    .slice(0, 15)
    .map((f) => `- \`${f}\``)
    .join('\n') || '- *(нет затронутых файлов)*';

  const topSteps = (metrics.heaviestSteps || [])
    .slice(0, 3)
    .map((h, i) => `${i + 1}. +${formatTokens(h.delta)} — ${h.label}`)
    .join('\n') || '- *(нет данных)*';

  return [
    `# Session Handoff${title ? `: ${title}` : ''}`,
    '',
    '## Метаданные сессии',
    `- **Дата:** ${now}`,
    `- **Исходный чат:** \`${conversationId || 'unknown'}\``,
    `- **Модель:** \`${metrics.model}\``,
    `- **Контекст на момент переноса:** ${formatPercent(metrics.percent)} (${formatTokens(metrics.currentContext)} / ${formatTokens(metrics.windowTokens)}) · Шагов: ${metrics.stepCount}`,
    '',
    '## Цель и текущий прогресс',
    notes || '*(Заполни: что решаем, что уже сделано, что осталось)*',
    '',
    '## Ключевые файлы сессии',
    filesList,
    '',
    '## Самые тяжёлые шаги (чтобы не перечитывать лишнее)',
    topSteps,
    '',
    '## Следующий конкретный шаг',
    '*(Укажи первое действие для нового чата)*',
    '',
  ].join('\n');
}

function writeHandoffFile(targetPath, content) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, content, 'utf8');
  return targetPath;
}

function resolveModelTierAlias(model) {
  const m = String(model || '').trim().toLowerCase();
  if (!m) return '';
  if (m === 'flash_lite' || m === 'flash' || m === 'pro') return m;
  if (/(?:^|[-_])(flash[-_]lite|lite|mini|haiku)(?:$|[-_])/.test(m)) {
    return 'flash_lite';
  }
  if (/(?:^|[-_])(flash|hydrogen)(?:$|[-_])/.test(m)) {
    return 'flash';
  }
  return 'pro';
}

function buildModelCandidates(model) {
  const raw = String(model || '').trim();
  if (!raw || raw.toLowerCase() === 'unknown') return [''];

  const list = [];
  const pushUnique = (val) => {
    if (!list.includes(val)) list.push(val);
  };

  pushUnique(raw);
  const stripped = raw.replace(/-(high|medium|low)$/i, '');
  if (stripped && stripped !== raw) pushUnique(stripped);

  const tier = resolveModelTierAlias(raw);
  if (tier) pushUnique(tier);
  pushUnique('');
  return list;
}

/**
 * Create a new Antigravity conversation via local ConversationService Connect API.
 * Preserves the active session model (falling back to base model ID / tier alias if rejected).
 */
async function createHandoffConversation({
  handoffPath,
  handoffContent,
  title = 'Session Handoff',
  model = '',
  env = process.env,
  fetchImpl = fetch,
}) {
  const lsAddress = env.ANTIGRAVITY_LS_ADDRESS || 'localhost:5387';
  const csrfToken = env.ANTIGRAVITY_CSRF_TOKEN || '';
  const projectId = env.ANTIGRAVITY_PROJECT_ID || '';

  const promptText = [
    `Продолжаем работу из предыдущей сессии (Handoff).`,
    handoffPath ? `Файл резюме: ${handoffPath}` : '',
    '',
    handoffContent || '',
  ]
    .filter((x) => x !== undefined)
    .join('\n')
    .trim();

  const url = `http://${lsAddress}/product.v1.ConversationService/CreateConversation`;
  const candidates = buildModelCandidates(model);
  let lastError = null;

  for (let i = 0; i < candidates.length; i++) {
    const candidateModel = candidates[i];
    const body = {
      title,
      tags: ['handoff', 'context-mon'],
      prompt: [{ text: promptText }],
    };
    if (projectId) body.projectId = projectId;
    if (candidateModel) body.model = candidateModel;

    const resp = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': csrfToken,
      },
      body: JSON.stringify(body),
    });

    const text = await resp.text();
    if (resp.ok) {
      return JSON.parse(text);
    }

    lastError = new Error(`CreateConversation failed (${resp.status}): ${text.slice(0, 300)}`);
    const isModelReject = (resp.status === 400 || resp.status === 404 || resp.status === 422) && candidateModel;
    if (!isModelReject || i === candidates.length - 1) {
      throw lastError;
    }
  }

  throw lastError || new Error('CreateConversation failed');
}

module.exports = {
  buildHandoffTemplate,
  writeHandoffFile,
  resolveModelTierAlias,
  buildModelCandidates,
  createHandoffConversation,
};
