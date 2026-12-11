import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AccountFilter,
  AccountRecord,
  AppSettings,
  DeviceRecord,
  ExportFormat,
  LegacyImportResult,
  OutlookListImportResult,
  PublicAppSettings,
  UsedIpRecord,
  WorkerMode,
  WorkflowPreset
} from '../../shared/types.js';
import type { SecretCipher } from '../core/secrets.js';
import { createSecretCipher } from '../core/secrets.js';
import { generatePersona } from '../core/persona.js';
import type { SqlDatabase } from './database.js';

export const BUILT_IN_PRESETS: Omit<WorkflowPreset, 'updatedAt'>[] = [
  {
    id: 'preset_full',
    name: 'Completo (Outlook + Cookies + FB + Aquecimento + 2FA)',
    description:
      'Fluxo completo: troca IP 4G, cria Outlook, aquece cookies no G1, cria Facebook, aquece 3-5 min e ativa 2FA local.',
    builtIn: true,
    rotateNetwork: true,
    resetBrowser: true,
    createOutlook: true,
    collectCookies: true,
    createFacebook: true,
    warmupFacebook: true,
    warmupMinSeconds: 180,
    warmupMaxSeconds: 260,
    enable2fa: true,
    restoreWifiOnFinish: true
  },
  {
    id: 'preset_direct_2fa',
    name: 'Direto c/ 2FA (Sem Cookies e Sem Aquecimento)',
    description:
      'Troca IP 4G, cria Outlook, vai direto para criação do Facebook e ativação do 2FA — pula cookies G1 e aquecimento.',
    builtIn: true,
    rotateNetwork: true,
    resetBrowser: true,
    createOutlook: true,
    collectCookies: false,
    createFacebook: true,
    warmupFacebook: false,
    warmupMinSeconds: 180,
    warmupMaxSeconds: 260,
    enable2fa: true,
    restoreWifiOnFinish: true
  },
  {
    id: 'preset_outlook_only',
    name: 'Só Outlook (Rápido)',
    description:
      'Troca IP 4G, limpa navegador e cria somente a conta Outlook com e-mail de recuperação Portal Pequi.',
    builtIn: true,
    rotateNetwork: true,
    resetBrowser: true,
    createOutlook: true,
    collectCookies: false,
    createFacebook: false,
    warmupFacebook: false,
    warmupMinSeconds: 180,
    warmupMaxSeconds: 260,
    enable2fa: false,
    restoreWifiOnFinish: true
  }
];

export const DEFAULT_SETTINGS: AppSettings = {
  pequiBaseUrl: 'https://painel.portalpequi.com',
  pequiUsername: '',
  pequiPassword: '',
  pequiToken: '',
  preferredBrowser: '',
  airplaneWaitSeconds: 18,
  maxIpAttempts: 4,
  skipNetworkRotation: false,
  restoreWifiOnFinish: true,
  delayMinSeconds: 2,
  delayMaxSeconds: 4,
  dailyGoal: 20,
  soundEnabled: true,
  defaultMode: 'continuous',
  defaultBatchCount: 5,
  defaultPresetId: 'preset_full'
};

const SECRET_KEYS = new Set<keyof AppSettings>(['pequiPassword', 'pequiToken']);

interface AccountRow {
  id: string;
  provider: string;
  outlook_email: string;
  outlook_password: string;
  recovery_email: string;
  recovery_password: string;
  fb_email: string;
  fb_password: string;
  fb_2fa: string;
  ready_at_24h: string;
  preset_name: string;
  first_name: string;
  last_name: string;
  gender: string;
  birth_date_br: string;
  ip_v4: string;
  ip_v6: string;
  device_serial: string;
  device_alias: string;
  duration_seconds: number;
  status: string;
  created_at: string;
  notes: string;
  deleted_at?: string;
}

interface DeviceRow {
  serial: string;
  model: string;
  alias: string;
  browser_package: string;
  browser_name: string;
  last_ip_v4: string;
  last_ip_v6: string;
  last_seen_at: string;
}

interface PresetRow {
  id: string;
  name: string;
  description: string;
  built_in: number;
  rotate_network: number;
  reset_browser: number;
  create_outlook: number;
  collect_cookies: number;
  create_facebook: number;
  warmup_facebook: number;
  warmup_min_seconds: number;
  warmup_max_seconds: number;
  enable_2fa: number;
  restore_wifi_on_finish: number;
  updated_at: string;
}

interface UsedIpRow {
  id: number;
  ipv4: string;
  ipv6: string;
  device_serial: string;
  used_at: string;
}

function mapAccountRow(row: AccountRow): AccountRecord {
  return {
    id: row.id,
    provider: row.provider === 'outlook_fb' || row.fb_password || row.fb_2fa ? 'outlook_fb' : 'outlook',
    outlookEmail: row.outlook_email,
    outlookPassword: row.outlook_password,
    recoveryEmail: row.recovery_email,
    recoveryPassword: row.recovery_password,
    fbEmail: row.fb_email || (row.fb_password || row.fb_2fa ? row.outlook_email : ''),
    fbPassword: row.fb_password || '',
    fb2fa: row.fb_2fa || '',
    readyAt24h: row.ready_at_24h || '',
    presetName: row.preset_name || '',
    firstName: row.first_name,
    lastName: row.last_name,
    gender: row.gender === 'M' || row.gender === 'F' ? row.gender : '',
    birthDateBr: row.birth_date_br,
    ipV4: row.ip_v4,
    ipV6: row.ip_v6,
    deviceSerial: row.device_serial,
    deviceAlias: row.device_alias,
    durationSeconds: Number(row.duration_seconds) || 0,
    status: (row.status as AccountRecord['status']) || 'created',
    createdAt: row.created_at,
    notes: row.notes,
    deletedAt: row.deleted_at || ''
  };
}

