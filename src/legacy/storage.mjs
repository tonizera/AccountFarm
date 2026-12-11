import fs from 'node:fs';
import path from 'node:path';
import { ROOT_DIR } from './env.mjs';

export const DEFAULT_DATA_DIR = path.join(ROOT_DIR, 'data');

const CSV_HEADERS = [
  'outlook_email',
  'outlook_password',
  'fb_email',
  'fb_password',
  'fb_2fa',
];

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function csvEscape(value) {
  const str = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function createStorage(dataDir = DEFAULT_DATA_DIR) {
  const jsonPath = path.join(dataDir, 'accounts.json');
  const csvPath = path.join(dataDir, 'accounts.csv');
  const ipsPath = path.join(dataDir, 'used_ips.json');

  function loadAccounts() {
    if (!fs.existsSync(jsonPath)) return [];
    const raw = fs.readFileSync(jsonPath, 'utf8').trim();
    if (!raw) return [];
    return JSON.parse(raw);
  }

  function writeAllAccounts(accounts) {
    ensureDir(dataDir);
    fs.writeFileSync(jsonPath, JSON.stringify(accounts, null, 2), 'utf8');

    const lines = [CSV_HEADERS.join(',')];
    for (const acc of accounts) {
      const row = {
        outlook_email: acc.outlook_email || '',
        outlook_password: acc.outlook_password || '',
        fb_email: acc.fb_email || acc.outlook_email || '',
        fb_password: acc.fb_password || '',
        fb_2fa: acc.fb_2fa || acc.totp_secret || '',
      };
      lines.push(CSV_HEADERS.map((h) => csvEscape(row[h])).join(','));
    }
    fs.writeFileSync(csvPath, lines.join('\r\n') + '\r\n', 'utf8');
  }

  function saveAccount(record) {
    const accounts = loadAccounts();
    const now = record.created_at ? new Date(record.created_at) : new Date();
    const readyAt = record.ready_at_24h
      ? new Date(record.ready_at_24h)
      : new Date(now.getTime() + 24 * 60 * 60 * 1000);

    const fbEmail = record.fb_email || record.outlook_email || '';
    const fb2fa = record.fb_2fa || record.totp_secret || '';

    const entry = {
      id: record.id || `acc_${now.getTime()}`,
      created_at: now.toISOString(),
      ready_at_24h: readyAt.toISOString(),
      status: record.status || 'ready_wait_24h',
      outlook_email: record.outlook_email || '',
      outlook_password: record.outlook_password || '',
      fb_email: fbEmail,
      fb_password: record.fb_password || '',
      fb_2fa: fb2fa,
    };

    const existingIdx = accounts.findIndex((a) => a.id === entry.id);
    if (existingIdx >= 0) {
      accounts[existingIdx] = entry;
    } else {
      accounts.push(entry);
    }

    writeAllAccounts(accounts);
    return entry;
  }

  function loadUsedIps() {
    if (!fs.existsSync(ipsPath)) return [];
    const raw = fs.readFileSync(ipsPath, 'utf8').trim();
    if (!raw) return [];
    return JSON.parse(raw);
  }

  function recordUsedIp({ ipv4, ipv6 }) {
    ensureDir(dataDir);
    const list = loadUsedIps();
    list.push({
      ipv4: ipv4 || '',
      ipv6: ipv6 || '',
      usedAt: new Date().toISOString(),
    });
    const trimmed = list.slice(-500);
    fs.writeFileSync(ipsPath, JSON.stringify(trimmed, null, 2), 'utf8');
  }

  return {
    dataDir,
    jsonPath,
    csvPath,
    ipsPath,
    loadAccounts,
    saveAccount,
    writeAllAccounts,
    loadUsedIps,
    recordUsedIp,
  };
}

export function formatBrDateTime(isoStr) {
  if (!isoStr) return '-';
  return new Date(isoStr).toLocaleString('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'short',
  });
}

export function formatAccountCard(acc) {
  const fbEmail = acc.fb_email || acc.outlook_email || '';
  const fb2fa = acc.fb_2fa || acc.totp_secret || '-';

  return [
    '----------------------------------------',
    'OUTLOOK',
    `  Login: ${acc.outlook_email}`,
    `  Senha: ${acc.outlook_password}`,
    '',
    'FACEBOOK',
    `  Login: ${fbEmail}`,
    `  Senha: ${acc.fb_password}`,
    `  2FA:   ${fb2fa}`,
    '----------------------------------------',
  ].join('\n');
}
