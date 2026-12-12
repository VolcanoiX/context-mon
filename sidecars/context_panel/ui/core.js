(() => {
  const CM = (window.__CM_UI__ = window.__CM_UI__ || {});
  const POLL_MS = 2000;
  const THEME_CACHE_KEY = 'context-mon:host-theme-v1';
  const $ = (id) => document.getElementById(id);

  // Use Antigravity preload's secureFetch (injects X-Sidecar-Token for POST requests)
  function apiFetch(url, options = {}) {
    if (window.sidecar && typeof window.sidecar.fetch === 'function') {
      return window.sidecar.fetch(url, options);
    }
    return window.fetch(url, options);
  }

  async function readJsonSafe(resp) {
    const raw = await resp.text();
    if (!raw) return {};
    try {
      return JSON.parse(raw);
    } catch {
      const preview = raw.trim().slice(0, 120);
      return { ok: false, error: preview ? `HTTP ${resp.status}: ${preview}` : `HTTP ${resp.status}` };
    }
  }

  function parseColorLuminance(colorStr) {
    if (!colorStr || typeof colorStr !== 'string') return null;
    const s = colorStr.trim().toLowerCase();
    let r = 0;
    let g = 0;
    let b = 0;
    if (s.startsWith('#')) {
      const hex = s.slice(1);
      if (hex.length === 3) {
        r = parseInt(hex[0] + hex[0], 16);
        g = parseInt(hex[1] + hex[1], 16);
        b = parseInt(hex[2] + hex[2], 16);
      } else if (hex.length >= 6) {
        r = parseInt(hex.slice(0, 2), 16);
        g = parseInt(hex.slice(2, 4), 16);
        b = parseInt(hex.slice(4, 6), 16);
      } else {
        return null;
      }
    } else {
      const m = s.match(/rgba?\(\s*(\d+(?:\.\d+)?)\s*[, ]\s*(\d+(?:\.\d+)?)\s*[, ]\s*(\d+(?:\.\d+)?)/);
      if (!m) return null;
      r = Number(m[1]);
      g = Number(m[2]);
      b = Number(m[3]);
    }
    if (![r, g, b].every(Number.isFinite)) return null;
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  }

  function syncThemeFromComputedBg() {
    try {
      const rootStyle = document.documentElement.style;
      const bgVar =
        rootStyle.getPropertyValue('--background') ||
        getComputedStyle(document.documentElement).getPropertyValue('--background');
      let lum = parseColorLuminance(bgVar);
      if (lum === null) {
        const computedBg = getComputedStyle(document.body || document.documentElement).backgroundColor;
        lum = parseColorLuminance(computedBg);
      }
      if (lum !== null) {
        document.documentElement.dataset.theme = lum < 0.5 ? 'dark' : 'light';
        return;
      }
      if (!document.documentElement.dataset.theme && window.matchMedia) {
        document.documentElement.dataset.theme = window.matchMedia('(prefers-color-scheme: dark)').matches
          ? 'dark'
          : 'light';
      }
    } catch {
      // ignore
    }
  }

  // Restore cached Antigravity theme tokens if iframe reloaded without fresh host theme-change
  try {
    const cached = sessionStorage.getItem(THEME_CACHE_KEY);
    if (cached && !document.documentElement.style.getPropertyValue('--background')) {
      const vars = JSON.parse(cached);
      if (vars && typeof vars === 'object') {
        for (const [k, v] of Object.entries(vars)) {
          if (typeof k === 'string' && k.startsWith('--') && typeof v === 'string') {
            document.documentElement.style.setProperty(k, v);
          }
        }
      }
    }
  } catch {
    // ignore storage failures
  }
  syncThemeFromComputedBg();

  window.addEventListener('message', (event) => {
    if (event.data?.type === 'theme-change' && event.data?.payload?.cssVariables) {
      const vars = event.data.payload.cssVariables;
      try {
        sessionStorage.setItem(THEME_CACHE_KEY, JSON.stringify(vars));
      } catch {
        // ignore
      }
      requestAnimationFrame(syncThemeFromComputedBg);
    }
  });

  if (window.matchMedia) {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', syncThemeFromComputedBg);
    }
  }

  const searchStr =
    (typeof window.__ANTIGRAVITY_SIDECAR_SEARCH__ === 'string' &&
      window.__ANTIGRAVITY_SIDECAR_SEARCH__) ||
    window.location.search ||
    '';
  const urlParams = new URLSearchParams(searchStr);
  const overrideConvId =
    (window.sidecar && typeof window.sidecar.conversationId === 'string' && window.sidecar.conversationId) ||
    (window.__ANTIGRAVITY_SIDECAR_CONFIG__ &&
      typeof window.__ANTIGRAVITY_SIDECAR_CONFIG__.conversationId === 'string' &&
      window.__ANTIGRAVITY_SIDECAR_CONFIG__.conversationId) ||
    urlParams.get('conversationId') ||
    '';

  const appState = {
    etag: '',
    uiVersion: '',
    snapshot: null,
    usageReport: null,
    activeTab: 'overview',
    activeUsagePeriod: 'session',
    lastUsageFetchAt: 0,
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

  function fmtUsd(amount) {
    if (amount === null || amount === undefined || !Number.isFinite(Number(amount))) {
      return '—';
    }
    const n = Number(amount);
    if (n === 0) return '$0.00';
    if (Math.abs(n) < 0.01) return `$${n.toFixed(4)}`;
    return `$${n.toFixed(2)}`;
  }

  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(appState.toastTimer);
    appState.toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
  }

  Object.assign(CM, {
    POLL_MS,
    $,
    apiFetch,
    readJsonSafe,
    overrideConvId,
    appState,
    fmtTokens,
    fmtPct,
    fmtUsd,
    escapeHtml,
    showToast,
  });
})();