function mapPresetRow(row: PresetRow): WorkflowPreset {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    builtIn: Boolean(row.built_in),
    rotateNetwork: Boolean(row.rotate_network),
    resetBrowser: Boolean(row.reset_browser),
    createOutlook: Boolean(row.create_outlook),
    collectCookies: Boolean(row.collect_cookies),
    createFacebook: Boolean(row.create_facebook),
    warmupFacebook: Boolean(row.warmup_facebook),
    warmupMinSeconds: Number(row.warmup_min_seconds) || 180,
    warmupMaxSeconds: Number(row.warmup_max_seconds) || 260,
    enable2fa: Boolean(row.enable_2fa),
    restoreWifiOnFinish: Boolean(row.restore_wifi_on_finish),
    updatedAt: row.updated_at
  };
}

function csvEscape(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export class AccountFarmRepository {
  private readonly cipher: SecretCipher;

  constructor(
    private readonly db: SqlDatabase,
    cipher?: SecretCipher
  ) {
    this.cipher = cipher ?? createSecretCipher(null);
    this.ensureDefaultPresets();
    this.ensureSpeedTuningDefaults();
  }

  private ensureSpeedTuningDefaults(): void {
    const done = this.db
      .prepare("SELECT value FROM settings WHERE key = 'speed_tuning_v1'")
      .get() as { value: string } | undefined;
    if (done?.value === '1') return;

    const minRow = this.db
      .prepare("SELECT value FROM settings WHERE key = 'delayMinSeconds'")
      .get() as { value: string } | undefined;
    const maxRow = this.db
      .prepare("SELECT value FROM settings WHERE key = 'delayMaxSeconds'")
      .get() as { value: string } | undefined;

    const upsert = this.db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    );
    // Se ainda estava no padrão antigo de fábrica (20s..45s), reduz para 2s..4s
    if (minRow?.value === '20' && maxRow?.value === '45') {
      upsert.run('delayMinSeconds', '2');
      upsert.run('delayMaxSeconds', '4');
    }
    upsert.run('speed_tuning_v1', '1');
  }

  // ===== PRESETS =====

  private ensureDefaultPresets(): void {
    const countRow = this.db.prepare('SELECT COUNT(*) as total FROM presets').get() as {
      total: number;
    };
    if (Number(countRow?.total ?? 0) > 0) return;

    const now = new Date().toISOString();
    for (const p of BUILT_IN_PRESETS) {
      this.savePreset({ ...p, updatedAt: now });
    }
  }

  listPresets(): WorkflowPreset[] {
    const rows = this.db
      .prepare('SELECT * FROM presets ORDER BY built_in DESC, updated_at ASC')
      .all() as PresetRow[];
    return rows.map(mapPresetRow);
  }

  getPreset(id: string): WorkflowPreset | null {
    const row = this.db.prepare('SELECT * FROM presets WHERE id = ?').get(id) as
      | PresetRow
      | undefined;
    return row ? mapPresetRow(row) : null;
  }

  resolvePreset(id?: string): WorkflowPreset {
    if (id) {
      const found = this.getPreset(id);
      if (found) return found;
    }
    const defaultId = this.getSettings().defaultPresetId;
    const fromSettings = this.getPreset(defaultId);
    if (fromSettings) return fromSettings;
    const all = this.listPresets();
    return all[0];
  }

  savePreset(
    input: Partial<WorkflowPreset> & { name: string }
  ): WorkflowPreset {
    const id = input.id?.trim() || `preset_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
    const existing = this.getPreset(id);
    const now = input.updatedAt || new Date().toISOString();

    const createFacebook = input.createFacebook ?? existing?.createFacebook ?? true;
    const preset: WorkflowPreset = {
      id,
      name: input.name.trim() || 'Preset sem nome',
      description: input.description ?? existing?.description ?? '',
      builtIn: input.builtIn ?? existing?.builtIn ?? false,
      rotateNetwork: input.rotateNetwork ?? existing?.rotateNetwork ?? true,
      resetBrowser: input.resetBrowser ?? existing?.resetBrowser ?? true,
      createOutlook: input.createOutlook ?? existing?.createOutlook ?? true,
      collectCookies: createFacebook ? (input.collectCookies ?? existing?.collectCookies ?? false) : false,
      createFacebook,
      warmupFacebook: createFacebook ? (input.warmupFacebook ?? existing?.warmupFacebook ?? false) : false,
      warmupMinSeconds: Math.max(15, Number(input.warmupMinSeconds ?? existing?.warmupMinSeconds ?? 180)),
      warmupMaxSeconds: Math.max(
        Math.max(15, Number(input.warmupMinSeconds ?? existing?.warmupMinSeconds ?? 180)),
        Number(input.warmupMaxSeconds ?? existing?.warmupMaxSeconds ?? 260)
      ),
      enable2fa: createFacebook ? (input.enable2fa ?? existing?.enable2fa ?? true) : false,
      restoreWifiOnFinish: input.restoreWifiOnFinish ?? existing?.restoreWifiOnFinish ?? true,
      updatedAt: now
    };

    this.db
      .prepare(
        `INSERT INTO presets (
          id, name, description, built_in, rotate_network, reset_browser,
          create_outlook, collect_cookies, create_facebook, warmup_facebook,
          warmup_min_seconds, warmup_max_seconds, enable_2fa, restore_wifi_on_finish, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          description = excluded.description,
          rotate_network = excluded.rotate_network,
          reset_browser = excluded.reset_browser,
          create_outlook = excluded.create_outlook,
          collect_cookies = excluded.collect_cookies,
          create_facebook = excluded.create_facebook,
          warmup_facebook = excluded.warmup_facebook,
          warmup_min_seconds = excluded.warmup_min_seconds,
          warmup_max_seconds = excluded.warmup_max_seconds,
          enable_2fa = excluded.enable_2fa,
          restore_wifi_on_finish = excluded.restore_wifi_on_finish,
          updated_at = excluded.updated_at`
      )
      .run(
        preset.id,
        preset.name,
        preset.description,
        preset.builtIn ? 1 : 0,
        preset.rotateNetwork ? 1 : 0,
        preset.resetBrowser ? 1 : 0,
        preset.createOutlook ? 1 : 0,
        preset.collectCookies ? 1 : 0,
        preset.createFacebook ? 1 : 0,
        preset.warmupFacebook ? 1 : 0,
        preset.warmupMinSeconds,
        preset.warmupMaxSeconds,
        preset.enable2fa ? 1 : 0,
        preset.restoreWifiOnFinish ? 1 : 0,
        preset.updatedAt
      );

    return this.getPreset(preset.id)!;
  }

  deletePreset(id: string): { ok: boolean; error?: string } {
    const all = this.listPresets();
    if (all.length <= 1) {
      return { ok: false, error: 'É necessário manter pelo menos 1 preset ativo.' };
    }
    const target = all.find((p) => p.id === id);
    if (!target) {
      return { ok: false, error: 'Preset não encontrado.' };
    }
    this.db.prepare('DELETE FROM presets WHERE id = ?').run(id);
    const settings = this.getSettings();
    if (settings.defaultPresetId === id) {
      const next = this.listPresets()[0];
      if (next) this.saveSettings({ defaultPresetId: next.id });
    }
    return { ok: true };
  }

  // ===== SETTINGS =====

  getSettings(): AppSettings {
    const rows = this.db.prepare('SELECT key, value FROM settings').all() as {
      key: string;
      value: string;
    }[];
    const map = new Map(rows.map((r) => [r.key, r.value]));

    const num = (key: keyof AppSettings, fallback: number): number => {
      const raw = map.get(key);
      if (raw === undefined) return fallback;
      const parsed = Number(raw);
      return Number.isFinite(parsed) ? parsed : fallback;
    };

    const bool = (key: keyof AppSettings, fallback: boolean): boolean => {
      const raw = map.get(key);
      if (raw === undefined) return fallback;
      return raw === 'true' || raw === '1';
    };

    const str = (key: keyof AppSettings, fallback: string): string => {
      const raw = map.get(key);
      if (raw === undefined) return fallback;
      return SECRET_KEYS.has(key) ? this.cipher.decrypt(raw) : raw;
    };

    const modeRaw = map.get('defaultMode');
    const defaultMode: WorkerMode =
      modeRaw === 'batch' || modeRaw === 'continuous' ? modeRaw : DEFAULT_SETTINGS.defaultMode;

    return {
      pequiBaseUrl: str('pequiBaseUrl', DEFAULT_SETTINGS.pequiBaseUrl),
      pequiUsername: str('pequiUsername', DEFAULT_SETTINGS.pequiUsername),
      pequiPassword: str('pequiPassword', DEFAULT_SETTINGS.pequiPassword),
      pequiToken: str('pequiToken', DEFAULT_SETTINGS.pequiToken),
      preferredBrowser: str('preferredBrowser', DEFAULT_SETTINGS.preferredBrowser),
      airplaneWaitSeconds: num('airplaneWaitSeconds', DEFAULT_SETTINGS.airplaneWaitSeconds),
      maxIpAttempts: num('maxIpAttempts', DEFAULT_SETTINGS.maxIpAttempts),
      skipNetworkRotation: bool('skipNetworkRotation', DEFAULT_SETTINGS.skipNetworkRotation),
      restoreWifiOnFinish: bool('restoreWifiOnFinish', DEFAULT_SETTINGS.restoreWifiOnFinish),
      delayMinSeconds: num('delayMinSeconds', DEFAULT_SETTINGS.delayMinSeconds),
      delayMaxSeconds: num('delayMaxSeconds', DEFAULT_SETTINGS.delayMaxSeconds),
      dailyGoal: num('dailyGoal', DEFAULT_SETTINGS.dailyGoal),
      soundEnabled: bool('soundEnabled', DEFAULT_SETTINGS.soundEnabled),
      defaultMode,
      defaultBatchCount: num('defaultBatchCount', DEFAULT_SETTINGS.defaultBatchCount),
      defaultPresetId: str('defaultPresetId', DEFAULT_SETTINGS.defaultPresetId)
    };
  }

  getPublicSettings(): PublicAppSettings {
    const full = this.getSettings();
    const { pequiPassword, pequiToken, ...rest } = full;
    return {
      ...rest,
      hasPequiPassword: Boolean(pequiPassword),
      hasPequiToken: Boolean(pequiToken)
    };
  }

  saveSettings(partial: Partial<AppSettings>): AppSettings {
    const stmt = this.db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    );

    for (const [k, v] of Object.entries(partial)) {
      if (v === undefined) continue;
      const key = k as keyof AppSettings;
      const rawStr = String(v);
      const stored = SECRET_KEYS.has(key) ? this.cipher.encrypt(rawStr) : rawStr;
      stmt.run(key, stored);
    }

    return this.getSettings();
  }

  // ===== DEVICES =====

  upsertDevice(input: {
    serial: string;
    model?: string;
    alias?: string;
    browserPackage?: string;
    browserName?: string;
    lastIpV4?: string;
    lastIpV6?: string;
    lastSeenAt?: string;
  }): void {
    const existing = this.db
      .prepare('SELECT * FROM devices WHERE serial = ?')
      .get(input.serial) as DeviceRow | undefined;

    const now = input.lastSeenAt ?? new Date().toISOString();

    if (!existing) {
      this.db
        .prepare(
          `INSERT INTO devices (serial, model, alias, browser_package, browser_name, last_ip_v4, last_ip_v6, last_seen_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          input.serial,
          input.model ?? '',
          input.alias ?? '',
          input.browserPackage ?? '',
          input.browserName ?? '',
          input.lastIpV4 ?? '',
          input.lastIpV6 ?? '',
          now
        );
      return;
    }

    this.db
      .prepare(
        `UPDATE devices
         SET model = ?, alias = ?, browser_package = ?, browser_name = ?,
             last_ip_v4 = ?, last_ip_v6 = ?, last_seen_at = ?
         WHERE serial = ?`
      )
      .run(
        input.model ?? existing.model,
        input.alias !== undefined ? input.alias : existing.alias,
        input.browserPackage !== undefined ? input.browserPackage : existing.browser_package,
        input.browserName !== undefined ? input.browserName : existing.browser_name,
        input.lastIpV4 !== undefined ? input.lastIpV4 : existing.last_ip_v4,
        input.lastIpV6 !== undefined ? input.lastIpV6 : existing.last_ip_v6,
        now,
        input.serial
      );
  }

  getSavedDevices(): Omit<DeviceRecord, 'state' | 'online'>[] {
    const rows = this.db
      .prepare('SELECT * FROM devices ORDER BY last_seen_at DESC')
      .all() as DeviceRow[];

    return rows.map((r) => ({
      serial: r.serial,
      model: r.model,
      alias: r.alias,
      browserPackage: r.browser_package,
      browserName: r.browser_name,
      lastIpV4: r.last_ip_v4,
      lastIpV6: r.last_ip_v6,
      lastSeenAt: r.last_seen_at
    }));
  }

  getDeviceAlias(serial: string): string {
    const row = this.db.prepare('SELECT alias, model FROM devices WHERE serial = ?').get(serial) as
      | { alias: string; model: string }
      | undefined;
    return row?.alias?.trim() || row?.model?.trim() || serial;
  }

  // ===== ACCOUNTS =====

  saveAccount(input: {
    id?: string;
    provider?: AccountRecord['provider'];
    outlookEmail: string;
    outlookPassword: string;
    recoveryEmail?: string;
    recoveryPassword?: string;
    fbEmail?: string;
    fbPassword?: string;
    fb2fa?: string;
    readyAt24h?: string;
    presetName?: string;
    firstName?: string;
    lastName?: string;
    gender?: '' | 'M' | 'F';
    birthDateBr?: string;
    ipV4?: string;
    ipV6?: string;
    deviceSerial?: string;
    deviceAlias?: string;
    durationSeconds?: number;
    status?: AccountRecord['status'];
    createdAt?: string;
    notes?: string;
  }): AccountRecord {
    const id = input.id || `acc_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const createdAt = input.createdAt || new Date().toISOString();
    const readyAt24h =
      input.readyAt24h ||
      new Date(new Date(createdAt).getTime() + 24 * 60 * 60 * 1000).toISOString();
    const emailNorm = input.outlookEmail.trim().toLowerCase();
    const hasFb = Boolean(input.fbPassword || input.fb2fa || input.fbEmail);
    const provider: AccountRecord['provider'] = input.provider ?? (hasFb ? 'outlook_fb' : 'outlook');
    const fbEmail = (input.fbEmail ?? (hasFb ? emailNorm : '')).trim().toLowerCase();

    this.db
      .prepare(
        `INSERT INTO accounts (
          id, provider, outlook_email, outlook_password, recovery_email, recovery_password,
          fb_email, fb_password, fb_2fa, ready_at_24h, preset_name,
          first_name, last_name, gender, birth_date_br, ip_v4, ip_v6, device_serial, device_alias,
          duration_seconds, status, created_at, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(outlook_email) DO UPDATE SET
          provider = CASE WHEN excluded.provider = 'outlook_fb' THEN 'outlook_fb' ELSE accounts.provider END,
          outlook_password = CASE WHEN excluded.outlook_password != '' THEN excluded.outlook_password ELSE accounts.outlook_password END,
          recovery_email = CASE WHEN excluded.recovery_email != '' THEN excluded.recovery_email ELSE accounts.recovery_email END,
          recovery_password = CASE WHEN excluded.recovery_password != '' THEN excluded.recovery_password ELSE accounts.recovery_password END,
          fb_email = CASE WHEN excluded.fb_email != '' THEN excluded.fb_email ELSE accounts.fb_email END,
          fb_password = CASE WHEN excluded.fb_password != '' THEN excluded.fb_password ELSE accounts.fb_password END,
          fb_2fa = CASE WHEN excluded.fb_2fa != '' THEN excluded.fb_2fa ELSE accounts.fb_2fa END,
          ready_at_24h = CASE
            WHEN accounts.status = 'partial' AND excluded.status != 'partial' THEN excluded.ready_at_24h
            WHEN excluded.ready_at_24h != '' AND accounts.ready_at_24h = '' THEN excluded.ready_at_24h
            ELSE accounts.ready_at_24h
          END,
          preset_name = CASE WHEN excluded.preset_name != '' THEN excluded.preset_name ELSE accounts.preset_name END,
          first_name = CASE WHEN excluded.first_name != '' THEN excluded.first_name ELSE accounts.first_name END,
          last_name = CASE WHEN excluded.last_name != '' THEN excluded.last_name ELSE accounts.last_name END,
          gender = CASE WHEN excluded.gender != '' THEN excluded.gender ELSE accounts.gender END,
          birth_date_br = CASE WHEN excluded.birth_date_br != '' THEN excluded.birth_date_br ELSE accounts.birth_date_br END,
          ip_v4 = CASE WHEN excluded.ip_v4 != '' THEN excluded.ip_v4 ELSE accounts.ip_v4 END,
          ip_v6 = CASE WHEN excluded.ip_v6 != '' THEN excluded.ip_v6 ELSE accounts.ip_v6 END,
          device_serial = CASE WHEN excluded.device_serial != '' THEN excluded.device_serial ELSE accounts.device_serial END,
          device_alias = CASE WHEN excluded.device_alias != '' THEN excluded.device_alias ELSE accounts.device_alias END,
          duration_seconds = CASE WHEN excluded.duration_seconds > 0 THEN excluded.duration_seconds ELSE accounts.duration_seconds END,
          created_at = CASE
            WHEN accounts.status = 'partial' AND excluded.status NOT IN ('partial', 'skipped') THEN excluded.created_at
            ELSE accounts.created_at
          END,
          status = excluded.status,
          notes = CASE WHEN excluded.notes != '' THEN excluded.notes ELSE accounts.notes END`
      )
      .run(
        id,
        provider,
        emailNorm,
        input.outlookPassword,
        input.recoveryEmail ?? '',
        input.recoveryPassword ?? '',
        fbEmail,
        input.fbPassword ?? '',
        input.fb2fa ?? '',
        readyAt24h,
        input.presetName ?? '',
        input.firstName ?? '',
        input.lastName ?? '',
        input.gender ?? '',
        input.birthDateBr ?? '',
        input.ipV4 ?? '',
        input.ipV6 ?? '',
        input.deviceSerial ?? '',
        input.deviceAlias ?? '',
        Math.max(0, Math.round(Number(input.durationSeconds) || 0)),
        input.status ?? (input.fb2fa ? 'ready_wait_24h' : 'created'),
        createdAt,
        input.notes ?? ''
      );

    const saved = this.db
      .prepare('SELECT * FROM accounts WHERE outlook_email = ?')
      .get(emailNorm) as AccountRow;

    return mapAccountRow(saved);
  }

  listAccounts(filter: AccountFilter = {}): AccountRecord[] {
    const clauses: string[] = [];
    const params: unknown[] = [];

    const hasExplicitIds = Array.isArray(filter.ids) && filter.ids.length > 0;
    if (hasExplicitIds) {
      const cleanIds = Array.from(new Set(filter.ids!.map((id) => String(id || '').trim()).filter(Boolean)));
      if (cleanIds.length === 0) return [];
      clauses.push(`id IN (${cleanIds.map(() => '?').join(', ')})`);
      params.push(...cleanIds);
    } else if (filter.statusGroup === 'trash') {
      clauses.push("deleted_at != ''");
    } else {
      clauses.push("deleted_at = ''");
    }

    if (!hasExplicitIds) {
      if (filter.period === 'today') {
        const start = new Date();
        start.setHours(0, 0, 0, 0);
        clauses.push('created_at >= ?');
        params.push(start.toISOString());
      } else if (filter.period === '7d') {
        const start = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
        clauses.push('created_at >= ?');
        params.push(start.toISOString());
      }

      if (filter.statusGroup === 'ready') {
        clauses.push("status NOT IN ('partial', 'skipped')");
      } else if (filter.statusGroup === 'queue') {
        clauses.push("status = 'partial'");
      } else if (filter.statusGroup === 'skipped') {
        clauses.push("status = 'skipped'");
      }

      if (filter.search?.trim()) {
        const q = `%${filter.search.trim().toLowerCase()}%`;
        clauses.push(
          '(LOWER(outlook_email) LIKE ? OR LOWER(recovery_email) LIKE ? OR LOWER(fb_email) LIKE ? OR LOWER(fb_2fa) LIKE ? OR LOWER(device_alias) LIKE ? OR LOWER(device_serial) LIKE ? OR LOWER(ip_v4) LIKE ? OR LOWER(notes) LIKE ?)'
        );
        params.push(q, q, q, q, q, q, q, q);
      }
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const orderBy = filter.statusGroup === 'trash' ? 'deleted_at DESC, created_at DESC' : 'created_at DESC';
    const rows = this.db
      .prepare(`SELECT * FROM accounts ${where} ORDER BY ${orderBy}`)
      .all(...params) as AccountRow[];

    return rows.map(mapAccountRow);
  }

  moveAccountsToTrash(ids: string[]): number {
    const cleanIds = Array.from(new Set((ids || []).map((id) => String(id || '').trim()).filter(Boolean)));
    if (cleanIds.length === 0) return 0;
    const now = new Date().toISOString();
    let moved = 0;
    const stmt = this.db.prepare("UPDATE accounts SET deleted_at = ? WHERE id = ? AND deleted_at = ''");
    for (const id of cleanIds) {
      const existing = this.db
        .prepare("SELECT id FROM accounts WHERE id = ? AND deleted_at = ''")
        .get(id) as { id: string } | undefined;
      if (existing) {
        stmt.run(now, id);
        moved++;
      }
    }
    return moved;
  }

  restoreAccountsFromTrash(ids: string[]): number {
    const cleanIds = Array.from(new Set((ids || []).map((id) => String(id || '').trim()).filter(Boolean)));
    if (cleanIds.length === 0) return 0;
    let restored = 0;
    const stmt = this.db.prepare("UPDATE accounts SET deleted_at = '' WHERE id = ? AND deleted_at != ''");
    for (const id of cleanIds) {
      const existing = this.db
        .prepare("SELECT id FROM accounts WHERE id = ? AND deleted_at != ''")
        .get(id) as { id: string } | undefined;
      if (existing) {
        stmt.run(id);
        restored++;
      }
    }
    return restored;
  }

  countTrashedAccounts(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) as total FROM accounts WHERE deleted_at != ''")
      .get() as { total: number };
    return Number(row?.total ?? 0);
  }

  countAccountsToday(deviceSerial?: string): number {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const iso = start.toISOString();

    if (deviceSerial) {
      const row = this.db
        .prepare(
          "SELECT COUNT(*) as total FROM accounts WHERE created_at >= ? AND device_serial = ? AND deleted_at = '' AND status NOT IN ('partial', 'skipped')"
        )
        .get(iso, deviceSerial) as { total: number };
      return Number(row?.total ?? 0);
    }

    const row = this.db
      .prepare(
        "SELECT COUNT(*) as total FROM accounts WHERE created_at >= ? AND deleted_at = '' AND status NOT IN ('partial', 'skipped')"
      )
      .get(iso) as { total: number };
    return Number(row?.total ?? 0);
  }

  countPendingOutlookQueue(): number {
    const row = this.db
      .prepare(
        "SELECT COUNT(*) as total FROM accounts WHERE deleted_at = '' AND status = 'partial' AND fb_password = '' AND fb_2fa = ''"
      )
      .get() as { total: number };
    return Number(row?.total ?? 0);
  }

  claimNextPendingOutlook(excludeIds: Iterable<string> = []): AccountRecord | null {
    const excluded = new Set(excludeIds);
    const rows = this.db
      .prepare(
        "SELECT * FROM accounts WHERE deleted_at = '' AND status = 'partial' AND fb_password = '' AND fb_2fa = '' ORDER BY created_at ASC"
      )
      .all() as AccountRow[];
    for (const row of rows) {
      if (!excluded.has(row.id)) {
        return mapAccountRow(row);
      }
    }
    return null;
  }

  markAccountSkipped(
    accountId: string,
    reason: string,
    extra?: {
      deviceSerial?: string;
      deviceAlias?: string;
      ipV4?: string;
      ipV6?: string;
      recoveryEmail?: string;
      recoveryPassword?: string;
    }
  ): AccountRecord | null {
    const existing = this.getAccountById(accountId);
    if (!existing) return null;
    // Segurança: nunca sobrescreve como skipped uma conta que já concluiu FB/2FA
    if (existing.fb2fa || existing.fbPassword) {
      return existing;
    }
    return this.saveAccount({
      id: existing.id,
      provider: existing.provider,
      outlookEmail: existing.outlookEmail,
      outlookPassword: existing.outlookPassword,
      recoveryEmail: extra?.recoveryEmail || existing.recoveryEmail,
      recoveryPassword: extra?.recoveryPassword || existing.recoveryPassword,
      firstName: existing.firstName,
      lastName: existing.lastName,
      gender: existing.gender,
      birthDateBr: existing.birthDateBr,
      ipV4: extra?.ipV4 || existing.ipV4,
      ipV6: extra?.ipV6 || existing.ipV6,
      deviceSerial: extra?.deviceSerial || existing.deviceSerial,
      deviceAlias: extra?.deviceAlias || existing.deviceAlias,
      status: 'skipped',
      createdAt: existing.createdAt,
      notes: reason || 'Pulada automaticamente'
    });
  }

  importExternalOutlookList(rawText: string): OutlookListImportResult {
    let imported = 0;
    let skippedExisting = 0;
    let invalidLines = 0;

    const lines = String(rawText || '').split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;

      const m = line.match(/^([^\s:|;,\t]+@[^\s:|;,\t]+\.[^\s:|;,\t]+)\s*[:|;,\t]\s*(.+)$/);
      if (!m) {
        invalidLines++;
        continue;
      }

      const email = m[1].trim().toLowerCase();
      // Caso a linha tenha campos extras opcionais (email:senha:recEmail:recPass), preserva senha no 2º campo se o 3º parecer email
      const rest = m[2].trim();
      let password = rest;
      let recoveryEmail = '';
      let recoveryPassword = '';
      const extraParts = rest.split(/[:|;,\t]/);
      if (extraParts.length >= 2 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(extraParts[1].trim())) {
        password = extraParts[0].trim();
        recoveryEmail = extraParts[1].trim().toLowerCase();
        recoveryPassword = (extraParts[2] || '').trim();
      }

      if (!password) {
        invalidLines++;
        continue;
      }

      const existing = this.db
        .prepare('SELECT id FROM accounts WHERE outlook_email = ?')
        .get(email) as { id: string } | undefined;
      if (existing) {
        skippedExisting++;
        continue;
      }

      const persona = generatePersona();
      this.saveAccount({
        provider: 'outlook',
        outlookEmail: email,
        outlookPassword: password,
        recoveryEmail,
        recoveryPassword,
        firstName: persona.firstName,
        lastName: persona.lastName,
        gender: persona.gender,
        birthDateBr: persona.birthDateBr,
        status: 'partial',
        notes: 'Fila externa (aguardando FB + 2FA)'
      });
      imported++;
    }

    return {
      imported,
      skippedExisting,
      invalidLines,
      queueTotal: this.countPendingOutlookQueue()
    };
  }

  countAllAccounts(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) as total FROM accounts WHERE deleted_at = ''")
      .get() as { total: number };
    return Number(row?.total ?? 0);
  }

  getAccountById(id: string): AccountRecord | null {
    const row = this.db.prepare('SELECT * FROM accounts WHERE id = ?').get(id) as
      | AccountRow
      | undefined;
    return row ? mapAccountRow(row) : null;
  }

  getDeviceAvgDurationSec(deviceSerial: string): number | null {
    const row = this.db
      .prepare(
        'SELECT AVG(duration_seconds) as avg_sec FROM accounts WHERE device_serial = ? AND duration_seconds > 0'
      )
      .get(deviceSerial) as { avg_sec: number | null } | undefined;
    if (row?.avg_sec === null || row?.avg_sec === undefined) return null;
    return Math.round(Number(row.avg_sec));
  }

  getTodayTimingMetrics(): {
    avgAccountDurationSec: number | null;
    avgIntervalBetweenAccountsSec: number | null;
    accountsPerHour: number | null;
  } {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const rows = this.db
      .prepare(
        "SELECT created_at, duration_seconds FROM accounts WHERE created_at >= ? AND status NOT IN ('partial', 'skipped') ORDER BY created_at ASC"
      )
      .all(start.toISOString()) as { created_at: string; duration_seconds: number }[];

    if (rows.length === 0) {
      return {
        avgAccountDurationSec: null,
        avgIntervalBetweenAccountsSec: null,
        accountsPerHour: null
      };
    }

    const validDurations = rows
      .map((r) => Number(r.duration_seconds) || 0)
      .filter((d) => d > 0);
    const avgAccountDurationSec =
      validDurations.length > 0
        ? Math.round(validDurations.reduce((acc, v) => acc + v, 0) / validDurations.length)
        : null;

    let avgIntervalBetweenAccountsSec: number | null = null;
    if (rows.length >= 2) {
      const firstMs = new Date(rows[0].created_at).getTime();
      const lastMs = new Date(rows[rows.length - 1].created_at).getTime();
      const spanSec = Math.max(1, (lastMs - firstMs) / 1000);
      avgIntervalBetweenAccountsSec = Math.round(spanSec / (rows.length - 1));
    } else if (avgAccountDurationSec !== null) {
      avgIntervalBetweenAccountsSec = avgAccountDurationSec;
    }

    const basisSec = avgIntervalBetweenAccountsSec ?? avgAccountDurationSec;
    const accountsPerHour =
      basisSec && basisSec > 0 ? Math.round((3600 / basisSec) * 10) / 10 : null;

    return {
      avgAccountDurationSec,
      avgIntervalBetweenAccountsSec,
      accountsPerHour
    };
  }

  // ===== USED IPS =====

  recordUsedIp(input: { ipv4?: string; ipv6?: string; deviceSerial?: string; usedAt?: string }): void {
    if (!input.ipv4 && !input.ipv6) return;
    this.db
      .prepare('INSERT INTO used_ips (ipv4, ipv6, device_serial, used_at) VALUES (?, ?, ?, ?)')
      .run(
        input.ipv4 ?? '',
        input.ipv6 ?? '',
        input.deviceSerial ?? '',
        input.usedAt ?? new Date().toISOString()
      );
  }

  getUsedIps(limit = 1000): UsedIpRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM used_ips ORDER BY id DESC LIMIT ?')
      .all(limit) as UsedIpRow[];

    return rows.map((r) => ({
      id: r.id,
      ipv4: r.ipv4,
      ipv6: r.ipv6,
      deviceSerial: r.device_serial,
      usedAt: r.used_at
    }));
  }

  isIpUsed(ipv4: string, ipv6: string): boolean {
    if (ipv4) {
      const hit = this.db.prepare('SELECT 1 FROM used_ips WHERE ipv4 = ? LIMIT 1').get(ipv4);
      if (hit) return true;
    }
    if (ipv6) {
      const hit = this.db.prepare('SELECT 1 FROM used_ips WHERE ipv6 = ? LIMIT 1').get(ipv6);
      if (hit) return true;
    }
    return false;
  }

  // ===== EXPORT =====

  formatAccountsExport(accounts: AccountRecord[], format: ExportFormat): string {
    if (format === 'json') {
      return JSON.stringify(accounts, null, 2);
    }

    if (format === 'txt_simple') {
      return (
        accounts
          .map((a) => {
            const parts = [a.outlookEmail, a.outlookPassword];
            if (a.fbPassword) parts.push(`FB:${a.fbPassword}`);
            if (a.fb2fa) parts.push(`2FA:${a.fb2fa}`);
            return parts.join(' | ');
          })
          .join('\r\n') + '\r\n'
      );
    }

    if (format === 'txt_full') {
      return (
        accounts
          .map((a) =>
            [
              `Outlook: ${a.outlookEmail}:${a.outlookPassword}`,
              `Recuperacao: ${a.recoveryEmail || '-'}`,
              `FB Login: ${a.fbEmail || '-'}`,
              `FB Senha: ${a.fbPassword || '-'}`,
              `FB 2FA: ${a.fb2fa || '-'}`,
              `IP: ${a.ipV4 || a.ipV6 || '-'}`,
              `Celular: ${a.deviceAlias || a.deviceSerial || '-'}`,
              `Preset: ${a.presetName || '-'}`,
              `Duracao(s): ${a.durationSeconds || 0}`,
              `Criada em: ${a.createdAt}`
            ].join(' | ')
          )
          .join('\r\n') + '\r\n'
      );
    }

    // CSV (compatível com o formato legado + campos extras)
    const headers = [
      'outlook_email',
      'outlook_password',
      'fb_email',
      'fb_password',
      'fb_2fa',
      'recovery_email',
      'ip_v4',
      'ip_v6',
      'device',
      'preset',
      'duration_seconds',
      'status',
      'created_at',
      'ready_at_24h'
    ];
    const lines = [headers.join(',')];
    for (const a of accounts) {
      lines.push(
        [
          a.outlookEmail,
          a.outlookPassword,
          a.fbEmail,
          a.fbPassword,
          a.fb2fa,
          a.recoveryEmail,
          a.ipV4,
          a.ipV6,
          a.deviceAlias || a.deviceSerial,
          a.presetName,
          String(a.durationSeconds || 0),
          a.status,
          a.createdAt,
          a.readyAt24h
        ]
          .map((v) => csvEscape(v || ''))
          .join(',')
      );
    }
    return lines.join('\r\n') + '\r\n';
  }

  // ===== IMPORT LEGADO (NÃO DESTRUTIVO + BACKFILL 2FA) =====

  importLegacyDataDir(legacyDir: string): LegacyImportResult {
    let importedAccounts = 0;
    let updatedAccounts = 0;
    let skippedAccounts = 0;
    let importedIps = 0;

    const accountsPath = path.join(legacyDir, 'accounts.json');
    if (fs.existsSync(accountsPath)) {
      const raw = fs.readFileSync(accountsPath, 'utf8').trim();
      if (raw) {
        const list = JSON.parse(raw) as Record<string, unknown>[];
        for (const item of list) {
          const email = String(item.outlook_email ?? item.outlookEmail ?? '')
            .trim()
            .toLowerCase();
          if (!email) {
            skippedAccounts++;
            continue;
          }

          const fbEmail = String(item.fb_email ?? item.fbEmail ?? '').trim().toLowerCase();
          const fbPassword = String(item.fb_password ?? item.fbPassword ?? '');
          const fb2fa = String(item.fb_2fa ?? item.fb2fa ?? item.totp_secret ?? '');
          const readyAt24h = String(item.ready_at_24h ?? item.readyAt24h ?? '');

          const existing = this.db
            .prepare('SELECT id, fb_password, fb_2fa FROM accounts WHERE outlook_email = ?')
            .get(email) as { id: string; fb_password: string; fb_2fa: string } | undefined;

          if (existing) {
            const needsBackfill =
              (Boolean(fb2fa) && !existing.fb_2fa) ||
              (Boolean(fbPassword) && !existing.fb_password);
            if (!needsBackfill) {
              skippedAccounts++;
              continue;
            }
            this.saveAccount({
              id: existing.id,
              outlookEmail: email,
              outlookPassword: String(item.outlook_password ?? item.outlookPassword ?? ''),
              fbEmail: fbEmail || email,
              fbPassword,
              fb2fa,
              readyAt24h: readyAt24h || undefined,
              status: (item.status as AccountRecord['status']) || (fb2fa ? 'ready_wait_24h' : 'created')
            });
            updatedAccounts++;
            continue;
          }

          this.saveAccount({
            id: item.id ? String(item.id) : undefined,
            outlookEmail: email,
            outlookPassword: String(item.outlook_password ?? item.outlookPassword ?? ''),
            recoveryEmail: String(item.recovery_email ?? item.recoveryEmail ?? ''),
            recoveryPassword: String(item.recovery_password ?? item.recoveryPassword ?? ''),
            fbEmail: fbEmail || (fbPassword || fb2fa ? email : ''),
            fbPassword,
            fb2fa,
            readyAt24h: readyAt24h || undefined,
            firstName: String(item.first_name ?? item.firstName ?? ''),
            lastName: String(item.last_name ?? item.lastName ?? ''),
            birthDateBr: String(item.birth_date_br ?? item.birthDateBr ?? ''),
            ipV4: String(item.ip_v4 ?? item.ipV4 ?? ''),
            ipV6: String(item.ip_v6 ?? item.ipV6 ?? ''),
            deviceSerial: String(item.device_serial ?? item.deviceSerial ?? ''),
            deviceAlias: String(item.device_alias ?? item.deviceAlias ?? 'Importado (CLI)'),
            status: (item.status as AccountRecord['status']) || (fb2fa ? 'ready_wait_24h' : 'created'),
            createdAt: item.created_at ? String(item.created_at) : undefined,
            notes: 'Importado do formato legado'
          });
          importedAccounts++;
        }
      }
    }

    const ipsPath = path.join(legacyDir, 'used_ips.json');
    if (fs.existsSync(ipsPath)) {
      const raw = fs.readFileSync(ipsPath, 'utf8').trim();
      if (raw) {
        const ips = JSON.parse(raw) as Record<string, unknown>[];
        for (const item of ips) {
          const ipv4 = String(item.ipv4 ?? '').trim();
          const ipv6 = String(item.ipv6 ?? '').trim();
          if (!ipv4 && !ipv6) continue;
          if (this.isIpUsed(ipv4, ipv6)) continue;
          this.recordUsedIp({
            ipv4,
            ipv6,
            deviceSerial: 'legacy',
            usedAt: item.usedAt ? String(item.usedAt) : undefined
          });
          importedIps++;
        }
      }
    }

    return { importedAccounts, updatedAccounts, skippedAccounts, importedIps };
  }
}
