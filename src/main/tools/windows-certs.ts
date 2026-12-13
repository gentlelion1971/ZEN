// Windows certificate store trust for TLS connections.
//
// Why this exists: some security software (antivirus HTTPS scanning) and
// VPNs intercept TLS by presenting their own certificate, signed by a
// local root CA that lives in the Windows certificate store. Browsers and
// Outlook trust it because they use that store; Node's TLS uses its own
// bundled Mozilla CA list, which does not include it — so the connection
// fails with "self signed certificate in certificate chain" even though
// the same mailbox works fine in Outlook.
//
// Fix: on Windows, export the trusted roots from the Windows store and
// pass them as the TLS `ca` option, so the app trusts the same roots
// Outlook does. The export runs once per app start and is cached. If it
// fails for any reason we fall back to Node's default CAs (no override),
// so this can never break a connection that works today.
// All code, comments, log messages and docs in this project are English only.

import { spawn } from '../background-process.js';

/** Wrap a base64 DER blob as a PEM certificate (64-char lines). */
export function derBase64ToPem(b64: string): string {
  const clean = b64.replace(/\s+/g, '');
  const lines: string[] = [];
  for (let i = 0; i < clean.length; i += 64) lines.push(clean.slice(i, i + 64));
  return `-----BEGIN CERTIFICATE-----\n${lines.join('\n')}\n-----END CERTIFICATE-----`;
}

let cachedRoots: Promise<string[]> | null = null;

/** Trusted root certificates from the Windows store (LocalMachine + CurrentUser).
 *  Empty on non-Windows platforms or when the export fails. */
export function getSystemRootCAs(): Promise<string[]> {
  if (!cachedRoots) cachedRoots = loadSystemRootCAs().catch(() => []);
  return cachedRoots;
}

function loadSystemRootCAs(): Promise<string[]> {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve([]);
      return;
    }
    const script =
      "Get-ChildItem -Path Cert:\\LocalMachine\\Root,Cert:\\CurrentUser\\Root | " +
      'ForEach-Object { [Convert]::ToBase64String($_.RawData) }';
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // Already exited.
      }
      resolve([]);
    }, 30000);
    child.stdout.on('data', (d: Buffer) => {
      stdout += d.toString('utf8');
    });
    child.stderr.on('data', (d: Buffer) => {
      stderr += d.toString('utf8');
    });
    child.on('error', () => {
      clearTimeout(timer);
      resolve([]);
    });
    child.on('close', (code: number | null) => {
      clearTimeout(timer);
      if (code !== 0) {
        if (stderr) console.error('[certs] PowerShell export failed:', stderr.slice(0, 500));
        resolve([]);
        return;
      }
      const seen = new Set<string>();
      const pems: string[] = [];
      for (const line of stdout.split(/\r?\n/)) {
        const b64 = line.trim();
        if (b64.length < 100 || seen.has(b64)) continue;
        seen.add(b64);
        try {
          pems.push(derBase64ToPem(b64));
        } catch {
          // Skip a malformed entry; the rest still work.
        }
      }
      resolve(pems);
    });
  });
}

/** TLS options for IMAP/SMTP connections: trust the Windows roots when
 *  available, otherwise use Node's defaults. */
export async function getTlsOptions(): Promise<{ ca?: string[] }> {
  const roots = await getSystemRootCAs();
  return roots.length > 0 ? { ca: roots } : {};
}
