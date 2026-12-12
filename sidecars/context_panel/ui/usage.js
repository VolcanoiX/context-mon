(() => {
  const CM = window.__CM_UI__;
  const { $, apiFetch, readJsonSafe, overrideConvId, appState, fmtTokens, fmtUsd, escapeHtml } = CM;

  const PERIOD_LABELS = {
    session: 'Текущая сессия',
    '5h': 'Последние 5 часов',
    today: 'Сегодня',
    '7d': 'Последние 7 дней',
    '30d': 'Последние 30 дней',
  };

  function getUsageSlice(report, periodKey) {
    if (!report || !report.enabled) return null;
    if (periodKey === 'session') return report.session;
    return report.periods?.[periodKey] || null;
  }

  function renderUsageView() {
    const report = appState.usageReport;
    const disabledEl = $('usage-disabled');
    const contentEl = $('usage-content');

    if (report && report.enabled === false) {
      disabledEl.classList.remove('hidden');
      contentEl.classList.add('hidden');
      return;
    }
    disabledEl.classList.add('hidden');
    contentEl.classList.remove('hidden');

    if (!report) return;

    const pKey = appState.activeUsagePeriod;
    document.querySelectorAll('.usage-pills .pill').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.period === pKey);
    });
    document.querySelectorAll('.usage-mini').forEach((card) => {
      card.classList.toggle('active', card.dataset.period === pKey);
    });

    for (const k of ['5h', 'today', '7d', '30d']) {
      const s = report.periods?.[k];
      const costEl = $(`sum-${k}-cost`);
      const subEl = $(`sum-${k}-sub`);
      if (!s || s.steps === 0) {
        costEl.textContent = '$0.00';
        subEl.textContent = '0 tok';
      } else {
        costEl.textContent = s.hasPricedModels
          ? `${fmtUsd(s.pricedCostUsd)}${s.hasUnpricedModels ? '*' : ''}`
          : 'нет тарифа';
        subEl.textContent = `${fmtTokens(s.totalTokens)} tok · ${s.conversations} чат.`;
      }
    }

    const slice = getUsageSlice(report, pKey);
    if (!slice) return;

    $('usage-period-title').textContent = PERIOD_LABELS[pKey] || pKey;
    $('usage-period-meta').textContent =
      pKey === 'session'
        ? `${slice.steps} шагов`
        : `${slice.conversations} чат. · ${slice.steps} шагов`;

    const costValEl = $('usage-cost-val');
    const unpricedChip = $('usage-unpriced-chip');
    const costSubEl = $('usage-cost-sub');

    if (slice.steps === 0) {
      costValEl.textContent = '$0.00';
      unpricedChip.classList.add('hidden');
      costSubEl.textContent = 'Нет шагов за выбранный период';
    } else if (slice.hasPricedModels) {
      costValEl.textContent = fmtUsd(slice.pricedCostUsd);
      unpricedChip.classList.toggle('hidden', !slice.hasUnpricedModels);
      const subParts = ['эквивалент официального API'];
      if (slice.cacheSavedUsd > 0) {
        subParts.push(`без кэша ${fmtUsd(slice.noCacheCostUsd)} · кэш сэкономил ${fmtUsd(slice.cacheSavedUsd)}`);
      }
      costSubEl.textContent = subParts.join(' · ');
    } else {
      costValEl.textContent = 'Нет тарифа';
      unpricedChip.classList.add('hidden');
      costSubEl.textContent = `Показан расход в токенах — задайте тариф для ${slice.unpricedModels.join(', ')} в Настройках`;
    }

    $('u-tok-in').textContent = fmtTokens(slice.inputTokens);
    $('u-tok-cache').textContent = fmtTokens(slice.cacheReadTokens);
    $('u-tok-out').textContent = fmtTokens(slice.outputTokens);
    $('u-tok-total').textContent = fmtTokens(slice.totalTokens);

    const modelsEl = $('usage-models-list');
    const models = slice.byModel || [];
    $('usage-models-meta').textContent = `${models.length} модел.`;

    if (models.length === 0) {
      modelsEl.innerHTML = '<div class="muted text-xs">Нет данных за выбранный период</div>';
      return;
    }

    const maxTokens = Math.max(...models.map((m) => m.totalTokens), 1);
    modelsEl.innerHTML = '';

    for (const m of models) {
      const sharePct = Math.max(4, Math.round((m.totalTokens / maxTokens) * 100));
      const row = document.createElement('div');
      row.className = 'usage-model-row';

      const rightHtml = m.priced
        ? `<span class="usage-model-cost mono">${fmtUsd(m.costUsd)}</span>`
        : `<span class="usage-unpriced-tag">нет тарифа</span><button type="button" class="usage-add-price-btn" data-model="${escapeHtml(m.model)}">+ тариф</button>`;

      const savedPart = m.priced && m.cacheSavedUsd > 0 ? ` · кэш −${fmtUsd(m.cacheSavedUsd)}` : '';
      row.innerHTML = `
        <div class="usage-model-top">
          <span class="usage-model-name mono" title="${escapeHtml(m.model)}">${escapeHtml(m.model)}</span>
          <div class="usage-model-right">${rightHtml}</div>
        </div>
        <div class="usage-model-sub mono">
          in ${fmtTokens(m.inputTokens)} · cache ${fmtTokens(m.cacheReadTokens)} · out ${fmtTokens(m.outputTokens)} · ${m.steps} шагов${savedPart}
        </div>
        <div class="heavy-bar-bg">
          <div class="heavy-bar-fill" style="width:${sharePct}%"></div>
        </div>
      `;

      const addBtn = row.querySelector('.usage-add-price-btn');
      if (addBtn) {
        addBtn.addEventListener('click', () => {
          $('price-model').value = m.model;
          CM.selectTab('settings');
          $('price-input').focus();
        });
      }

      modelsEl.appendChild(row);
    }
  }

  async function fetchUsage(force = false) {
    const now = Date.now();
    if (!force && appState.usageReport && now - appState.lastUsageFetchAt < 10000) {
      renderUsageView();
      return;
    }
    try {
      const q = new URLSearchParams();
      if (overrideConvId) q.set('conversationId', overrideConvId);
      if (force) q.set('force', '1');
      const resp = await apiFetch(`/api/usage?${q.toString()}`);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      appState.usageReport = await readJsonSafe(resp);
      appState.lastUsageFetchAt = Date.now();
      renderUsageView();
      if (appState.snapshot?.config) {
        CM.renderCustomPricingList(appState.snapshot.config);
      }
    } catch {
      $('usage-cost-sub').textContent = 'Не удалось загрузить статистику расхода';
    }
  }

  Object.assign(CM, {
    renderUsageView,
    fetchUsage,
  });
})();
