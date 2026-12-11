export type WorkerMode = 'batch' | 'continuous';

export type WorkerSource = 'new' | 'outlook_queue';

export type WorkerStatus =
  | 'idle'
  | 'preparing_network'
  | 'running_outlook'
  | 'running_facebook'
  | 'waiting_human'
  | 'cooldown'
  | 'paused'
  | 'stopping'
  | 'error';

export type HumanActionDecision = 'continue' | 'skip' | 'stop';

/** Fases do Press & Hold. A retomada olha a tela, não a barra. */
export type ChallengePhase = 'detected' | 'operator' | 'validating' | 'failed' | 'resumed';

export interface ChallengeState {
  phase: ChallengePhase;
  kind: 'press_hold';
  detail: string;
  trace: string;
}

export interface WorkflowPreset {
  id: string;
  name: string;
  description: string;
  builtIn: boolean;
  rotateNetwork: boolean;
  resetBrowser: boolean;
  createOutlook: boolean;
  collectCookies: boolean;
  createFacebook: boolean;
  warmupFacebook: boolean;
  warmupMinSeconds: number;
  warmupMaxSeconds: number;
  enable2fa: boolean;
  restoreWifiOnFinish: boolean;
  updatedAt: string;
}

export interface DeviceRecord {
  serial: string;
  model: string;
  alias: string;
  state: string; // 'device' | 'unauthorized' | 'offline' | 'disconnected'
  online: boolean;
  browserPackage: string;
  browserName: string;
  lastIpV4: string;
  lastIpV6: string;
  lastSeenAt: string;
}

export interface HumanInterventionRequest {
  id: string;
  serial: string;
  deviceLabel: string;
  reason: string;
  instructions: string[];
  accountPreview: {
    outlookEmail: string;
    outlookPassword: string;
    fbPassword: string;
    fullName: string;
    birthDateBr: string;
    recoveryEmail: string;
  };
  requestedAt: string;
}

export interface WorkerLogEntry {
  id: string;
  serial: string;
  timestamp: string;
  level: 'info' | 'warn' | 'error' | 'success';
  message: string;
}

export interface DeviceWorkerState {
  serial: string;
  mode: WorkerMode;
  source?: WorkerSource;
  presetId: string;
  presetName: string;
  status: WorkerStatus;
  stage: string;
  currentStepIndex: number;
  totalSteps: number;
  batchTarget: number | null;
  batchCompleted?: number | null;
  createdInRun: number;
  failedInRun: number;
  createdToday: number;
  currentEmail: string;
  currentRecoveryEmail: string;
  currentIpV4: string;
  currentIpV6: string;
  accountStartedAt: string | null;
  lastAccountDurationSec: number | null;
  avgAccountDurationSec: number | null;
  cooldownRemainingSec: number;
  lastError: string;
  humanPrompt: HumanInterventionRequest | null;
  challenge: ChallengeState | null;
  startedAt: string | null;
  updatedAt: string;
}

export interface AccountRecord {
  id: string;
  provider: 'outlook' | 'outlook_fb';
  outlookEmail: string;
  outlookPassword: string;
  recoveryEmail: string;
  recoveryPassword: string;
  fbEmail: string;
  fbPassword: string;
  fb2fa: string;
  readyAt24h: string;
  presetName: string;
  firstName: string;
  lastName: string;
  gender: '' | 'M' | 'F';
  birthDateBr: string;
  ipV4: string;
  ipV6: string;
  deviceSerial: string;
  deviceAlias: string;
  durationSeconds: number;
  status: 'created' | 'partial' | 'ready_wait_24h' | 'created_no_2fa' | 'skipped';
  createdAt: string;
  notes: string;
  deletedAt?: string;
}

export interface UsedIpRecord {
  id?: number;
  ipv4: string;
  ipv6: string;
  deviceSerial: string;
  usedAt: string;
}

export interface AppSettings {
  pequiBaseUrl: string;
  pequiUsername: string;
  pequiPassword: string;
  pequiToken: string;
  preferredBrowser: string; // '' = auto
  airplaneWaitSeconds: number;
  maxIpAttempts: number;
  skipNetworkRotation: boolean;
  restoreWifiOnFinish: boolean;
  delayMinSeconds: number;
  delayMaxSeconds: number;
  dailyGoal: number;
  soundEnabled: boolean;
  defaultMode: WorkerMode;
  defaultBatchCount: number;
  defaultPresetId: string;
}

export interface PublicAppSettings extends Omit<AppSettings, 'pequiPassword' | 'pequiToken'> {
  hasPequiPassword: boolean;
  hasPequiToken: boolean;
}

export interface DashboardSummary {
  createdToday: number;
  totalAccounts: number;
  pendingOutlookQueueCount: number;
  dailyGoal: number;
  onlineDevices: number;
  activeWorkers: number;
  waitingHumanCount: number;
  avgAccountDurationSec: number | null;
  avgIntervalBetweenAccountsSec: number | null;
  accountsPerHour: number | null;
  dataDir: string;
  adbPath: string;
  scrcpyPath: string;
}

export interface StartWorkerOptions {
  serial: string;
  mode: WorkerMode;
  source?: WorkerSource;
  batchTarget?: number;
  batchPoolId?: string;
  presetId?: string;
}

export interface StartSelectedWorkersOptions {
  serials: string[];
  mode: WorkerMode;
  source?: WorkerSource;
  batchTarget?: number;
  presetId?: string;
}

export interface ResumeAccountOptions {
  accountId: string;
  serial: string;
  presetId?: string;
  thenContinue: boolean;
  continueMode?: WorkerMode;
  continueBatchTarget?: number;
}

export interface TotpResult {
  code: string;
  remainingSeconds: number;
  normalizedSecret: string;
}

export interface AccountFilter {
  search?: string;
  period?: 'today' | '7d' | 'all';
  statusGroup?: 'all' | 'ready' | 'queue' | 'skipped' | 'trash';
  ids?: string[];
}

export type ExportFormat = 'csv' | 'txt_simple' | 'txt_full' | 'json';

export interface OperationResult<T = unknown> {
  ok: boolean;
  message?: string;
  error?: string;
  data?: T;
}

export interface LegacyImportResult {
  importedAccounts: number;
  updatedAccounts: number;
  skippedAccounts: number;
  importedIps: number;
}

export interface OutlookListImportResult {
  imported: number;
  skippedExisting: number;
  invalidLines: number;
  queueTotal: number;
}
