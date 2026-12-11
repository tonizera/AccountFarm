import React, { useEffect, useState } from 'react';
import type { WorkflowPreset } from '../../shared/types';

interface PresetsPageProps {
  presets: WorkflowPreset[];
  defaultPresetId: string;
  onChanged: () => Promise<void>;
}

interface StepDefinition {
  key: keyof Pick<
    WorkflowPreset,
    | 'rotateNetwork'
    | 'resetBrowser'
    | 'createOutlook'
    | 'collectCookies'
    | 'createFacebook'
    | 'warmupFacebook'
    | 'enable2fa'
    | 'restoreWifiOnFinish'
  >;
  title: string;
  detail: string;
  humanNote?: string;
  requiresFb?: boolean;
}

const PIPELINE_STEPS: StepDefinition[] = [
  {
    key: 'rotateNetwork',
    title: 'Rotação de IP 4G (Modo Avião)',
    detail:
      'Desliga Wi-Fi, ativa dados móveis 4G, cicla Modo Avião e valida um IPv4/IPv6 inédito (bloqueia IPs já usados no banco).'
  },
  {
    key: 'resetBrowser',
    title: 'Reset completo do navegador',
    detail:
      'Força parada e limpa cache/cookies/dados do navegador mobile (Via Browser) para iniciar sessão 100% zerada.'
  },
  {
    key: 'createOutlook',
    title: 'Criar conta Outlook + Recuperação Pequi',
    detail:
      'Gera persona ASCII, cria e-mail customizado no Portal Pequi, preenche cadastro Microsoft e lê código de segurança via API.',
    humanNote: 'Pausa com alerta sonoro se surgir CAPTCHA ("Pressione e segure") da Microsoft.'
  },
  {
    key: 'collectCookies',
    title: 'Coletar cookies prévios (G1)',
    detail:
      'Navega em portal de notícias (g1.globo.com), aceita cookies, rola páginas e abre uma matéria antes de ir ao Facebook.',
    requiresFb: true
  },
  {
    key: 'createFacebook',
    title: 'Criar conta Facebook + Confirmação via Outlook',
    detail:
      'Abre m.facebook.com/reg/, preenche nome, data de nascimento, gênero, e-mail Outlook, senha e lê o código de 5 dígitos direto na aba do Outlook.',
    humanNote: 'Pausa com alerta sonoro se surgir checkpoint/verificação humana do Facebook.'
  },
  {
    key: 'warmupFacebook',
    title: 'Aquecimento inicial no Facebook',
    detail:
      'Rola o feed de forma humanizada e realiza curtidas ocasionais pelo tempo configurado antes de abrir a Central de Contas.',
    requiresFb: true
  },
  {
    key: 'enable2fa',
    title: 'Ativar 2FA no Facebook (TOTP local)',
    detail:
      'Abre a Central de Contas da Meta, captura a chave Base32, gera o código de 6 dígitos localmente (sem 2fa.live), confirma e salva tudo no SQLite.',
    humanNote: 'Se o layout variar, pausa e avisa o operador para ajudar na tela.',
    requiresFb: true
  },
  {
    key: 'restoreWifiOnFinish',
    title: 'Restaurar Wi-Fi ao encerrar',
    detail:
      'Ao finalizar o lote ou parar o celular, desativa dados móveis e religa o Wi-Fi original do aparelho.'
  }
];

function emptyDraft(): Omit<WorkflowPreset, 'id' | 'updatedAt'> & { id?: string } {
  return {
    name: 'Novo Preset Personalizado',
    description: '',
    builtIn: false,
    rotateNetwork: true,
    resetBrowser: true,
    createOutlook: true,
    collectCookies: false,
    createFacebook: true,
    warmupFacebook: false,
    warmupMinSeconds: 180,
    warmupMaxSeconds: 260,
    enable2fa: true,
    restoreWifiOnFinish: true
  };
}

