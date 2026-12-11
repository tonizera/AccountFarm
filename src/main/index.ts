import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { IPC } from '../shared/ipc-channels.js';
import type {
  AccountFilter,
  AppSettings,
  DashboardSummary,
  DeviceRecord,
  ExportFormat,
  HumanActionDecision,
  OperationResult,
  ResumeAccountOptions,
  StartSelectedWorkersOptions,
  StartWorkerOptions,
  TotpResult,
  WorkerMode,
  WorkerSource,
  WorkflowPreset
} from '../shared/types.js';
import { AdbHost } from './core/adb-client.js';
import { detectBrowser } from './core/browser.js';
import { restoreWifi, rotateIp4G } from './core/network.js';
import { PequiClient } from './core/pequi-client.js';
import { createSecretCipher } from './core/secrets.js';
import { generateTotp } from './core/totp.js';
import { createDatabase, type SqlDatabase } from './db/database.js';
import { AccountFarmRepository } from './db/repositories.js';
import { FarmOrchestrator } from './engine/farm-orchestrator.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let mainWindow: BrowserWindow | null = null;
let db: SqlDatabase | null = null;
let repo: AccountFarmRepository | null = null;
let adbHost: AdbHost | null = null;
let orchestrator: FarmOrchestrator | null = null;
let devicePollTimer: NodeJS.Timeout | null = null;
let lastDeviceSignature = '';

function getDataDir(): string {
  return app.getPath('userData');
}

