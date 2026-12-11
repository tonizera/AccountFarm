import React, { useEffect, useMemo, useState } from 'react';
import type {
  DashboardSummary,
  DeviceRecord,
  DeviceWorkerState,
  HumanActionDecision,
  PublicAppSettings,
  WorkerLogEntry,
  WorkerMode,
  WorkerSource,
  WorkflowPreset
} from '../../shared/types';

interface OperationPageProps {
  summary: DashboardSummary | null;
  devices: DeviceRecord[];
  workers: Record<string, DeviceWorkerState>;
  logs: WorkerLogEntry[];
  presets: WorkflowPreset[];
  settings: PublicAppSettings | null;
  onScanDevices: () => Promise<void>;
  onOpenSettings: () => void;
  onOpenPresets: () => void;
  onOpenAccounts: () => void;
}

const STATUS_LABEL: Record<DeviceWorkerState['status'], string> = {
  idle: 'Ocioso',
  preparing_network: 'Rede 4G / Preparo',
  running_outlook: 'Criando Outlook',
  running_facebook: 'Facebook / 2FA',
  waiting_human: 'AGUARDANDO HUMANO',
  cooldown: 'Intervalo',
  paused: 'Pausado',
  stopping: 'Parando...',
  error: 'Erro'
};

const CHALLENGE_PHASE_LABEL: Record<NonNullable<DeviceWorkerState['challenge']>['phase'], string> = {
  detected: 'Detectado',
  operator: 'Com o operador',
  validating: 'Conferindo a tela',
  failed: 'Ainda na tela',
  resumed: 'Retomado'
};

function badgeClass(status: DeviceWorkerState['status']): string {
  if (status === 'waiting_human') return 'badge badge-human';
  if (
    status === 'preparing_network' ||
    status === 'running_outlook' ||
    status === 'running_facebook' ||
    status === 'cooldown'
  ) {
    return 'badge badge-running';
  }
  if (status === 'error') return 'badge badge-danger';
  return 'badge';
}

