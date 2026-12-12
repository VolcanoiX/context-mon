(() => {
  const CM = window.__CM_UI__;
  const { POLL_MS, $, apiFetch, readJsonSafe, overrideConvId, appState, escapeHtml, showToast } = CM;

  function selectTab(name) {
    appState.activeTab = name;
    document.querySelectorAll('.tab').forEach((btn) => {
      const active = btn.dataset.tab === name;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    document.querySelectorAll('.tab-panel').forEach((panel) => {
      panel.classList.toggle('active', panel.id === `tab-${name}`);
    });
    if (name === 'usage') {
      CM.fetchUsage(false);
    }
  }

  async function poll(force = false) {
    clearTimeout(appState.pollTimer);
    try {
      const q = new URLSearchParams();
      if (overrideConvId) q.set('conversationId', overrideConvId);
      if (!force && appState.etag) q.set('etag', appState.etag);

      const resp = await apiFetch(`/api/status?${q.toString()}`);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await readJsonSafe(resp);

      $('live-pill').classList.remove('stale');
      $('live-label').textContent = 'Live';

      if (data.uiVersion) {
        if (appState.uiVersion && appState.uiVersion !== data.uiVersion) {
          // Refresh stylesheets in place without window.location.reload() so host theme & sidecar bridge stay intact
          document.querySelectorAll('link[rel="stylesheet"][href^="/styles/"]').forEach((link) => {
            const baseHref = link.getAttribute('href').split('?')[0];
            link.href = `${baseHref}?v=${encodeURIComponent(data.uiVersion)}`;
          });
          appState.etag = '';
        }
        appState.uiVersion = data.uiVersion;
      }

      if (data.etag) appState.etag = data.etag;
      if (!data.unchanged) {
        CM.renderSnapshot(data);
      }
    } catch {
      $('live-pill').classList.add('stale');
      $('live-label').textContent = 'Оффлайн';
    } finally {
      if (!document.hidden) {
        appState.pollTimer = setTimeout(() => poll(false), POLL_MS);
      }
    }
  }

  async function runHandoff(openChat) {
    const btnFile = $('btn-handoff-file');
    const btnChat = $('btn-handoff-chat');
    btnFile.disabled = true;
    btnChat.disabled = true;
    $('handoff-status').textContent = openChat ? 'Создаю новый чат…' : 'Сохраняю…';

    try {
      const resp = await apiFetch('/api/handoff', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationId: overrideConvId || undefined,
          title: $('handoff-title').value.trim() || 'Session Handoff',
          notes: $('handoff-notes').value.trim(),
          openChat,
        }),
      });
      const data = await readJsonSafe(resp);
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || `HTTP ${resp.status}`);
      }

      const resEl = $('handoff-result');
      resEl.classList.remove('hidden');

      if (openChat && data.newConversationId) {
        const canSwitch = Boolean(window.sidecar?.ui?.toggleConversation);
        resEl.innerHTML = `
          <span>Новый чат создан (<code class="mono">${escapeHtml(data.newConversationId.slice(0, 8))}</code>)</span>
          ${canSwitch ? '<button type="button" id="btn-open-new-chat" class="btn primary" style="padding:4px 8px">Открыть чат</button>' : ''}
        `;
        const openBtn = $('btn-open-new-chat');
        if (openBtn) {
          openBtn.addEventListener('click', () => {
            window.sidecar.ui.toggleConversation(data.newConversationId);
          });
        }
        showToast('Новый чат с Handoff создан');
      } else {
        resEl.innerHTML = `<span>Сохранено: <code class="mono">${escapeHtml(data.handoffPath)}</code></span>`;
        showToast('HANDOFF.md сохранён');
      }
      $('handoff-status').textContent = 'Готово';
    } catch (err) {
      $('handoff-status').textContent = 'Ошибка';
      showToast(`Ошибка Handoff: ${err.message}`);
    } finally {
      btnFile.disabled = false;
      btnChat.disabled = false;
    }
  }

  async function runModularSplit(filePath, triggerBtn) {
    if (triggerBtn) triggerBtn.disabled = true;
    const origText = triggerBtn ? triggerBtn.textContent : '';
    if (triggerBtn && !filePath) triggerBtn.textContent = 'Отправляю…';

    try {
      const resp = await apiFetch('/api/modular-split', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationId: overrideConvId || appState.snapshot?.conversationId || undefined,
          filePath: filePath || '',
        }),
      });
      const data = await readJsonSafe(resp);
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || `HTTP ${resp.status}`);
      }
      const label = filePath ? String(filePath).split(/[\\/]/).pop() : 'проекта';
      showToast(`Запущен /modular-split для ${label}`);
    } catch (err) {
      showToast(`Не удалось запустить /modular-split: ${err.message}`);
    } finally {
      if (triggerBtn) {
        triggerBtn.disabled = false;
        if (!filePath && origText) triggerBtn.textContent = origText;
      }
    }
  }

  Object.assign(CM, { selectTab, poll });

  // Event bindings
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => selectTab(btn.dataset.tab));
  });

  $('btn-refresh').addEventListener('click', () => {
    poll(true);
    if (appState.activeTab === 'usage') CM.fetchUsage(true);
  });

  $('session-cost-strip').addEventListener('click', () => selectTab('usage'));

  document.querySelectorAll('.usage-pills .pill, .usage-mini').forEach((el) => {
    el.addEventListener('click', () => {
      if (!el.dataset.period) return;
      appState.activeUsagePeriod = el.dataset.period;
      CM.renderUsageView();
    });
  });

  $('btn-heaviest-more').addEventListener('click', () => {
    appState.visibleHeaviest = Math.min(20, appState.visibleHeaviest + 5);
    if (appState.snapshot) {
      CM.renderHeaviest(appState.snapshot.metrics?.heaviestSteps, appState.snapshot.config?.detectors?.heavyStepTokens);
    }
  });
  $('btn-heaviest-less').addEventListener('click', () => {
    appState.visibleHeaviest = 5;
    if (appState.snapshot) {
      CM.renderHeaviest(appState.snapshot.metrics?.heaviestSteps, appState.snapshot.config?.detectors?.heavyStepTokens);
    }
  });

  $('btn-handoff-file').addEventListener('click', () => runHandoff(false));
  $('btn-handoff-chat').addEventListener('click', () => runHandoff(true));

  $('alerts-box').addEventListener('click', (e) => {
    const fileBtn = e.target.closest('[data-split-file]');
    if (fileBtn) {
      runModularSplit(fileBtn.dataset.splitFile || '', fileBtn);
      return;
    }
    const allBtn = e.target.closest('[data-split-all]');
    if (allBtn) {
      runModularSplit('', allBtn);
    }
  });

  $('btn-test-toast').addEventListener('click', async () => {
    try {
      await apiFetch('/api/test-toast', { method: 'POST' });
      showToast('Windows Toast отправлен');
    } catch {
      showToast('Не удалось отправить Toast');
    }
  });

  CM.bindSettingsEvents();

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) poll(false);
    else clearTimeout(appState.pollTimer);
  });

  poll(true);
})();
