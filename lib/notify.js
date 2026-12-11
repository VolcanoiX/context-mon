'use strict';

const { spawn } = require('node:child_process');

function escapeXml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Send a non-blocking Windows Toast notification using built-in WinRT APIs.
 * Detached + unref so the parent hook exits immediately without waiting for PowerShell.
 */
function sendWindowsToast(title, body, options = {}) {
  if (process.platform !== 'win32') return false;
  if (process.env.CONTEXT_MON_DISABLE_TOAST === '1') return false;

  const safeTitle = escapeXml(title).slice(0, 120);
  const safeBody = escapeXml(body).slice(0, 240);
  const appId = options.appId || 'Antigravity';

  const psScript = `
$ErrorActionPreference = 'SilentlyContinue'
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
$xml = New-Object Windows.Data.Xml.Dom.XmlDocument
$xml.LoadXml('<toast><visual><binding template="ToastGeneric"><text>${safeTitle}</text><text>${safeBody}</text></binding></visual></toast>')
$toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('${appId}').Show($toast)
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
  escapeXml,
  sendWindowsToast,
};
