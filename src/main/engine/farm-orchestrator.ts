import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AccountRecord,
  AppSettings,
  DeviceWorkerState,
  HumanActionDecision,
  HumanInterventionRequest,
  ResumeAccountOptions,
  StartSelectedWorkersOptions,
  StartWorkerOptions,
  WorkerLogEntry,
  WorkerMode,
  WorkerSource,
  WorkflowPreset
} from '../../shared/types.js';
import { randomBetween, sleep, type AdbHost } from '../core/adb-client.js';
import { closeBrowserSession, detectBrowser, resetBrowser } from '../core/browser.js';
import { restoreWifi, rotateIp4G, type PublicIpInfo } from '../core/network.js';
import { PequiClient, type PequiRecoveryAccount } from '../core/pequi-client.js';
import {
  generatePersona,
  inferGenderFromFirstName,
  isKnownFirstName,
  type PersonaData
} from '../core/persona.js';
import type { ChallengeUpdate } from '../core/press-hold-session.js';
import type { AccountFarmRepository } from '../db/repositories.js';
import { runFacebookFlow } from '../flows/facebook-flow.js';
import { runOutlookFlow } from '../flows/outlook-flow.js';
import { runOutlookLoginFlow } from '../flows/outlook-login-flow.js';

export interface SingleAccountRunInput {
  serial: string;
  settings: AppSettings;
  preset: WorkflowPreset;
  persona: PersonaData;
  existingAccount?: AccountRecord;
  autoSkipOnIntervention?: boolean;
  signal: AbortSignal;
  onStep: (stepIndex: number, totalSteps: number, stage: string, phase?: DeviceWorkerState['status']) => void;
  onLog: (message: string, level?: WorkerLogEntry['level']) => void;
  onIpResolved: (ip: PublicIpInfo) => void;
  onRecoveryResolved: (recovery: PequiRecoveryAccount) => void;
  onOutlookCompleted: (info: { ip: PublicIpInfo; recovery: PequiRecoveryAccount }) => void;
  requestHumanAction: (req: {
    reason: string;
    instructions: string[];
  }) => Promise<HumanActionDecision>;
}

export interface SingleAccountRunOutput {
  completed: boolean;
  aborted?: boolean;
  skipReason?: string;
  ip: PublicIpInfo;
  recovery: PequiRecoveryAccount;
  fbEmail?: string;
  fbPassword?: string;
  fb2fa?: string;
}

export type SingleAccountRunner = (input: SingleAccountRunInput) => Promise<SingleAccountRunOutput>;

interface BatchRunPool {
  id: string;
  target: number;
  completed: number;
  inFlight: number;
  serials: Set<string>;
  waiters: (() => void)[];
}

interface WorkerRuntime {
  state: DeviceWorkerState;
  abortController: AbortController | null;
  paused: boolean;
  pauseResolvers: (() => void)[];
  humanResolver: ((decision: HumanActionDecision) => void) | null;
  promise: Promise<void> | null;
}

export function computePresetStepKeys(preset: WorkflowPreset, skipNetworkGlobal: boolean): string[] {
  const steps: string[] = [];
  if (preset.rotateNetwork && !skipNetworkGlobal) steps.push('network');
  if (preset.resetBrowser) steps.push('browser');
  if (preset.createOutlook) steps.push('outlook');
  if (preset.createFacebook && preset.collectCookies) steps.push('cookies');
  if (preset.createFacebook) steps.push('facebook');
  if (preset.createFacebook && preset.warmupFacebook) steps.push('warmup');
  if (preset.createFacebook && preset.enable2fa) steps.push('2fa');
  return steps;
}

export class FarmOrchestrator extends EventEmitter {
  private readonly workers = new Map<string, WorkerRuntime>();
  private readonly batchPools = new Map<string, BatchRunPool>();
  private readonly logs = new Map<string, WorkerLogEntry[]>();
  private readonly claimedAccountIds = new Set<string>();
  private readonly customRunner?: SingleAccountRunner;
  private readonly customRestoreWifi?: (serial: string) => Promise<void>;
  private readonly customTurnScreenOff?: (serial: string) => Promise<void>;
  private readonly logDir?: string;

  constructor(
    private readonly repo: AccountFarmRepository,
    private readonly adbHost: AdbHost,
    deps?: {
      runner?: SingleAccountRunner;
      restoreWifi?: (serial: string) => Promise<void>;
      turnScreenOff?: (serial: string) => Promise<void>;
      logDir?: string;
    }
  ) {
    super();
    this.customRunner = deps?.runner;
    this.customRestoreWifi = deps?.restoreWifi;
    this.customTurnScreenOff = deps?.turnScreenOff;
    this.logDir = deps?.logDir;
    if (this.logDir) {
      try {
        fs.mkdirSync(this.logDir, { recursive: true });
      } catch {
        // best effort
      }
    }
  }

  private getOrCreateRuntime(serial: string): WorkerRuntime {
    let rt = this.workers.get(serial);
    if (!rt) {
      const defaultPreset = this.repo.resolvePreset();
      rt = {
        state: {
          serial,
          mode: 'continuous',
          presetId: defaultPreset.id,
          presetName: defaultPreset.name,
          status: 'idle',
          stage: 'Pronto',
          currentStepIndex: 0,
          totalSteps: 0,
          batchTarget: null,
          batchCompleted: null,
          createdInRun: 0,
          failedInRun: 0,
          createdToday: this.repo.countAccountsToday(serial),
          currentEmail: '',
          currentRecoveryEmail: '',
          currentIpV4: '',
          currentIpV6: '',
          accountStartedAt: null,
          lastAccountDurationSec: null,
          avgAccountDurationSec: this.repo.getDeviceAvgDurationSec(serial),
          cooldownRemainingSec: 0,
          lastError: '',
          humanPrompt: null,
          challenge: null,
          startedAt: null,
          updatedAt: new Date().toISOString()
        },
        abortController: null,
        paused: false,
        pauseResolvers: [],
        humanResolver: null,
        promise: null
      };
      this.workers.set(serial, rt);
    }
    return rt;
  }

  private updateState(serial: string, patch: Partial<DeviceWorkerState>): DeviceWorkerState {
    const rt = this.getOrCreateRuntime(serial);
    rt.state = {
      ...rt.state,
      ...patch,
      updatedAt: new Date().toISOString()
    };
    this.emit('workerState', { ...rt.state });
    return rt.state;
  }

