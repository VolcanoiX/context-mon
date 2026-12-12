'use strict';

function formatTokens(n) {
  const num = Number(n) || 0;
  if (Math.abs(num) >= 1_000_000) {
    return `${(num / 1_000_000).toFixed(2)}M`;
  }
  if (Math.abs(num) >= 1_000) {
    return `${(num / 1_000).toFixed(1)}k`;
  }
  return String(Math.round(num));
}

function formatPercent(pct) {
  return `${(Number(pct) || 0).toFixed(1)}%`;
}

function formatUsd(amount) {
  if (amount === null || amount === undefined || !Number.isFinite(Number(amount))) {
    return '—';
  }
  const n = Number(amount);
  if (n === 0) return '$0.00';
  if (Math.abs(n) < 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(2)}`;
}

function renderBar(percent, width = 20) {
  const clamped = Math.max(0, Math.min(100, Number(percent) || 0));
  const filled = Math.round((clamped / 100) * width);
  return '█'.repeat(filled) + '░'.repeat(Math.max(0, width - filled));
}

function formatTurnsForecast(metrics, targetPct = 30) {
  const steps = metrics.stepsUntilNextThreshold ?? metrics.turnsUntilCritical;
  const userTurns = metrics.userTurnsUntilNextThreshold;
  const pct = metrics.nextThresholdPct ?? targetPct;

  if (steps === 0) {
    return `порог ${pct}% достигнут`;
  }
  if (steps === null && userTurns === null) {
    return 'мало данных для прогноза';
  }
  const parts = [];
  if (userTurns !== null && userTurns !== undefined) {
    parts.push(`~${userTurns} сообщ.`);
  }
  if (steps !== null && steps !== undefined) {
    parts.push(`~${steps} шагов`);
  }
  return `${parts.join(' / ')} до ${pct}%`;
}

/**
 * Format hook alerts into { userMarkdown, modelSystemMessage, toastTitle, toastBody }.
 */
function formatHookAlerts(alerts, metrics, config) {
  const criticalPct = config.thresholds?.criticalPercent ?? 30;
  const userBlocks = [];
  const modelHints = [];
  let toastTitle = '';
  let toastBody = '';

  const windowLabel = `${formatTokens(metrics.windowTokens)}${metrics.windowIsEstimated ? ' est.' : ''}`;
  const cacheStr = `${Math.round((metrics.cacheHitRate || 0) * 100)}%`;

  for (const alert of alerts) {
    if (alert.type === 'threshold_warn') {
      const forecast = formatTurnsForecast(metrics, criticalPct);
      userBlocks.push(
        [
          `> **Context Monitor · ${formatPercent(metrics.percent)}** (порог ${alert.threshold}%)`,
          `> \`${renderBar(metrics.percent)}\` **${formatTokens(metrics.currentContext)} / ${windowLabel}** · Cache: **${cacheStr}** · Осталось до ${criticalPct}%: **${formatTokens(metrics.remainingToCritical)}** (${forecast})`,
        ].join('\n')
      );
      if (alert.toast && !toastTitle) {
        toastTitle = `Context Monitor: ${formatPercent(metrics.percent)} окна`;
        toastBody = `${formatTokens(metrics.currentContext)} / ${windowLabel} · Cache ${cacheStr} · ${forecast}`;
      }
      if (alert.modelHint) {
        modelHints.push(
          `[Context Monitor] First context threshold reached: ${formatPercent(metrics.percent)} (${formatTokens(metrics.currentContext)} / ${windowLabel}, threshold ${alert.threshold}%). Finish only your current atomic action (do not leave a file edit half-done and do not start new subtasks or broad file reads), then pause, briefly summarize what has been completed and where we stopped, and ask the user whether to compact context (/compact) or continue as-is.`
        );
      }
    } else if (alert.type === 'threshold_critical') {
      const topLines = (metrics.heaviestSteps || [])
        .slice(0, 3)
        .map((h, i) => `> ${i + 1}. \`+${formatTokens(h.delta)}\` — ${h.label}`);

      const lines = [
        `> **Context Monitor · ${formatPercent(metrics.percent)}** (достигнут порог ${alert.threshold}%)`,
        `> \`${renderBar(metrics.percent)}\` **${formatTokens(metrics.currentContext)} / ${windowLabel}** · Cache: **${cacheStr}** · Шагов: **${metrics.stepCount}**`,
      ];
      if (topLines.length > 0) {
        lines.push(`> **Топ пожирателей:**`);
        lines.push(...topLines);
      }
      lines.push(`> Рекомендация: запусти \`/compact\` или \`/handoff\` для перехода в новый чат.`);
      userBlocks.push(lines.join('\n'));

      if (alert.toast) {
        toastTitle = `Context Monitor: ${formatPercent(metrics.percent)} (порог ${alert.threshold}%)`;
        toastBody = `${formatTokens(metrics.currentContext)} / ${windowLabel} — рекомендуется /compact или Handoff`;
      }
      if (alert.modelHint) {
        modelHints.push(
          `[Context Monitor] The conversation context has reached ${formatPercent(metrics.percent)} (${formatTokens(metrics.currentContext)} / ${windowLabel}). Finish the current atomic subtask cleanly, avoid unnecessary broad file reads, and briefly suggest running /compact or creating a Handoff summary for a fresh chat.`
        );
      }
    } else if (alert.type === 'heavy_step') {
      userBlocks.push(
        `> **Context Monitor · Тяжёлый шаг:** \`+${formatTokens(alert.delta)}\` токенов за один шаг (${alert.label}) · Сейчас: **${formatPercent(metrics.percent)}**`
      );
    } else if (alert.type === 'cache_miss') {
      const prevPct = Math.round((alert.prevRate || 0) * 100);
      const curPct = Math.round((alert.currentRate || 0) * 100);
      userBlocks.push(
        `> **Context Monitor · Сброс prompt-кэша:** Cache Hit упал с **${prevPct}%** до **${curPct}%** на контексте **${formatTokens(metrics.currentContext)}** (кэш протух или перестроился).`
      );
    } else if (alert.type === 'error_loop') {
      userBlocks.push(
        `> **Context Monitor · Зацикливание ошибок:** инструмент \`${alert.toolName}\` завершился с ошибкой **${alert.count} раза подряд**. Последняя ошибка: \`${String(alert.lastError || '').slice(0, 140)}\``
      );
      if (alert.toast && !toastTitle) {
        toastTitle = `Context Monitor: цикл ошибок (${alert.toolName})`;
        toastBody = `${alert.count} ошибки подряд — предложено сменить стратегию`;
      }
      if (alert.modelHint) {
        modelHints.push(
          `[Context Monitor] Tool "${alert.toolName}" has failed ${alert.count} times in a row. Stop repeating the same failing call, diagnose the root cause, switch strategy, or ask the user for clarification.`
        );
      }
    } else if (alert.type === 'large_file_auto_split') {
      const targetStr = `\`${alert.relPath || alert.filePath}\``;
      const linesPart = alert.lines > 0 ? `, ${alert.lines} строк` : '';
      userBlocks.push(
        `> **Context Monitor · Модульное разделение (Авто):** ${targetStr} достиг **~${formatTokens(alert.estimatedTokens)}** tok${linesPart} (планка **${formatTokens(alert.limitTokens)}**). Модели передана инструкция разбить файл по \`/modular-split\`.`
      );
      if (alert.modelHint) {
        modelHints.push(
          `[Context Monitor] Project file "${alert.filePath}" now has ~${formatTokens(alert.estimatedTokens)} tokens (${alert.lines} lines), exceeding the modular threshold (${formatTokens(alert.limitTokens)} tokens). Finish your current atomic edit cleanly, then activate the "modular-split" skill and split this file into cohesive modules (target <= ${formatTokens(alert.limitTokens)} tokens per module), preserving public exports/imports and verifying with tests or checks.`
        );
      }
    } else if (alert.type === 'large_file_warn') {
      const targetStr = `\`${alert.relPath || alert.filePath}\``;
      const linesPart = alert.lines > 0 ? `, ${alert.lines} строк` : '';
      userBlocks.push(
        `> **Context Monitor · Большой файл:** ${targetStr} — **~${formatTokens(alert.estimatedTokens)}** tok${linesPart} (планка **${formatTokens(alert.limitTokens)}**). Запусти \`/modular-split\` для анализа и разбивки на модули.`
      );
    } else if (alert.type === 'read_clamped') {
      const targetStr = `\`${alert.relPath || alert.filePath}\``;
      const splitTip = alert.isCandidate && alert.estimatedTokens > alert.maxFileTokens
        ? ` · Файл превышает планку **${formatTokens(alert.maxFileTokens)}** — можно разбить через \`/modular-split\`.`
        : '';
      if (alert.denied) {
        userBlocks.push(
          `> **Context Monitor · Лимит чтения:** \`read_file(${alert.relPath || alert.filePath})\` заблокирован — строка ${alert.startLine} занимает **~${formatTokens(alert.sliceTokens)}** tok (лимит **${formatTokens(alert.maxReadTokens)}**).${splitTip}`
        );
      } else {
        userBlocks.push(
          `> **Context Monitor · Лимит чтения:** \`read_file(${alert.relPath || alert.filePath})\` ограничен строками \`${alert.startLine}–${alert.safeEndLine}\` (≤ **${formatTokens(alert.maxReadTokens)}** tok из ~${formatTokens(alert.estimatedTokens)} tok).${splitTip}`
        );
      }
    }
  }

  return {
    userMarkdown: userBlocks.join('\n\n'),
    modelSystemMessage: modelHints.join('\n'),
    toastTitle,
    toastBody,
  };
}

const { createCliFormatters } = require('./format-cli');

const {
  formatCliStatus,
  formatCliUsage,
  formatCliScan,
} = createCliFormatters({
  formatTokens,
  formatPercent,
  formatUsd,
  renderBar,
  formatTurnsForecast,
});

module.exports = {
  formatTokens,
  formatPercent,
  formatUsd,
  renderBar,
  formatTurnsForecast,
  formatHookAlerts,
  formatCliStatus,
  formatCliUsage,
  formatCliScan,
};
