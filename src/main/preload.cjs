const { contextBridge, ipcRenderer } = require('electron');

const IPC = {
  GET_SUMMARY: 'app:get-summary',
  OPEN_DATA_DIR: 'app:open-data-dir',

  DEVICES_LIST: 'devices:list',
  DEVICES_SCAN: 'devices:scan',
  DEVICES_UPDATE_ALIAS: 'devices:update-alias',
  DEVICES_DETECT_BROWSER: 'devices:detect-browser',
  DEVICES_SCREENSHOT: 'devices:screenshot',
  DEVICES_LAUNCH_SCRCPY: 'devices:launch-scrcpy',
  DEVICES_TEST_NETWORK: 'devices:test-network',
  DEVICES_RESTORE_WIFI: 'devices:restore-wifi',

  WORKERS_GET_ALL: 'workers:get-all',
  WORKERS_GET_LOGS: 'workers:get-logs',
  WORKERS_START: 'workers:start',
  WORKERS_RESUME_ACCOUNT: 'workers:resume-account',
  WORKERS_START_SELECTED: 'workers:start-selected',
  WORKERS_START_ALL: 'workers:start-all',
  WORKERS_PAUSE: 'workers:pause',
  WORKERS_PAUSE_SELECTED: 'workers:pause-selected',
  WORKERS_RESUME: 'workers:resume',
  WORKERS_STOP: 'workers:stop',
  WORKERS_STOP_SELECTED: 'workers:stop-selected',
  WORKERS_STOP_ALL: 'workers:stop-all',
  WORKERS_RESOLVE_HUMAN: 'workers:resolve-human',

  PRESETS_LIST: 'presets:list',
  PRESETS_SAVE: 'presets:save',
  PRESETS_DELETE: 'presets:delete',

  ACCOUNTS_LIST: 'accounts:list',
  ACCOUNTS_EXPORT: 'accounts:export',
  ACCOUNTS_TRASH: 'accounts:trash',
  ACCOUNTS_RESTORE: 'accounts:restore',
  ACCOUNTS_IMPORT_LEGACY: 'accounts:import-legacy',
  ACCOUNTS_IMPORT_OUTLOOK_LIST: 'accounts:import-outlook-list',
  ACCOUNTS_IMPORT_OUTLOOK_FILE: 'accounts:import-outlook-file',
  TOTP_GENERATE: 'totp:generate',

  SETTINGS_GET: 'settings:get',
  SETTINGS_SAVE: 'settings:save',
  PEQUI_TEST_LOGIN: 'pequi:test-login',
  PEQUI_REGISTER: 'pequi:register',

  EVENT_WORKER_STATE: 'event:worker-state',
  EVENT_WORKER_LOG: 'event:worker-log',
  EVENT_HUMAN_ALERT: 'event:human-alert',
  EVENT_DEVICES_UPDATED: 'event:devices-updated',
  EVENT_ACCOUNT_CREATED: 'event:account-created'
};

