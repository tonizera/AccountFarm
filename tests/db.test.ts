import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createSecretCipher, type SafeStorageLike } from '../src/main/core/secrets.js';
import { extractTotpSecretFromText, generateTotp } from '../src/main/core/totp.js';
import { createDatabase } from '../src/main/db/database.js';
import { AccountFarmRepository } from '../src/main/db/repositories.js';

function createFakeSafeStorage(): SafeStorageLike {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plain) => Buffer.from(`sealed:${plain}`, 'utf8'),
    decryptString: (buf) => buf.toString('utf8').replace(/^sealed:/, '')
  };
}

describe('AccountFarm SQLite + Secrets + Presets + 2FA + Legacy Import', () => {
  it('saves and decrypts secret settings using safeStorage wrapper', () => {
    const db = createDatabase(':memory:');
    const repo = new AccountFarmRepository(db, createSecretCipher(createFakeSafeStorage()));

    repo.saveSettings({
      pequiUsername: 'operador1',
      pequiPassword: 'MinhaSenhaSecreta!123',
      pequiToken: 'tok_abc_999',
      dailyGoal: 35,
      defaultMode: 'batch'
    });

    const rawRow = db.prepare("SELECT value FROM settings WHERE key = 'pequiPassword'").get() as {
      value: string;
    };
    expect(rawRow.value.startsWith('enc:v1:')).toBe(true);
    expect(rawRow.value).not.toContain('MinhaSenhaSecreta');

    const full = repo.getSettings();
    expect(full.pequiUsername).toBe('operador1');
    expect(full.pequiPassword).toBe('MinhaSenhaSecreta!123');
    expect(full.pequiToken).toBe('tok_abc_999');
    expect(full.dailyGoal).toBe(35);
    expect(full.defaultMode).toBe('batch');

    const pub = repo.getPublicSettings();
    expect(pub.hasPequiPassword).toBe(true);
    expect(pub.hasPequiToken).toBe(true);
    expect('pequiPassword' in pub).toBe(false);
    expect(pub.delayMinSeconds).toBe(2);
    expect(pub.delayMaxSeconds).toBe(4);

    db.close();
  });

  it('migrates untouched legacy 20s..45s cooldown defaults to 2s..4s once while preserving custom values', () => {
    const db = createDatabase(':memory:');
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('delayMinSeconds', '20');
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('delayMaxSeconds', '45');

    const repo = new AccountFarmRepository(db);
    expect(repo.getSettings().delayMinSeconds).toBe(2);
    expect(repo.getSettings().delayMaxSeconds).toBe(4);

    // Se o usuário depois configurar 20..45 manualmente, não sobrescreve novamente
    repo.saveSettings({ delayMinSeconds: 20, delayMaxSeconds: 45 });
    const repoReloaded = new AccountFarmRepository(db);
    expect(repoReloaded.getSettings().delayMinSeconds).toBe(20);
    expect(repoReloaded.getSettings().delayMaxSeconds).toBe(45);

    db.close();
  });

  it('seeds built-in presets and supports creating, editing and deleting custom presets', () => {
    const db = createDatabase(':memory:');
    const repo = new AccountFarmRepository(db);

    const defaults = repo.listPresets();
    expect(defaults).toHaveLength(3);
    expect(defaults.map((p) => p.id)).toEqual([
      'preset_full',
      'preset_direct_2fa',
      'preset_outlook_only'
    ]);

    const direct = repo.getPreset('preset_direct_2fa')!;
    expect(direct.collectCookies).toBe(false);
    expect(direct.warmupFacebook).toBe(false);
    expect(direct.createFacebook).toBe(true);
    expect(direct.enable2fa).toBe(true);

    const custom = repo.savePreset({
      name: 'Meu Preset Turbo',
      collectCookies: false,
      createFacebook: true,
      warmupFacebook: false,
      enable2fa: true
    });
    expect(repo.listPresets()).toHaveLength(4);
    expect(custom.name).toBe('Meu Preset Turbo');

    const del = repo.deletePreset(custom.id);
    expect(del.ok).toBe(true);
    expect(repo.listPresets()).toHaveLength(3);

    db.close();
  });

  it('saves Outlook + FB + 2FA accounts, filters, tracks used IPs and formats exports with 2FA', () => {
    const db = createDatabase(':memory:');
    const repo = new AccountFarmRepository(db);

    const saved = repo.saveAccount({
      outlookEmail: 'Lucas.Silva123@outlook.com',
      outlookPassword: 'Pass@1234',
      recoveryEmail: 'lucas123@portalpequi.com',
      fbPassword: 'FbPass@999',
      fb2fa: 'JBSWY3DPEHPK3PXP',
      presetName: 'Direto c/ 2FA',
      firstName: 'Lucas',
      lastName: 'Silva',
      birthDateBr: '10/05/1995',
      ipV4: '177.10.20.30',
      ipV6: '2804:14c:1234::abcd',
      deviceSerial: 'USB001',
      deviceAlias: 'Redmi 01'
    });

    expect(saved.outlookEmail).toBe('lucas.silva123@outlook.com');
    expect(saved.fb2fa).toBe('JBSWY3DPEHPK3PXP');
    expect(saved.fbPassword).toBe('FbPass@999');

    const filtered = repo.listAccounts({ search: 'JBSWY3DP', period: 'today' });
    expect(filtered).toHaveLength(1);

    const csv = repo.formatAccountsExport(filtered, 'csv');
    expect(csv).toContain('outlook_email,outlook_password,fb_email,fb_password,fb_2fa');
    expect(csv).toContain('JBSWY3DPEHPK3PXP');

    const txtSimple = repo.formatAccountsExport(filtered, 'txt_simple');
    expect(txtSimple).toContain('FB:FbPass@999');
    expect(txtSimple).toContain('2FA:JBSWY3DPEHPK3PXP');

    db.close();
  });

  it('generates valid RFC 6238 TOTP codes and extracts Base32 secrets from Meta text', () => {
    const res = generateTotp('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', { timestampMs: 59_000 });
    expect(res.code).toBe('287082');

    const extracted = extractTotpSecretFromText(
      'Chave de configuração: ABCD EFGH IJKL MNOP QRST UVWX YZ23 4567'
    );
    expect(extracted).toBe('ABCDEFGHIJKLMNOPQRSTUVWXYZ234567');
  });

  it('computes today timing metrics (avg creation duration, account-to-account interval and accounts/hour)', () => {
    const db = createDatabase(':memory:');
    const repo = new AccountFarmRepository(db);

    const base = new Date();
    base.setHours(10, 0, 0, 0);

    repo.saveAccount({
      outlookEmail: 't1@outlook.com',
      outlookPassword: 'P1!',
      deviceSerial: 'DEV1',
      durationSeconds: 120,
      createdAt: base.toISOString()
    });
    repo.saveAccount({
      outlookEmail: 't2@outlook.com',
      outlookPassword: 'P2!',
      deviceSerial: 'DEV1',
      durationSeconds: 180,
      createdAt: new Date(base.getTime() + 5 * 60 * 1000).toISOString()
    });
    repo.saveAccount({
      outlookEmail: 't3@outlook.com',
      outlookPassword: 'P3!',
      deviceSerial: 'DEV1',
      durationSeconds: 150,
      createdAt: new Date(base.getTime() + 10 * 60 * 1000).toISOString()
    });

    const metrics = repo.getTodayTimingMetrics();
    expect(metrics.avgAccountDurationSec).toBe(150);
    expect(metrics.avgIntervalBetweenAccountsSec).toBe(300); // 1 conta a cada 5 min
    expect(metrics.accountsPerHour).toBe(12); // 12 contas/hora
    expect(repo.getDeviceAvgDurationSec('DEV1')).toBe(150);

    db.close();
  });

  it('imports legacy accounts.json and backfills fb_2fa non-destructively without duplicates', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'af-legacy-'));
    try {
      fs.writeFileSync(
        path.join(tmpDir, 'accounts.json'),
        JSON.stringify([
          {
            id: 'acc_legacy_1',
            created_at: '2026-04-01T10:00:00.000Z',
            outlook_email: 'legado@outlook.com',
            outlook_password: 'LegacyPass@1',
            fb_password: 'FbLegacy@2',
            fb_2fa: 'JBSWY3DPEHPK3PXP',
            status: 'ready_wait_24h'
          }
        ]),
        'utf8'
      );
      fs.writeFileSync(
        path.join(tmpDir, 'used_ips.json'),
        JSON.stringify([{ ipv4: '191.1.2.3', ipv6: '', usedAt: '2026-04-01T10:00:00.000Z' }]),
        'utf8'
      );

      const db = createDatabase(':memory:');
      const repo = new AccountFarmRepository(db);

      // Simula conta importada antes da V1.1 (sem fb_2fa)
      repo.saveAccount({
        outlookEmail: 'legado@outlook.com',
        outlookPassword: 'LegacyPass@1'
      });

      const first = repo.importLegacyDataDir(tmpDir);
      expect(first).toEqual({
        importedAccounts: 0,
        updatedAccounts: 1,
        skippedAccounts: 0,
        importedIps: 1
      });

      const list = repo.listAccounts();
      expect(list[0].fb2fa).toBe('JBSWY3DPEHPK3PXP');
      expect(list[0].fbPassword).toBe('FbLegacy@2');

      const second = repo.importLegacyDataDir(tmpDir);
      expect(second).toEqual({
        importedAccounts: 0,
        updatedAccounts: 0,
        skippedAccounts: 1,
        importedIps: 0
      });

      db.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('imports external email:password lists into pending Outlook queue without overwriting existing accounts', () => {
    const db = createDatabase(':memory:');
    const repo = new AccountFarmRepository(db);

    repo.saveAccount({
      outlookEmail: 'jaexiste@outlook.com',
      outlookPassword: 'OldPass!1',
      fbPassword: 'FbKeep!1',
      fb2fa: 'JBSWY3DPEHPK3PXP',
      status: 'ready_wait_24h'
    });

    const res = repo.importExternalOutlookList(`
      # Lista externa
      jaexiste@outlook.com:NewPassShouldNotOverwrite
      xptoabc991@outlook.com:SenhaExterna1
      yzwqklm223@outlook.com|SenhaExterna2
      linha_invalida_sem_senha
    `);

    expect(res).toEqual({
      imported: 2,
      skippedExisting: 1,
      invalidLines: 1,
      queueTotal: 2
    });

    // Não deve inflar "Criadas Hoje" com itens crus na fila
    expect(repo.countAccountsToday()).toBe(1);

    const existing = repo.listAccounts({ search: 'jaexiste@outlook.com' })[0];
    expect(existing.outlookPassword).toBe('OldPass!1');
    expect(existing.fb2fa).toBe('JBSWY3DPEHPK3PXP');

    const queued = repo.listAccounts({ statusGroup: 'queue' });
    expect(queued).toHaveLength(2);
    expect(queued[0].firstName).toMatch(/^[A-Za-z]+$/);
    expect(queued[0].firstName.toLowerCase()).not.toBe('yzwqklm');

    db.close();
  });

  it('supports selective export by ids and non-destructive Trash/Restore workflow', () => {
    const db = createDatabase(':memory:');
    const repo = new AccountFarmRepository(db);

    const a1 = repo.saveAccount({
      outlookEmail: 'conta1@outlook.com',
      outlookPassword: 'Out1@Password',
      fbPassword: 'Fb1@Password',
      fb2fa: 'JBSWY3DPEHPK3PXP',
      status: 'ready_wait_24h'
    });
    const a2 = repo.saveAccount({
      outlookEmail: 'conta2@outlook.com',
      outlookPassword: 'Out2@Password',
      fbPassword: 'Fb2@Password',
      fb2fa: 'KRSXG5CTMVRXEZLU',
      status: 'ready_wait_24h'
    });
    const a3 = repo.saveAccount({
      outlookEmail: 'fila3@outlook.com',
      outlookPassword: 'Out3@Password',
      status: 'partial'
    });

    // Exportação seletiva por ids
    const onlyTwo = repo.listAccounts({ ids: [a1.id, a3.id] });
    expect(onlyTwo.map((a) => a.outlookEmail).sort()).toEqual([
      'conta1@outlook.com',
      'fila3@outlook.com'
    ]);

    // Move a2 e a3 para a Lixeira (soft delete)
    expect(repo.moveAccountsToTrash([a2.id, a3.id])).toBe(2);
    expect(repo.listAccounts().map((a) => a.outlookEmail)).toEqual(['conta1@outlook.com']);
    expect(repo.countAllAccounts()).toBe(1);
    expect(repo.countAccountsToday()).toBe(1);
    expect(repo.countPendingOutlookQueue()).toBe(0);
    expect(repo.claimNextPendingOutlook()).toBeNull();
    expect(repo.countTrashedAccounts()).toBe(2);

    // Lixeira preserva todos os dados intactos
    const trashed = repo.listAccounts({ statusGroup: 'trash' });
    expect(trashed).toHaveLength(2);
    const trashedA2 = trashed.find((a) => a.id === a2.id)!;
    expect(trashedA2.fb2fa).toBe('KRSXG5CTMVRXEZLU');
    expect(trashedA2.deletedAt).not.toBe('');

    // Restaurar devolve à lista principal e à fila
    expect(repo.restoreAccountsFromTrash([a2.id, a3.id])).toBe(2);
    expect(repo.listAccounts()).toHaveLength(3);
    expect(repo.countTrashedAccounts()).toBe(0);
    expect(repo.countPendingOutlookQueue()).toBe(1);

    db.close();
  });
});
