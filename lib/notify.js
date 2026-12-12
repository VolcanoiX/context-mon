'use strict';

const { spawn } = require('node:child_process');

const DEFAULT_APP_ID = 'electron.app.Antigravity';
const FALLBACK_APP_ID = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe';

function escapeXml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escapePsSingleQuoted(text) {
  return String(text || '').replace(/'/g, "''");
}

/**
 * Send a non-blocking Windows Toast notification using built-in WinRT APIs.
 * Uses Antigravity's registered AppUserModelID (`electron.app.Antigravity`) with
 * fallback to Windows PowerShell's built-in AUMID so Windows never silently drops it.
 */
function sendWindowsToast(title, body, options = {}) {
  if (process.platform !== 'win32') return false;
  if (process.env.CONTEXT_MON_DISABLE_TOAST === '1') return false;

  const safeTitle = escapePsSingleQuoted(escapeXml(title).slice(0, 120));
  const safeBody = escapePsSingleQuoted(escapeXml(body).slice(0, 240));
  const primaryAppId = escapePsSingleQuoted(options.appId || DEFAULT_APP_ID);
  const fallbackAppId = escapePsSingleQuoted(FALLBACK_APP_ID);

  const psScript = `
$ErrorActionPreference = 'Stop'
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
$xml = New-Object Windows.Data.Xml.Dom.XmlDocument
$xml.LoadXml('<toast><visual><binding template="ToastGeneric"><text>${safeTitle}</text><text>${safeBody}</text></binding></visual></toast>')
$toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
try {
  [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('${primaryAppId}').Show($toast)
} catch {
  try {
    [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('${fallbackAppId}').Show($toast)
  } catch {}
}
`.trim();

  const encoded = Buffer.from(psScript, 'utf16le').toString('base64');

  try {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded],
      {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      }
    );
    child.unref();
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  DEFAULT_APP_ID,
  FALLBACK_APP_ID,
  escapeXml,
  sendWindowsToast,
};
