import type {
  AccountFilter,
  AccountRecord,
  AppSettings,
  DashboardSummary,
  DeviceRecord,
  DeviceWorkerState,
  ExportFormat,
  HumanActionDecision,
  HumanInterventionRequest,
  LegacyImportResult,
  OperationResult,
  OutlookListImportResult,
  PublicAppSettings,
  ResumeAccountOptions,
  StartSelectedWorkersOptions,
  StartWorkerOptions,
  TotpResult,
  WorkerLogEntry,
  WorkerMode,
  WorkerSource,
  WorkflowPreset
} from '../shared/types';

export interface AccountFarmApi {
  getSummary: () => Promise<DashboardSummary>;
  openDataDir: () => Promise<{ ok: boolean }>;

  listDevices: () => Promise<DeviceRecord[]>;
  scanDevices: () => Promise<DeviceRecord[]>;
  updateDeviceAlias: (serial: string, alias: string) => Promise<{ ok: boolean }>;
  detectDeviceBrowser: (serial: string) => Promise<OperationResult<{ pkg: string; name: string }>>;
  takeDeviceScreenshot: (
    serial: string
  ) => Promise<{ ok: boolean; dataUrl?: string; error?: string }>;
  launchScrcpy: (serial: string) => Promise<{ ok: boolean; error?: string }>;
  testDeviceNetwork: (
    serial: string
  ) => Promise<OperationResult<{ ipv4: string; ipv6: string }>>;
  restoreDeviceWifi: (serial: string) => Promise<OperationResult>;

  getWorkers: () => Promise<DeviceWorkerState[]>;
  getWorkerLogs: (serial?: string) => Promise<WorkerLogEntry[]>;
  startWorker: (options: StartWorkerOptions) => Promise<DeviceWorkerState>;
  resumeAccountFacebook: (options: ResumeAccountOptions) => Promise<OperationResult<DeviceWorkerState>>;
  startSelectedWorkers: (
    options: StartSelectedWorkersOptions
  ) => Promise<{ ok: boolean; started: number }>;
  startAllWorkers: (options: {
    mode: WorkerMode;
    source?: WorkerSource;
    batchTarget?: number;
    presetId?: string;
  }) => Promise<{ ok: boolean; started: number }>;
  pauseWorker: (serial: string) => Promise<{ ok: boolean }>;
  pauseSelectedWorkers: (serials: string[]) => Promise<{ ok: boolean }>;
  resumeWorker: (serial: string) => Promise<{ ok: boolean }>;
  stopWorker: (serial: string) => Promise<{ ok: boolean }>;
  stopSelectedWorkers: (serials: string[]) => Promise<{ ok: boolean }>;
  stopAllWorkers: () => Promise<{ ok: boolean }>;
  resolveHumanAction: (
    serial: string,
    decision: HumanActionDecision
  ) => Promise<{ ok: boolean }>;

  listPresets: () => Promise<WorkflowPreset[]>;
  savePreset: (
    preset: Partial<WorkflowPreset> & { name: string }
  ) => Promise<OperationResult<WorkflowPreset>>;
  deletePreset: (id: string) => Promise<OperationResult>;

  listAccounts: (filter?: AccountFilter) => Promise<AccountRecord[]>;
  exportAccounts: (
    format: ExportFormat,
    filter?: AccountFilter
  ) => Promise<OperationResult<{ filePath: string; count: number }>>;
  trashAccounts: (ids: string[]) => Promise<OperationResult<{ count: number }>>;
  restoreAccounts: (ids: string[]) => Promise<OperationResult<{ count: number }>>;
  importLegacyData: () => Promise<OperationResult<LegacyImportResult>>;
  importOutlookList: (rawText: string) => Promise<OperationResult<OutlookListImportResult>>;
  importOutlookFile: () => Promise<OperationResult<OutlookListImportResult>>;
  generateTotp: (secret: string) => Promise<OperationResult<TotpResult>>;

  getSettings: () => Promise<PublicAppSettings>;
  saveSettings: (
    partial: Partial<AppSettings>
  ) => Promise<{ ok: boolean; data: PublicAppSettings }>;
  testPequiLogin: (creds?: {
    baseUrl?: string;
    username?: string;
    password?: string;
  }) => Promise<OperationResult>;
  registerPequiAccount: (creds: {
    baseUrl?: string;
    username: string;
    password: string;
  }) => Promise<OperationResult>;

  onWorkerState: (cb: (state: DeviceWorkerState) => void) => () => void;
  onWorkerLog: (cb: (entry: WorkerLogEntry) => void) => () => void;
  onHumanAlert: (cb: (req: HumanInterventionRequest) => void) => () => void;
  onDevicesUpdated: (cb: (devices: DeviceRecord[]) => void) => () => void;
  onAccountCreated: (cb: (account: AccountRecord) => void) => () => void;
}

declare global {
  interface Window {
    accountFarm: AccountFarmApi;
  }
}