export const PresetsPage: React.FC<PresetsPageProps> = ({
  presets,
  defaultPresetId,
  onChanged
}) => {
  const [selectedId, setSelectedId] = useState<string>(defaultPresetId || presets[0]?.id || '');
  const [draft, setDraft] = useState<
    (Omit<WorkflowPreset, 'id' | 'updatedAt'> & { id?: string }) | null
  >(null);
  const [toast, setToast] = useState<{ text: string; ok: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!selectedId && presets.length > 0) {
      setSelectedId(defaultPresetId || presets[0].id);
    }
  }, [presets, defaultPresetId, selectedId]);

  useEffect(() => {
    const found = presets.find((p) => p.id === selectedId);
    if (found) {
      setDraft({ ...found });
    }
  }, [selectedId, presets]);

  const handleToggle = (key: StepDefinition['key'], checked: boolean) => {
    if (!draft) return;
    const next = { ...draft, [key]: checked };
    if (key === 'createFacebook' && !checked) {
      next.collectCookies = false;
      next.warmupFacebook = false;
      next.enable2fa = false;
    }
    setDraft(next);
  };

  const handleSave = async () => {
    if (!draft) return;
    setBusy(true);
    const res = await window.accountFarm.savePreset(draft);
    if (res.ok && res.data) {
      await onChanged();
      setSelectedId(res.data.id);
      setToast({ text: res.message || 'Preset salvo com sucesso.', ok: true });
    } else {
      setToast({ text: res.error || 'Erro ao salvar preset.', ok: false });
    }
    setBusy(false);
  };

  const handleDuplicate = async () => {
    if (!draft) return;
    setBusy(true);
    const copy = {
      ...draft,
      id: undefined,
      builtIn: false,
      name: `${draft.name} (Cópia)`
    };
    const res = await window.accountFarm.savePreset(copy);
    if (res.ok && res.data) {
      await onChanged();
      setSelectedId(res.data.id);
      setToast({ text: `Preset duplicado: "${res.data.name}"`, ok: true });
    }
    setBusy(false);
  };

  const handleNewPreset = () => {
    setSelectedId('__new__');
    setDraft(emptyDraft());
    setToast(null);
  };

  const handleDelete = async () => {
    if (!draft?.id) return;
    setBusy(true);
    const res = await window.accountFarm.deletePreset(draft.id);
    if (res.ok) {
      await onChanged();
      setSelectedId('');
      setToast({ text: 'Preset excluído.', ok: true });
    } else {
      setToast({ text: res.error || 'Não foi possível excluir.', ok: false });
    }
    setBusy(false);
  };

  const handleSetDefault = async () => {
    if (!draft?.id) return;
    await window.accountFarm.saveSettings({ defaultPresetId: draft.id });
    await onChanged();
    setToast({ text: `"${draft.name}" definido como preset padrão.`, ok: true });
  };

  const activeStepsCount = draft
    ? PIPELINE_STEPS.filter((s) => Boolean(draft[s.key])).length
    : 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="page-header">
        <div>
          <h1 className="page-title">Fluxo de Criação &amp; Presets</h1>
          <p className="page-subtitle">
            Visualize o passo a passo completo da criação e monte presets sob medida (ex.: com ou
            sem cookies, com ou sem aquecimento Facebook, com 2FA ou só Outlook).
          </p>
        </div>
        <button className="btn btn-primary" onClick={handleNewPreset}>
          + Novo Preset
        </button>
      </div>

      {toast && <div className={`toast ${toast.ok ? 'toast-ok' : 'toast-err'}`}>{toast.text}</div>}

      <div style={{ display: 'grid', gridTemplateColumns: '300px 1fr', gap: 16, alignItems: 'start' }}>
        {/* Lista de presets */}
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ fontWeight: 700, fontSize: 13, color: 'var(--text-secondary)', marginBottom: 4 }}>
            PRESETS SALVOS ({presets.length})
          </div>
          {presets.map((p) => {
            const isSelected = p.id === selectedId;
            const isDefault = p.id === defaultPresetId;
            return (
              <button
                key={p.id}
                onClick={() => setSelectedId(p.id)}
                style={{
                  textAlign: 'left',
                  padding: '10px 12px',
                  borderRadius: 8,
                  border: `1px solid ${isSelected ? 'var(--accent)' : 'var(--border)'}`,
                  background: isSelected ? 'rgba(255, 138, 61, 0.14)' : 'var(--bg-root)',
                  color: 'var(--text-primary)',
                  cursor: 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6, alignItems: 'center' }}>
                  <strong style={{ fontSize: 13 }}>{p.name}</strong>
                </div>
                <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                  {isDefault && <span className="badge badge-online">Padrão</span>}
                  {p.createOutlook && <span className="badge">Outlook</span>}
                  {p.collectCookies && <span className="badge">Cookies</span>}
                  {p.createFacebook && <span className="badge">FB</span>}
                  {p.warmupFacebook && <span className="badge">Warmup</span>}
                  {p.enable2fa && <span className="badge badge-running">2FA</span>}
                </div>
              </button>
            );
          })}
        </div>

        {/* Editor + Passo a Passo Visual */}
        {draft && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <h3 style={{ fontSize: 16 }}>
                  {draft.id ? 'Configurar Preset' : 'Criar Novo Preset'}
                </h3>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {draft.id && draft.id !== defaultPresetId && (
                    <button className="btn btn-sm" onClick={handleSetDefault}>
                      Definir como Padrão
                    </button>
                  )}
                  {draft.id && (
                    <button className="btn btn-sm" disabled={busy} onClick={handleDuplicate}>
                      Duplicar
                    </button>
                  )}
                  {draft.id && presets.length > 1 && (
                    <button className="btn btn-danger btn-sm" disabled={busy} onClick={handleDelete}>
                      Excluir
                    </button>
                  )}
                  <button className="btn btn-primary btn-sm" disabled={busy} onClick={handleSave}>
                    Salvar Preset
                  </button>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div className="field">
                  <label>Nome do Preset</label>
                  <input
                    className="input"
                    value={draft.name}
                    onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  />
                </div>
                <div className="field">
                  <label>Descrição rápida</label>
                  <input
                    className="input"
                    value={draft.description}
                    onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                    placeholder="Ex.: Rápido direto para 2FA sem aquecimento"
                  />
                </div>
              </div>

              {draft.warmupFacebook && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  <div className="field">
                    <label>Aquecimento FB mínimo (segundos)</label>
                    <input
                      type="number"
                      min={15}
                      className="input"
                      value={draft.warmupMinSeconds}
                      onChange={(e) =>
                        setDraft({ ...draft, warmupMinSeconds: Math.max(15, Number(e.target.value) || 60) })
                      }
                    />
                  </div>
                  <div className="field">
                    <label>Aquecimento FB máximo (segundos)</label>
                    <input
                      type="number"
                      min={15}
                      className="input"
                      value={draft.warmupMaxSeconds}
                      onChange={(e) =>
                        setDraft({ ...draft, warmupMaxSeconds: Math.max(15, Number(e.target.value) || 180) })
                      }
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Pipeline visual passo a passo */}
            <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h3>Passo a Passo da Execução ({activeStepsCount} de {PIPELINE_STEPS.length} etapas ativas)</h3>
                <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  Ligue ou desligue qualquer etapa abaixo e clique em Salvar Preset
                </span>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {PIPELINE_STEPS.map((step, index) => {
                  const enabled = Boolean(draft[step.key]);
                  const disabledByFb = Boolean(step.requiresFb && !draft.createFacebook);

                  return (
                    <label
                      key={step.key}
                      style={{
                        display: 'flex',
                        gap: 12,
                        alignItems: 'flex-start',
                        padding: '11px 13px',
                        borderRadius: 9,
                        border: `1px solid ${enabled ? 'rgba(255, 138, 61, 0.45)' : 'var(--border)'}`,
                        background: enabled ? 'rgba(255, 138, 61, 0.07)' : 'var(--bg-root)',
                        opacity: disabledByFb ? 0.45 : enabled ? 1 : 0.72,
                        cursor: disabledByFb ? 'not-allowed' : 'pointer'
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={enabled}
                        disabled={disabledByFb}
                        onChange={(e) => handleToggle(step.key, e.target.checked)}
                        style={{ marginTop: 3, width: 16, height: 16 }}
                      />

                      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 3 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                          <strong style={{ fontSize: 13.5 }}>
                            Passo {index + 1} · {step.title}
                          </strong>
                          <span className={`badge ${enabled ? 'badge-online' : ''}`}>
                            {enabled ? 'ATIVO' : 'PULADO'}
                          </span>
                        </div>
                        <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                          {step.detail}
                        </div>
                        {step.humanNote && enabled && (
                          <div style={{ fontSize: 11.5, color: '#fbbf24' }}>
                            ⚡ {step.humanNote}
                          </div>
                        )}
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
