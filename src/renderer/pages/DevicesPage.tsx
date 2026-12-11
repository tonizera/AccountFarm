import React, { useState } from 'react';
import type { DeviceRecord } from '../../shared/types';

interface DevicesPageProps {
  devices: DeviceRecord[];
  onDevicesChanged: () => Promise<void>;
}

export const DevicesPage: React.FC<DevicesPageProps> = ({ devices, onDevicesChanged }) => {
  const [busySerial, setBusySerial] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [screenshots, setScreenshots] = useState<Record<string, string>>({});
  const [aliasDrafts, setAliasDrafts] = useState<Record<string, string>>({});

  const runAction = async (
    serial: string,
    label: string,
    fn: () => Promise<{ ok: boolean; message?: string; error?: string }>
  ) => {
    setBusySerial(serial);
    setStatusMsg({ text: `${label} (${serial})...`, ok: true });
    const res = await fn();
    setStatusMsg({
      text: res.ok ? res.message || 'Concluído.' : res.error || 'Falha na operação.',
      ok: res.ok
    });
    setBusySerial(null);
  };

  const handleScreenshot = async (serial: string) => {
    setBusySerial(serial);
    setStatusMsg({ text: `Capturando tela de ${serial}...`, ok: true });
    const res = await window.accountFarm.takeDeviceScreenshot(serial);
    if (res.ok && res.dataUrl) {
      setScreenshots((prev) => ({ ...prev, [serial]: res.dataUrl! }));
      setStatusMsg({ text: `Screenshot capturado de ${serial}.`, ok: true });
    } else {
      setStatusMsg({ text: res.error || 'Falha ao capturar screenshot.', ok: false });
    }
    setBusySerial(null);
  };

  const handleSaveAlias = async (dev: DeviceRecord) => {
    const alias = aliasDrafts[dev.serial] ?? dev.alias;
    await window.accountFarm.updateDeviceAlias(dev.serial, alias);
    setStatusMsg({ text: `Apelido salvo para ${dev.serial}.`, ok: true });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="page-header">
        <div>
          <h1 className="page-title">Celulares USB (ADB &amp; scrcpy)</h1>
          <p className="page-subtitle">
            Gerencie seus aparelhos conectados no cabo USB, teste navegador/4G e abra o espelhamento
            ao vivo.
          </p>
        </div>
        <button className="btn btn-primary" onClick={onDevicesChanged}>
          Escanear USB Agora
        </button>
      </div>

      {statusMsg && (
        <div className={`toast ${statusMsg.ok ? 'toast-ok' : 'toast-err'}`}>{statusMsg.text}</div>
      )}

      {devices.length === 0 ? (
        <div className="card" style={{ textAlign: 'center', padding: 48 }}>
          <h3 style={{ marginBottom: 8 }}>Nenhum celular detectado</h3>
          <p style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 16 }}>
            Conecte o Android no cabo USB com a Depuração USB ativada. Como a criação usa 4G + Modo
            Avião, a conexão via cabo garante estabilidade.
          </p>
          <button className="btn btn-primary" onClick={onDevicesChanged}>
            Escanear USB
          </button>
        </div>
      ) : (
        <div className="grid-2">
          {devices.map((dev) => {
            const isBusy = busySerial === dev.serial;
            const shot = screenshots[dev.serial];
            const draft = aliasDrafts[dev.serial] ?? dev.alias;

            return (
              <div key={dev.serial} className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span
                      className={`badge ${
                        dev.online
                          ? 'badge-online'
                          : dev.state === 'unauthorized'
                            ? 'badge-human'
                            : ''
                      }`}
                    >
                      {dev.online
                        ? '● ONLINE'
                        : dev.state === 'unauthorized'
                          ? '⚠ AUTORIZAR NA TELA'
                          : '○ OFFLINE'}
                    </span>
                    <strong>{dev.model}</strong>
                  </div>
                  <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                    {dev.serial}
                  </span>
                </div>

                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    className="input"
                    style={{ flex: 1 }}
                    placeholder="Apelido (ex.: Redmi 01)"
                    value={draft}
                    onChange={(e) =>
                      setAliasDrafts((prev) => ({ ...prev, [dev.serial]: e.target.value }))
                    }
                  />
                  <button className="btn btn-sm" onClick={() => handleSaveAlias(dev)}>
                    Salvar Apelido
                  </button>
                </div>

                <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', display: 'flex', gap: 14, flexWrap: 'wrap' }}>
                  <span>
                    Navegador:{' '}
                    <strong style={{ color: 'var(--text-primary)' }}>
                      {dev.browserName || 'Não verificado'}
                    </strong>
                  </span>
                  <span>
                    Último IP:{' '}
                    <span className="mono">{dev.lastIpV4 || dev.lastIpV6 || '-'}</span>
                  </span>
                </div>

                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    className="btn btn-primary btn-sm"
                    disabled={!dev.online || isBusy}
                    onClick={() =>
                      runAction(dev.serial, 'Abrindo scrcpy', () =>
                        window.accountFarm.launchScrcpy(dev.serial)
                      )
                    }
                  >
                    Espelhar Tela (scrcpy)
                  </button>

                  <button
                    className="btn btn-sm"
                    disabled={!dev.online || isBusy}
                    onClick={() => handleScreenshot(dev.serial)}
                  >
                    Capturar Tela
                  </button>

                  <button
                    className="btn btn-sm"
                    disabled={!dev.online || isBusy}
                    onClick={() =>
                      runAction(dev.serial, 'Detectando navegador', () =>
                        window.accountFarm.detectDeviceBrowser(dev.serial)
                      )
                    }
                  >
                    Detectar Navegador
                  </button>

                  <button
                    className="btn btn-sm"
                    disabled={!dev.online || isBusy}
                    onClick={() =>
                      runAction(dev.serial, 'Testando rotação 4G (Modo Avião)', () =>
                        window.accountFarm.testDeviceNetwork(dev.serial)
                      )
                    }
                  >
                    Testar 4G
                  </button>

                  <button
                    className="btn btn-sm"
                    disabled={!dev.online || isBusy}
                    onClick={() =>
                      runAction(dev.serial, 'Restaurando Wi-Fi', () =>
                        window.accountFarm.restoreDeviceWifi(dev.serial)
                      )
                    }
                  >
                    Restaurar Wi-Fi
                  </button>
                </div>

                {shot && (
                  <div style={{ marginTop: 4, textAlign: 'center' }}>
                    <img
                      src={shot}
                      alt={`Tela ${dev.serial}`}
                      style={{
                        maxHeight: 320,
                        borderRadius: 8,
                        border: '1px solid var(--border)'
                      }}
                    />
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
