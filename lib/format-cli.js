'use strict';

/**
 * CLI report formatters built on top of core formatting helpers.
 */
function createCliFormatters({
  formatTokens,
  formatPercent,
  formatUsd,
  renderBar,
  formatTurnsForecast,
}) {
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

  function formatCliScan(scanResult) {
    if (!scanResult) return 'Нет данных сканирования.';
    const lines = [
      '=== Context Monitor · Сканирование больших файлов ===',
      `Папка:    ${scanResult.rootDir}`,
      `Порог:    ${formatTokens(scanResult.thresholdTokens)} токенов | Проверено файлов: ${scanResult.scannedCount}${scanResult.truncated ? ' (лимит)' : ''}`,
    ];

    if (!scanResult.files || scanResult.files.length === 0) {
      lines.push('', 'Файлов, превышающих порог модульности, не найдено.');
      return lines.join('\n');
    }

    lines.push('', `Найдено кандидатов на разделение (${scanResult.files.length}):`);
    scanResult.files.forEach((f, idx) => {
      lines.push(
        `  ${idx + 1}. ~${formatTokens(f.estimatedTokens).padEnd(7)} (${String(f.lines).padStart(4)} строк · ${f.ratio}x)  ${f.relPath}`
      );
    });

    return lines.join('\n');
  }

  return {
    formatCliStatus,
    formatCliUsage,
    formatCliScan,
  };
}

module.exports = { createCliFormatters };