  private pushLog(
    serial: string,
    message: string,
    level: WorkerLogEntry['level'] = 'info'
  ): void {
    const entry: WorkerLogEntry = {
      id: `${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
      serial,
      timestamp: new Date().toISOString(),
      level,
      message
    };
    const list = this.logs.get(serial) ?? [];
    list.push(entry);
    if (list.length > 200) list.splice(0, list.length - 200);
    this.logs.set(serial, list);
    this.emit('workerLog', entry);

    if (this.logDir) {
      const safeSerial = serial.replace(/[^a-zA-Z0-9._-]/g, '_');
      const line = `[${entry.timestamp}] [${level.toUpperCase()}] [${serial}] ${message}\n`;
      fs.promises.appendFile(path.join(this.logDir, `worker-${safeSerial}.log`), line, 'utf8').catch(() => {});
      fs.promises.appendFile(path.join(this.logDir, 'workers.log'), line, 'utf8').catch(() => {});
    }
  }

  getWorkerStates(): DeviceWorkerState[] {
    return Array.from(this.workers.values()).map((rt) => ({
      ...rt.state,
      createdToday: this.repo.countAccountsToday(rt.state.serial)
    }));
  }

  getWorkerState(serial: string): DeviceWorkerState {
    const rt = this.getOrCreateRuntime(serial);
    return {
      ...rt.state,
      createdToday: this.repo.countAccountsToday(serial)
    };
  }

  getLogs(serial?: string): WorkerLogEntry[] {
    if (serial) {
      return [...(this.logs.get(serial) ?? [])];
    }
    const all: WorkerLogEntry[] = [];
    for (const entries of this.logs.values()) {
      all.push(...entries);
    }
    return all.sort((a, b) => a.timestamp.localeCompare(b.timestamp)).slice(-300);
  }

  isRunning(serial: string): boolean {
    const rt = this.workers.get(serial);
    return Boolean(rt?.promise);
  }

  private createOrGetBatchPool(target: number, poolId?: string): BatchRunPool {
    const safeTarget = Math.max(1, target);
    if (poolId) {
      const existing = this.batchPools.get(poolId);
      if (existing) return existing;
    }
    const id = poolId || `pool_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const pool: BatchRunPool = {
      id,
      target: safeTarget,
      completed: 0,
      inFlight: 0,
      serials: new Set<string>(),
      waiters: []
    };
    this.batchPools.set(id, pool);
    return pool;
  }

  private notifyBatchPool(pool: BatchRunPool): void {
    for (const s of pool.serials) {
      const rt = this.workers.get(s);
      if (rt) {
        this.updateState(s, {
          batchTarget: pool.target,
          batchCompleted: pool.completed
        });
      }
    }
    for (const wake of pool.waiters.splice(0)) {
      wake();
    }
  }

  private async acquireBatchSlot(
    pool: BatchRunPool,
    serial: string,
    signal: AbortSignal
  ): Promise<boolean> {
    while (!signal.aborted) {
      await this.waitIfPaused(serial, signal);
      if (signal.aborted) return false;
      if (pool.completed >= pool.target) return false;

      if (pool.completed + pool.inFlight < pool.target) {
        pool.inFlight += 1;
        return true;
      }

      this.updateState(serial, {
        status: 'cooldown',
        stage: `Aguardando conclusão das últimas contas (${pool.completed}/${pool.target})...`,
        accountStartedAt: null,
        cooldownRemainingSec: 0
      });

      await new Promise<void>((resolve) => {
        const onAbort = () => resolve();
        signal.addEventListener('abort', onAbort, { once: true });
        pool.waiters.push(() => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        });
      });
    }
    return false;
  }

  private releaseBatchSlot(pool: BatchRunPool, completedAccount: boolean): void {
    pool.inFlight = Math.max(0, pool.inFlight - 1);
    if (completedAccount) {
      pool.completed += 1;
    }
    this.notifyBatchPool(pool);
  }

  startWorkers(options: StartSelectedWorkersOptions): DeviceWorkerState[] {
    const settings = this.repo.getSettings();
    const targetSerials = Array.from(new Set(options.serials || []));
    if (targetSerials.length === 0) return [];

    let sharedPoolId: string | undefined;
    if (options.mode === 'batch') {
      const target = Math.max(1, options.batchTarget ?? settings.defaultBatchCount);
      sharedPoolId = this.createOrGetBatchPool(target).id;
    }

    return targetSerials.map((serial) =>
      this.startWorker({
        serial,
        mode: options.mode,
        source: options.source,
        batchTarget: options.batchTarget,
        batchPoolId: sharedPoolId,
        presetId: options.presetId
      })
    );
  }

  startWorker(options: StartWorkerOptions): DeviceWorkerState {
    const { serial, mode } = options;
    const source: WorkerSource = options.source ?? 'new';
    const rt = this.getOrCreateRuntime(serial);

    if (rt.promise) {
      if (rt.paused) {
        this.resumeWorker(serial);
      }
      return this.getWorkerState(serial);
    }

    const settings = this.repo.getSettings();
    const basePreset = this.repo.resolvePreset(options.presetId);
    const preset: WorkflowPreset =
      source === 'outlook_queue'
        ? { ...basePreset, createOutlook: true, createFacebook: true }
        : basePreset;
    const rawTarget =
      mode === 'batch' ? Math.max(1, options.batchTarget ?? settings.defaultBatchCount) : null;
    const pool =
      mode === 'batch' && rawTarget !== null
        ? this.createOrGetBatchPool(rawTarget, options.batchPoolId)
        : null;
    if (pool) {
      pool.serials.add(serial);
    }
    const batchTarget = pool ? pool.target : null;
    const totalSteps = computePresetStepKeys(preset, settings.skipNetworkRotation).length;

    rt.abortController = new AbortController();
    rt.paused = false;
    rt.humanResolver = null;

    this.updateState(serial, {
      mode,
      source,
      presetId: basePreset.id,
      presetName: basePreset.name,
      batchTarget,
      batchCompleted: pool ? pool.completed : null,
      currentStepIndex: 0,
      totalSteps,
      status: 'preparing_network',
      stage:
        source === 'outlook_queue'
          ? `Iniciando Fila de Outlooks (${basePreset.name})...`
          : `Iniciando (${basePreset.name})...`,
      createdInRun: 0,
      failedInRun: 0,
      createdToday: this.repo.countAccountsToday(serial),
      currentEmail: '',
      currentRecoveryEmail: '',
      cooldownRemainingSec: 0,
      lastError: '',
      humanPrompt: null,
      startedAt: new Date().toISOString()
    });

    this.pushLog(
      serial,
      `${source === 'outlook_queue' ? '[Fila de Outlooks · Auto-Pulo] ' : ''}Preset "${basePreset.name}" — ${
        mode === 'batch'
          ? `fazer ${batchTarget} conta(s) até concluir`
          : 'modo contínuo (livre, sem limite de meta)'
      }.`,
      'info'
    );

    const runPromise = this.runLoop(
      serial,
      mode,
      basePreset,
      batchTarget,
      rt.abortController.signal,
      source,
      pool
    ).finally(() => {
      if (pool) {
        pool.serials.delete(serial);
        if (pool.serials.size === 0) {
          this.batchPools.delete(pool.id);
        } else {
          this.notifyBatchPool(pool);
        }
      }
      rt.promise = null;
      rt.abortController = null;
      rt.paused = false;
      rt.humanResolver = null;
    });
    rt.promise = runPromise;
    return this.getWorkerState(serial);
  }

