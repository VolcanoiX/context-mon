(() => {
  const POLL_MS = 2000;
  const $ = (id) => document.getElementById(id);

  const searchStr =
    (typeof window.__ANTIGRAVITY_SIDECAR_SEARCH__ === 'string' &&
      window.__ANTIGRAVITY_SIDECAR_SEARCH__) ||
    window.location.search ||
    '';
  const urlParams = new URLSearchParams(searchStr);
  const overrideConvId = urlParams.get('conversationId') || '';

  const appState = {
    etag: '',
    uiVersion: '',
    snapshot: null,
    settingsLoaded: false,
    pollTimer: 0,
    toastTimer: 0,
    expandedSteps: new Set(),
    visibleHeaviest: 5,
  };

  function fmtTokens(n) {
    const num = Number(n) || 0;
    if (Math.abs(num) >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M`;
    if (Math.abs(num) >= 1_000) return `${(num / 1_000).toFixed(1)}k`;
    return String(Math.round(num));
  }

  function fmtPct(p) {
    return `${(Number(p) || 0).toFixed(1)}%`;
  }

  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(appState.toastTimer);
    appState.toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
  }

  function selectTab(name) {
    document.querySelectorAll('.tab').forEach((btn) => {
      const active = btn.dataset.tab === name;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    document.querySelectorAll('.tab-panel').forEach((panel) => {
      panel.classList.toggle('active', panel.id === `tab-${name}`);
    });
  }

  function renderChart(history, thresholds) {
    const wrap = $('chart-wrap');
    const hoverEl = $('chart-hover');
    if (!Array.isArray(history) || history.length === 0) {
      wrap.innerHTML = '<div class="muted text-xs" style="padding-top:38px;text-align:center">Недостаточно шагов для графика</div>';
      return;
    }

    const warnPct = Number(thresholds?.warnPercent ?? 25);
    const critPct = Number(thresholds?.criticalPercent ?? 30);
    const maxDataPct = Math.max(...history.map((h) => h.percent), critPct + 5, 35);
    const yMax = Math.min(100, Math.ceil(maxDataPct / 5) * 5);

    const W = 360;
    const H = 108;
    const padL = 28;
    const padR = 8;
    const padT = 8;
    const padB = 18;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const xAt = (i) =>
      history.length === 1 ? padL + plotW / 2 : padL + (i / (history.length - 1)) * plotW;
    const yAt = (pct) => padT + plotH - (Math.min(yMax, Math.max(0, pct)) / yMax) * plotH;

    const pts = history.map((h, i) => ({ x: xAt(i), y: yAt(h.percent), h }));
    const lineD = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
    const areaD = `${lineD} L${pts[pts.length - 1].x.toFixed(1)},${(padT + plotH).toFixed(1)} L${pts[0].x.toFixed(1)},${(padT + plotH).toFixed(1)} Z`;

    const yWarn = yAt(warnPct).toFixed(1);
    const yCrit = yAt(critPct).toFixed(1);

    const dots = pts
      .map((p, idx) => {
        const fill = p.h.isCompact
          ? 'var(--cm-cache)'
          : p.h.percent >= critPct
            ? 'var(--cm-crit)'
            : p.h.percent >= warnPct
              ? 'var(--cm-warn)'
              : 'var(--cm-primary)';
        return `<circle class="pt" data-idx="${idx}" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.2" fill="${fill}" stroke="var(--cm-card)" stroke-width="1.2" style="cursor:pointer"/>`;
      })
      .join('');

    wrap.innerHTML = `
      <svg class="chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="График заполнения контекста">
        <defs>
          <linearGradient id="cmAreaGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="var(--cm-primary)" stop-opacity="0.28"/>
            <stop offset="100%" stop-color="var(--cm-primary)" stop-opacity="0.02"/>
          </linearGradient>
        </defs>
        <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="var(--cm-border)" stroke-width="1"/>
        <line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" stroke="var(--cm-border)" stroke-width="1"/>

        <line x1="${padL}" y1="${yWarn}" x2="${W - padR}" y2="${yWarn}" stroke="var(--cm-warn)" stroke-width="1" stroke-dasharray="3 3" opacity="0.8"/>
        <text x="${padL - 4}" y="${Number(yWarn) + 3}" text-anchor="end" font-size="8.5" fill="var(--cm-warn)" font-family="var(--cm-mono)">${warnPct}%</text>

        <line x1="${padL}" y1="${yCrit}" x2="${W - padR}" y2="${yCrit}" stroke="var(--cm-crit)" stroke-width="1" stroke-dasharray="3 3" opacity="0.85"/>
        <text x="${padL - 4}" y="${Number(yCrit) + 3}" text-anchor="end" font-size="8.5" fill="var(--cm-crit)" font-family="var(--cm-mono)">${critPct}%</text>

        <text x="${padL - 4}" y="${padT + plotH + 3}" text-anchor="end" font-size="8.5" fill="var(--cm-fg-muted)" font-family="var(--cm-mono)">0%</text>
        <text x="${padL}" y="${H - 3}" font-size="8.5" fill="var(--cm-fg-muted)" font-family="var(--cm-mono)">#${history[0].stepIndex}</text>
        <text x="${W - padR}" y="${H - 3}" text-anchor="end" font-size="8.5" fill="var(--cm-fg-muted)" font-family="var(--cm-mono)">#${history[history.length - 1].stepIndex}</text>

        <path d="${areaD}" fill="url(#cmAreaGrad)"/>
        <path d="${lineD}" fill="none" stroke="var(--cm-primary)" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/>
        ${dots}
      </svg>
    `;

    wrap.querySelectorAll('.pt').forEach((dot) => {
      dot.addEventListener('mouseenter', () => {
        const item = history[Number(dot.dataset.idx)];
        if (!item) return;
        const sign = item.delta >= 0 ? '+' : '';
        hoverEl.textContent = `#${item.stepIndex} · ${fmtPct(item.percent)} (${sign}${fmtTokens(item.delta)}) · ${item.label}`;
      });
    });
  }

  function renderHeaviest(heaviest, heavyLimit) {
    const el = $('heaviest-list');
    const metaEl = $('heaviest-meta');
    const footerEl = $('heaviest-footer');
    const btnMore = $('btn-heaviest-more');
    const btnLess = $('btn-heaviest-less');

    if (!Array.isArray(heaviest) || heaviest.length === 0) {
      el.innerHTML = '<div class="muted text-xs">Пока нет прироста по шагам</div>';
      metaEl.textContent = 'клик — детали';
      footerEl.classList.add('hidden');
      return;
    }

    const total = heaviest.length;
    const shownCount = Math.min(appState.visibleHeaviest, total);
    const slice = heaviest.slice(0, shownCount);
    metaEl.textContent = `${shownCount} из ${total} · клик — детали`;

    const maxDelta = Math.max(...heaviest.map((h) => h.delta), 1);
    el.innerHTML = '';

    for (const item of slice) {
      const pct = Math.max(4, Math.round((item.delta / maxDelta) * 100));
      const hot = item.delta >= (heavyLimit || 10000);
      const isOpen = appState.expandedSteps.has(item.stepIndex);
      const toolCalls = Array.isArray(item.toolCalls) ? item.toolCalls : [];

      const row = document.createElement('div');
      row.className = `heavy-row${isOpen ? ' open' : ''}`;

      const detailsHtml = toolCalls.length > 0
        ? toolCalls
            .map((tc) => `
              <div class="heavy-tc">
                <span class="heavy-tc-name mono">${escapeHtml(tc.name)}</span>
                ${tc.detail ? `<span class="heavy-tc-detail mono">${escapeHtml(tc.detail)}</span>` : ''}
              </div>
            `)
            .join('')
        : `<div class="heavy-tc"><span class="muted text-xs">${escapeHtml(item.label || 'Сообщение пользователя / ответ модели')}</span></div>`;

      row.innerHTML = `
        <button type="button" class="heavy-trigger" aria-expanded="${isOpen}">
          <div class="heavy-top">
            <span class="heavy-left">
              <span class="heavy-chevron" aria-hidden="true">▸</span>
              <span class="heavy-label" title="${escapeHtml(item.label)}">[step ${item.stepIndex}] ${escapeHtml(item.label)}</span>
            </span>
            <span class="heavy-delta mono">+${fmtTokens(item.delta)}</span>
          </div>
          <div class="heavy-bar-bg">
            <div class="heavy-bar-fill ${hot ? 'hot' : ''}" style="width:${pct}%"></div>
          </div>
        </button>
        <div class="heavy-details${isOpen ? '' : ' hidden'}">${detailsHtml}</div>
      `;

      const trigger = row.querySelector('.heavy-trigger');
      const details = row.querySelector('.heavy-details');
      trigger.addEventListener('click', () => {
        const nowOpen = !row.classList.contains('open');
        row.classList.toggle('open', nowOpen);
        details.classList.toggle('hidden', !nowOpen);
        trigger.setAttribute('aria-expanded', String(nowOpen));
        if (nowOpen) appState.expandedSteps.add(item.stepIndex);
        else appState.expandedSteps.delete(item.stepIndex);
      });

      el.appendChild(row);
    }

    const remaining = total - shownCount;
    if (remaining > 0 || shownCount > 5) {
      footerEl.classList.remove('hidden');
      if (remaining > 0) {
        const nextAdd = Math.min(5, remaining);
        btnMore.textContent = `Показать больше (+${nextAdd})`;
        btnMore.classList.remove('hidden');
      } else {
        btnMore.classList.add('hidden');
      }
      btnLess.classList.toggle('hidden', shownCount <= 5);
    } else {
      footerEl.classList.add('hidden');
    }
  }

  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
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
    $('cfg-path').textContent = cfg.userConfigPath ? `Файл настроек: ${cfg.userConfigPath}` : '';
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

    if (!appState.settingsLoaded) {
      populateSettings(cfg);
      appState.settingsLoaded = true;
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
    if (m.percent >= critPct) {
      alertHtml.push(`<div class="alert-item crit"><strong>Порог ${critPct}% достигнут.</strong> Рекомендуется выполнить <code>/compact</code> или сделать Handoff в новый чат ниже.</div>`);
    } else if (m.percent >= warnPct) {
      alertHtml.push(`<div class="alert-item warn"><strong>Порог ${warnPct}% пройден.</strong> До критического лимита (${critPct}%) осталось <strong>${fmtTokens(m.remainingToCritical)}</strong> токенов.</div>`);
    }
    if (st.errorStreak && st.errorStreak.count >= 2) {
      const cls = st.errorStreak.count >= (cfg.detectors?.errorLoopCount || 3) ? 'crit' : 'warn';
      alertHtml.push(`<div class="alert-item ${cls}"><strong>Серия ошибок (${st.errorStreak.count}):</strong> инструмент <code>${escapeHtml(st.errorStreak.toolName)}</code></div>`);
    }
    if (alertHtml.length > 0) {
      alertsBox.innerHTML = alertHtml.join('');
      alertsBox.classList.remove('hidden');
    } else {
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

    renderChart(snap.history || [], cfg.thresholds);
    renderHeaviest(m.heaviestSteps || [], cfg.detectors?.heavyStepTokens);
  }

  async function poll(force = false) {
    clearTimeout(appState.pollTimer);
    try {
      const q = new URLSearchParams();
      if (overrideConvId) q.set('conversationId', overrideConvId);
      if (!force && appState.etag) q.set('etag', appState.etag);

      const resp = await fetch(`/api/status?${q.toString()}`);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();

      $('live-pill').classList.remove('stale');
      $('live-label').textContent = 'Live';

      if (data.uiVersion) {
        if (appState.uiVersion && appState.uiVersion !== data.uiVersion) {
          window.location.reload();
          return;
        }
        appState.uiVersion = data.uiVersion;
      }

      if (data.etag) appState.etag = data.etag;
      if (!data.unchanged) {
        renderSnapshot(data);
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
      const resp = await fetch('/api/handoff', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationId: overrideConvId || undefined,
          title: $('handoff-title').value.trim() || 'Session Handoff',
          notes: $('handoff-notes').value.trim(),
          openChat,
        }),
      });
      const data = await resp.json();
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

  // Event bindings
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => selectTab(btn.dataset.tab));
  });

  $('btn-refresh').addEventListener('click', () => poll(true));
  $('btn-heaviest-more').addEventListener('click', () => {
    appState.visibleHeaviest = Math.min(20, appState.visibleHeaviest + 5);
    if (appState.snapshot) {
      renderHeaviest(appState.snapshot.metrics?.heaviestSteps, appState.snapshot.config?.detectors?.heavyStepTokens);
    }
  });
  $('btn-heaviest-less').addEventListener('click', () => {
    appState.visibleHeaviest = 5;
    if (appState.snapshot) {
      renderHeaviest(appState.snapshot.metrics?.heaviestSteps, appState.snapshot.config?.detectors?.heavyStepTokens);
    }
  });
  $('btn-handoff-file').addEventListener('click', () => runHandoff(false));
  $('btn-handoff-chat').addEventListener('click', () => runHandoff(true));

  $('btn-test-toast').addEventListener('click', async () => {
    try {
      await fetch('/api/test-toast', { method: 'POST' });
      showToast('Windows Toast отправлен');
    } catch {
      showToast('Не удалось отправить Toast');
    }
  });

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
      };
      const resp = await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) throw new Error(data.error || 'save failed');
      statusEl.textContent = 'Сохранено!';
      showToast('Настройки сохранены (активны для панели и хуков)');
      appState.etag = '';
      poll(true);
    } catch (err) {
      statusEl.textContent = `Ошибка: ${err.message}`;
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) poll(false);
    else clearTimeout(appState.pollTimer);
  });

  poll(true);
})();
