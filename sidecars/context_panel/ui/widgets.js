(() => {
  const CM = window.__CM_UI__;
  const { $, appState, fmtTokens, fmtPct, escapeHtml } = CM;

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

  Object.assign(CM, {
    renderChart,
    renderHeaviest,
  });
})();