  resumePartialAccount(options: ResumeAccountOptions): DeviceWorkerState {
    const { accountId, serial, thenContinue } = options;
    const acc = this.repo.getAccountById(accountId);
    if (!acc) {
      throw new Error('Conta não encontrada no banco local.');
    }

    const rt = this.getOrCreateRuntime(serial);
    if (rt.promise) {
      throw new Error('Este celular já está em execução. Pare-o antes de retomar uma conta.');
    }

    const settings = this.repo.getSettings();
    const basePreset = this.repo.resolvePreset(options.presetId);
    // Garante Facebook + 2FA ativos para a etapa de retomada
    const resumePreset: WorkflowPreset = {
      ...basePreset,
      createFacebook: true,
      enable2fa: true
    };
    const continueMode: WorkerMode = options.continueMode ?? settings.defaultMode;
    const continueBatchTarget =
      thenContinue && continueMode === 'batch'
        ? Math.max(1, options.continueBatchTarget ?? settings.defaultBatchCount)
        : null;

    rt.abortController = new AbortController();
    rt.paused = false;
    rt.humanResolver = null;

    const totalSteps = computePresetStepKeys(resumePreset, settings.skipNetworkRotation).length;

    this.updateState(serial, {
      mode: thenContinue ? continueMode : 'batch',
      presetId: basePreset.id,
      presetName: basePreset.name,
      batchTarget: thenContinue ? continueBatchTarget : 1,
      batchCompleted: 0,
      currentStepIndex: 0,
      totalSteps,
      status: 'preparing_network',
      stage: `Retomando FB + 2FA (${acc.outlookEmail})...`,
      createdInRun: 0,
      failedInRun: 0,
      createdToday: this.repo.countAccountsToday(serial),
      currentEmail: acc.outlookEmail,
      currentRecoveryEmail: acc.recoveryEmail,
      accountStartedAt: new Date().toISOString(),
      cooldownRemainingSec: 0,
      lastError: '',
      humanPrompt: null,
      startedAt: new Date().toISOString()
    });

    this.pushLog(
      serial,
      `Iniciando Facebook + 2FA para conta existente ${acc.outlookEmail} (${
        thenContinue ? 'depois CONTINUAR' : 'depois PARAR'
      }).`,
      'info'
    );

    const signal = rt.abortController.signal;
    const runPromise = (async () => {
      const ok = await this.executeSingleResume(serial, acc, resumePreset, signal);
      if (ok && thenContinue && !signal.aborted) {
        const delaySec = randomBetween(
          Math.max(0, settings.delayMinSeconds),
          Math.max(settings.delayMinSeconds, settings.delayMaxSeconds)
        );
        await this.runCooldown(serial, delaySec, signal);
        if (!signal.aborted) {
          this.updateState(serial, { createdInRun: 0 });
          await this.runLoop(serial, continueMode, basePreset, continueBatchTarget, signal);
        }
      } else {
        const latestSettings = this.repo.getSettings();
        if (
          resumePreset.rotateNetwork &&
          !latestSettings.skipNetworkRotation &&
          resumePreset.restoreWifiOnFinish &&
          latestSettings.restoreWifiOnFinish
        ) {
          try {
            this.pushLog(serial, 'Restaurando Wi-Fi do celular...', 'info');
            if (this.customRestoreWifi) {
              await this.customRestoreWifi(serial);
            } else {
              await restoreWifi(this.adbHost.forDevice(serial));
            }
          } catch {
            // best effort
          }
        }
        await this.turnDeviceScreenOff(serial);
        this.updateState(serial, {
          status: 'idle',
          stage: signal.aborted ? 'Parado pelo operador' : 'FB + 2FA concluído (parado)',
          accountStartedAt: null,
          cooldownRemainingSec: 0,
          humanPrompt: null
        });
      }
    })().finally(() => {
      rt.promise = null;
      rt.abortController = null;
      rt.paused = false;
      rt.humanResolver = null;
    });

    rt.promise = runPromise;
    return this.getWorkerState(serial);
  }

  pauseWorker(serial: string): void {
    const rt = this.workers.get(serial);
    if (!rt || !rt.promise || rt.paused) return;
    rt.paused = true;
    this.updateState(serial, {
      status: 'paused',
      stage: 'Pausado pelo operador (aguardando retomar)'
    });
    this.pushLog(serial, 'Worker pausado pelo operador.', 'warn');
  }

  resumeWorker(serial: string): void {
    const rt = this.workers.get(serial);
    if (!rt || !rt.paused) return;
    rt.paused = false;
    const resolvers = rt.pauseResolvers.splice(0);
    for (const r of resolvers) r();
    this.updateState(serial, {
      status: 'preparing_network',
      stage: 'Retomando operação...'
    });
    this.pushLog(serial, 'Worker retomado.', 'info');
  }

  stopWorker(serial: string): void {
    const rt = this.workers.get(serial);
    if (!rt || !rt.promise) return;
    this.updateState(serial, {
      status: 'stopping',
      stage: 'Parando operação...',
      humanPrompt: null
    });
    this.pushLog(serial, 'Parada solicitada pelo operador.', 'warn');

    if (rt.humanResolver) {
      const resolveHuman = rt.humanResolver;
      rt.humanResolver = null;
      resolveHuman('stop');
    }
    rt.paused = false;
    for (const r of rt.pauseResolvers.splice(0)) r();
    rt.abortController?.abort();
  }

  stopAll(): void {
    for (const serial of this.workers.keys()) {
      this.stopWorker(serial);
    }
  }

  resolveHumanAction(serial: string, decision: HumanActionDecision): boolean {
    const rt = this.workers.get(serial);
    if (!rt || !rt.humanResolver) return false;

    const resolver = rt.humanResolver;
    rt.humanResolver = null;
    this.updateState(serial, {
      humanPrompt: null,
      status: decision === 'stop' ? 'stopping' : 'running_outlook',
      stage:
        decision === 'continue'
          ? 'Retomando após ação humana...'
          : decision === 'skip'
            ? 'Pulando etapa/conta atual...'
            : 'Encerrando operação...'
    });
    this.pushLog(serial, `Operador selecionou: ${decision.toUpperCase()}`, 'info');
    resolver(decision);
    return true;
  }

  async waitForIdle(serial: string): Promise<void> {
    const rt = this.workers.get(serial);
    if (rt?.promise) {
      await rt.promise;
    }
  }

