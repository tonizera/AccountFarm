import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  AccountFilter,
  AccountRecord,
  DeviceRecord,
  ExportFormat,
  PublicAppSettings,
  TotpResult,
  WorkerMode,
  WorkflowPreset
} from '../../shared/types';

interface AccountsPageProps {
  refreshNonce: number;
  devices: DeviceRecord[];
  presets: WorkflowPreset[];
  settings: PublicAppSettings | null;
  onGoToOperation: () => void;
  onAccountsChanged?: () => void;
}

function formatDuration(sec: number): string {
  if (!sec || sec <= 0) return '-';
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const secs = sec % 60;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m ${String(secs).padStart(2, '0')}s`;
  return `${secs}s`;
}

function format24hStatus(acc: AccountRecord): {
  label: string;
  ready: boolean;
  partial?: boolean;
  skipped?: boolean;
} {
  if (acc.status === 'skipped') {
    return { label: 'Pulada', ready: false, skipped: true };
  }
  if (acc.status === 'partial') {
    return { label: 'Fila Outlook', ready: false, partial: true };
  }
  if (!acc.fb2fa && !acc.fbPassword) {
    return { label: 'Só Outlook', ready: false, partial: true };
  }
  if (!acc.readyAt24h) return { label: '-', ready: false };
  const diff = new Date(acc.readyAt24h).getTime() - Date.now();
  if (diff <= 0) return { label: 'LIBERADA (+24h)', ready: true };
  const hrs = Math.floor(diff / 3_600_000);
  const mins = Math.floor((diff % 3_600_000) / 60_000);
  return { label: `Faltam ${hrs}h ${mins}m`, ready: false };
}

export const AccountsPage: React.FC<AccountsPageProps> = ({
  refreshNonce,
  devices,
  presets,
  settings,
  onGoToOperation,
  onAccountsChanged
}) => {
  const [accounts, setAccounts] = useState<AccountRecord[]>([]);
  const [search, setSearch] = useState('');
  const [period, setPeriod] = useState<AccountFilter['period']>('all');
  const [statusGroup, setStatusGroup] = useState<NonNullable<AccountFilter['statusGroup']>>('all');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [busyBulk, setBusyBulk] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [toast, setToast] = useState<{ text: string; ok: boolean } | null>(null);

  // Importação em massa de Outlooks externos (email:senha)
  const [showImportBox, setShowImportBox] = useState(false);
  const [importRawText, setImportRawText] = useState('');
  const [busyImport, setBusyImport] = useState(false);

  // Gerador TOTP ao vivo
  const [activeTotpAcc, setActiveTotpAcc] = useState<AccountRecord | null>(null);
  const [totpState, setTotpState] = useState<TotpResult | null>(null);

  // Painel de retomada "Criar Facebook + 2FA"
  const [resumeTarget, setResumeTarget] = useState<AccountRecord | null>(null);
  const [resumeSerial, setResumeSerial] = useState<string>('');
  const [resumePresetId, setResumePresetId] = useState<string>(
    settings?.defaultPresetId ?? presets[0]?.id ?? 'preset_direct_2fa'
  );
  const [continueMode, setContinueMode] = useState<WorkerMode>(
    settings?.defaultMode ?? 'continuous'
  );
  const [continueBatch, setContinueBatch] = useState<number>(settings?.defaultBatchCount ?? 5);
  const [busyResume, setBusyResume] = useState(false);

  const onlineDevices = useMemo(() => devices.filter((d) => d.online), [devices]);

  useEffect(() => {
    if (onlineDevices.length > 0 && !onlineDevices.some((d) => d.serial === resumeSerial)) {
      setResumeSerial(onlineDevices[0].serial);
    }
  }, [onlineDevices, resumeSerial]);

  useEffect(() => {
    if (!resumePresetId && presets.length > 0) {
      setResumePresetId(settings?.defaultPresetId || presets[0].id);
    }
  }, [presets, settings, resumePresetId]);

  const load = useCallback(async () => {
    const list = await window.accountFarm.listAccounts({ search, period, statusGroup });
    setAccounts(list);
  }, [search, period, statusGroup]);

  useEffect(() => {
    void load();
  }, [load, refreshNonce]);

  useEffect(() => {
    const visibleSet = new Set(accounts.map((a) => a.id));
    setSelectedIds((prev) => prev.filter((id) => visibleSet.has(id)));
  }, [accounts]);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const allVisibleSelected = accounts.length > 0 && selectedIds.length === accounts.length;
  const isTrashView = statusGroup === 'trash';

  const toggleSelectOne = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleSelectAllVisible = () => {
    if (allVisibleSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(accounts.map((a) => a.id));
    }
  };

  useEffect(() => {
    if (!activeTotpAcc?.fb2fa) {
      setTotpState(null);
      return;
    }

    let cancelled = false;
    const refreshCode = async () => {
      const res = await window.accountFarm.generateTotp(activeTotpAcc.fb2fa);
      if (!cancelled && res.ok && res.data) {
        setTotpState(res.data);
      }
    };

    void refreshCode();
    const timer = setInterval(() => {
      void refreshCode();
    }, 1000);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [activeTotpAcc]);

  const handleCopy = async (key: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1500);
  };

  const handleExport = async (format: ExportFormat, onlySelected = false) => {
    const filter: AccountFilter =
      onlySelected && selectedIds.length > 0
        ? { ids: selectedIds }
        : { search, period, statusGroup };
    const res = await window.accountFarm.exportAccounts(format, filter);
    setToast({
      text: res.ok ? res.message || 'Exportado com sucesso.' : res.error || 'Falha ao exportar.',
      ok: res.ok
    });
  };

  const handleCopySelected = async () => {
    const chosen = accounts.filter((a) => selectedSet.has(a.id));
    if (chosen.length === 0) return;
    const text = chosen.map((a) => formatCopyCard(a)).join('\n');
    await handleCopy('bulk_selected', text);
    setToast({
      text: `${chosen.length} conta(s) copiada(s) para a área de transferência.`,
      ok: true
    });
  };

  const handleMoveSelectedToTrash = async () => {
    if (selectedIds.length === 0) return;
    setBusyBulk(true);
    const res = await window.accountFarm.trashAccounts(selectedIds);
    setBusyBulk(false);
    if (res.ok) {
      setSelectedIds([]);
      await load();
      onAccountsChanged?.();
    }
    setToast({
      text: res.ok ? res.message || 'Movido para a Lixeira.' : res.error || 'Falha ao mover para a Lixeira.',
      ok: res.ok
    });
  };

  const handleRestoreSelected = async () => {
    if (selectedIds.length === 0) return;
    setBusyBulk(true);
    const res = await window.accountFarm.restoreAccounts(selectedIds);
    setBusyBulk(false);
    if (res.ok) {
      setSelectedIds([]);
      await load();
      onAccountsChanged?.();
    }
    setToast({
      text: res.ok ? res.message || 'Contas restauradas.' : res.error || 'Falha ao restaurar.',
      ok: res.ok
    });
  };

  const handlePasteImport = async () => {
    if (!importRawText.trim()) {
      setToast({ text: 'Cole ao menos uma linha no formato email:senha.', ok: false });
      return;
    }
    setBusyImport(true);
    const res = await window.accountFarm.importOutlookList(importRawText);
    setBusyImport(false);
    if (res.ok) {
      setImportRawText('');
      setShowImportBox(false);
      await load();
      onAccountsChanged?.();
    }
    setToast({
      text: res.ok ? res.message || 'Lista importada!' : res.error || 'Falha ao importar lista.',
      ok: res.ok
    });
  };

  const handleFileImport = async () => {
    setBusyImport(true);
    const res = await window.accountFarm.importOutlookFile();
    setBusyImport(false);
    if (res.ok) {
      setShowImportBox(false);
      await load();
      onAccountsChanged?.();
    } else if (res.error && res.error !== 'Importação cancelada.') {
      setToast({ text: res.error, ok: false });
    }
    if (res.ok) {
      setToast({ text: res.message || 'Arquivo importado!', ok: true });
    }
  };

  const handleLaunchResume = async (thenContinue: boolean) => {
    if (!resumeTarget) return;
    if (!resumeSerial) {
      setToast({ text: 'Conecte um celular USB online antes de iniciar.', ok: false });
      return;
    }
    setBusyResume(true);
    const res = await window.accountFarm.resumeAccountFacebook({
      accountId: resumeTarget.id,
      serial: resumeSerial,
      presetId: resumePresetId,
      thenContinue,
      continueMode,
      continueBatchTarget: continueMode === 'batch' ? Math.max(1, continueBatch) : undefined
    });
    setBusyResume(false);

    if (res.ok) {
      setResumeTarget(null);
      onGoToOperation();
    } else {
      setToast({ text: res.error || 'Falha ao iniciar Facebook + 2FA.', ok: false });
    }
  };

  const formatCopyCard = (acc: AccountRecord): string => {
    const lines = [`Outlook: ${acc.outlookEmail}:${acc.outlookPassword}`];
    if (acc.fbPassword) lines.push(`FB: ${acc.fbEmail || acc.outlookEmail}:${acc.fbPassword}`);
    if (acc.fb2fa) lines.push(`2FA: ${acc.fb2fa}`);
    return lines.join(' | ');
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="page-header">
        <div>
          <h1 className="page-title">
            {isTrashView ? `Lixeira (${accounts.length})` : `Contas Salvas (${accounts.length})`}
          </h1>
          <p className="page-subtitle">
            {isTrashView
              ? 'Contas removidas da lista principal — os dados seguem preservados e podem ser exportados ou restaurados.'
              : 'Outlook, Facebook e chave 2FA com gerador TOTP local + seleção múltipla, exportação e Lixeira segura.'}
          </p>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            className="btn btn-primary btn-sm"
            onClick={() => setShowImportBox((prev) => !prev)}
          >
            {showImportBox ? 'Fechar Importador' : '+ Importar Outlooks (email:senha)'}
          </button>
          <button className="btn btn-sm" onClick={() => handleExport('csv', selectedIds.length > 0)}>
            {selectedIds.length > 0 ? `Exportar CSV (${selectedIds.length})` : 'Exportar CSV'}
          </button>
          <button
            className="btn btn-sm"
            onClick={() => handleExport('txt_simple', selectedIds.length > 0)}
          >
            {selectedIds.length > 0
              ? `TXT Login+2FA (${selectedIds.length})`
              : 'TXT (Login + 2FA)'}
          </button>
          <button
            className="btn btn-sm"
            onClick={() => handleExport('txt_full', selectedIds.length > 0)}
          >
            {selectedIds.length > 0 ? `TXT Completo (${selectedIds.length})` : 'TXT Completo'}
          </button>
          <button
            className="btn btn-sm"
            onClick={() => handleExport('json', selectedIds.length > 0)}
          >
            {selectedIds.length > 0 ? `Exportar JSON (${selectedIds.length})` : 'Exportar JSON'}
          </button>
        </div>
      </div>

      {toast && <div className={`toast ${toast.ok ? 'toast-ok' : 'toast-err'}`}>{toast.text}</div>}

      {showImportBox && (
        <div
          className="card"
          style={{
            borderColor: 'var(--accent)',
            display: 'flex',
            flexDirection: 'column',
            gap: 10
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <div>
              <strong>Importar Lista de Outlooks Externos para a Fila</strong>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                Cole uma conta por linha (<span className="mono">email:senha</span> ou{' '}
                <span className="mono">email|senha</span>). Contas já existentes no banco são
                ignoradas sem sobrescrever.
              </div>
            </div>
            <button
              className="btn btn-sm"
              disabled={busyImport}
              onClick={handleFileImport}
            >
              Carregar .TXT / .CSV
            </button>
          </div>

          <textarea
            className="input mono"
            rows={6}
            placeholder={'exemplo1@outlook.com:Senha123\nexemplo2@outlook.com:Senha456'}
            style={{ width: '100%', resize: 'vertical', fontFamily: 'monospace' }}
            value={importRawText}
            onChange={(e) => setImportRawText(e.target.value)}
          />

          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button className="btn btn-sm" onClick={() => setShowImportBox(false)}>
              Cancelar
            </button>
            <button
              className="btn btn-success btn-sm"
              disabled={busyImport || !importRawText.trim()}
              onClick={handlePasteImport}
            >
              {busyImport ? 'Importando...' : 'Adicionar à Fila de Outlooks'}
            </button>
          </div>
        </div>
      )}

      {/* Painel de ação: Criar Facebook + 2FA a partir de Outlook salvo */}
      {resumeTarget && (
        <div
          className="card"
          style={{
            borderColor: '#f59e0b',
            background: 'rgba(245, 158, 11, 0.09)',
            display: 'flex',
            flexDirection: 'column',
            gap: 12
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
            <div>
              <span className="badge badge-human" style={{ marginRight: 8 }}>
                RETOMAR CONTA
              </span>
              <strong>Criar Facebook + 2FA usando Outlook já pronto: </strong>
              <span className="mono">{resumeTarget.outlookEmail}</span>
            </div>
            <button className="btn btn-sm" onClick={() => setResumeTarget(null)}>
              Cancelar
            </button>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10 }}>
            <div className="field">
              <label>Celular USB</label>
              <select
                className="select"
                value={resumeSerial}
                onChange={(e) => setResumeSerial(e.target.value)}
              >
                {onlineDevices.length === 0 ? (
                  <option value="">Nenhum celular USB online</option>
                ) : (
                  onlineDevices.map((d) => (
                    <option key={d.serial} value={d.serial}>
                      {d.alias || d.model} ({d.serial})
                    </option>
                  ))
                )}
              </select>
            </div>

            <div className="field">
              <label>Preset (opções de Cookies / Aquecimento)</label>
              <select
                className="select"
                value={resumePresetId}
                onChange={(e) => setResumePresetId(e.target.value)}
              >
                {presets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="field">
              <label>Se escolher "e Continuar", seguir em:</label>
              <div style={{ display: 'flex', gap: 6 }}>
                <select
                  className="select"
                  style={{ flex: 1 }}
                  value={continueMode}
                  onChange={(e) => setContinueMode(e.target.value as WorkerMode)}
                >
                  <option value="continuous">Contínuo (livre)</option>
                  <option value="batch">Fazer N Contas</option>
                </select>
                {continueMode === 'batch' && (
                  <input
                    type="number"
                    min={1}
                    max={1000}
                    className="input"
                    style={{ width: 68 }}
                    value={continueBatch}
                    onChange={(e) => setContinueBatch(Math.max(1, Number(e.target.value) || 1))}
                  />
                )}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button
              className="btn btn-primary"
              disabled={busyResume || onlineDevices.length === 0}
              onClick={() => handleLaunchResume(false)}
            >
              Criar FB + 2FA e Parar
            </button>

            <button
              className="btn btn-success"
              disabled={busyResume || onlineDevices.length === 0}
              onClick={() => handleLaunchResume(true)}
            >
              Criar FB + 2FA e Continuar criando novas
            </button>
          </div>
        </div>
      )}

      {/* Painel TOTP ao vivo */}
      {activeTotpAcc && totpState && (
        <div
          className="card"
          style={{
            borderColor: 'var(--accent)',
            background: 'rgba(255, 138, 61, 0.1)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 14,
            flexWrap: 'wrap'
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              GERADOR 2FA AO VIVO · <span className="mono">{activeTotpAcc.outlookEmail}</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
              <span
                className="mono"
                style={{ fontSize: 28, fontWeight: 800, letterSpacing: 4, color: '#4ade80' }}
              >
                {totpState.code}
              </span>
              <span
                className={`badge ${totpState.remainingSeconds <= 5 ? 'badge-human' : 'badge-running'}`}
              >
                expira em {totpState.remainingSeconds}s
              </span>
            </div>
            <div className="mono" style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
              Chave: {totpState.normalizedSecret}
            </div>
          </div>

          <div style={{ display: 'flex', gap: 8 }}>
            <button
              className="btn btn-success btn-sm"
              onClick={() => handleCopy('totp_code', totpState.code)}
            >
              {copiedKey === 'totp_code' ? 'Código Copiado!' : 'Copiar Código 6 dígitos'}
            </button>
            <button
              className="btn btn-sm"
              onClick={() => handleCopy('totp_secret', totpState.normalizedSecret)}
            >
              {copiedKey === 'totp_secret' ? 'Chave Copiada!' : 'Copiar Chave 2FA'}
            </button>
            <button className="btn btn-sm" onClick={() => setActiveTotpAcc(null)}>
              Fechar
            </button>
          </div>
        </div>
      )}

      <div className="card" style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <input
          className="input"
          style={{ flex: 1, minWidth: 240 }}
          placeholder="Buscar por e-mail, 2FA, recuperação, IP ou celular..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          className="select"
          value={statusGroup}
          onChange={(e) => {
            setSelectedIds([]);
            setStatusGroup(e.target.value as NonNullable<AccountFilter['statusGroup']>);
          }}
        >
          <option value="all">Todos os status</option>
          <option value="ready">Prontas (FB + 2FA / Criadas)</option>
          <option value="queue">Na Fila (Só Outlook)</option>
          <option value="skipped">Puladas / Descartadas</option>
          <option value="trash">Lixeira</option>
        </select>
        <select
          className="select"
          value={period}
          onChange={(e) => setPeriod(e.target.value as AccountFilter['period'])}
        >
          <option value="all">Todo o período</option>
          <option value="today">Somente hoje</option>
          <option value="7d">Últimos 7 dias</option>
        </select>
        <button
          className={`btn btn-sm ${isTrashView ? 'btn-warning' : ''}`}
          onClick={() => {
            setSelectedIds([]);
            setStatusGroup(isTrashView ? 'all' : 'trash');
          }}
        >
          {isTrashView ? 'Voltar para Contas' : 'Ver Lixeira'}
        </button>
        <button className="btn btn-sm" onClick={load}>
          Atualizar
        </button>
      </div>

      {selectedIds.length > 0 && (
        <div
          className="card"
          style={{
            borderColor: isTrashView ? '#f59e0b' : 'var(--accent)',
            background: isTrashView ? 'rgba(245, 158, 11, 0.08)' : 'rgba(255, 138, 61, 0.08)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 10,
            flexWrap: 'wrap'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <strong>{selectedIds.length} conta(s) selecionada(s)</strong>
            <button className="btn btn-sm" onClick={() => setSelectedIds([])}>
              Limpar seleção
            </button>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button className="btn btn-sm" onClick={handleCopySelected}>
              {copiedKey === 'bulk_selected' ? 'Copiadas!' : 'Copiar selecionadas'}
            </button>
            <button className="btn btn-primary btn-sm" onClick={() => handleExport('txt_simple', true)}>
              Exportar TXT ({selectedIds.length})
            </button>
            <button className="btn btn-sm" onClick={() => handleExport('csv', true)}>
              Exportar CSV ({selectedIds.length})
            </button>
            {isTrashView ? (
              <button
                className="btn btn-success btn-sm"
                disabled={busyBulk}
                onClick={handleRestoreSelected}
              >
                {busyBulk ? 'Restaurando...' : `Restaurar (${selectedIds.length})`}
              </button>
            ) : (
              <button
                className="btn btn-danger btn-sm"
                disabled={busyBulk}
                onClick={handleMoveSelectedToTrash}
              >
                {busyBulk ? 'Movendo...' : `Mover para Lixeira (${selectedIds.length})`}
              </button>
            )}
          </div>
        </div>
      )}

      <div className="card" style={{ padding: 0 }}>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th style={{ width: 34, textAlign: 'center' }}>
                  <input
                    type="checkbox"
                    checked={allVisibleSelected}
                    disabled={accounts.length === 0}
                    title="Selecionar todas visíveis"
                    onChange={toggleSelectAllVisible}
                  />
                </th>
                <th>Criada em</th>
                <th>24h</th>
                <th>E-mail Outlook</th>
                <th>Senha Outlook</th>
                <th>Senha FB</th>
                <th>2FA (Chave Base32)</th>
                <th>Tempo</th>
                <th>Celular</th>
                <th>Ações</th>
              </tr>
            </thead>
            <tbody>
              {accounts.length === 0 ? (
                <tr>
                  <td colSpan={10} style={{ textAlign: 'center', padding: 32, color: 'var(--text-muted)' }}>
                    {isTrashView
                      ? 'A Lixeira está vazia.'
                      : 'Nenhuma conta encontrada com os filtros atuais.'}
                  </td>
                </tr>
              ) : (
                accounts.map((acc) => {
                  const wait24 = format24hStatus(acc);
                  const isSelected = selectedSet.has(acc.id);
                  return (
                    <tr
                      key={acc.id}
                      style={
                        isSelected
                          ? { background: 'rgba(255, 138, 61, 0.08)' }
                          : undefined
                      }
                    >
                      <td style={{ textAlign: 'center' }}>
                        <input
                          type="checkbox"
                          checked={isSelected}
                          aria-label={`Selecionar ${acc.outlookEmail}`}
                          onChange={() => toggleSelectOne(acc.id)}
                        />
                      </td>
                      <td style={{ color: 'var(--text-secondary)', fontSize: 12 }}>
                        {new Date(acc.createdAt).toLocaleString('pt-BR', {
                          dateStyle: 'short',
                          timeStyle: 'short'
                        })}
                      </td>
                      <td>
                        <span
                          className={`badge ${
                            wait24.skipped
                              ? 'badge-danger'
                              : wait24.partial
                                ? 'badge-human'
                                : wait24.ready
                                  ? 'badge-online'
                                  : ''
                          }`}
                          title={acc.notes || undefined}
                        >
                          {wait24.label}
                        </span>
                        {wait24.skipped && acc.notes && (
                          <div
                            style={{
                              fontSize: 10.5,
                              color: 'var(--text-muted)',
                              maxWidth: 180,
                              marginTop: 3
                            }}
                            title={acc.notes}
                          >
                            {acc.notes.length > 42 ? `${acc.notes.slice(0, 42)}…` : acc.notes}
                          </div>
                        )}
                      </td>
                      <td className="mono">{acc.outlookEmail}</td>
                      <td className="mono">{acc.outlookPassword}</td>
                      <td
                        className="mono"
                        style={{ color: acc.fbPassword ? undefined : 'var(--text-muted)' }}
                      >
                        {acc.fbPassword || '-'}
                      </td>
                      <td>
                        {acc.fb2fa ? (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <span
                              className="mono"
                              title={acc.fb2fa}
                              style={{ color: '#4ade80', fontSize: 11.5 }}
                            >
                              {acc.fb2fa.length > 16 ? `${acc.fb2fa.slice(0, 16)}…` : acc.fb2fa}
                            </span>
                            <button
                              className="btn btn-primary btn-sm"
                              style={{ padding: '3px 7px', fontSize: 11 }}
                              onClick={() => setActiveTotpAcc(acc)}
                            >
                              Gerar 2FA
                            </button>
                            <button
                              className="btn btn-sm"
                              style={{ padding: '3px 7px', fontSize: 11 }}
                              onClick={() => handleCopy(`2fa_${acc.id}`, acc.fb2fa)}
                            >
                              {copiedKey === `2fa_${acc.id}` ? 'OK!' : 'Copiar'}
                            </button>
                          </div>
                        ) : (
                          <span style={{ color: 'var(--text-muted)' }}>-</span>
                        )}
                      </td>
                      <td className="mono" style={{ color: 'var(--text-secondary)', fontSize: 12 }}>
                        {formatDuration(acc.durationSeconds)}
                      </td>
                      <td>{acc.deviceAlias || acc.deviceSerial || '-'}</td>
                      <td>
                        <div style={{ display: 'flex', gap: 6 }}>
                          {!isTrashView && !acc.fb2fa && acc.status !== 'skipped' && (
                            <button
                              className="btn btn-warning btn-sm"
                              onClick={() => setResumeTarget(acc)}
                            >
                              Criar FB + 2FA
                            </button>
                          )}
                          {isTrashView && (
                            <button
                              className="btn btn-success btn-sm"
                              disabled={busyBulk}
                              onClick={async () => {
                                setBusyBulk(true);
                                const res = await window.accountFarm.restoreAccounts([acc.id]);
                                setBusyBulk(false);
                                if (res.ok) {
                                  await load();
                                  onAccountsChanged?.();
                                }
                                setToast({
                                  text: res.ok
                                    ? res.message || 'Conta restaurada.'
                                    : res.error || 'Falha ao restaurar.',
                                  ok: res.ok
                                });
                              }}
                            >
                              Restaurar
                            </button>
                          )}
                          <button
                            className="btn btn-sm"
                            onClick={() => handleCopy(`all_${acc.id}`, formatCopyCard(acc))}
                          >
                            {copiedKey === `all_${acc.id}` ? 'Copiado!' : 'Copiar tudo'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
