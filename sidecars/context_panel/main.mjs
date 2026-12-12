/**
 * Context Monitor — Native Antigravity Aux-Pane Sidecar.
 * Zero external npm packages; reuses ../../lib/* directly.
 */
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SidecarApp, Response } from 'sidecar_sdk';
import {
  getStatusSnapshot,
  getUsageSnapshot,
  updatePanelConfig,
  runPanelHandoff,
  triggerTestToast,
  triggerPanelModularSplit,
} from './api.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));

try {
  writeFileSync(join(__dirname, '.sidecar.pid'), `${process.pid}\n`, 'utf8');
} catch {
  // best-effort PID tracking for install.ps1 restart
}

const NO_CACHE = {
  'Cache-Control': 'no-store, no-cache, must-revalidate',
  Pragma: 'no-cache',
};

const STATIC = {
  '/styles/base.css': ['styles/base.css', 'text/css; charset=utf-8'],
  '/styles/overview.css': ['styles/overview.css', 'text/css; charset=utf-8'],
  '/styles/tabs.css': ['styles/tabs.css', 'text/css; charset=utf-8'],
  '/ui/core.js': ['ui/core.js', 'application/javascript; charset=utf-8'],
  '/ui/widgets.js': ['ui/widgets.js', 'application/javascript; charset=utf-8'],
  '/ui/overview.js': ['ui/overview.js', 'application/javascript; charset=utf-8'],
  '/ui/usage.js': ['ui/usage.js', 'application/javascript; charset=utf-8'],
  '/ui/settings.js': ['ui/settings.js', 'application/javascript; charset=utf-8'],
  '/app.js': ['app.js', 'application/javascript; charset=utf-8'],
};

function fileVersion(file) {
  try {
    return String(Math.floor(statSync(join(__dirname, file)).mtimeMs));
  } catch {
    return '0';
  }
}

function renderIndexHtml() {
  let html = readFileSync(join(__dirname, 'index.html'), 'utf8');
  html = html.replace(/<!--\s*@include\s+(views\/[\w.-]+\.html)\s*-->/g, (_m, rel) =>
    readFileSync(join(__dirname, rel), 'utf8')
  );
  for (const [route, [file]] of Object.entries(STATIC)) {
    const v = fileVersion(file);
    html = html
      .replace(`href="${route}"`, `href="${route}?v=${v}"`)
      .replace(`src="${route}"`, `src="${route}?v=${v}"`);
  }
  return html;
}

const app = new SidecarApp();

app.page('/', () => renderIndexHtml());

for (const [route, [file, contentType]] of Object.entries(STATIC)) {
  app.api(
    route,
    () =>
      new Response(readFileSync(join(__dirname, file), 'utf8'), {
        contentType,
        headers: NO_CACHE,
      }),
    'GET'
  );
}

app.api('/api/status', (data) => {
  const conversationId = data.conversationId || app.config.conversationId || '';
  const etag = typeof data.etag === 'string' ? data.etag : '';
  return getStatusSnapshot({ conversationId, etag, env: process.env });
}, 'GET');

app.api('/api/usage', (data) => {
  const conversationId = data.conversationId || app.config.conversationId || '';
  const force = data.force === '1' || data.force === 'true' || data.force === true;
  return getUsageSnapshot({ conversationId, force, env: process.env });
}, 'GET');

app.api('/api/config', (data) => {
  try {
    return updatePanelConfig(data, process.env);
  } catch (err) {
    return new Response(JSON.stringify({ ok: false, error: err.message || String(err) }), {
      status: 400,
      contentType: 'application/json',
    });
  }
}, 'POST');

app.api('/api/handoff', async (data) => {
  try {
    const conversationId = data.conversationId || app.config.conversationId || '';
    return await runPanelHandoff({
      conversationId,
      title: typeof data.title === 'string' ? data.title : 'Session Handoff',
      notes: typeof data.notes === 'string' ? data.notes : '',
      openChat: Boolean(data.openChat),
      env: process.env,
    });
  } catch (err) {
    return new Response(JSON.stringify({ ok: false, error: err.message || String(err) }), {
      status: 500,
      contentType: 'application/json',
    });
  }
}, 'POST');

app.api('/api/test-toast', () => triggerTestToast(), 'POST');

app.api('/api/modular-split', async (data) => {
  try {
    const conversationId = data.conversationId || app.config.conversationId || '';
    const filePath = typeof data.filePath === 'string' ? data.filePath : '';
    return await triggerPanelModularSplit({
      conversationId,
      filePath,
      env: process.env,
    });
  } catch (err) {
    return new Response(JSON.stringify({ ok: false, error: err.message || String(err) }), {
      status: 500,
      contentType: 'application/json',
    });
  }
}, 'POST');

app.run();
