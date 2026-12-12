(() => {
  const CM = window.__CM_UI__;
  const { $, apiFetch, readJsonSafe, appState, escapeHtml, showToast } = CM;

  async function deleteCustomPrice(modelKey) {
    try {
      const resp = await apiFetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deleteModelPricingKey: modelKey }),
      });
      const data = await readJsonSafe(resp);
      if (!resp.ok || !data.ok) throw new Error(data.error || 'delete failed');
      showToast(`Тариф для ${modelKey} удалён`);
      appState.etag = '';
      appState.settingsLoaded = false;
      appState.lastUsageFetchAt = 0;
      await CM.poll(true);
      if (appState.activeTab === 'usage') CM.fetchUsage(true);
    } catch (err) {
      showToast(`Ошибка: ${err.message}`);
    }
  }

  function renderCustomPricingList(cfg) {
    const listEl = $('custom-pricing-list');
    const datalist = $('price-model-list');
    if (!listEl) return;

    const pricing = cfg?.costTracking?.modelPricing || {};
    const userKeys = Array.isArray(cfg?.userModelPricingKeys) ? cfg.userModelPricingKeys : [];

    if (datalist) {
      const suggestions = new Set();
      if (appState.snapshot?.metrics?.model) suggestions.add(appState.snapshot.metrics.model);
      for (const m of appState.snapshot?.sessionUsage?.unpricedModels || []) suggestions.add(m);
      for (const m of appState.usageReport?.periods?.['30d']?.unpricedModels || []) suggestions.add(m);
      for (const k of Object.keys(pricing)) suggestions.add(k);
      datalist.innerHTML = Array.from(suggestions)
        .filter((s) => s && s !== 'unknown')
        .map((s) => `<option value="${escapeHtml(s)}">`)
        .join('');
    }

    if (userKeys.length === 0) {
      listEl.innerHTML = '<div class="muted text-xs">Пользовательских переопределений пока нет — действуют официальные тарифы по умолчанию.</div>';
      return;
    }

    listEl.innerHTML = '';
    for (const key of userKeys) {
      const val = pricing[key];
      const row = document.createElement('div');
      row.className = 'custom-price-row';
      const rateText = val && typeof val === 'object'
        ? `in $${val.input} · cache $${val.cacheRead ?? val.input} · out $${val.output}`
        : 'тариф отключён (только токены)';
      row.innerHTML = `
        <div class="custom-price-info">
          <span class="custom-price-model mono">${escapeHtml(key)}</span>
          <span class="muted mono">${escapeHtml(rateText)}</span>
        </div>
        <button type="button" class="custom-price-del" title="Удалить пользовательский тариф" aria-label="Удалить">×</button>
      `;
      row.querySelector('.custom-price-del').addEventListener('click', () => deleteCustomPrice(key));
      listEl.appendChild(row);
    }
  }

  function populateSettings(cfg) {
    if (!cfg) return;
    $('cfg-warn').value = cfg.thresholds?.warnPercent ?? 25;
    $('cfg-crit').value = cfg.thresholds?.criticalPercent ?? 30;
    $('cfg-hyst').value = cfg.thresholds?.hysteresisPercent ?? 3;
    $('cfg-heavy').value = cfg.detectors?.heavyStepTokens ?? 10000;
    $('cfg-errloop').value = cfg.detectors?.errorLoopCount ?? 3;
    $('cfg-cm-min').value = cfg.detectors?.cacheMissMinContext ?? 20000;
    $('cfg-cm-drop').value = Math.round((cfg.detectors?.cacheMissDropBelow ?? 0.2) * 100);
    $('cfg-chat-banner').checked = cfg.notifications?.chatBanner !== false;
    $('cfg-toast').checked = cfg.notifications?.windowsToast !== false;
    $('cfg-hint-warn').checked = cfg.notifications?.modelHintAtWarn !== false;
    $('cfg-hint-crit').checked = cfg.notifications?.modelHintAtCritical !== false;
    $('cfg-hint-err').checked = cfg.notifications?.modelHintOnErrorLoop !== false;
    $('cfg-fg-enabled').checked = cfg.fileGuard?.enabled !== false;
    $('cfg-fg-read-limit').checked = cfg.fileGuard?.enforceReadLimit !== false;
    $('cfg-fg-auto-split').checked = Boolean(cfg.fileGuard?.autoSplit);
    $('cfg-fg-max-file').value = cfg.fileGuard?.maxFileTokens ?? 3500;
    $('cfg-fg-max-read').value = cfg.fileGuard?.maxReadTokens ?? 3500;
    $('cfg-cost-enabled').checked = cfg.costTracking?.enabled !== false;
    $('cfg-path').textContent = cfg.userConfigPath ? `Файл настроек: ${cfg.userConfigPath}` : '';
    renderCustomPricingList(cfg);
  }

  function bindSettingsEvents() {
    $('settings-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const statusEl = $('cfg-save-status');
      statusEl.textContent = 'Сохраняю…';
      try {
        const payload = {
          thresholds: {
            warnPercent: Number($('cfg-warn').value),
            criticalPercent: Number($('cfg-crit').value),
            hysteresisPercent: Number($('cfg-hyst').value),
          },
          detectors: {
            heavyStepTokens: Number($('cfg-heavy').value),
            errorLoopCount: Number($('cfg-errloop').value),
            cacheMissMinContext: Number($('cfg-cm-min').value),
            cacheMissDropBelow: Number($('cfg-cm-drop').value) / 100,
          },
          notifications: {
            chatBanner: $('cfg-chat-banner').checked,
            windowsToast: $('cfg-toast').checked,
            modelHintAtWarn: $('cfg-hint-warn').checked,
            modelHintAtCritical: $('cfg-hint-crit').checked,
            modelHintOnErrorLoop: $('cfg-hint-err').checked,
          },
          fileGuard: {
            enabled: $('cfg-fg-enabled').checked,
            enforceReadLimit: $('cfg-fg-read-limit').checked,
            autoSplit: $('cfg-fg-auto-split').checked,
            maxFileTokens: Number($('cfg-fg-max-file').value),
            maxReadTokens: Number($('cfg-fg-max-read').value),
          },
          costTracking: {
            enabled: $('cfg-cost-enabled').checked,
          },
        };
        const resp = await apiFetch('/api/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const data = await readJsonSafe(resp);
        if (!resp.ok || !data.ok) throw new Error(data.error || 'save failed');
        statusEl.textContent = 'Сохранено!';
        showToast('Настройки сохранены (активны для панели и хуков)');
        appState.etag = '';
        appState.settingsLoaded = false;
        appState.lastUsageFetchAt = 0;
        CM.poll(true);
      } catch (err) {
        statusEl.textContent = `Ошибка: ${err.message}`;
      }
    });

    $('pricing-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const statusEl = $('price-save-status');
      const model = $('price-model').value.trim();
      const input = Number($('price-input').value);
      const cacheRead = Number($('price-cache').value);
      const output = Number($('price-output').value);
      if (!model || !Number.isFinite(input) || !Number.isFinite(cacheRead) || !Number.isFinite(output)) {
        statusEl.textContent = 'Проверьте значения';
        return;
      }
      statusEl.textContent = 'Сохраняю…';
      try {
        const resp = await apiFetch('/api/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            costTracking: {
              modelPricing: {
                [model]: { input, cacheRead, output },
              },
            },
          }),
        });
        const data = await readJsonSafe(resp);
        if (!resp.ok || !data.ok) throw new Error(data.error || 'save failed');
        statusEl.textContent = 'Сохранено!';
        showToast(`Тариф для ${model} сохранён`);
        $('price-model').value = '';
        $('price-input').value = '';
        $('price-cache').value = '';
        $('price-output').value = '';
        appState.etag = '';
        appState.settingsLoaded = false;
        appState.lastUsageFetchAt = 0;
        await CM.poll(true);
      } catch (err) {
        statusEl.textContent = `Ошибка: ${err.message}`;
      }
    });
  }

  Object.assign(CM, {
    deleteCustomPrice,
    renderCustomPricingList,
    populateSettings,
    bindSettingsEvents,
  });
})();
