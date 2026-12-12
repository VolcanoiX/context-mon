(() => {
  const CM = window.__CM_UI__;
  const { $, appState, fmtTokens, fmtPct, fmtUsd, escapeHtml } = CM;

  function renderSessionCostStrip(sessionUsage, costEnabled) {
    const strip = $('session-cost-strip');
    if (!costEnabled || !sessionUsage || sessionUsage.enabled === false || !sessionUsage.steps) {
      strip.classList.add('hidden');
      return;
    }

    strip.classList.remove('hidden');
    const valEl = $('strip-cost-val');
    const subEl = $('strip-cost-sub');

    if (sessionUsage.hasPricedModels) {
      valEl.textContent = sessionUsage.hasUnpricedModels
        ? `${fmtUsd(sessionUsage.pricedCostUsd)}*`
        : fmtUsd(sessionUsage.pricedCostUsd);
      const parts = [`${fmtTokens(sessionUsage.totalTokens)} tok`];
      if (sessionUsage.cacheSavedUsd > 0) {
        parts.push(`кэш −${fmtUsd(sessionUsage.cacheSavedUsd)}`);
      }
      subEl.textContent = parts.join(' · ');
    } else {
      valEl.textContent = `${fmtTokens(sessionUsage.totalTokens)} tok`;
      subEl.textContent = 'нет тарифа API';
    }
  }

  function renderSnapshot(snap) {
    appState.snapshot = snap;
    const m = snap.metrics || {};
    const cfg = snap.config || {};
    const st = snap.state || {};
    const warnPct = Number(cfg.thresholds?.warnPercent ?? 25);
    const critPct = Number(cfg.thresholds?.criticalPercent ?? 30);

    $('model-badge').textContent = m.model || '—';
    $('model-badge').title = `Модель: ${m.model || 'unknown'} · Чат: ${snap.conversationId || '—'}`;

    const costEnabled = cfg.costTracking?.enabled !== false;
    $('tab-btn-usage').classList.toggle('hidden', !costEnabled);
    if (!costEnabled && appState.activeTab === 'usage') {
      CM.selectTab('overview');
    }

    if (!appState.settingsLoaded) {
      CM.populateSettings(cfg);
      appState.settingsLoaded = true;
    } else {
      CM.renderCustomPricingList(cfg);
    }

    if (!m.hasData) {
      $('empty-state').classList.remove('hidden');
      $('dashboard').classList.add('hidden');
      return;
    }

    $('empty-state').classList.add('hidden');
    $('dashboard').classList.remove('hidden');

    const level = m.percent >= critPct ? 'crit' : m.percent >= warnPct ? 'warn' : 'ok';
    const pctEl = $('pct-value');
    pctEl.textContent = fmtPct(m.percent);
    pctEl.className = `pct-value ${level}`;

    const chip = $('status-chip');
    chip.className = `status-chip ${level}`;
    chip.textContent =
      level === 'crit' ? `≥ ${critPct}% · Пора /compact` :
      level === 'warn' ? `≥ ${warnPct}% · Внимание` : 'Норма';

    $('tokens-current').textContent = fmtTokens(m.currentContext);
    $('tokens-window').textContent = `${fmtTokens(m.windowTokens)}${m.windowIsEstimated ? ' est.' : ''}`;

    const cachePct = m.windowTokens > 0 ? Math.min(100, (m.cacheReadTokens / m.windowTokens) * 100) : 0;
    const uncachedPct = m.windowTokens > 0 ? Math.min(100 - cachePct, (m.inputTokens / m.windowTokens) * 100) : 0;
    const barTrack = document.querySelector('.bar-track');
    barTrack.className = `bar-track ${level}`;
    $('bar-cache').style.width = `${cachePct.toFixed(2)}%`;
    $('bar-uncached').style.width = `${uncachedPct.toFixed(2)}%`;
    $('marker-warn').style.left = `${Math.min(100, warnPct)}%`;
    $('marker-warn').title = `Порог предупреждения ${warnPct}%`;
    $('marker-crit').style.left = `${Math.min(100, critPct)}%`;
    $('marker-crit').title = `Критический порог ${critPct}%`;
    $('scale-thresholds').textContent = `пороги: ${warnPct}% · ${critPct}%`;

    $('tok-cache').textContent = fmtTokens(m.cacheReadTokens);
    $('tok-uncached').textContent = fmtTokens(m.inputTokens);
    $('tok-free').textContent = fmtTokens(m.remainingToFull);

    // Alerts strip
    const alertsBox = $('alerts-box');
    const alertHtml = [];
    if (m.compactedPending) {
      const prevTxt = m.preCompactContext ? ` (было ${fmtTokens(m.preCompactContext)})` : '';
      alertHtml.push(`<div class="alert-item info"><strong>Выполнен /compact${prevTxt}.</strong> Показана оценка после сжатия — точный размер обновится на следующем шаге.</div>`);
    }
    if (m.percent >= critPct) {
      alertHtml.push(`<div class="alert-item crit"><strong>Порог ${critPct}% достигнут.</strong> Рекомендуется выполнить <code>/compact</code> или сделать Handoff в новый чат ниже.</div>`);
    } else if (m.percent >= warnPct) {
      alertHtml.push(`<div class="alert-item warn"><strong>Порог ${warnPct}% пройден.</strong> До критического лимита (${critPct}%) осталось <strong>${fmtTokens(m.remainingToCritical)}</strong> токенов.</div>`);
    }
    if (st.errorStreak && st.errorStreak.count >= 2) {
      const cls = st.errorStreak.count >= (cfg.detectors?.errorLoopCount || 3) ? 'crit' : 'warn';
      alertHtml.push(`<div class="alert-item ${cls}"><strong>Серия ошибок (${st.errorStreak.count}):</strong> инструмент <code>${escapeHtml(st.errorStreak.toolName)}</code></div>`);
    }
    const fgFiles = st.fileGuard && st.fileGuard.notifiedFiles && typeof st.fileGuard.notifiedFiles === 'object'
      ? Object.entries(st.fileGuard.notifiedFiles)
          .filter(([, v]) => v && (v.lastMode === 'banner' || v.lastMode === 'auto'))
          .sort((a, b) => (Number(b[1].lastTokens) || 0) - (Number(a[1].lastTokens) || 0))
      : [];
    if (fgFiles.length > 0 && cfg.fileGuard?.enabled !== false) {
      const chipsHtml = fgFiles
        .slice(0, 3)
        .map(([p, v]) => {
          const targetPath = (v && v.filePath) || p;
          const labelSrc = (v && v.relPath) || targetPath;
          const base = String(labelSrc).split(/[\\/]/).pop() || targetPath;
          return `<button type="button" class="alert-file-chip" data-split-file="${escapeHtml(targetPath)}" title="Разбить только ${escapeHtml(labelSrc)} через /modular-split">${escapeHtml(base)} (~${fmtTokens(v.lastTokens)})</button>`;
        })
        .join('');
      const extra = fgFiles.length > 3 ? `<span class="muted text-xs">и ещё ${fgFiles.length - 3}</span>` : '';
      alertHtml.push(`
        <div class="alert-item warn">
          <div><strong>Большие файлы проекта (${fgFiles.length}):</strong> кликни на файл или кнопку ниже</div>
          <div class="alert-fg-chips">${chipsHtml}</div>
          <div class="alert-fg-actions">
            <button type="button" class="alert-fg-btn" data-split-all="1">Разбить через /modular-split</button>
            ${extra}
          </div>
        </div>
      `);
    }
    if (alertHtml.length > 0) {
      alertsBox.innerHTML = alertHtml.join('');
      alertsBox.classList.remove('hidden');
    } else {
      alertsBox.innerHTML = '';
      alertsBox.classList.add('hidden');
    }

    // 4 Metrics
    const nextPct = m.nextThresholdPct ?? (m.percent < warnPct ? warnPct : critPct);
    const remNext = m.remainingToNextThreshold ?? (m.percent < warnPct ? m.remainingToWarn : m.remainingToCritical);

    $('m-crit-label').textContent = `До ${nextPct}%`;
    $('m-crit-val').textContent = remNext > 0 ? fmtTokens(remNext) : '0';
    $('m-crit-sub').textContent = m.percent < warnPct
      ? `до ${critPct}%: ${fmtTokens(m.remainingToCritical)}`
      : `до 100%: ${fmtTokens(m.remainingToFull)}`;

    const cacheHitPct = Math.round((m.cacheHitRate || 0) * 100);
    $('m-cache-val').textContent = `${cacheHitPct}%`;
    $('m-cache-sub').textContent = cacheHitPct >= 70 ? 'отличное попадание' : cacheHitPct >= 30 ? 'средний кэш' : 'кэш холодный / сброшен';

    $('m-forecast-label').textContent = `Прогноз до ${nextPct}%`;
    const uTurns = m.userTurnsUntilNextThreshold;
    const pSteps = m.stepsUntilNextThreshold;
    if (pSteps === 0 || uTurns === 0) {
      $('m-forecast-val').textContent = '0';
      $('m-forecast-sub').textContent = `порог ${nextPct}% достигнут`;
    } else if (uTurns === null && pSteps === null) {
      $('m-forecast-val').textContent = '—';
      $('m-forecast-sub').textContent = 'мало данных';
    } else if (uTurns !== null && uTurns !== undefined) {
      $('m-forecast-val').textContent = `~${uTurns} сообщ.`;
      const stepPart = pSteps !== null && pSteps !== undefined ? `~${pSteps} шагов` : '';
      const ratePart = m.avgDeltaPerUserTurn > 0 ? `+${fmtTokens(m.avgDeltaPerUserTurn)}/сообщ.` : '';
      $('m-forecast-sub').textContent = [stepPart, ratePart].filter(Boolean).join(' · ');
    } else {
      $('m-forecast-val').textContent = `~${pSteps} шагов`;
      $('m-forecast-sub').textContent = `+${fmtTokens(m.avgDeltaPerStep)}/шаг`;
    }

    $('m-steps-val').textContent = `${m.userTurnCount || 0} сообщ. · ${m.stepCount} шагов`;
    $('m-steps-sub').textContent = `output: ${fmtTokens(m.totalOutputTokens)}`;

    renderSessionCostStrip(snap.sessionUsage, costEnabled);
    CM.renderChart(snap.history || [], cfg.thresholds);
    CM.renderHeaviest(m.heaviestSteps || [], cfg.detectors?.heavyStepTokens);

    if (costEnabled && appState.activeTab === 'usage') {
      CM.fetchUsage(false);
    }
  }

  Object.assign(CM, {
    renderSessionCostStrip,
    renderSnapshot,
  });
})();
