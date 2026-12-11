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

/**
 * Create a new Antigravity conversation via local ConversationService Connect API.
 */
async function createHandoffConversation({
  handoffPath,
  handoffContent,
  title = 'Session Handoff',
  model = '',
  env = process.env,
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

  const body = {
    title,
    tags: ['handoff', 'context-mon'],
    prompt: [{ text: promptText }],
  };
  if (projectId) body.projectId = projectId;
  if (model) body.model = model;

  const url = `http://${lsAddress}/product.v1.ConversationService/CreateConversation`;
  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Connect-Protocol-Version': '1',
      'x-antigravity-csrf-token': csrfToken,
    },
    body: JSON.stringify(body),
  });

  const text = await resp.text();
  if (!resp.ok) {
    throw new Error(`CreateConversation failed (${resp.status}): ${text.slice(0, 300)}`);
  }

  return JSON.parse(text);
}

module.exports = {
  buildHandoffTemplate,
  writeHandoffFile,
  createHandoffConversation,
};
