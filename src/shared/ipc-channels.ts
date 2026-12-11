export const IPC = {
  // Dashboard & estado
  GET_SUMMARY: 'app:get-summary',
  OPEN_DATA_DIR: 'app:open-data-dir',

  // Dispositivos USB
  DEVICES_LIST: 'devices:list',
  DEVICES_SCAN: 'devices:scan',
  DEVICES_UPDATE_ALIAS: 'devices:update-alias',
  DEVICES_DETECT_BROWSER: 'devices:detect-browser',
  DEVICES_SCREENSHOT: 'devices:screenshot',
  DEVICES_LAUNCH_SCRCPY: 'devices:launch-scrcpy',
  DEVICES_TEST_NETWORK: 'devices:test-network',
  DEVICES_RESTORE_WIFI: 'devices:restore-wifi',

  // Orquestrador multi-celular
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

  // Presets / Fluxo
  PRESETS_LIST: 'presets:list',
  PRESETS_SAVE: 'presets:save',
  PRESETS_DELETE: 'presets:delete',

  // Contas & 2FA
  ACCOUNTS_LIST: 'accounts:list',
  ACCOUNTS_EXPORT: 'accounts:export',
  ACCOUNTS_TRASH: 'accounts:trash',
  ACCOUNTS_RESTORE: 'accounts:restore',
  ACCOUNTS_IMPORT_LEGACY: 'accounts:import-legacy',
  ACCOUNTS_IMPORT_OUTLOOK_LIST: 'accounts:import-outlook-list',
  ACCOUNTS_IMPORT_OUTLOOK_FILE: 'accounts:import-outlook-file',
  TOTP_GENERATE: 'totp:generate',

  // Configurações & Pequi
  SETTINGS_GET: 'settings:get',
  SETTINGS_SAVE: 'settings:save',
  PEQUI_TEST_LOGIN: 'pequi:test-login',
  PEQUI_REGISTER: 'pequi:register',

  // Eventos push (main -> renderer)
  EVENT_WORKER_STATE: 'event:worker-state',
  EVENT_WORKER_LOG: 'event:worker-log',
  EVENT_HUMAN_ALERT: 'event:human-alert',
  EVENT_DEVICES_UPDATED: 'event:devices-updated',
  EVENT_ACCOUNT_CREATED: 'event:account-created'
} as const;
