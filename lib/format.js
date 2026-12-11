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
      lines.push(`> Рекомендация: запусти \`/compact\` или попроси сделать **Handoff в новый чат**.`);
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
    }
  }

  return {
    userMarkdown: userBlocks.join('\n\n'),
    modelSystemMessage: modelHints.join('\n'),
    toastTitle,
    toastBody,
  };
}

/**
 * Format full status report for CLI / Skill output.
 */
function formatCliStatus(metrics, state, config) {
  const warnPct = config.thresholds?.warnPercent ?? 25;
  const criticalPct = config.thresholds?.criticalPercent ?? 30;
  const windowLabel = `${formatTokens(metrics.windowTokens)}${metrics.windowIsEstimated ? ' (est.)' : ''}`;

  if (!metrics.hasData) {
    return [
      'Context Monitor — данных транскрипта пока нет.',
      `Окно по умолчанию: ${windowLabel} | Пороги: ${warnPct}% / ${criticalPct}%`,
    ].join('\n');
  }

  const lines = [
    `=== Context Monitor (${metrics.model}) ===`,
    `Контекст:  [${renderBar(metrics.percent, 24)}] ${formatPercent(metrics.percent)} (${formatTokens(metrics.currentContext)} / ${windowLabel})`,
    `Остаток:   до ${warnPct}%: ${formatTokens(metrics.remainingToWarn)} | до ${criticalPct}%: ${formatTokens(metrics.remainingToCritical)} | до 100%: ${formatTokens(metrics.remainingToFull)}`,
    `Токены:    uncached input ${formatTokens(metrics.inputTokens)} | cache read ${formatTokens(metrics.cacheReadTokens)} | total output ${formatTokens(metrics.totalOutputTokens)}`,
    `Кэш:       Cache Hit ${Math.round(metrics.cacheHitRate * 100)}%`,
    `Прогноз:   ${formatTurnsForecast(metrics, criticalPct)} | Сообщений: ${metrics.userTurnCount} | Шагов модели: ${metrics.stepCount}`,
    `Пороги:    ${warnPct}% / ${criticalPct}% (сработали: ${state?.triggeredThresholds?.length ? state.triggeredThresholds.map((t) => `${t}%`).join(', ') : 'нет'})`,
  ];

  if (state?.errorStreak?.count > 0) {
    lines.push(`Ошибки:    серия ${state.errorStreak.count} (${state.errorStreak.toolName})`);
  }

  if (metrics.heaviestSteps.length > 0) {
    lines.push('', 'Топ-5 пожирателей контекста:');
    metrics.heaviestSteps.slice(0, 5).forEach((item, idx) => {
      lines.push(`  ${idx + 1}. +${formatTokens(item.delta).padEnd(7)} [step ${item.stepIndex}] ${item.label}`);
    });
  }

  return lines.join('\n');
}

function formatCliUsage(report, periodKey = 'all') {
  if (!report || report.enabled === false) {
    return 'Учёт расхода и стоимости API отключён в настройках (costTracking.enabled = false).';
  }

  const labels = {
    session: 'Текущая сессия',
    '5h': 'Последние 5 часов',
    today: 'Сегодня',
    '7d': 'Последние 7 дней',
    '30d': 'Последние 30 дней',
  };

  const keysToShow =
    periodKey === 'all'
      ? ['session', '5h', 'today', '7d', '30d']
      : [periodKey];

  const lines = ['=== Context Monitor · Расход и эквивалент стоимости API ==='];

  for (const k of keysToShow) {
    const data = k === 'session' ? report.session : report.periods?.[k];
    if (!data) continue;
    const costPart = data.hasPricedModels
      ? `${formatUsd(data.pricedCostUsd)}${data.hasUnpricedModels ? ' (+ модели без тарифа)' : ''}`
      : 'нет тарифа';
    const savedPart = data.cacheSavedUsd > 0 ? ` · кэш сэкономил ${formatUsd(data.cacheSavedUsd)}` : '';
    lines.push(
      `${(labels[k] || k).padEnd(19)} ${costPart}${savedPart} | ${formatTokens(data.totalTokens)} tok (in ${formatTokens(data.inputTokens)}, cache ${formatTokens(data.cacheReadTokens)}, out ${formatTokens(data.outputTokens)}) | ${data.steps} шагов`
    );
  }

  const detailKey = periodKey === 'all' ? '30d' : periodKey;
  const detailData = detailKey === 'session' ? report.session : report.periods?.[detailKey];
  if (detailData && detailData.byModel && detailData.byModel.length > 0) {
    lines.push('', `Разбивка по моделям (${labels[detailKey] || detailKey}):`);
    for (const m of detailData.byModel) {
      const priceStr = m.priced ? formatUsd(m.costUsd) : 'нет тарифа';
      lines.push(
        `  - ${m.model}: ${priceStr} | ${formatTokens(m.totalTokens)} tok (in ${formatTokens(m.inputTokens)}, cache ${formatTokens(m.cacheReadTokens)}, out ${formatTokens(m.outputTokens)}) · ${m.steps} шагов`
      );
    }
  }

  return lines.join('\n');
}

module.exports = {
  formatTokens,
  formatPercent,
  formatUsd,
  renderBar,
  formatTurnsForecast,
  formatHookAlerts,
  formatCliStatus,
  formatCliUsage,
};