function formatDuration(sec: number | null | undefined): string {
  if (!sec || sec <= 0) return '-';
  const total = Math.round(sec);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m ${String(secs).padStart(2, '0')}s`;
  return `${secs}s`;
}

function formatClock(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export const OperationPage: React.FC<OperationPageProps> = ({
  summary,
  devices,
  workers,
  logs,
  presets,
  settings,
  onScanDevices,
  onOpenSettings,
  onOpenPresets,
  onOpenAccounts
}) => {
  const [mode, setMode] = useState<WorkerMode>(settings?.defaultMode ?? 'continuous');
  const [source, setSource] = useState<WorkerSource>('new');
  const [batchCount, setBatchCount] = useState<number>(settings?.defaultBatchCount ?? 5);
  const [selectedPresetId, setSelectedPresetId] = useState<string>(
    settings?.defaultPresetId ?? presets[0]?.id ?? ''
  );
  const [selectedSerials, setSelectedSerials] = useState<string[]>([]);
  const [quickPickCount, setQuickPickCount] = useState<number>(2);
  const [expandedLogs, setExpandedLogs] = useState<Record<string, boolean>>({});
  const [feedback, setFeedback] = useState('');
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const onlineDevices = useMemo(() => devices.filter((d) => d.online), [devices]);

  const hasActiveTimers = useMemo(
    () => Object.values(workers).some((w) => Boolean(w.accountStartedAt)),
    [workers]
  );

  useEffect(() => {
    if (!hasActiveTimers) return;
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [hasActiveTimers]);

  useEffect(() => {
    if (!selectedPresetId && presets.length > 0) {
      setSelectedPresetId(settings?.defaultPresetId || presets[0].id);
    }
  }, [presets, settings, selectedPresetId]);

  // Mantém apenas seriais online na seleção; se nenhum estiver marcado e só existir 1 online, seleciona ele
  useEffect(() => {
    const onlineSet = new Set(onlineDevices.map((d) => d.serial));
    setSelectedSerials((prev) => {
      const cleaned = prev.filter((s) => onlineSet.has(s));
      if (cleaned.length === 0 && onlineDevices.length === 1) {
        return [onlineDevices[0].serial];
      }
      return cleaned;
    });
  }, [onlineDevices]);

  const activePreset = useMemo(
    () => presets.find((p) => p.id === selectedPresetId) ?? presets[0] ?? null,
    [presets, selectedPresetId]
  );

  const humanPrompts = useMemo(
    () =>
      Object.values(workers)
        .filter((w) => w.status === 'waiting_human' && w.humanPrompt)
        .map((w) => w.humanPrompt!),
    [workers]
  );

  const hasCaptchaPrompt = useMemo(
    () =>
      humanPrompts.some((p) =>
        /(captcha|desafio|checkpoint|verifica[cç][aã]o humana)/i.test(p.reason)
      ),
    [humanPrompts]
  );

  const activeWorkersCount = useMemo(
    () =>
      Object.values(workers).filter(
        (w) => w.status !== 'idle' && w.status !== 'error' && w.status !== 'stopping'
      ).length,
    [workers]
  );

  const activeBatchInfo = useMemo(() => {
    const runningBatch = Object.values(workers).find(
      (w) =>
        w.mode === 'batch' &&
        w.batchTarget &&
        w.status !== 'idle' &&
        w.status !== 'error'
    );
    if (!runningBatch || !runningBatch.batchTarget) return null;
    const completed = runningBatch.batchCompleted ?? runningBatch.createdInRun;
    return {
      completed,
      target: runningBatch.batchTarget,
      pct: Math.min(100, Math.round((completed / runningBatch.batchTarget) * 100))
    };
  }, [workers]);

  const createdToday = summary?.createdToday ?? 0;
  const pendingQueueCount = summary?.pendingOutlookQueueCount ?? 0;
  const dailyGoal = settings?.dailyGoal ?? summary?.dailyGoal ?? 0;
  const goalPct = dailyGoal > 0 ? Math.min(100, Math.round((createdToday / dailyGoal) * 100)) : 0;

  const toggleSelect = (serial: string) => {
    setSelectedSerials((prev) =>
      prev.includes(serial) ? prev.filter((s) => s !== serial) : [...prev, serial]
    );
  };

  const handleSelectAll = () => {
    setSelectedSerials(onlineDevices.map((d) => d.serial));
  };

  const handleClearSelection = () => {
    setSelectedSerials([]);
  };

  const handlePickN = () => {
    const n = Math.max(1, Math.min(onlineDevices.length, Number(quickPickCount) || 1));
    // Prioriza dispositivos ociosos primeiro
    const sorted = [...onlineDevices].sort((a, b) => {
      const aIdle = (workers[a.serial]?.status ?? 'idle') === 'idle' ? 0 : 1;
      const bIdle = (workers[b.serial]?.status ?? 'idle') === 'idle' ? 0 : 1;
      return aIdle - bIdle;
    });
    setSelectedSerials(sorted.slice(0, n).map((d) => d.serial));
  };

  const handleStartDevice = async (serial: string) => {
    setFeedback('');
    if (source === 'outlook_queue' && pendingQueueCount === 0) {
      setFeedback('A fila de Outlooks está vazia. Importe uma lista em "Contas" antes de iniciar.');
      return;
    }
    await window.accountFarm.startWorker({
      serial,
      mode,
      source,
      batchTarget: mode === 'batch' ? Math.max(1, batchCount) : undefined,
      presetId: activePreset?.id
    });
  };

  const handleStartSelected = async () => {
    setFeedback('');
    if (selectedSerials.length === 0) {
      setFeedback('Marque pelo menos 1 celular para iniciar.');
      return;
    }
    if (source === 'outlook_queue' && pendingQueueCount === 0) {
      setFeedback('A fila de Outlooks está vazia. Importe uma lista em "Contas" antes de iniciar.');
      return;
    }
    const res = await window.accountFarm.startSelectedWorkers({
      serials: selectedSerials,
      mode,
      source,
      batchTarget: mode === 'batch' ? Math.max(1, batchCount) : undefined,
      presetId: activePreset?.id
    });
    setFeedback(
      `Operação iniciada em ${res.started} celular(es) — ${
        mode === 'batch' ? `Fazer ${Math.max(1, batchCount)} conta(s)` : 'Modo Contínuo (livre)'
      } · ${
        source === 'outlook_queue' ? `Fila de Outlooks (${pendingQueueCount} na fila)` : 'Outlooks novos'
      } · Preset "${activePreset?.name ?? ''}".`
    );
  };

  const handleHumanDecision = async (serial: string, decision: HumanActionDecision) => {
    await window.accountFarm.resolveHumanAction(serial, decision);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="page-header">
        <div>
          <h1 className="page-title">Operação Multi-Celular</h1>
          <p className="page-subtitle">
            Escolha o preset, selecione exatamente quantos e quais celulares quer rodar e acompanhe
            em tempo real.
          </p>
        </div>
        <button className="btn" onClick={onScanDevices}>
          Escanear USB
        </button>
      </div>

      {/* Barra de controle: Preset + Modo + Seleção de N celulares */}
      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: '1 1 280px' }}>
            <span style={{ fontSize: 12, color: 'var(--text-secondary)', fontWeight: 700 }}>
              PRESET:
            </span>
            <select
              className="select"
              style={{ flex: 1 }}
              value={activePreset?.id ?? ''}
              onChange={(e) => setSelectedPresetId(e.target.value)}
            >
              {presets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <button className="btn btn-sm" onClick={onOpenPresets}>
              Ver Passo a Passo
            </button>
          </div>

          <select
            className="select"
            value={source}
            onChange={(e) => setSource(e.target.value as WorkerSource)}
            title="Origem das contas Outlook"
          >
            <option value="new">Criar Outlooks do Zero</option>
            <option value="outlook_queue">
              Usar Fila de Outlooks ({pendingQueueCount} na fila · Auto-Pulo)
            </option>
          </select>

          {source === 'outlook_queue' && (
            <button className="btn btn-sm" onClick={onOpenAccounts}>
              Importar Lista
            </button>
          )}

          <select
            className="select"
            value={mode}
            onChange={(e) => setMode(e.target.value as WorkerMode)}
            title="Modo de execução"
          >
            <option value="continuous">Modo Contínuo (livre, sem limite de meta)</option>
            <option value="batch">Fazer N Contas (para ao acabar)</option>
          </select>

          {mode === 'batch' && (
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: 12, color: 'var(--text-secondary)', fontWeight: 700 }}>
                QTD:
              </span>
              <input
                type="number"
                min={1}
                max={1000}
                className="input"
                style={{ width: 82 }}
                value={batchCount}
                onChange={(e) => setBatchCount(Math.max(1, Number(e.target.value) || 1))}
                title="Total de contas para fazer até parar"
              />
              <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>contas</span>
            </div>
          )}
        </div>

        {/* Resumo visual das etapas do preset ativo */}
        {activePreset && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', fontSize: 12 }}>
            <span style={{ color: 'var(--text-muted)' }}>Etapas ativas:</span>
            {activePreset.rotateNetwork && <span className="badge">1. IP 4G</span>}
            {activePreset.resetBrowser && <span className="badge">2. Reset Nav</span>}
            {source === 'outlook_queue' ? (
              <span className="badge badge-running">3. Login Outlook da Fila (+ Auto-Pequi)</span>
            ) : (
              activePreset.createOutlook && <span className="badge badge-running">3. Outlook</span>
            )}
            {activePreset.collectCookies && <span className="badge">4. Cookies G1</span>}
            {(source === 'outlook_queue' || activePreset.createFacebook) && (
              <span className="badge badge-running">5. Facebook</span>
            )}
            {activePreset.warmupFacebook && <span className="badge">6. Aquecimento</span>}
            {activePreset.enable2fa && <span className="badge badge-online">7. 2FA Local</span>}
            {source === 'outlook_queue' && (
              <span className="badge badge-human">Auto-Pulo Ativo (bloqueio / FB existente)</span>
            )}
            {activeBatchInfo && (
              <span className="badge badge-online" style={{ marginLeft: 'auto' }}>
                Progresso da Rodada: {activeBatchInfo.completed} / {activeBatchInfo.target} contas (
                {activeBatchInfo.pct}%)
              </span>
            )}
          </div>
        )}

        {/* Barra de seleção flexível (para 10+ dispositivos) */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 10,
            flexWrap: 'wrap',
            paddingTop: 10,
            borderTop: '1px solid var(--border)'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 12.5, fontWeight: 700 }}>
              Selecionados: <span style={{ color: '#60a5fa' }}>{selectedSerials.length}</span> /{' '}
              {onlineDevices.length}
            </span>
            <button
              className="btn btn-sm"
              disabled={onlineDevices.length === 0}
              onClick={handleSelectAll}
            >
              Selecionar Todos
            </button>
            <button
              className="btn btn-sm"
              disabled={selectedSerials.length === 0}
              onClick={handleClearSelection}
            >
              Limpar
            </button>
            {onlineDevices.length > 2 && (
              <div
                style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
                title="Selecionar rapidamente N celulares USB ociosos"
              >
                <input
                  type="number"
                  min={1}
                  max={onlineDevices.length}
                  className="input"
                  style={{ width: 64, padding: '5px 8px' }}
                  value={Math.min(quickPickCount, onlineDevices.length)}
                  onChange={(e) =>
                    setQuickPickCount(
                      Math.max(1, Math.min(onlineDevices.length, Number(e.target.value) || 1))
                    )
                  }
                />
                <button className="btn btn-sm" onClick={handlePickN}>
                  Marcar {Math.min(quickPickCount, onlineDevices.length)} cel.
                </button>
              </div>
            )}
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              className="btn btn-primary"
              disabled={selectedSerials.length === 0}
              onClick={handleStartSelected}
            >
              Iniciar Selecionados ({selectedSerials.length})
            </button>

            <button
              className="btn btn-warning btn-sm"
              disabled={selectedSerials.length === 0}
              onClick={() => window.accountFarm.pauseSelectedWorkers(selectedSerials)}
            >
              Pausar Selecionados
            </button>

            <button
              className="btn btn-danger btn-sm"
              disabled={selectedSerials.length === 0}
              onClick={() => window.accountFarm.stopSelectedWorkers(selectedSerials)}
            >
              Parar Selecionados
            </button>

            <button
              className="btn btn-sm"
              disabled={activeWorkersCount === 0}
              onClick={() => window.accountFarm.stopAllWorkers()}
            >
              Parar Todos
            </button>
          </div>
        </div>
      </div>

      {settings && !settings.hasPequiPassword && activePreset?.createOutlook && (
        <div
          className="card"
          style={{
            borderColor: 'rgba(239, 68, 68, 0.5)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12
          }}
        >
          <div>
            <strong>Portal Pequi ainda não configurado.</strong>
            <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
              Configure seu login do Portal Pequi para criar os e-mails de recuperação e receber os
              códigos automaticamente.
            </div>
          </div>
          <button className="btn btn-primary" onClick={onOpenSettings}>
            Configurar Portal Pequi
          </button>
        </div>
      )}

      {feedback && <div className="toast toast-ok">{feedback}</div>}

      {/* KPIs */}
      <div className="kpi-grid">
        <div className="card">
          <div className="kpi-label">Criadas Hoje / Meta</div>
          <div className="kpi-value">
            {createdToday}{' '}
            <span style={{ fontSize: 14, color: 'var(--text-secondary)', fontWeight: 600 }}>
              / {dailyGoal > 0 ? dailyGoal : '∞'}
            </span>
          </div>
          {dailyGoal > 0 && (
            <div className="progress-track">
              <div className="progress-fill" style={{ width: `${goalPct}%` }} />
            </div>
          )}
        </div>

        <div className="card">
          <div className="kpi-label">Celulares USB Online</div>
          <div
            className="kpi-value"
            style={{ color: onlineDevices.length > 0 ? '#4ade80' : undefined }}
          >
            {onlineDevices.length}
          </div>
        </div>

        <div className="card">
          <div className="kpi-label">Workers Ativos</div>
          <div
            className="kpi-value"
            style={{ color: activeWorkersCount > 0 ? '#60a5fa' : undefined }}
          >
            {activeWorkersCount}
          </div>
        </div>

        <div className="card">
          <div className="kpi-label">Ritmo &amp; Média (Hoje)</div>
          <div className="kpi-value" style={{ fontSize: 21, color: summary?.accountsPerHour ? '#38bdf8' : undefined }}>
            {summary?.accountsPerHour
              ? `${summary.accountsPerHour.toFixed(1).replace('.', ',')} contas/h`
              : '-'}
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 4 }}>
            {summary?.avgIntervalBetweenAccountsSec
              ? `1 conta a cada ${formatDuration(summary.avgIntervalBetweenAccountsSec)}`
              : 'Aguardando contas hoje'}
            {summary?.avgAccountDurationSec
              ? ` · Criação: ${formatDuration(summary.avgAccountDurationSec)}`
              : ''}
          </div>
        </div>

        <div className="card">
          <div className="kpi-label">
            {hasCaptchaPrompt ? 'Aguardando Humano (CAPTCHA)' : 'Aguardando Humano'}
          </div>
          <div
            className="kpi-value"
            style={{ color: humanPrompts.length > 0 ? '#fbbf24' : undefined }}
          >
            {humanPrompts.length}
          </div>
        </div>
      </div>

      {/* Alertas prioritários de CAPTCHA */}
      {humanPrompts.map((prompt) => (
        <div key={prompt.id} className="human-alert-box">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
            <div>
              <span className="badge badge-human" style={{ marginRight: 8 }}>
                {/(captcha|desafio|checkpoint|verifica[cç][aã]o humana)/i.test(prompt.reason)
                  ? 'CAPTCHA / DESAFIO'
                  : 'ATENÇÃO MANUAL'}
              </span>
              <strong>
                {prompt.deviceLabel} ({prompt.serial}) — {prompt.reason}
              </strong>
            </div>
            <button
              className="btn btn-sm"
              onClick={() => window.accountFarm.launchScrcpy(prompt.serial)}
            >
              Abrir Tela (scrcpy)
            </button>
          </div>

          <div style={{ fontSize: 12.5, color: '#fde68a' }}>
            {prompt.instructions.map((line, idx) => (
              <div key={idx}>• {line}</div>
            ))}
          </div>
          {workers[prompt.serial]?.challenge && (
            <div style={{ fontSize: 12.5 }}>
              <strong>
                {CHALLENGE_PHASE_LABEL[workers[prompt.serial].challenge!.phase]}
              </strong>
              {' — '}
              {workers[prompt.serial].challenge!.detail}
              {workers[prompt.serial].challenge!.trace ? (
                <div className="mono" style={{ marginTop: 4, color: '#fde68a' }}>
                  {workers[prompt.serial].challenge!.trace}
                </div>
              ) : null}
            </div>
          )}

          <div
            className="mono"
            style={{
              fontSize: 12,
              background: 'rgba(0,0,0,0.28)',
              padding: '8px 10px',
              borderRadius: 7,
              display: 'flex',
              gap: 16,
              flexWrap: 'wrap'
            }}
          >
            <span>E-mail: {prompt.accountPreview.outlookEmail}</span>
            <span>Senha Outlook: {prompt.accountPreview.outlookPassword}</span>
            {prompt.accountPreview.fbPassword && (
              <span>Senha FB: {prompt.accountPreview.fbPassword}</span>
            )}
            <span>Nome: {prompt.accountPreview.fullName}</span>
            <span>Nasc: {prompt.accountPreview.birthDateBr}</span>
            {prompt.accountPreview.recoveryEmail && (
              <span>Rec: {prompt.accountPreview.recoveryEmail}</span>
            )}
          </div>

          <div style={{ display: 'flex', gap: 8 }}>
            <button
              className="btn btn-success"
              onClick={() => handleHumanDecision(prompt.serial, 'continue')}
            >
              Já resolvi — Continuar
            </button>
            <button
              className="btn btn-warning"
              onClick={() => handleHumanDecision(prompt.serial, 'skip')}
            >
              Pular etapa / conta
            </button>
            <button
              className="btn btn-danger"
              onClick={() => handleHumanDecision(prompt.serial, 'stop')}
            >
              Parar este celular
            </button>
          </div>
        </div>
      ))}

      {/* Cards de celulares */}
      {onlineDevices.length === 0 ? (
        <div className="card" style={{ textAlign: 'center', padding: 44 }}>
          <h3 style={{ marginBottom: 8 }}>Nenhum celular Android conectado via USB</h3>
          <p style={{ color: 'var(--text-secondary)', fontSize: 13, marginBottom: 16 }}>
            Plugue um ou mais aparelhos com a Depuração USB ativada e aceite a autorização na tela
            do celular.
          </p>
          <button className="btn btn-primary" onClick={onScanDevices}>
            Escanear USB Agora
          </button>
        </div>
      ) : (
        <div className="grid-2">
          {onlineDevices.map((dev) => {
            const w = workers[dev.serial];
            const status = w?.status ?? 'idle';
            const running = status !== 'idle' && status !== 'error';
            const isSelected = selectedSerials.includes(dev.serial);
            const label = dev.alias || dev.model || dev.serial;
            const deviceLogs = logs.filter((l) => l.serial === dev.serial).slice(-40);
            const showLogs = Boolean(expandedLogs[dev.serial]);

            return (
              <div
                key={dev.serial}
                className="card"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 12,
                  borderColor:
                    status === 'waiting_human'
                      ? '#f59e0b'
                      : isSelected
                        ? 'var(--accent)'
                        : undefined
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={() => toggleSelect(dev.serial)}
                      style={{ width: 17, height: 17 }}
                    />
                    <div>
                      <div style={{ fontWeight: 800, fontSize: 15 }}>{label}</div>
                      <div className="mono" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                        {dev.serial} · {dev.browserName || 'Navegador: auto'}
                      </div>
                    </div>
                  </label>
                  <span className={badgeClass(status)}>{STATUS_LABEL[status]}</span>
                </div>

                <div
                  style={{
                    background: 'var(--bg-root)',
                    border: '1px solid var(--border)',
                    borderRadius: 8,
                    padding: '10px 12px',
                    fontSize: 12.5,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                    <div>
                      <span style={{ color: 'var(--text-secondary)' }}>Etapa: </span>
                      <strong>
                        {w && w.totalSteps > 0 && w.currentStepIndex > 0
                          ? `(${w.currentStepIndex}/${w.totalSteps}) `
                          : ''}
                        {w?.stage || 'Pronto para iniciar'}
                      </strong>
                    </div>
                  </div>
                  {w?.presetName && running && (
                    <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                      Preset: {w.presetName}
                    </div>
                  )}
                  {w?.currentEmail && (
                    <div className="mono" style={{ fontSize: 12 }}>
                      <span style={{ color: 'var(--text-secondary)' }}>Conta atual: </span>
                      {w.currentEmail}
                    </div>
                  )}
                  <div style={{ display: 'flex', gap: 14, color: 'var(--text-secondary)', fontSize: 12, flexWrap: 'wrap' }}>
                    <span>
                      {w?.batchTarget ? 'Rodada: ' : 'Ciclo: '}
                      <strong style={{ color: 'var(--text-primary)' }}>
                        {w?.batchTarget
                          ? `${w.batchCompleted ?? w.createdInRun}/${w.batchTarget}`
                          : (w?.createdInRun ?? 0)}
                      </strong>
                      {w?.batchTarget && (w.batchCompleted ?? w.createdInRun) !== w.createdInRun ? (
                        <span style={{ color: 'var(--text-muted)' }}>
                          {' '}
                          (este cel: {w.createdInRun})
                        </span>
                      ) : null}
                    </span>
                    <span>
                      Hoje: <strong style={{ color: '#4ade80' }}>{w?.createdToday ?? 0}</strong>
                    </span>
                    {w?.accountStartedAt && (
                      <span>
                        Timer:{' '}
                        <strong className="mono" style={{ color: '#38bdf8' }}>
                          {formatClock((nowMs - new Date(w.accountStartedAt).getTime()) / 1000)}
                        </strong>
                      </span>
                    )}
                    {w?.lastAccountDurationSec ? (
                      <span>
                        Última:{' '}
                        <strong style={{ color: 'var(--text-primary)' }}>
                          {formatDuration(w.lastAccountDurationSec)}
                        </strong>
                      </span>
                    ) : null}
                    {w?.avgAccountDurationSec ? (
                      <span>
                        Média:{' '}
                        <strong style={{ color: '#a7f3d0' }}>
                          {formatDuration(w.avgAccountDurationSec)}
                        </strong>
                      </span>
                    ) : null}
                    <span>
                      IP: <span className="mono">{w?.currentIpV4 || dev.lastIpV4 || '-'}</span>
                    </span>
                  </div>
                  {w?.challenge && (
                    <div style={{ color: '#fbbf24', fontSize: 12 }}>
                      Press & Hold: {CHALLENGE_PHASE_LABEL[w.challenge.phase]} — {w.challenge.detail}
                    </div>
                  )}
                  {w?.lastError && (
                    <div style={{ color: '#f87171', fontSize: 12 }}>Erro: {w.lastError}</div>
                  )}
                </div>

                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {!running && (
                    <button
                      className="btn btn-primary btn-sm"
                      onClick={() => handleStartDevice(dev.serial)}
                    >
                      Iniciar ({mode === 'batch' ? `Fazer ${batchCount}` : 'Contínuo'})
                    </button>
                  )}
                  {running && status !== 'paused' && status !== 'waiting_human' && (
                    <button
                      className="btn btn-warning btn-sm"
                      onClick={() => window.accountFarm.pauseWorker(dev.serial)}
                    >
                      Pausar
                    </button>
                  )}
                  {status === 'paused' && (
                    <button
                      className="btn btn-success btn-sm"
                      onClick={() => window.accountFarm.resumeWorker(dev.serial)}
                    >
                      Retomar
                    </button>
                  )}
                  {running && (
                    <button
                      className="btn btn-danger btn-sm"
                      onClick={() => window.accountFarm.stopWorker(dev.serial)}
                    >
                      Parar
                    </button>
                  )}
                  <button
                    className="btn btn-sm"
                    onClick={() => window.accountFarm.launchScrcpy(dev.serial)}
                  >
                    Espelhar (scrcpy)
                  </button>
                  <button
                    className="btn btn-sm"
                    onClick={() =>
                      setExpandedLogs((prev) => ({ ...prev, [dev.serial]: !prev[dev.serial] }))
                    }
                  >
                    {showLogs ? 'Ocultar Log' : `Log (${deviceLogs.length})`}
                  </button>
                </div>

                {showLogs && (
                  <div className="log-box">
                    {deviceLogs.length === 0 ? (
                      <div style={{ color: 'var(--text-muted)' }}>Sem eventos ainda.</div>
                    ) : (
                      deviceLogs.map((entry) => (
                        <div key={entry.id} className={`log-${entry.level}`}>
                          [{new Date(entry.timestamp).toLocaleTimeString('pt-BR')}] {entry.message}
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
