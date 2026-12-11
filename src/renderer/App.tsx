import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AccountRecord,
  DashboardSummary,
  DeviceRecord,
  DeviceWorkerState,
  PublicAppSettings,
  WorkerLogEntry,
  WorkflowPreset
} from '../shared/types';
import { AccountsPage } from './pages/AccountsPage';
import { DevicesPage } from './pages/DevicesPage';
import { OperationPage } from './pages/OperationPage';
import { OverviewPage } from './pages/OverviewPage';
import { PresetsPage } from './pages/PresetsPage';
import { SettingsPage } from './pages/SettingsPage';
import { playHumanAlertSound } from './sound';
import { Icon, type IconName } from './ui/Icon';

type TabId = 'overview' | 'operation' | 'presets' | 'devices' | 'accounts' | 'settings';

export const App: React.FC = () => {
  const [tab, setTab] = useState<TabId>('overview');
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [devices, setDevices] = useState<DeviceRecord[]>([]);
  const [workers, setWorkers] = useState<Record<string, DeviceWorkerState>>({});
  const [logs, setLogs] = useState<WorkerLogEntry[]>([]);
  const [presets, setPresets] = useState<WorkflowPreset[]>([]);
  const [settings, setSettings] = useState<PublicAppSettings | null>(null);
  const [accountRefreshNonce, setAccountRefreshNonce] = useState(0);

  const soundEnabledRef = useRef(true);

  const refreshAll = useCallback(async () => {
    const [sum, devs, wList, logList, presetList, cfg] = await Promise.all([
      window.accountFarm.getSummary(),
      window.accountFarm.listDevices(),
      window.accountFarm.getWorkers(),
      window.accountFarm.getWorkerLogs(),
      window.accountFarm.listPresets(),
      window.accountFarm.getSettings()
    ]);
    setSummary(sum);
    setDevices(devs);
    const map: Record<string, DeviceWorkerState> = {};
    for (const w of wList) map[w.serial] = w;
    setWorkers(map);
    setLogs(logList);
    setPresets(presetList);
    setSettings(cfg);
    soundEnabledRef.current = cfg.soundEnabled;
  }, []);

  useEffect(() => {
    void refreshAll();

    const unsubs = [
      window.accountFarm.onWorkerState((state) => {
        setWorkers((prev) => ({ ...prev, [state.serial]: state }));
      }),
      window.accountFarm.onWorkerLog((entry) => {
        setLogs((prev) => [...prev.slice(-299), entry]);
      }),
      window.accountFarm.onHumanAlert(() => {
        if (soundEnabledRef.current) {
          playHumanAlertSound();
        }
      }),
      window.accountFarm.onDevicesUpdated((list) => {
        setDevices(list);
      }),
      window.accountFarm.onAccountCreated((_acc: AccountRecord) => {
        setAccountRefreshNonce((n) => n + 1);
        void window.accountFarm.getSummary().then(setSummary);
      })
    ];

    return () => {
      for (const u of unsubs) u();
    };
  }, [refreshAll]);

  const waitingHumanWorkers = useMemo(
    () => Object.values(workers).filter((w) => w.status === 'waiting_human'),
    [workers]
  );
  const waitingHumanCount = waitingHumanWorkers.length;
  const hasCaptchaAlert = useMemo(
    () =>
      waitingHumanWorkers.some((w) =>
        /(captcha|desafio|checkpoint|verifica[cç][aã]o humana)/i.test(w.humanPrompt?.reason ?? '')
      ),
    [waitingHumanWorkers]
  );

  const onlineDevicesCount = useMemo(() => devices.filter((d) => d.online).length, [devices]);

  const handleSettingsUpdated = (next: PublicAppSettings) => {
    setSettings(next);
    soundEnabledRef.current = next.soundEnabled;
    void window.accountFarm.getSummary().then(setSummary);
  };

  const refreshPresets = async () => {
    const [presetList, cfg] = await Promise.all([
      window.accountFarm.listPresets(),
      window.accountFarm.getSettings()
    ]);
    setPresets(presetList);
    setSettings(cfg);
  };

  const pequiMissing = !!settings && !settings.hasPequiPassword;

  const navItems: Array<{
    id: TabId;
    label: string;
    icon: IconName;
    badge?: React.ReactNode;
    dot?: { text: string; className?: string };
  }> = [
    {
      id: 'overview',
      label: 'Visão geral',
      icon: 'home'
    },
    {
      id: 'operation',
      label: 'Operação',
      icon: 'play',
      badge:
        waitingHumanCount > 0 ? (
          <span className="badge badge-human">
            {waitingHumanCount} {hasCaptchaAlert ? 'CAPTCHA' : 'ATENÇÃO'}
          </span>
        ) : undefined,
      dot: waitingHumanCount > 0 ? { text: String(waitingHumanCount), className: 'pulse' } : undefined
    },
    {
      id: 'presets',
      label: 'Fluxo & Presets',
      icon: 'layers',
      badge: <span className="badge">{presets.length}</span>
    },
    {
      id: 'devices',
      label: 'Celulares',
      icon: 'phone',
      badge: (
        <span className={`badge ${onlineDevicesCount > 0 ? 'badge-online' : ''}`}>
          {onlineDevicesCount} USB
        </span>
      )
    },
    {
      id: 'accounts',
      label: 'Contas',
      icon: 'user',
      badge: summary ? <span className="badge">{summary.totalAccounts}</span> : undefined
    }
  ];

  const settingsItem = {
    id: 'settings' as TabId,
    label: 'Configurações',
    icon: 'gear' as IconName,
    badge: pequiMissing ? <span className="badge badge-danger">Pequi</span> : undefined,
    dot: pequiMissing ? { text: '!', className: 'danger' } : undefined
  };

  const renderRailBtn = (item: (typeof navItems)[number]) => (
    <button
      key={item.id}
      className={`rail-btn ${tab === item.id ? 'active' : ''}`}
      onClick={() => setTab(item.id)}
      aria-label={item.label}
    >
      <Icon name={item.icon} />
      {item.dot && <span className={`rail-dot ${item.dot.className ?? ''}`}>{item.dot.text}</span>}
      <span className="rail-tip">{item.label}</span>
    </button>
  );

  return (
    <div className="app-shell">
      <div className="glass-window">
        <nav className="rail">
          <div className="rail-logo" title="AccountFarm">AF</div>
          {navItems.map(renderRailBtn)}
          <div className="rail-push" />
          <div className="rail-sep" />
          {renderRailBtn(settingsItem)}
        </nav>

        <div className="content-col">
          <header className="topbar">
            <div className="top-left">
              <div>
                <div style={{ fontWeight: 700, fontSize: 14 }}>AccountFarm</div>
                <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Outlook · FB · 2FA</div>
              </div>
            </div>

            <div className="top-tabs">
              {[...navItems, settingsItem].map((item) => (
                <button
                  key={item.id}
                  className={`top-tab ${tab === item.id ? 'active' : ''}`}
                  onClick={() => setTab(item.id)}
                >
                  <span>{item.label}</span>
                  {item.badge}
                </button>
              ))}
            </div>

            <div className="top-right">
              <span className="top-pill" title="Contas criadas hoje / meta diária">
                <Icon name="target" size={14} />
                Hoje <b>{summary ? `${summary.createdToday} / ${summary.dailyGoal || '∞'}` : '...'}</b>
              </span>
              <span className="top-pill" title="Origem do ADB">
                <Icon name="usb" size={14} />
                <b>{summary?.adbPath.includes('\\') ? 'Local' : 'PATH'}</b>
              </span>
            </div>
          </header>

      <main className="main-area">
        <div key={tab} className="page-enter">
        {tab === 'overview' && (
          <OverviewPage
            summary={summary}
            devices={devices}
            workers={workers}
            refreshNonce={accountRefreshNonce}
            onGo={(t) => setTab(t)}
          />
        )}

        {tab === 'operation' && (
          <OperationPage
            summary={summary}
            devices={devices}
            workers={workers}
            logs={logs}
            presets={presets}
            settings={settings}
            onScanDevices={async () => {
              const list = await window.accountFarm.scanDevices();
              setDevices(list);
              setSummary(await window.accountFarm.getSummary());
            }}
            onOpenSettings={() => setTab('settings')}
            onOpenPresets={() => setTab('presets')}
            onOpenAccounts={() => setTab('accounts')}
          />
        )}

        {tab === 'presets' && (
          <PresetsPage
            presets={presets}
            defaultPresetId={settings?.defaultPresetId ?? ''}
            onChanged={refreshPresets}
          />
        )}

        {tab === 'devices' && (
          <DevicesPage
            devices={devices}
            onDevicesChanged={async () => {
              const list = await window.accountFarm.scanDevices();
              setDevices(list);
              setSummary(await window.accountFarm.getSummary());
            }}
          />
        )}

        {tab === 'accounts' && (
          <AccountsPage
            refreshNonce={accountRefreshNonce}
            devices={devices}
            presets={presets}
            settings={settings}
            onGoToOperation={() => setTab('operation')}
            onAccountsChanged={() => {
              setAccountRefreshNonce((n) => n + 1);
              void window.accountFarm.getSummary().then(setSummary);
            }}
          />
        )}

        {tab === 'settings' && settings && (
          <SettingsPage
            settings={settings}
            summary={summary}
            onUpdated={handleSettingsUpdated}
            onImported={() => {
              setAccountRefreshNonce((n) => n + 1);
              void window.accountFarm.getSummary().then(setSummary);
            }}
          />
        )}
        </div>
      </main>
        </div>
      </div>
    </div>
  );
};