function sendToRenderer(channel: string, payload: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

async function scanAndMergeUsbDevices(): Promise<DeviceRecord[]> {
  if (!adbHost || !repo) return [];

  let connected: Awaited<ReturnType<AdbHost['listUsbDevices']>> = [];
  try {
    connected = await adbHost.listUsbDevices();
  } catch {
    connected = [];
  }

  const now = new Date().toISOString();
  for (const dev of connected) {
    repo.upsertDevice({
      serial: dev.serial,
      model: dev.model,
      lastSeenAt: now
    });
  }

  const saved = repo.getSavedDevices();
  const connectedMap = new Map(connected.map((d) => [d.serial, d]));

  const merged: DeviceRecord[] = saved.map((s) => {
    const live = connectedMap.get(s.serial);
    return {
      ...s,
      model: live?.model || s.model || 'Android',
      state: live?.state ?? 'disconnected',
      online: live?.state === 'device'
    };
  });

  merged.sort((a, b) => {
    if (a.online !== b.online) return a.online ? -1 : 1;
    if ((a.state !== 'disconnected') !== (b.state !== 'disconnected')) {
      return a.state !== 'disconnected' ? -1 : 1;
    }
    return b.lastSeenAt.localeCompare(a.lastSeenAt);
  });

  return merged;
}

function registerIpcHandlers(): void {
  if (!repo || !adbHost || !orchestrator) return;
  const r = repo;
  const adb = adbHost;
  const orch = orchestrator;

  ipcMain.handle(IPC.GET_SUMMARY, async (): Promise<DashboardSummary> => {
    const devices = await scanAndMergeUsbDevices();
    const workers = orch.getWorkerStates();
    const settings = r.getSettings();
    const timing = r.getTodayTimingMetrics();
    return {
      createdToday: r.countAccountsToday(),
      totalAccounts: r.countAllAccounts(),
      pendingOutlookQueueCount: r.countPendingOutlookQueue(),
      dailyGoal: settings.dailyGoal,
      onlineDevices: devices.filter((d) => d.online).length,
      activeWorkers: workers.filter((w) => w.status !== 'idle' && w.status !== 'error').length,
      waitingHumanCount: workers.filter((w) => w.status === 'waiting_human').length,
      avgAccountDurationSec: timing.avgAccountDurationSec,
      avgIntervalBetweenAccountsSec: timing.avgIntervalBetweenAccountsSec,
      accountsPerHour: timing.accountsPerHour,
      dataDir: getDataDir(),
      adbPath: adb.adbPath,
      scrcpyPath: adb.scrcpyPath
    };
  });

  ipcMain.handle(IPC.OPEN_DATA_DIR, async () => {
    await shell.openPath(getDataDir());
    return { ok: true };
  });

  ipcMain.handle(IPC.DEVICES_LIST, async () => scanAndMergeUsbDevices());
  ipcMain.handle(IPC.DEVICES_SCAN, async () => {
    const list = await scanAndMergeUsbDevices();
    sendToRenderer(IPC.EVENT_DEVICES_UPDATED, list);
    return list;
  });

  ipcMain.handle(IPC.DEVICES_UPDATE_ALIAS, async (_e, serial: string, alias: string) => {
    r.upsertDevice({ serial, alias: alias.trim() });
    const list = await scanAndMergeUsbDevices();
    sendToRenderer(IPC.EVENT_DEVICES_UPDATED, list);
    return { ok: true };
  });

  ipcMain.handle(
    IPC.DEVICES_DETECT_BROWSER,
    async (_e, serial: string): Promise<OperationResult<{ pkg: string; name: string }>> => {
      try {
        const settings = r.getSettings();
        const found = await detectBrowser(adb.forDevice(serial), settings.preferredBrowser);
        r.upsertDevice({ serial, browserPackage: found.pkg, browserName: found.name });
        const list = await scanAndMergeUsbDevices();
        sendToRenderer(IPC.EVENT_DEVICES_UPDATED, list);
        return { ok: true, message: `Navegador detectado: ${found.name} (${found.pkg})`, data: found };
      } catch (err: unknown) {
        return { ok: false, error: (err as Error).message };
      }
    }
  );

  ipcMain.handle(IPC.DEVICES_SCREENSHOT, async (_e, serial: string) => {
    return adb.forDevice(serial).captureScreencapBase64();
  });

  ipcMain.handle(IPC.DEVICES_LAUNCH_SCRCPY, async (_e, serial: string) => {
    const label = r.getDeviceAlias(serial);
    return adb.launchScrcpy(serial, `AccountFarm - ${label}`);
  });

  ipcMain.handle(
    IPC.DEVICES_TEST_NETWORK,
    async (_e, serial: string): Promise<OperationResult<{ ipv4: string; ipv6: string }>> => {
      if (orch.isRunning(serial)) {
        return { ok: false, error: 'Pare o worker deste aparelho antes de testar a rede.' };
      }
      const settings = r.getSettings();
      const devClient = adb.forDevice(serial);
      try {
        const ip = await rotateIp4G(devClient, {
          airplaneSeconds: settings.airplaneWaitSeconds,
          maxAttempts: 2,
          isIpUsed: (v4, v6) => r.isIpUsed(v4, v6)
        });
        r.upsertDevice({ serial, lastIpV4: ip.ipv4, lastIpV6: ip.ipv6 });
        if (settings.restoreWifiOnFinish) {
          await restoreWifi(devClient);
        }
        const list = await scanAndMergeUsbDevices();
        sendToRenderer(IPC.EVENT_DEVICES_UPDATED, list);
        return {
          ok: true,
          message: `Rotação 4G OK — IPv4: ${ip.ipv4 || '-'} | IPv6: ${ip.ipv6 || '-'}`,
          data: ip
        };
      } catch (err: unknown) {
        if (settings.restoreWifiOnFinish) {
          await restoreWifi(devClient).catch(() => {});
        }
        return { ok: false, error: (err as Error).message };
      }
    }
  );

  ipcMain.handle(IPC.DEVICES_RESTORE_WIFI, async (_e, serial: string): Promise<OperationResult> => {
    try {
      await restoreWifi(adb.forDevice(serial));
      return { ok: true, message: 'Wi-Fi restaurado no aparelho.' };
    } catch (err: unknown) {
      return { ok: false, error: (err as Error).message };
    }
  });

  // Workers
  ipcMain.handle(IPC.WORKERS_GET_ALL, () => orch.getWorkerStates());
  ipcMain.handle(IPC.WORKERS_GET_LOGS, (_e, serial?: string) => orch.getLogs(serial));

  ipcMain.handle(IPC.WORKERS_START, async (_e, options: StartWorkerOptions) => {
    return orch.startWorker(options);
  });

  ipcMain.handle(
    IPC.WORKERS_RESUME_ACCOUNT,
    async (_e, options: ResumeAccountOptions): Promise<OperationResult> => {
      try {
        const state = orch.resumePartialAccount(options);
        return {
          ok: true,
          message: `Facebook + 2FA iniciado no celular ${options.serial}.`,
          data: state
        };
      } catch (err: unknown) {
        return { ok: false, error: (err as Error).message };
      }
    }
  );

  ipcMain.handle(
    IPC.WORKERS_START_SELECTED,
    async (_e, options: StartSelectedWorkersOptions) => {
      const devices = await scanAndMergeUsbDevices();
      const onlineSet = new Set(devices.filter((d) => d.online).map((d) => d.serial));
      const targets = (options.serials || []).filter((s) => onlineSet.has(s));
      orch.startWorkers({
        serials: targets,
        mode: options.mode,
        source: options.source,
        batchTarget: options.batchTarget,
        presetId: options.presetId
      });
      return { ok: true, started: targets.length };
    }
  );

  ipcMain.handle(
    IPC.WORKERS_START_ALL,
    async (
      _e,
      options: { mode: WorkerMode; source?: WorkerSource; batchTarget?: number; presetId?: string }
    ) => {
      const devices = await scanAndMergeUsbDevices();
      const online = devices.filter((d) => d.online).map((d) => d.serial);
      orch.startWorkers({
        serials: online,
        mode: options.mode,
        source: options.source,
        batchTarget: options.batchTarget,
        presetId: options.presetId
      });
      return { ok: true, started: online.length };
    }
  );

  ipcMain.handle(IPC.WORKERS_PAUSE, (_e, serial: string) => {
    orch.pauseWorker(serial);
    return { ok: true };
  });

  ipcMain.handle(IPC.WORKERS_PAUSE_SELECTED, (_e, serials: string[]) => {
    for (const s of serials || []) orch.pauseWorker(s);
    return { ok: true };
  });

  ipcMain.handle(IPC.WORKERS_RESUME, (_e, serial: string) => {
    orch.resumeWorker(serial);
    return { ok: true };
  });

  ipcMain.handle(IPC.WORKERS_STOP, (_e, serial: string) => {
    orch.stopWorker(serial);
    return { ok: true };
  });

  ipcMain.handle(IPC.WORKERS_STOP_SELECTED, (_e, serials: string[]) => {
    for (const s of serials || []) orch.stopWorker(s);
    return { ok: true };
  });

  ipcMain.handle(IPC.WORKERS_STOP_ALL, () => {
    orch.stopAll();
    return { ok: true };
  });

  ipcMain.handle(
    IPC.WORKERS_RESOLVE_HUMAN,
    (_e, serial: string, decision: HumanActionDecision) => {
      return { ok: orch.resolveHumanAction(serial, decision) };
    }
  );

  // Presets
  ipcMain.handle(IPC.PRESETS_LIST, () => r.listPresets());

  ipcMain.handle(
    IPC.PRESETS_SAVE,
    (_e, preset: Partial<WorkflowPreset> & { name: string }): OperationResult<WorkflowPreset> => {
      try {
        const saved = r.savePreset(preset);
        return { ok: true, message: `Preset "${saved.name}" salvo.`, data: saved };
      } catch (err: unknown) {
        return { ok: false, error: (err as Error).message };
      }
    }
  );

  ipcMain.handle(IPC.PRESETS_DELETE, (_e, id: string): OperationResult => {
    const res = r.deletePreset(id);
    return res.ok ? { ok: true, message: 'Preset removido.' } : { ok: false, error: res.error };
  });

  // Accounts & TOTP
  ipcMain.handle(IPC.ACCOUNTS_LIST, (_e, filter?: AccountFilter) => r.listAccounts(filter));

  ipcMain.handle(IPC.TOTP_GENERATE, (_e, secret: string): OperationResult<TotpResult> => {
    try {
      const data = generateTotp(secret);
      return { ok: true, data };
    } catch (err: unknown) {
      return { ok: false, error: (err as Error).message };
    }
  });

  ipcMain.handle(
    IPC.ACCOUNTS_EXPORT,
    async (
      _e,
      format: ExportFormat,
      filter?: AccountFilter
    ): Promise<OperationResult<{ filePath: string; count: number }>> => {
      const accounts = r.listAccounts(filter);
      if (accounts.length === 0) {
        return { ok: false, error: 'Nenhuma conta encontrada para exportar.' };
      }

      const ext = format === 'csv' ? 'csv' : format === 'json' ? 'json' : 'txt';
      const stamp = new Date().toISOString().slice(0, 10);
      const { canceled, filePath } = await dialog.showSaveDialog({
        title: 'Exportar contas AccountFarm',
        defaultPath: path.join(app.getPath('documents'), `accountfarm-contas-${stamp}.${ext}`),
        filters: [{ name: ext.toUpperCase(), extensions: [ext] }]
      });

      if (canceled || !filePath) {
        return { ok: false, error: 'Exportação cancelada.' };
      }

      const content = r.formatAccountsExport(accounts, format);
      fs.writeFileSync(filePath, content, 'utf8');
      return {
        ok: true,
        message: `${accounts.length} conta(s) exportada(s) em ${filePath}`,
        data: { filePath, count: accounts.length }
      };
    }
  );

  ipcMain.handle(
    IPC.ACCOUNTS_TRASH,
    (_e, ids: string[]): OperationResult<{ count: number }> => {
      try {
        const count = r.moveAccountsToTrash(ids);
        return {
          ok: true,
          message:
            count === 1
              ? '1 conta movida para a Lixeira (dados preservados).'
              : `${count} contas movidas para a Lixeira (dados preservados).`,
          data: { count }
        };
      } catch (err: unknown) {
        return { ok: false, error: (err as Error).message };
      }
    }
  );

  ipcMain.handle(
    IPC.ACCOUNTS_RESTORE,
    (_e, ids: string[]): OperationResult<{ count: number }> => {
      try {
        const count = r.restoreAccountsFromTrash(ids);
        return {
          ok: true,
          message:
            count === 1
              ? '1 conta restaurada da Lixeira.'
              : `${count} contas restauradas da Lixeira.`,
          data: { count }
        };
      } catch (err: unknown) {
        return { ok: false, error: (err as Error).message };
      }
    }
  );

  ipcMain.handle(IPC.ACCOUNTS_IMPORT_OUTLOOK_LIST, (_e, rawText: string) => {
    try {
      const res = r.importExternalOutlookList(rawText);
      return {
        ok: true,
        message: `${res.imported} conta(s) adicionada(s) à fila (${res.skippedExisting} já existente(s), ${res.invalidLines} linha(s) inválida(s)). Total na fila: ${res.queueTotal}.`,
        data: res
      };
    } catch (err: unknown) {
      return { ok: false, error: (err as Error).message };
    }
  });

  ipcMain.handle(IPC.ACCOUNTS_IMPORT_OUTLOOK_FILE, async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      title: 'Importar lista de contas Outlook (email:senha)',
      properties: ['openFile'],
      filters: [{ name: 'Lista TXT / CSV', extensions: ['txt', 'csv'] }]
    });
    if (canceled || !filePaths[0]) {
      return { ok: false, error: 'Importação cancelada.' };
    }
    try {
      const rawText = fs.readFileSync(filePaths[0], 'utf8');
      const res = r.importExternalOutlookList(rawText);
      return {
        ok: true,
        message: `${res.imported} conta(s) adicionada(s) à fila (${res.skippedExisting} já existente(s), ${res.invalidLines} inválida(s)). Total na fila: ${res.queueTotal}.`,
        data: res
      };
    } catch (err: unknown) {
      return { ok: false, error: (err as Error).message };
    }
  });

  ipcMain.handle(IPC.ACCOUNTS_IMPORT_LEGACY, async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      title: 'Selecione a pasta "data" contendo accounts.json',
      properties: ['openDirectory']
    });
    if (canceled || !filePaths[0]) {
      return { ok: false, error: 'Importação cancelada.' };
    }
    try {
      const result = r.importLegacyDataDir(filePaths[0]);
      return {
        ok: true,
        message: `Importadas ${result.importedAccounts} nova(s), ${result.updatedAccounts} atualizada(s) com 2FA, ${result.skippedAccounts} ignorada(s) e ${result.importedIps} IP(s).`,
        data: result
      };
    } catch (err: unknown) {
      return { ok: false, error: (err as Error).message };
    }
  });

  // Settings & Pequi
  ipcMain.handle(IPC.SETTINGS_GET, () => r.getPublicSettings());

  ipcMain.handle(IPC.SETTINGS_SAVE, (_e, partial: Partial<AppSettings>) => {
    const cleaned: Partial<AppSettings> = { ...partial };
    if (cleaned.pequiPassword === '') delete cleaned.pequiPassword;
    if (cleaned.pequiToken === '') delete cleaned.pequiToken;
    r.saveSettings(cleaned);
    return { ok: true, data: r.getPublicSettings() };
  });

  ipcMain.handle(
    IPC.PEQUI_TEST_LOGIN,
    async (
      _e,
      creds?: { baseUrl?: string; username?: string; password?: string }
    ): Promise<OperationResult> => {
      try {
        const current = r.getSettings();
        const baseUrl = creds?.baseUrl?.trim() || current.pequiBaseUrl;
        const username = creds?.username?.trim() || current.pequiUsername;
        const password = creds?.password || current.pequiPassword;

        const client = new PequiClient({ baseUrl, username, password });
        const auth = await client.login(username, password);
        r.saveSettings({
          pequiBaseUrl: baseUrl,
          pequiUsername: username,
          pequiPassword: password,
          pequiToken: auth.token
        });
        return { ok: true, message: `Conectado ao Portal Pequi como "${auth.username}".` };
      } catch (err: unknown) {
        return { ok: false, error: (err as Error).message };
      }
    }
  );

  ipcMain.handle(
    IPC.PEQUI_REGISTER,
    async (
      _e,
      creds: { baseUrl?: string; username: string; password: string }
    ): Promise<OperationResult> => {
      try {
        const current = r.getSettings();
        const baseUrl = creds.baseUrl?.trim() || current.pequiBaseUrl;
        const client = new PequiClient({ baseUrl });
        const auth = await client.register(creds.username.trim(), creds.password);
        r.saveSettings({
          pequiBaseUrl: baseUrl,
          pequiUsername: creds.username.trim(),
          pequiPassword: creds.password,
          pequiToken: auth.token
        });
        return { ok: true, message: `Conta criada e conectada no Portal Pequi: "${auth.username}".` };
      } catch (err: unknown) {
        return { ok: false, error: (err as Error).message };
      }
    }
  );
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 1060,
    minHeight: 680,
    title: 'AccountFarm — Outlook & Facebook Desktop',
    backgroundColor: '#1c0f07',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    mainWindow.loadURL(devUrl);
  } else {
    const rendererIndex = path.resolve(__dirname, '../../dist-renderer/index.html');
    mainWindow.loadFile(rendererIndex);
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function startDevicePolling(): void {
  if (devicePollTimer) clearInterval(devicePollTimer);
  devicePollTimer = setInterval(async () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const list = await scanAndMergeUsbDevices();
    const sig = list.map((d) => `${d.serial}:${d.state}:${d.alias}`).join('|');
    if (sig !== lastDeviceSignature) {
      lastDeviceSignature = sig;
      sendToRenderer(IPC.EVENT_DEVICES_UPDATED, list);
    }
  }, 4000);
}

app.whenReady().then(() => {
  const dbPath = path.join(getDataDir(), 'accountfarm.db');
  db = createDatabase(dbPath);
  repo = new AccountFarmRepository(db, createSecretCipher(safeStorage));
  adbHost = new AdbHost();
  orchestrator = new FarmOrchestrator(repo, adbHost, {
    logDir: path.join(getDataDir(), 'logs')
  });

  orchestrator.on('workerState', (state) => sendToRenderer(IPC.EVENT_WORKER_STATE, state));
  orchestrator.on('workerLog', (log) => sendToRenderer(IPC.EVENT_WORKER_LOG, log));
  orchestrator.on('humanAlert', (alert) => {
    sendToRenderer(IPC.EVENT_HUMAN_ALERT, alert);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.flashFrame(true);
    }
  });
  orchestrator.on('accountCreated', (acc) => sendToRenderer(IPC.EVENT_ACCOUNT_CREATED, acc));

  registerIpcHandlers();
  createWindow();
  startDevicePolling();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('before-quit', () => {
  if (devicePollTimer) {
    clearInterval(devicePollTimer);
    devicePollTimer = null;
  }
  orchestrator?.stopAll();
  db?.close();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
