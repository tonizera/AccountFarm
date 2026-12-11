import React, { useEffect, useMemo, useState } from 'react';
import type {
  AccountRecord,
  DashboardSummary,
  DeviceRecord,
  DeviceWorkerState,
  WorkerStatus
} from '../../shared/types';
import { Icon, type IconName } from '../ui/Icon';
import { GlowLine, Ring, Sparkline } from '../ui/charts';

type GoTarget = 'operation' | 'devices' | 'accounts';

interface Props {
  summary: DashboardSummary | null;
  devices: DeviceRecord[];
  workers: Record<string, DeviceWorkerState>;
  refreshNonce: number;
  onGo: (tab: GoTarget) => void;
}

const STATUS_LABEL: Record<WorkerStatus, string> = {
  idle: 'Ocioso',
  preparing_network: 'Trocando IP',
  running_outlook: 'Criando Outlook',
  running_facebook: 'Criando Facebook',
  waiting_human: 'Aguardando você',
  cooldown: 'Intervalo',
  paused: 'Pausado',
  stopping: 'Parando',
  error: 'Erro'
};

const STATUS_COLOR: Record<WorkerStatus, string> = {
  idle: 'rgba(251,232,218,.5)',
  preparing_network: 'var(--info)',
  running_outlook: 'var(--success)',
  running_facebook: 'var(--success)',
  waiting_human: 'var(--amber)',
  cooldown: 'var(--orange-2)',
  paused: 'var(--amber)',
  stopping: 'var(--danger)',
  error: 'var(--danger)'
};

const DEVICE_GRADIENTS = ['ov-d1', 'ov-d2', 'ov-d3', 'ov-d4'];
const RING_COLORS = ['#ffc35a', '#ff7a4a', '#fff3ea', '#ff9a6a'];
const ACC_GRADIENTS = ['ov-g1', 'ov-g2', 'ov-g3'];

const isCreated = (a: AccountRecord) => !a.deletedAt && a.status !== 'partial' && a.status !== 'skipped';
const isActive = (w: DeviceWorkerState) => w.status !== 'idle' && w.status !== 'error';
const isRunning = (w: DeviceWorkerState) => isActive(w) && w.status !== 'paused' && w.status !== 'stopping';