  private async waitIfPaused(serial: string, signal: AbortSignal): Promise<void> {
    const rt = this.getOrCreateRuntime(serial);
    while (rt.paused && !signal.aborted) {
      await new Promise<void>((resolve) => {
        const onAbort = () => resolve();
        signal.addEventListener('abort', onAbort, { once: true });
        rt.pauseResolvers.push(() => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        });
      });
    }
  }

  private async runCooldown(serial: string, seconds: number, signal: AbortSignal): Promise<void> {
    const total = Math.max(0, Math.round(seconds));
    for (let remaining = total; remaining > 0; remaining--) {
      if (signal.aborted) return;
      await this.waitIfPaused(serial, signal);
      if (signal.aborted) return;
      this.updateState(serial, {
        status: 'cooldown',
        stage: `Intervalo antes da próxima conta (${remaining}s)`,
        cooldownRemainingSec: remaining
      });
      await sleep(1000, signal);
    }
    this.updateState(serial, { cooldownRemainingSec: 0 });
  }

  private async runLoop(
    serial: string,
    mode: WorkerMode,
    initialPreset: WorkflowPreset,
    batchTarget: number | null,
    signal: AbortSignal,
    source: WorkerSource = 'new',
    existingPool?: BatchRunPool | null
  ): Promise<void> {
    const rt = this.getOrCreateRuntime(serial);
    const pool =
      mode === 'batch' && batchTarget !== null
        ? existingPool ?? this.createOrGetBatchPool(batchTarget)
        : null;
    if (pool) {
      pool.serials.add(serial);
      this.updateState(serial, { batchTarget: pool.target, batchCompleted: pool.completed });
    }
    let touchedNetwork = false;

    try {
      while (!signal.aborted) {
        await this.waitIfPaused(serial, signal);
        if (signal.aborted) break;

        if (pool) {
          const gotSlot = await this.acquireBatchSlot(pool, serial, signal);
          if (!gotSlot) {
            if (!signal.aborted && pool.completed >= pool.target) {
              this.pushLog(
                serial,
                `Meta de ${pool.target} conta(s) concluída (${pool.completed}/${pool.target}).`,
                'success'
              );
            }
            break;
          }
        }

        let slotHeld = Boolean(pool);
        let completedThisSlot = false;
        let queuedAcc: AccountRecord | null = null;
        let wasSkippedFast = false;

        try {
          const settings = this.repo.getSettings();
          const rawPreset = this.repo.getPreset(initialPreset.id) ?? initialPreset;
          const preset: WorkflowPreset =
            source === 'outlook_queue'
              ? { ...rawPreset, createOutlook: true, createFacebook: true }
              : rawPreset;
          const stepKeys = computePresetStepKeys(preset, settings.skipNetworkRotation);

          if (source === 'outlook_queue') {
            queuedAcc = this.repo.claimNextPendingOutlook(this.claimedAccountIds);
            if (!queuedAcc) {
              this.pushLog(
                serial,
                'Fila de Outlooks pendentes concluída (nenhuma conta restante na fila).',
                'success'
              );
              break;
            }
            this.claimedAccountIds.add(queuedAcc.id);
          }

          const persona = queuedAcc ? this.buildPersonaFromAccount(queuedAcc) : generatePersona();
          const deviceLabel = this.repo.getDeviceAlias(serial);
          const accountStartedAtMs = Date.now();
          let latestIp: PublicIpInfo = { ipv4: queuedAcc?.ipV4 || '', ipv6: queuedAcc?.ipV6 || '' };
          let latestRecovery: PequiRecoveryAccount = {
            email: queuedAcc?.recoveryEmail || '',
            password: queuedAcc?.recoveryPassword || ''
          };

          this.updateState(serial, {
            presetName: preset.name,
            currentStepIndex: 0,
            totalSteps: stepKeys.length,
            status: 'preparing_network',
            stage: queuedAcc
              ? `Fila Outlook: preparando ${persona.outlookEmail}...`
              : 'Preparando celular e persona...',
            currentEmail: persona.outlookEmail,
            currentRecoveryEmail: latestRecovery.email,
            accountStartedAt: new Date(accountStartedAtMs).toISOString(),
            lastError: '',
            humanPrompt: null
          });

          const runner = this.customRunner ?? ((inp) => this.executeRealPresetPipeline(inp));
          if (preset.rotateNetwork && !settings.skipNetworkRotation) touchedNetwork = true;
          const isQueueAutoSkip = source === 'outlook_queue';

          const result = await runner({
            serial,
            settings,
            preset,
            persona,
            existingAccount: queuedAcc ?? undefined,
            autoSkipOnIntervention: isQueueAutoSkip,
            signal,
            onStep: (stepIndex, totalSteps, stage, phase = 'running_outlook') => {
              this.updateState(serial, {
                currentStepIndex: stepIndex,
                totalSteps,
                status: phase,
                stage
              });
            },
            onLog: (msg, level = 'info') => this.pushLog(serial, msg, level),
            onIpResolved: (ip) => {
              latestIp = ip;
              this.updateState(serial, { currentIpV4: ip.ipv4, currentIpV6: ip.ipv6 });
              this.repo.upsertDevice({ serial, lastIpV4: ip.ipv4, lastIpV6: ip.ipv6 });
            },
            onRecoveryResolved: (recovery) => {
              latestRecovery = recovery;
              this.updateState(serial, { currentRecoveryEmail: recovery.email });
            },
            onOutlookCompleted: ({ ip, recovery }) => {
              if (queuedAcc) return;
              const partialSaved = this.repo.saveAccount({
                provider: preset.createFacebook ? 'outlook_fb' : 'outlook',
                outlookEmail: persona.outlookEmail,
                outlookPassword: persona.outlookPassword,
                recoveryEmail: recovery.email || latestRecovery.email,
                recoveryPassword: recovery.password || latestRecovery.password,
                fbEmail: preset.createFacebook ? persona.outlookEmail : '',
                fbPassword: preset.createFacebook ? persona.fbPassword : '',
                presetName: preset.name,
                firstName: persona.firstName,
                lastName: persona.lastName,
                gender: persona.gender,
                birthDateBr: persona.birthDateBr,
                ipV4: ip.ipv4 || latestIp.ipv4,
                ipV6: ip.ipv6 || latestIp.ipv6,
                deviceSerial: serial,
                deviceAlias: deviceLabel,
                durationSeconds: Math.max(1, Math.round((Date.now() - accountStartedAtMs) / 1000)),
                status: preset.createFacebook ? 'partial' : 'created',
                notes: preset.createFacebook ? 'Outlook salvo (aguardando Facebook/2FA)' : ''
              });
              if (partialSaved.ipV4 || partialSaved.ipV6) {
                this.repo.recordUsedIp({
                  ipv4: partialSaved.ipV4,
                  ipv6: partialSaved.ipV6,
                  deviceSerial: serial
                });
              }
              this.emit('accountCreated', partialSaved);
              this.pushLog(
                serial,
                `Checkpoint: Outlook salvo no banco (${partialSaved.outlookEmail}).`,
                'success'
              );
            },
            requestHumanAction: async (req) => {
              if (isQueueAutoSkip) {
                this.pushLog(
                  serial,
                  `[Auto-Pulo] ${req.reason} (${persona.outlookEmail}) — pulando direto para a próxima.`,
                  'warn'
                );
                return 'skip';
              }
              return this.awaitHumanDecision(
                serial,
                deviceLabel,
                persona,
                latestRecovery,
                req,
                signal
              );
            }
          });

          if (result.aborted || signal.aborted) {
            break;
          }

          if (result.completed) {
            completedThisSlot = true;
            const durationSeconds =
              (queuedAcc?.durationSeconds || 0) +
              Math.max(1, Math.round((Date.now() - accountStartedAtMs) / 1000));
            const hasFb = Boolean(preset.createFacebook);
            const saved: AccountRecord = this.repo.saveAccount({
              id: queuedAcc?.id,
              provider: hasFb ? 'outlook_fb' : 'outlook',
              outlookEmail: persona.outlookEmail,
              outlookPassword: persona.outlookPassword,
              recoveryEmail: result.recovery.email || latestRecovery.email,
              recoveryPassword: result.recovery.password || latestRecovery.password,
              fbEmail: result.fbEmail ?? (hasFb ? persona.outlookEmail : ''),
              fbPassword: result.fbPassword ?? (hasFb ? persona.fbPassword : ''),
              fb2fa: result.fb2fa ?? '',
              presetName: preset.name,
              firstName: persona.firstName,
              lastName: persona.lastName,
              gender: persona.gender,
              birthDateBr: persona.birthDateBr,
              ipV4: result.ip.ipv4 || latestIp.ipv4,
              ipV6: result.ip.ipv6 || latestIp.ipv6,
              deviceSerial: serial,
              deviceAlias: deviceLabel,
              durationSeconds,
              status: hasFb ? (result.fb2fa ? 'ready_wait_24h' : 'created_no_2fa') : 'created',
              notes: queuedAcc ? 'Facebook + 2FA criado pela fila de Outlooks' : ''
            });

            if (saved.ipV4 || saved.ipV6) {
              this.repo.recordUsedIp({
                ipv4: saved.ipV4,
                ipv6: saved.ipV6,
                deviceSerial: serial
              });
            }

            const avgDuration = this.repo.getDeviceAvgDurationSec(serial);
            this.emit('accountCreated', saved);
            if (pool && slotHeld) {
              slotHeld = false;
              this.releaseBatchSlot(pool, true);
            }
            this.updateState(serial, {
              createdInRun: rt.state.createdInRun + 1,
              batchCompleted: pool ? pool.completed : null,
              createdToday: this.repo.countAccountsToday(serial),
              accountStartedAt: null,
              lastAccountDurationSec: durationSeconds,
              avgAccountDurationSec: avgDuration,
              stage: `Conta salva em ${durationSeconds}s: ${saved.outlookEmail}${saved.fb2fa ? ' (c/ 2FA)' : ''}`
            });
            this.pushLog(
              serial,
              `Conta salva em ${durationSeconds}s: ${saved.outlookEmail}${saved.fb2fa ? ' · 2FA ativado' : ''}${
                pool ? ` (${pool.completed}/${pool.target})` : ''
              }`,
              'success'
            );
          } else {
            wasSkippedFast = Boolean(queuedAcc);
            const reason = result.skipReason || 'Conta pulada automaticamente';
            if (queuedAcc) {
              const skippedRec = this.repo.markAccountSkipped(queuedAcc.id, reason, {
                deviceSerial: serial,
                deviceAlias: deviceLabel,
                ipV4: result.ip.ipv4 || latestIp.ipv4,
                ipV6: result.ip.ipv6 || latestIp.ipv6,
                recoveryEmail: result.recovery.email || latestRecovery.email,
                recoveryPassword: result.recovery.password || latestRecovery.password
              });
              if (skippedRec) {
                this.emit('accountCreated', skippedRec);
              }
            }
            this.updateState(serial, {
              failedInRun: rt.state.failedInRun + 1,
              accountStartedAt: null,
              stage: `Pulada: ${persona.outlookEmail} (${reason.slice(0, 48)})`
            });
            this.pushLog(
              serial,
              `Conta ${persona.outlookEmail} pulada: ${reason}`,
              'warn'
            );
          }
        } catch (err: unknown) {
          if (signal.aborted) break;
          const msg = (err as Error)?.message || 'Erro inesperado no worker';
          if (queuedAcc) {
            wasSkippedFast = true;
            const skippedRec = this.repo.markAccountSkipped(queuedAcc.id, `Erro: ${msg.slice(0, 120)}`, {
              deviceSerial: serial,
              deviceAlias: this.repo.getDeviceAlias(serial)
            });
            if (skippedRec) {
              this.emit('accountCreated', skippedRec);
            }
          }
          this.updateState(serial, {
            status: 'error',
            failedInRun: rt.state.failedInRun + 1,
            accountStartedAt: null,
            lastError: msg,
            stage: `Erro: ${msg.slice(0, 80)}`,
            humanPrompt: null
          });
          this.pushLog(serial, `Erro ao processar conta: ${msg}`, 'error');
          if (/Portal Pequi|nenhum navegador|credenciais/i.test(msg)) {
            return;
          }
        } finally {
          if (queuedAcc) {
            this.claimedAccountIds.delete(queuedAcc.id);
          }
          if (pool && slotHeld) {
            slotHeld = false;
            this.releaseBatchSlot(pool, completedThisSlot);
          }
        }

        const freshSettings = this.repo.getSettings();
        const doneBatch = pool !== null && pool.completed >= pool.target;
        const doneQueue =
          source === 'outlook_queue' &&
          this.repo.claimNextPendingOutlook(this.claimedAccountIds) === null;

        if (doneBatch || doneQueue || signal.aborted) {
          if (doneBatch && !signal.aborted) {
            this.pushLog(
              serial,
              `Meta de ${pool!.target} conta(s) concluída (${pool!.completed}/${pool!.target}).`,
              'success'
            );
          } else if (doneQueue && !doneBatch && !signal.aborted) {
            this.pushLog(serial, 'Fila de Outlooks pendentes finalizada.', 'success');
          }
          break;
        }

        // Se todas as vagas restantes do lote já estão em andamento em outros celulares, não espera cooldown longo
        if (pool && pool.completed + pool.inFlight >= pool.target) {
          continue;
        }

        const delaySec = wasSkippedFast
          ? Math.min(3, Math.max(0, freshSettings.delayMinSeconds))
          : randomBetween(
              Math.max(0, freshSettings.delayMinSeconds),
              Math.max(freshSettings.delayMinSeconds, freshSettings.delayMaxSeconds)
            );
        if (delaySec > 0) {
          await this.runCooldown(serial, delaySec, signal);
        } else {
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
      }

      this.updateState(serial, {
        status: 'idle',
        stage: signal.aborted ? 'Parado pelo operador' : 'Concluído',
        accountStartedAt: null,
        cooldownRemainingSec: 0,
        humanPrompt: null
      });
    } finally {
      if (pool) {
        pool.serials.delete(serial);
        if (pool.serials.size === 0) {
          this.batchPools.delete(pool.id);
        } else {
          this.notifyBatchPool(pool);
        }
      }
      const latestSettings = this.repo.getSettings();
      if (touchedNetwork && initialPreset.restoreWifiOnFinish && latestSettings.restoreWifiOnFinish) {
        try {
          this.pushLog(serial, 'Restaurando Wi-Fi do celular...', 'info');
          if (this.customRestoreWifi) {
            await this.customRestoreWifi(serial);
          } else {
            await restoreWifi(this.adbHost.forDevice(serial));
          }
        } catch {
          // best effort
        }
      }
      await this.turnDeviceScreenOff(serial);
    }
  }

  private async turnDeviceScreenOff(serial: string): Promise<void> {
    if (this.customRunner && !this.customTurnScreenOff) return;
    try {
      this.pushLog(serial, 'Desligando a tela do celular (fluxo finalizado).', 'info');
      if (this.customTurnScreenOff) {
        await this.customTurnScreenOff(serial);
      } else {
        await this.adbHost.forDevice(serial).turnScreenOff();
      }
    } catch {
      // best effort
    }
  }

  private publishChallenge(serial: string, event: ChallengeUpdate | null): void {
    const current = this.getOrCreateRuntime(serial).state;
    if (!event) {
      this.updateState(serial, { challenge: null, humanPrompt: null });
      return;
    }
    if (event.phase === 'resumed') {
      this.updateState(serial, {
        status: 'running_outlook',
        stage: event.detail,
        challenge: null,
        humanPrompt: null
      });
      return;
    }
    this.updateState(serial, {
      status: 'waiting_human',
      stage: event.detail,
      challenge: {
        phase: event.phase,
        kind: 'press_hold',
        detail: event.detail,
        trace: event.trace ?? current.challenge?.trace ?? ''
      }
    });
  }

  private async awaitHumanDecision(
    serial: string,
    deviceLabel: string,
    persona: PersonaData,
    recovery: PequiRecoveryAccount,
    req: { reason: string; instructions: string[] },
    signal: AbortSignal
  ): Promise<HumanActionDecision> {
    if (signal.aborted) return 'stop';

    const rt = this.getOrCreateRuntime(serial);
    const prompt: HumanInterventionRequest = {
      id: `human_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
      serial,
      deviceLabel,
      reason: req.reason,
      instructions: req.instructions,
      accountPreview: {
        outlookEmail: persona.outlookEmail,
        outlookPassword: persona.outlookPassword,
        fbPassword: persona.fbPassword,
        fullName: persona.fullName,
        birthDateBr: persona.birthDateBr,
        recoveryEmail: recovery.email
      },
      requestedAt: new Date().toISOString()
    };

    this.updateState(serial, {
      status: 'waiting_human',
      stage: req.reason,
      humanPrompt: prompt
    });
    this.emit('humanAlert', prompt);

    return new Promise<HumanActionDecision>((resolve) => {
      const onAbort = () => {
        rt.humanResolver = null;
        resolve('stop');
      };
      signal.addEventListener('abort', onAbort, { once: true });
      rt.humanResolver = (decision) => {
        signal.removeEventListener('abort', onAbort);
        resolve(decision);
      };
    });
  }

  private buildPersonaFromAccount(acc: AccountRecord): PersonaData {
    const fallback = generatePersona();
    const inferredFirstFromEmail = acc.outlookEmail
      .split('@')[0]
      .replace(/[0-9._-]+/g, ' ')
      .trim()
      .split(/\s+/)[0];
    const validInferredFirst = isKnownFirstName(inferredFirstFromEmail)
      ? inferredFirstFromEmail.charAt(0).toUpperCase() + inferredFirstFromEmail.slice(1).toLowerCase()
      : '';
    const firstName = acc.firstName?.trim() || validInferredFirst || fallback.firstName;
    const lastName = acc.lastName?.trim() || fallback.lastName;
    const gender: 'M' | 'F' =
      acc.gender === 'M' || acc.gender === 'F'
        ? acc.gender
        : inferGenderFromFirstName(firstName);
    let birthDay = fallback.birthDay;
    let birthMonth = fallback.birthMonth;
    let birthYear = fallback.birthYear;
    let birthDateBr = fallback.birthDateBr;

    const m = (acc.birthDateBr || '').match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (m) {
      birthDay = Number(m[1]);
      birthMonth = Number(m[2]);
      birthYear = Number(m[3]);
      birthDateBr = acc.birthDateBr;
    }

    const months = [
      'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
      'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'
    ];

    return {
      ...fallback,
      firstName,
      lastName,
      fullName: `${firstName} ${lastName}`,
      gender,
      genderLabelPt: gender === 'M' ? 'Masculino' : 'Feminino',
      birthDay,
      birthMonth,
      birthMonthNamePt: months[(birthMonth - 1 + 12) % 12] || fallback.birthMonthNamePt,
      birthYear,
      birthDateIso: `${birthYear}-${String(birthMonth).padStart(2, '0')}-${String(birthDay).padStart(2, '0')}`,
      birthDateBr,
      outlookLocal: acc.outlookEmail.split('@')[0] || fallback.outlookLocal,
      outlookEmail: acc.outlookEmail,
      outlookPassword: acc.outlookPassword,
      fbPassword: acc.fbPassword || fallback.fbPassword
    };
  }

  private async executeSingleResume(
    serial: string,
    acc: AccountRecord,
    preset: WorkflowPreset,
    signal: AbortSignal
  ): Promise<boolean> {
    const rt = this.getOrCreateRuntime(serial);
    const settings = this.repo.getSettings();
    const persona = this.buildPersonaFromAccount(acc);
    const deviceLabel = this.repo.getDeviceAlias(serial);
    const startedAtMs = Date.now();
    let latestIp: PublicIpInfo = { ipv4: acc.ipV4 || '', ipv6: acc.ipV6 || '' };
    const recovery: PequiRecoveryAccount = {
      email: acc.recoveryEmail || '',
      password: acc.recoveryPassword || ''
    };

    try {
      const runner =
        this.customRunner ?? ((inp: SingleAccountRunInput) => this.executeRealPresetPipeline(inp));

      const result = await runner({
        serial,
        settings,
        preset,
        persona,
        existingAccount: acc,
        signal,
        onStep: (stepIndex, totalSteps, stage, phase = 'running_facebook') => {
          this.updateState(serial, {
            currentStepIndex: stepIndex,
            totalSteps,
            status: phase,
            stage
          });
        },
        onLog: (msg, level = 'info') => this.pushLog(serial, msg, level),
        onIpResolved: (ip) => {
          latestIp = ip;
          this.updateState(serial, { currentIpV4: ip.ipv4, currentIpV6: ip.ipv6 });
          this.repo.upsertDevice({ serial, lastIpV4: ip.ipv4, lastIpV6: ip.ipv6 });
        },
        onRecoveryResolved: () => {},
        onOutlookCompleted: () => {},
        requestHumanAction: (req) =>
          this.awaitHumanDecision(serial, deviceLabel, persona, recovery, req, signal)
      });

      if (result.aborted || signal.aborted || !result.completed) {
        this.pushLog(serial, `Retomada de ${acc.outlookEmail} não concluída.`, 'warn');
        return false;
      }

      const durationSeconds =
        (acc.durationSeconds || 0) + Math.max(1, Math.round((Date.now() - startedAtMs) / 1000));

      const updated = this.repo.saveAccount({
        id: acc.id,
        provider: 'outlook_fb',
        outlookEmail: acc.outlookEmail,
        outlookPassword: acc.outlookPassword,
        recoveryEmail: acc.recoveryEmail,
        recoveryPassword: acc.recoveryPassword,
        fbEmail: result.fbEmail || acc.outlookEmail,
        fbPassword: result.fbPassword || persona.fbPassword,
        fb2fa: result.fb2fa || '',
        presetName: preset.name,
        firstName: persona.firstName,
        lastName: persona.lastName,
        gender: persona.gender,
        birthDateBr: persona.birthDateBr,
        ipV4: result.ip.ipv4 || latestIp.ipv4,
        ipV6: result.ip.ipv6 || latestIp.ipv6,
        deviceSerial: serial,
        deviceAlias: deviceLabel,
        durationSeconds,
        status: result.fb2fa ? 'ready_wait_24h' : 'created_no_2fa',
        createdAt: acc.createdAt,
        notes: 'Facebook + 2FA concluído a partir de Outlook salvo'
      });

      if (result.ip.ipv4 || result.ip.ipv6) {
        this.repo.recordUsedIp({
          ipv4: result.ip.ipv4,
          ipv6: result.ip.ipv6,
          deviceSerial: serial
        });
      }

      this.emit('accountCreated', updated);
      this.updateState(serial, {
        createdInRun: rt.state.createdInRun + 1,
        createdToday: this.repo.countAccountsToday(serial),
        accountStartedAt: null,
        lastAccountDurationSec: durationSeconds,
        avgAccountDurationSec: this.repo.getDeviceAvgDurationSec(serial),
        stage: `FB + 2FA salvo: ${updated.outlookEmail}`
      });
      this.pushLog(
        serial,
        `Facebook + 2FA concluído para ${updated.outlookEmail}!`,
        'success'
      );
      return true;
    } catch (err: unknown) {
      const msg = (err as Error)?.message || 'Erro ao retomar conta';
      this.updateState(serial, {
        status: 'error',
        accountStartedAt: null,
        lastError: msg,
        stage: `Erro: ${msg.slice(0, 80)}`,
        humanPrompt: null
      });
      this.pushLog(serial, `Erro na retomada: ${msg}`, 'error');
      return false;
    }
  }

  /**
   * Envolve o pipeline real fechando navegador/Facebook antes do Modo Avião (cobre
   * paradas/travamentos anteriores) e ao final de cada conta (sucesso, pulo ou erro).
   */
  private async executeRealPresetPipeline(
    input: SingleAccountRunInput
  ): Promise<SingleAccountRunOutput> {
    const adb = this.adbHost.forDevice(input.serial);
    const extraPkgs = input.settings.preferredBrowser?.trim()
      ? [input.settings.preferredBrowser.trim()]
      : [];
    const closeSession = async (when: string) => {
      try {
        await closeBrowserSession(adb, extraPkgs);
        input.onLog(`Navegador e Facebook fechados (${when}).`, 'info');
      } catch (err: unknown) {
        input.onLog(`Falha ao fechar navegador (${when}): ${(err as Error)?.message ?? err}`, 'warn');
      }
    };

    await adb.wakeScreen(input.signal);
    await closeSession('início do ciclo, antes do Modo Avião');
    try {
      return await this.executeRealPresetPipelineInner(input);
    } finally {
      if (!input.signal.aborted) {
        await closeSession('fim da conta');
      }
    }
  }

  private async executeRealPresetPipelineInner(
    input: SingleAccountRunInput
  ): Promise<SingleAccountRunOutput> {
    const {
      serial,
      settings,
      preset,
      persona,
      signal,
      onStep,
      onLog,
      onIpResolved,
      onRecoveryResolved,
      onOutlookCompleted,
      requestHumanAction
    } = input;

    const adb = this.adbHost.forDevice(serial);
    const stepKeys = computePresetStepKeys(preset, settings.skipNetworkRotation);
    const total = Math.max(1, stepKeys.length);
    const stepNum = (key: string) => Math.max(1, stepKeys.indexOf(key) + 1);
    const savedDev = this.repo.getSavedDevices().find((d) => d.serial === serial);
    const rtState = this.workers.get(serial)?.state;
    const knownPreviousIp: PublicIpInfo = {
      ipv4: rtState?.currentIpV4 || savedDev?.lastIpV4 || '',
      ipv6: rtState?.currentIpV6 || savedDev?.lastIpV6 || ''
    };

    // 1. Rede 4G (entra em Modo Avião imediatamente ao iniciar a conta)
    let ip: PublicIpInfo = { ipv4: '', ipv6: '' };
    if (preset.rotateNetwork && !settings.skipNetworkRotation) {
      onStep(stepNum('network'), total, 'Rotacionando IP 4G (Modo Avião)', 'preparing_network');
      ip = await rotateIp4G(adb, {
        airplaneSeconds: settings.airplaneWaitSeconds,
        maxAttempts: settings.maxIpAttempts,
        knownPreviousIp,
        isIpUsed: (v4, v6) => this.repo.isIpUsed(v4, v6),
        onLog: (m) => onLog(m, 'info'),
        signal
      });
      onIpResolved(ip);
      // Garante que o keyguard da MIUI não voltou durante os 18s de Modo Avião (#09)
      await adb.wakeScreen(signal);
    } else {
      onLog('Rotação de IP 4G pulada (preset ou modo teste).', 'warn');
    }

    const preferredPkg = settings.preferredBrowser?.trim() || '';
    const cachedBrowser =
      savedDev?.browserPackage && (!preferredPkg || preferredPkg === savedDev.browserPackage)
        ? { pkg: savedDev.browserPackage, name: savedDev.browserName || savedDev.browserPackage }
        : null;
    const browser = cachedBrowser ?? (await detectBrowser(adb, settings.preferredBrowser));
    if (!cachedBrowser) {
      this.repo.upsertDevice({ serial, browserPackage: browser.pkg, browserName: browser.name });
    }
    onLog(`Navegador selecionado: ${browser.name} (${browser.pkg})`);

    // Cria e-mail Pequi em paralelo com a limpeza do navegador para economizar ~3–4s por conta
    const pequiForNew =
      !input.existingAccount && preset.createOutlook
        ? new PequiClient({
            baseUrl: settings.pequiBaseUrl,
            username: settings.pequiUsername,
            password: settings.pequiPassword,
            token: settings.pequiToken
          })
        : null;
    const pendingRecoveryPromise: Promise<PequiRecoveryAccount> | null = pequiForNew
      ? pequiForNew.createCustomEmail(persona.recoveryLocal)
      : null;
    // Evita unhandledRejection caso resetBrowser falhe ou aborte antes do await
    pendingRecoveryPromise?.catch(() => {});

    // 2. Reset navegador
    if (preset.resetBrowser) {
      onStep(stepNum('browser'), total, `Limpando navegador (${browser.name})`, 'preparing_network');
      onLog(`Limpando dados do navegador ${browser.name}...`);
      await resetBrowser(adb, browser.pkg, signal);
    }

    // 3. Outlook (novo cadastro OU login em conta existente na retomada)
    let recovery: PequiRecoveryAccount = {
      email: input.existingAccount?.recoveryEmail || '',
      password: input.existingAccount?.recoveryPassword || ''
    };
    if (input.existingAccount) {
      const idx = stepNum('outlook');
      onStep(idx, total, `Entrando no Outlook (${persona.outlookEmail})`, 'running_outlook');
      const pequi =
        settings.pequiUsername && settings.pequiPassword
          ? new PequiClient({
              baseUrl: settings.pequiBaseUrl,
              username: settings.pequiUsername,
              password: settings.pequiPassword,
              token: settings.pequiToken
            })
          : undefined;

      const loginRes = await runOutlookLoginFlow({
        adb,
        browserPkg: browser.pkg,
        outlookEmail: persona.outlookEmail,
        outlookPassword: persona.outlookPassword,
        recoveryEmail: recovery.email,
        recoveryPassword: recovery.password,
        pequi,
        autoSkipOnIntervention: input.autoSkipOnIntervention,
        signal,
        onLog,
        onStage: (s) => onStep(idx, total, `Login Outlook: ${s}`, 'running_outlook'),
        onChallenge: (event) => this.publishChallenge(serial, event),
        requestHumanAction
      });

      if (loginRes.attachedRecovery) {
        recovery = loginRes.attachedRecovery;
        if (pequi?.token && pequi.token !== settings.pequiToken) {
          this.repo.saveSettings({ pequiToken: pequi.token });
        }
        onRecoveryResolved(recovery);
      }

      if (loginRes.aborted || !loginRes.completed) {
        return {
          completed: false,
          aborted: loginRes.aborted,
          skipReason: loginRes.skipReason,
          ip,
          recovery
        };
      }
    } else if (preset.createOutlook) {
      const idx = stepNum('outlook');
      onStep(idx, total, 'Criando e-mail de recuperação (Portal Pequi)', 'running_outlook');
      const pequi =
        pequiForNew ??
        new PequiClient({
          baseUrl: settings.pequiBaseUrl,
          username: settings.pequiUsername,
          password: settings.pequiPassword,
          token: settings.pequiToken
        });
      recovery = pendingRecoveryPromise
        ? await pendingRecoveryPromise
        : await pequi.createCustomEmail(persona.recoveryLocal);
      if (pequi.token && pequi.token !== settings.pequiToken) {
        this.repo.saveSettings({ pequiToken: pequi.token });
      }
      onRecoveryResolved(recovery);
      onLog(`E-mail de recuperação criado: ${recovery.email}`);

      const outlookRes = await runOutlookFlow({
        adb,
        browserPkg: browser.pkg,
        persona,
        recovery,
        pequi,
        signal,
        onLog,
        onStage: (s) => onStep(idx, total, `Outlook: ${s}`, 'running_outlook'),
        onChallenge: (event) => this.publishChallenge(serial, event),
        requestHumanAction
      });

      if (outlookRes.aborted || !outlookRes.completed) {
        return {
          completed: false,
          aborted: outlookRes.aborted,
          ip,
          recovery
        };
      }

      // Checkpoint imediato: garante que o Outlook criado nunca se perca se o Facebook falhar/for parado
      if (preset.createFacebook) {
        onOutlookCompleted({ ip, recovery });
      }
    }

    // 4-7. Facebook (Cookies + Cadastro + Aquecimento + 2FA)
    if (preset.createFacebook) {
      const pequiForFb =
        settings.pequiUsername && settings.pequiPassword
          ? new PequiClient({
              baseUrl: settings.pequiBaseUrl,
              username: settings.pequiUsername,
              password: settings.pequiPassword,
              token: settings.pequiToken
            })
          : undefined;
      let currentPhaseKey = preset.collectCookies ? 'cookies' : 'facebook';
      const fbRes = await runFacebookFlow({
        adb,
        browserPkg: browser.pkg,
        persona,
        recoveryEmail: recovery.email,
        recoveryPassword: recovery.password,
        pequi: pequiForFb,
        collectCookies: preset.collectCookies,
        warmupFacebook: preset.warmupFacebook,
        warmupMinSeconds: preset.warmupMinSeconds,
        warmupMaxSeconds: preset.warmupMaxSeconds,
        enable2fa: preset.enable2fa,
        autoSkipOnIntervention: input.autoSkipOnIntervention,
        signal,
        onLog,
        onPhaseChange: (phase) => {
          currentPhaseKey = phase;
        },
        onStage: (s) => onStep(stepNum(currentPhaseKey), total, s, 'running_facebook'),
        requestHumanAction
      });

      return {
        completed: fbRes.completed,
        aborted: fbRes.aborted,
        skipReason: fbRes.skipReason,
        ip,
        recovery,
        fbEmail: fbRes.fbEmail,
        fbPassword: fbRes.fbPassword,
        fb2fa: fbRes.totpSecret
      };
    }

    return {
      completed: true,
      ip,
      recovery
    };
  }
}