function subscribe(channel, callback) {
  const handler = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('accountFarm', {
  getSummary: () => ipcRenderer.invoke(IPC.GET_SUMMARY),
  openDataDir: () => ipcRenderer.invoke(IPC.OPEN_DATA_DIR),

  listDevices: () => ipcRenderer.invoke(IPC.DEVICES_LIST),
  scanDevices: () => ipcRenderer.invoke(IPC.DEVICES_SCAN),
  updateDeviceAlias: (serial, alias) => ipcRenderer.invoke(IPC.DEVICES_UPDATE_ALIAS, serial, alias),
  detectDeviceBrowser: (serial) => ipcRenderer.invoke(IPC.DEVICES_DETECT_BROWSER, serial),
  takeDeviceScreenshot: (serial) => ipcRenderer.invoke(IPC.DEVICES_SCREENSHOT, serial),
  launchScrcpy: (serial) => ipcRenderer.invoke(IPC.DEVICES_LAUNCH_SCRCPY, serial),
  testDeviceNetwork: (serial) => ipcRenderer.invoke(IPC.DEVICES_TEST_NETWORK, serial),
  restoreDeviceWifi: (serial) => ipcRenderer.invoke(IPC.DEVICES_RESTORE_WIFI, serial),

  getWorkers: () => ipcRenderer.invoke(IPC.WORKERS_GET_ALL),
  getWorkerLogs: (serial) => ipcRenderer.invoke(IPC.WORKERS_GET_LOGS, serial),
  startWorker: (options) => ipcRenderer.invoke(IPC.WORKERS_START, options),
  resumeAccountFacebook: (options) => ipcRenderer.invoke(IPC.WORKERS_RESUME_ACCOUNT, options),
  startSelectedWorkers: (options) => ipcRenderer.invoke(IPC.WORKERS_START_SELECTED, options),
  startAllWorkers: (options) => ipcRenderer.invoke(IPC.WORKERS_START_ALL, options),
  pauseWorker: (serial) => ipcRenderer.invoke(IPC.WORKERS_PAUSE, serial),
  pauseSelectedWorkers: (serials) => ipcRenderer.invoke(IPC.WORKERS_PAUSE_SELECTED, serials),
  resumeWorker: (serial) => ipcRenderer.invoke(IPC.WORKERS_RESUME, serial),
  stopWorker: (serial) => ipcRenderer.invoke(IPC.WORKERS_STOP, serial),
  stopSelectedWorkers: (serials) => ipcRenderer.invoke(IPC.WORKERS_STOP_SELECTED, serials),
  stopAllWorkers: () => ipcRenderer.invoke(IPC.WORKERS_STOP_ALL),
  resolveHumanAction: (serial, decision) =>
    ipcRenderer.invoke(IPC.WORKERS_RESOLVE_HUMAN, serial, decision),

  listPresets: () => ipcRenderer.invoke(IPC.PRESETS_LIST),
  savePreset: (preset) => ipcRenderer.invoke(IPC.PRESETS_SAVE, preset),
  deletePreset: (id) => ipcRenderer.invoke(IPC.PRESETS_DELETE, id),

  listAccounts: (filter) => ipcRenderer.invoke(IPC.ACCOUNTS_LIST, filter),
  exportAccounts: (format, filter) => ipcRenderer.invoke(IPC.ACCOUNTS_EXPORT, format, filter),
  trashAccounts: (ids) => ipcRenderer.invoke(IPC.ACCOUNTS_TRASH, ids),
  restoreAccounts: (ids) => ipcRenderer.invoke(IPC.ACCOUNTS_RESTORE, ids),
  importLegacyData: () => ipcRenderer.invoke(IPC.ACCOUNTS_IMPORT_LEGACY),
  importOutlookList: (rawText) => ipcRenderer.invoke(IPC.ACCOUNTS_IMPORT_OUTLOOK_LIST, rawText),
  importOutlookFile: () => ipcRenderer.invoke(IPC.ACCOUNTS_IMPORT_OUTLOOK_FILE),
  generateTotp: (secret) => ipcRenderer.invoke(IPC.TOTP_GENERATE, secret),

  getSettings: () => ipcRenderer.invoke(IPC.SETTINGS_GET),
  saveSettings: (partial) => ipcRenderer.invoke(IPC.SETTINGS_SAVE, partial),
  testPequiLogin: (creds) => ipcRenderer.invoke(IPC.PEQUI_TEST_LOGIN, creds),
  registerPequiAccount: (creds) => ipcRenderer.invoke(IPC.PEQUI_REGISTER, creds),

  onWorkerState: (cb) => subscribe(IPC.EVENT_WORKER_STATE, cb),
  onWorkerLog: (cb) => subscribe(IPC.EVENT_WORKER_LOG, cb),
  onHumanAlert: (cb) => subscribe(IPC.EVENT_HUMAN_ALERT, cb),
  onDevicesUpdated: (cb) => subscribe(IPC.EVENT_DEVICES_UPDATED, cb),
  onAccountCreated: (cb) => subscribe(IPC.EVENT_ACCOUNT_CREATED, cb)
});