function dayKey(d: Date): string {
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function timeAgo(iso: string): string {
  const diff = Math.max(0, Date.now() - new Date(iso).getTime());
  const min = Math.floor(diff / 60000);
  if (min < 1) return 'agora';
  if (min < 60) return `há ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `há ${h}h`;
  return `há ${Math.floor(h / 24)}d`;
}

function fmtDuration(sec: number | null): string {
  if (sec == null || !isFinite(sec)) return '—';
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return m > 0 ? `${m}m ${String(s).padStart(2, '0')}s` : `${s}s`;
}

const deviceName = (d: DeviceRecord | undefined, serial: string) => d?.alias || d?.model || serial;

export const OverviewPage: React.FC<Props> = ({ summary, devices, workers, refreshNonce, onGo }) => {
  const [accounts, setAccounts] = useState<AccountRecord[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    void window.accountFarm.listAccounts({ period: 'all', statusGroup: 'all' }).then((list) => {
      if (alive) setAccounts(list);
    });
    return () => {
      alive = false;
    };
  }, [refreshNonce]);

  const deviceBySerial = useMemo(() => new Map(devices.map((d) => [d.serial, d])), [devices]);
  const workerList = useMemo(() => Object.values(workers), [workers]);
  const created = useMemo(() => accounts.filter(isCreated), [accounts]);

  /* contas por dia (últimos 8 dias, hoje por último) */
  const perDay = useMemo(() => {
    const counts = new Map<string, number>();
    for (const a of created) {
      const k = dayKey(new Date(a.createdAt));
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    const out: number[] = [];
    for (let i = 7; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      out.push(counts.get(dayKey(d)) ?? 0);
    }
    return out;
  }, [created]);

  /* contas por hora hoje */
  const perHour = useMemo(() => {
    const today = dayKey(new Date());
    const hours = new Array(24).fill(0) as number[];
    for (const a of created) {
      const d = new Date(a.createdAt);
      if (dayKey(d) === today) hours[d.getHours()]++;
    }
    const now = new Date().getHours();
    const firstUsed = hours.findIndex((v) => v > 0);
    const start = Math.max(0, Math.min(firstUsed === -1 ? now : firstUsed, now - 7));
    const slice = hours.slice(start, now + 1);
    // acumulado: a linha sobe conforme as contas saem
    let acc = 0;
    const cumulative = slice.map((v) => (acc += v));
    return {
      values: cumulative.length >= 2 ? cumulative : [0, cumulative[0] ?? 0],
      labels: (cumulative.length >= 2 ? slice : [0, 0]).map((_, i) => `${String(start + i).padStart(2, '0')}h`)
    };
  }, [created]);

  /* IP de cada conta: IPv4, ou IPv6 quando a conta só tem IPv6 */
  const ipStats = useMemo(() => {
    const seen = new Map<string, number>();
    let withIp = 0;
    let noIp = 0;
    for (const a of created) {
      const ip = a.ipV4 || a.ipV6;
      if (!ip) {
        noIp++;
        continue;
      }
      withIp++;
      seen.set(ip, (seen.get(ip) ?? 0) + 1);
    }
    return { unique: seen.size, repeated: withIp - seen.size, noIp };
  }, [created]);
  const latest = useMemo(
    () => [...accounts].filter((a) => !a.deletedAt).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 3),
    [accounts]
  );

  const runCreated = workerList.reduce((s, w) => s + (w.createdInRun || 0), 0);
  const runFailed = workerList.reduce((s, w) => s + (w.failedInRun || 0), 0);
  const runTotal = runCreated + runFailed;
  const successPct = runTotal > 0 ? Math.round((runCreated / runTotal) * 100) : null;

  const today = summary?.createdToday ?? perDay[7];
  const yesterday = perDay[6];
  const goal = summary?.dailyGoal ?? 0;
  const onlineCount = devices.filter((d) => d.online).length;

  const kpis: Array<{
    label: string;
    icon: IconName;
    color: string;
    value: string;
    sub: string;
    tone?: 'up' | 'down';
    spark?: number[];
  }> = [
    {
      label: 'Contas hoje',
      icon: 'user',
      color: '#ff8a3d',
      value: String(today),
      sub: `${today - yesterday >= 0 ? '+' : ''}${today - yesterday} vs ontem`,
      tone: today >= yesterday ? 'up' : 'down',
      spark: perDay
    },
    {
      label: 'Taxa de sucesso',
      icon: 'check',
      color: '#7fdc8f',
      value: successPct == null ? '—' : `${successPct}%`,
      sub: runTotal > 0 ? `${runCreated} de ${runTotal} na sessão` : 'sem execução nesta sessão'
    },
    {
      label: 'Celulares online',
      icon: 'phone',
      color: '#ffc35a',
      value: `${onlineCount}/${devices.length}`,
      sub: `${summary?.activeWorkers ?? 0} rodando agora`
    },
    {
      label: 'Fila Outlook',
      icon: 'queue',
      color: '#7fb6ff',
      value: String(summary?.pendingOutlookQueueCount ?? 0),
      sub: 'aguardando Facebook'
    },
    {
      label: 'Falhas na sessão',
      icon: 'alert',
      color: '#ff6b5e',
      value: String(runFailed),
      sub: runFailed > 0 ? 'ver logs na Operação' : 'nenhuma falha',
      tone: runFailed > 0 ? 'down' : undefined
    },
    {
      label: 'IPs únicos',
      icon: 'wifi',
      color: '#b48cff',
      value: ipStats.unique.toLocaleString('pt-BR'),
      sub:
        ipStats.repeated > 0
          ? `${ipStats.repeated} conta(s) com IP repetido`
          : `0 repetidos${ipStats.noIp ? ` · ${ipStats.noIp} sem IP` : ''}`,
      tone: ipStats.repeated > 0 ? 'down' : 'up'
    }
  ];

  /* operação ativa */
  const active = workerList.filter(isActive);
  const running = active.filter(isRunning);
  const paused = active.filter((w) => w.status === 'paused');
  const presetNames = [...new Set(active.map((w) => w.presetName).filter(Boolean))];
  const goalPct = goal > 0 ? Math.min(1, today / goal) : 0;
  const remaining = goal > 0 ? Math.max(0, goal - today) : 0;
  const etaMin =
    remaining > 0 && summary?.accountsPerHour ? Math.round((remaining / summary.accountsPerHour) * 60) : null;

  const pauseAll = async () => {
    setBusy(true);
    try {
      await window.accountFarm.pauseSelectedWorkers(running.map((w) => w.serial));
    } finally {
      setBusy(false);
    }
  };
  const resumeAll = async () => {
    setBusy(true);
    try {
      for (const w of paused) await window.accountFarm.resumeWorker(w.serial);
    } finally {
      setBusy(false);
    }
  };

  /* celulares: online primeiro, depois quem tem worker */
  const deviceCards = useMemo(() => {
    const serials = new Set<string>([...devices.map((d) => d.serial), ...Object.keys(workers)]);
    return [...serials]
      .map((serial) => ({ serial, device: deviceBySerial.get(serial), worker: workers[serial] }))
      .sort((a, b) => Number(!!b.device?.online) - Number(!!a.device?.online));
  }, [devices, workers, deviceBySerial]);

  const createdTodayBySerial = useMemo(() => {
    const t = dayKey(new Date());
    const m = new Map<string, number>();
    for (const a of created) if (dayKey(new Date(a.createdAt)) === t) m.set(a.deviceSerial, (m.get(a.deviceSerial) ?? 0) + 1);
    return m;
  }, [created]);

  const pending = workerList.filter((w) => w.status === 'paused' || w.status === 'waiting_human' || w.status === 'error');

  return (
    <div className="ov">
      <div className="ov-kpis">
        {kpis.map((k) => (
          <div className="card ov-kpi" key={k.label}>
            <span className="ov-kpi-lbl">
              <span className="ov-badge" style={{ background: `${k.color}22`, color: k.color }}>
                <Icon name={k.icon} size={13} />
              </span>
              {k.label}
            </span>
            <div className="ov-kpi-val">{k.value}</div>
            <div className={`ov-kpi-sub ${k.tone ?? ''}`}>{k.sub}</div>
            {k.spark && <Sparkline values={k.spark} color={k.color} />}
          </div>
        ))}
      </div>

      <div className="ov-grid">
        <div className="ov-col">
          <div className="card">
            <div className="ov-listhead">
              <h4>
                <span style={{ color: 'var(--orange)' }}>
                  <Icon name="spark" size={15} />
                </span>
                Últimas contas
              </h4>
              <button className="ov-chip" onClick={() => onGo('accounts')}>
                Ver todas
              </button>
            </div>
            {latest.length === 0 && <div className="ov-empty">Nenhuma conta criada ainda.</div>}
            {latest.map((a, i) => {
              const hasFb = !!(a.fbEmail || a.fbPassword);
              return (
                <div key={a.id} className={`ov-acc ${ACC_GRADIENTS[i % 3]}`} onClick={() => onGo('accounts')}>
                  <div className="ov-acc-t">
                    <span>{a.presetName || (a.provider === 'outlook_fb' ? 'Outlook + FB' : 'Outlook')}</span>
                    <span>{timeAgo(a.createdAt)}</span>
                  </div>
                  <b>{a.outlookEmail.split('@')[0] || '—'}</b>
                  <small>
                    {deviceName(deviceBySerial.get(a.deviceSerial), a.deviceAlias || a.deviceSerial)}
                    {a.ipV4 ? ` · IP ${a.ipV4}` : ''}
                  </small>
                  <div className="ov-steps">
                    <span>Outlook ✓</span>
                    <span>FB {hasFb ? '✓' : '—'}</span>
                    <span>2FA {a.fb2fa ? '✓' : '—'}</span>
                    {a.status === 'skipped' && <span>Pulada</span>}
                    {a.status === 'partial' && <span>Parcial</span>}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="card ov-resume">
            <h4>Continue de onde parou</h4>
            {pending.length === 0 && <div className="ov-empty">Nada pendente.</div>}
            {pending.map((w) => {
              const dev = deviceBySerial.get(w.serial);
              const pct = w.totalSteps > 0 ? w.currentStepIndex / w.totalSteps : 0;
              const reason =
                w.status === 'waiting_human'
                  ? w.humanPrompt?.reason || 'Precisa de você'
                  : w.status === 'error'
                    ? w.lastError || 'Erro'
                    : w.stage || 'Pausado';
              return (
                <div className="ov-it" key={w.serial}>
                  <Ring pct={pct} color={STATUS_COLOR[w.status]} size={28} stroke={4} />
                  <div>
                    <b>
                      {deviceName(dev, w.serial)} · {STATUS_LABEL[w.status]}
                    </b>
                    <small title={reason}>{reason}</small>
                  </div>
                  {w.status === 'paused' ? (
                    <button className="ov-icon-btn" title="Retomar" onClick={() => void window.accountFarm.resumeWorker(w.serial)}>
                      <Icon name="play" size={15} />
                    </button>
                  ) : (
                    <button className="ov-icon-btn" title="Abrir Operação" onClick={() => onGo('operation')}>
                      <Icon name="arrow" size={15} />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        <div className="ov-col">
          <div className="ov-hero">
            <div className="ov-hero-l">
              <div>
                <span className={`ov-chip ${active.length ? 'live' : ''}`}>
                  {active.length ? '● Operação ativa' : '○ Nenhuma operação rodando'}
                </span>
              </div>
              <div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <span className="ov-chip">Preset</span>
                  <span className="ov-chip">
                    {running.length} rodando{paused.length ? ` · ${paused.length} pausado(s)` : ''}
                  </span>
                </div>
                <h2>{presetNames.length ? presetNames.join(' / ') : 'Pronto para iniciar'}</h2>
                <p>
                  {summary?.accountsPerHour
                    ? `${summary.accountsPerHour.toFixed(1)} contas/h · média ${fmtDuration(summary.avgAccountDurationSec)} por conta.`
                    : 'Escolha o preset e os celulares na aba Operação para começar.'}
                </p>
                {goal > 0 && (
                  <>
                    <div className="progress-track">
                      <div className="progress-fill" style={{ width: `${goalPct * 100}%` }} />
                    </div>
                    <small className="ov-muted">
                      {today} de {goal} contas da meta do dia
                      {etaMin != null ? ` · ~${Math.floor(etaMin / 60)}h${String(etaMin % 60).padStart(2, '0')} restantes` : ''}
                    </small>
                  </>
                )}
                <div className="ov-btns">
                  {running.length > 0 && (
                    <button className="btn btn-primary" disabled={busy} onClick={() => void pauseAll()}>
                      <Icon name="pause" size={14} /> Pausar
                    </button>
                  )}
                  {running.length === 0 && paused.length > 0 && (
                    <button className="btn btn-primary" disabled={busy} onClick={() => void resumeAll()}>
                      <Icon name="play" size={14} /> Retomar
                    </button>
                  )}
                  <button className="btn" onClick={() => onGo('operation')}>
                    <Icon name={active.length ? 'log' : 'play'} size={14} /> {active.length ? 'Ver logs' : 'Ir para Operação'}
                  </button>
                </div>
              </div>
            </div>
            <div className="ov-hero-r">
              <GlowLine values={perHour.values} labels={perHour.labels} />
            </div>
          </div>

          <div className="ov-devhead">
            <h3>Celulares</h3>
            <button className="ov-chip" onClick={() => onGo('devices')}>
              Gerenciar
            </button>
          </div>
          {deviceCards.length === 0 && <div className="card ov-empty">Nenhum celular detectado. Conecte via USB e escaneie em Celulares.</div>}
          <div className="ov-devs">
            {deviceCards.map(({ serial, device, worker }, i) => {
              const status: WorkerStatus = worker?.status ?? 'idle';
              const label = !device?.online && !worker ? 'Offline' : STATUS_LABEL[status];
              const color = !device?.online && !worker ? 'var(--danger)' : STATUS_COLOR[status];
              const count = worker?.createdToday ?? createdTodayBySerial.get(serial) ?? 0;
              const pct =
                worker && isRunning(worker) && worker.totalSteps > 0
                  ? worker.currentStepIndex / worker.totalSteps
                  : goal > 0
                    ? count / Math.max(1, Math.ceil(goal / Math.max(1, onlineCount)))
                    : 0;
              const ip = worker?.currentIpV4 || device?.lastIpV4;
              return (
                <div key={serial} className={`ov-dev ${DEVICE_GRADIENTS[i % 4]} ${device?.online ? '' : 'off'}`} onClick={() => onGo('operation')}>
                  <div className="ov-dev-t">
                    <span className="ov-status">
                      <i style={{ background: color }} />
                      {label}
                    </span>
                    <Icon name="phone" size={15} />
                  </div>
                  <b>{deviceName(device, serial)}</b>
                  <small>{worker?.stage && isActive(worker) ? worker.stage : device?.model || serial}</small>
                  <div className="ov-dev-meta">
                    {count} conta(s) hoje
                    <br />
                    {ip ? `IP ${ip}` : device?.browserName || '—'}
                  </div>
                  <Ring className="ov-ring" pct={pct} color={RING_COLORS[i % 4]} label={String(count)} />
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
