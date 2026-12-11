import React, { useState } from 'react';
import type {
  AppSettings,
  DashboardSummary,
  PublicAppSettings,
  WorkerMode
} from '../../shared/types';
import { playHumanAlertSound } from '../sound';

interface SettingsPageProps {
  settings: PublicAppSettings;
  summary: DashboardSummary | null;
  onUpdated: (next: PublicAppSettings) => void;
  onImported: () => void;
}

export const SettingsPage: React.FC<SettingsPageProps> = ({
  settings,
  summary,
  onUpdated,
  onImported
}) => {
  const [pequiBaseUrl, setPequiBaseUrl] = useState(settings.pequiBaseUrl);
  const [pequiUsername, setPequiUsername] = useState(settings.pequiUsername);
  const [pequiPassword, setPequiPassword] = useState('');

  const [preferredBrowser, setPreferredBrowser] = useState(settings.preferredBrowser);
  const [airplaneWaitSeconds, setAirplaneWaitSeconds] = useState(settings.airplaneWaitSeconds);
  const [maxIpAttempts, setMaxIpAttempts] = useState(settings.maxIpAttempts);
  const [skipNetworkRotation, setSkipNetworkRotation] = useState(settings.skipNetworkRotation);
  const [restoreWifiOnFinish, setRestoreWifiOnFinish] = useState(settings.restoreWifiOnFinish);
  const [delayMinSeconds, setDelayMinSeconds] = useState(settings.delayMinSeconds);
  const [delayMaxSeconds, setDelayMaxSeconds] = useState(settings.delayMaxSeconds);
  const [dailyGoal, setDailyGoal] = useState(settings.dailyGoal);
  const [soundEnabled, setSoundEnabled] = useState(settings.soundEnabled);
  const [defaultMode, setDefaultMode] = useState<WorkerMode>(settings.defaultMode);
  const [defaultBatchCount, setDefaultBatchCount] = useState(settings.defaultBatchCount);

  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ text: string; ok: boolean } | null>(null);

  const handleSave = async () => {
    setBusy(true);
    const payload: Partial<AppSettings> = {
      pequiBaseUrl: pequiBaseUrl.trim(),
      pequiUsername: pequiUsername.trim(),
      preferredBrowser: preferredBrowser.trim(),
      airplaneWaitSeconds: Math.max(5, Number(airplaneWaitSeconds) || 18),
      maxIpAttempts: Math.max(1, Number(maxIpAttempts) || 4),
      skipNetworkRotation,
      restoreWifiOnFinish,
      delayMinSeconds: Math.max(0, Number(delayMinSeconds) || 0),
      delayMaxSeconds: Math.max(Number(delayMinSeconds) || 0, Number(delayMaxSeconds) || 0),
      dailyGoal: Math.max(0, Number(dailyGoal) || 0),
      soundEnabled,
      defaultMode,
      defaultBatchCount: Math.max(1, Number(defaultBatchCount) || 5)
    };
    if (pequiPassword.trim()) {
      payload.pequiPassword = pequiPassword;
    }

    const res = await window.accountFarm.saveSettings(payload);
    if (res.ok) {
      setPequiPassword('');
      onUpdated(res.data);
      setToast({ text: 'Configurações salvas localmente com segurança.', ok: true });
    }
    setBusy(false);
  };

  const handleTestPequi = async () => {
    setBusy(true);
    const res = await window.accountFarm.testPequiLogin({
      baseUrl: pequiBaseUrl.trim(),
      username: pequiUsername.trim(),
      password: pequiPassword || undefined
    });
    if (res.ok) {
      setPequiPassword('');
      const refreshed = await window.accountFarm.getSettings();
      onUpdated(refreshed);
    }
    setToast({
      text: res.ok ? res.message || 'Login OK!' : res.error || 'Falha no login.',
      ok: res.ok
    });
    setBusy(false);
  };

  const handleRegisterPequi = async () => {
    if (!pequiUsername.trim() || !pequiPassword.trim()) {
      setToast({
        text: 'Informe usuário e senha para criar uma nova conta de operador no Portal Pequi.',
        ok: false
      });
      return;
    }
    setBusy(true);
    const res = await window.accountFarm.registerPequiAccount({
      baseUrl: pequiBaseUrl.trim(),
      username: pequiUsername.trim(),
      password: pequiPassword
    });
    if (res.ok) {
      setPequiPassword('');
      const refreshed = await window.accountFarm.getSettings();
      onUpdated(refreshed);
    }
    setToast({
      text: res.ok ? res.message || 'Conta criada!' : res.error || 'Erro ao registrar.',
      ok: res.ok
    });
    setBusy(false);
  };

  const handleImportLegacy = async () => {
    const res = await window.accountFarm.importLegacyData();
    if (res.ok) {
      onImported();
    }
    setToast({
      text: res.ok ? res.message || 'Importação concluída.' : res.error || 'Importação cancelada.',
      ok: res.ok
    });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, maxWidth: 880 }}>
      <div className="page-header">
        <div>
          <h1 className="page-title">Configurações</h1>
          <p className="page-subtitle">
            Cada computador mantém suas próprias credenciais criptografadas e preferências locais.
          </p>
        </div>
        <button className="btn btn-primary" disabled={busy} onClick={handleSave}>
          Salvar Alterações
        </button>
      </div>

      {toast && <div className={`toast ${toast.ok ? 'toast-ok' : 'toast-err'}`}>{toast.text}</div>}

      {/* Portal Pequi */}
      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h3>Portal Pequi (E-mail de Recuperação)</h3>
          <span className={`badge ${settings.hasPequiPassword ? 'badge-online' : 'badge-danger'}`}>
            {settings.hasPequiPassword ? 'Credenciais salvas (protegidas)' : 'Não configurado'}
          </span>
        </div>

        <div className="field">
          <label>URL da API</label>
          <input
            className="input"
            value={pequiBaseUrl}
            onChange={(e) => setPequiBaseUrl(e.target.value)}
          />
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          <div className="field">
            <label>Usuário</label>
            <input
              className="input"
              value={pequiUsername}
              onChange={(e) => setPequiUsername(e.target.value)}
              placeholder="seu_usuario"
            />
          </div>

          <div className="field">
            <label>
              Senha {settings.hasPequiPassword ? '(deixe vazio para manter a salva)' : ''}
            </label>
            <input
              type="password"
              className="input"
              value={pequiPassword}
              onChange={(e) => setPequiPassword(e.target.value)}
              placeholder={settings.hasPequiPassword ? '••••••••••••' : 'Digite a senha'}
            />
          </div>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="btn btn-primary btn-sm" disabled={busy} onClick={handleTestPequi}>
            Testar Login &amp; Salvar
          </button>
          <button className="btn btn-sm" disabled={busy} onClick={handleRegisterPequi}>
            Criar Nova Conta Operador
          </button>
        </div>
      </div>

      {/* Operação e Rede 4G */}
      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <h3>Operação, Meta &amp; Rede 4G</h3>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 12 }}>
          <div className="field">
            <label>Meta diária visual no painel (0 = sem meta)</label>
            <input
              type="number"
              min={0}
              className="input"
              value={dailyGoal}
              onChange={(e) => setDailyGoal(Number(e.target.value))}
            />
          </div>

          <div className="field">
            <label>Modo padrão</label>
            <select
              className="select"
              value={defaultMode}
              onChange={(e) => setDefaultMode(e.target.value as WorkerMode)}
            >
              <option value="continuous">Contínuo (livre, sem meta)</option>
              <option value="batch">Fazer N Contas (para ao acabar)</option>
            </select>
          </div>

          <div className="field">
            <label>Qtd. padrão de contas (modo N contas)</label>
            <input
              type="number"
              min={1}
              className="input"
              value={defaultBatchCount}
              onChange={(e) => setDefaultBatchCount(Number(e.target.value))}
            />
          </div>

          <div className="field">
            <label>Modo Avião (segundos)</label>
            <input
              type="number"
              min={5}
              className="input"
              value={airplaneWaitSeconds}
              onChange={(e) => setAirplaneWaitSeconds(Number(e.target.value))}
            />
          </div>

          <div className="field">
            <label>Intervalo mín. entre contas (s)</label>
            <input
              type="number"
              min={0}
              className="input"
              value={delayMinSeconds}
              onChange={(e) => setDelayMinSeconds(Number(e.target.value))}
            />
          </div>

          <div className="field">
            <label>Intervalo máx. entre contas (s)</label>
            <input
              type="number"
              min={0}
              className="input"
              value={delayMaxSeconds}
              onChange={(e) => setDelayMaxSeconds(Number(e.target.value))}
            />
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 12 }}>
          <div className="field">
            <label>Pacote do navegador preferido (vazio = auto / Via Browser)</label>
            <input
              className="input mono"
              value={preferredBrowser}
              onChange={(e) => setPreferredBrowser(e.target.value)}
              placeholder="mark.via.gp"
            />
          </div>
          <div className="field">
            <label>Tentativas de IP 4G novo</label>
            <input
              type="number"
              min={1}
              max={10}
              className="input"
              value={maxIpAttempts}
              onChange={(e) => setMaxIpAttempts(Number(e.target.value))}
            />
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 4 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={restoreWifiOnFinish}
              onChange={(e) => setRestoreWifiOnFinish(e.target.checked)}
            />
            Restaurar Wi-Fi do celular automaticamente ao terminar ou parar
          </label>

          <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={skipNetworkRotation}
              onChange={(e) => setSkipNetworkRotation(e.target.checked)}
            />
            Pular rotação de IP 4G / Modo Avião (somente para testes locais)
          </label>
        </div>
      </div>

      {/* Alertas e Dados Locais */}
      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <h3>Alertas &amp; Dados Locais</h3>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={soundEnabled}
              onChange={(e) => setSoundEnabled(e.target.checked)}
            />
            Tocar alerta sonoro quando um celular pedir resolução de CAPTCHA
          </label>
          <button className="btn btn-sm" onClick={playHumanAlertSound}>
            Testar Som
          </button>
        </div>

        <div
          className="mono"
          style={{
            fontSize: 12,
            color: 'var(--text-secondary)',
            background: 'var(--bg-root)',
            padding: '8px 10px',
            borderRadius: 7,
            border: '1px solid var(--border)'
          }}
        >
          <div>Pasta de dados: {summary?.dataDir || '-'}</div>
          <div>ADB: {summary?.adbPath || '-'}</div>
          <div>scrcpy: {summary?.scrcpyPath || '-'}</div>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="btn btn-sm" onClick={() => window.accountFarm.openDataDir()}>
            Abrir Pasta de Dados
          </button>
          <button className="btn btn-sm" onClick={handleImportLegacy}>
            Importar accounts.json legado (data/)
          </button>
        </div>
      </div>
    </div>
  );
};
