/**
 * Context Monitor — Native Antigravity Aux-Pane Sidecar.
 * Zero external npm packages; reuses ../../lib/* directly.
 */
import { readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SidecarApp, Response } from 'sidecar_sdk';
import {
  getStatusSnapshot,
  getUsageSnapshot,
  updatePanelConfig,
  runPanelHandoff,
  triggerTestToast,
} from './api.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));

const NO_CACHE = {
  'Cache-Control': 'no-store, no-cache, must-revalidate',
  Pragma: 'no-cache',
};

const STATIC = {
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'application/javascript; charset=utf-8'],
};

function fileVersion(file) {
  try {
    return String(Math.floor(statSync(join(__dirname, file)).mtimeMs));
  } catch {
    return '0';
  }
}

const app = new SidecarApp();

app.page('/', () => {
  const cssV = fileVersion('styles.css');
  const jsV = fileVersion('app.js');
  return readFileSync(join(__dirname, 'index.html'), 'utf8')
    .replace('href="/styles.css"', `href="/styles.css?v=${cssV}"`)
    .replace('src="/app.js"', `src="/app.js?v=${jsV}"`);
});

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

app.run();
