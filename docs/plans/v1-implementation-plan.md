# AccountFarm V1 — Plano de Implementação por Fases

Referência: [v1-outlook-desktop.md](../specs/v1-outlook-desktop.md)

## Mapa Alvo de Pastas
```text
src/
├── main/
│   ├── index.ts                  # Processo principal Electron + registro IPC
│   ├── preload.cjs               # Ponte segura contextBridge
│   ├── db/
│   │   ├── database.ts           # SQLite (node-sqlite3-wasm) em userData
│   │   └── repositories.ts       # Accounts, UsedIps, Devices, Settings
│   ├── core/
│   │   ├── tool-paths.ts         # Resolução portável de adb.exe e scrcpy.exe
│   │   ├── adb-client.ts         # Controle ADB por serial + UI XML + scrcpy
│   │   ├── browser.ts            # Detecção, reset e first-run dialogs
│   │   ├── network.ts            # Rotação 4G / Modo Avião / restore Wi-Fi
│   │   ├── pequi-client.ts       # API Portal Pequi + polling código
│   │   ├── persona.ts            # Gerador de persona ASCII-safe
│   │   └── secrets.ts            # Wrapper safeStorage (fallback seguro em testes)
│   ├── flows/
│   │   └── outlook-flow.ts       # Fluxo Outlook proporcional à tela + hook humano
│   └── engine/
│       └── farm-orchestrator.ts  # Workers multi-celular (Lote + Contínuo + CAPTCHA)
├── renderer/
│   ├── App.tsx                   # Layout Sidebar + 4 abas + estado global + som
│   ├── components/               # Sidebar, DeviceRunCard, HumanAlertBanner, LogDrawer
│   └── pages/                    # OperationPage, DevicesPage, AccountsPage, SettingsPage
├── shared/
│   ├── types.ts                  # Tipos compartilhados main <-> renderer
│   └── ipc-channels.ts           # Constantes dos canais IPC
└── legacy/                       # Backup somente leitura do CLI original (outlook/facebook)
scripts/
└── prepare-tools.mjs             # Copia ADB + scrcpy para resources/tools/ (fora do git)
tests/                            # Testes Vitest (DB, core, orchestrator, IPC)
```

---

## Fase 1 — Fundação Electron + TypeScript + SQLite
**Objetivo**: subir a casca Electron + Vite + React + TypeScript com banco SQLite local funcionando e dados legados protegidos.

- Mover o CLI antigo de `src/*.mjs` para `src/legacy/` (preservando referência e sem tocar em `data/`).
- Configurar `package.json`, `tsconfig.json`, `tsconfig.main.json`, `vite.config.ts`, `vitest.config.ts` e `.gitignore` (ignorando `dist-*`, `release/`, `resources/tools/`, `.env`, `data/`).
- Criar `src/shared/types.ts` e `src/shared/ipc-channels.ts`.
- Implementar `src/main/db/database.ts`, `repositories.ts` e `src/main/core/secrets.ts` (SQLite `node-sqlite3-wasm` + criptografia de segredos + importação não-destrutiva de `data/accounts.json` e `data/used_ips.json`).
- **Critério de pronto**: `npm run test` (testes de DB + migração) e `npm run build` passando sem erros; janela Electron abre exibindo a casca do app.

## Fase 2 — Motor Core Multi-Celular & Fluxo Outlook
**Objetivo**: portar e melhorar toda a automação para TypeScript multi-dispositivo, desacoplada do terminal.

- Implementar `tool-paths.ts`, `adb-client.ts` (multi-serial + `captureScreencapBase64` + `launchScrcpy`), `browser.ts`, `network.ts`, `pequi-client.ts` e `persona.ts`.
- Portar `outlook-flow.ts` removendo coordenadas fixas (`1080x2340` → proporção via `getScreenSize()`) e trocando `readline` por callback `requestHumanAction(payload)`.
- Implementar `FarmOrchestrator` com workers independentes por serial USB:
  - Modos **Lote (N contas)** e **Contínuo (até pausar ou meta diária)**.
  - Pausa/retomada limpa, resolução individual de CAPTCHA (`continue` / `skip` / `stop`), gravação imediata no SQLite e emissão de eventos em tempo real para a UI.
- **Critério de pronto**: testes Vitest cobrindo XML parser, `persona`, `pequi`, `network`, proporção de tela e `FarmOrchestrator` (lote, contínuo, pausa humana, múltiplos celulares em paralelo) passando 100%.

## Fase 3 — IPC + Dashboard React (4 Telas + Alertas)
**Objetivo**: entregar interface completa, clara e pronta para uso diário contínuo.

- Implementar handlers IPC em `src/main/index.ts` e bridge em `src/main/preload.cjs` (eventos push: estado dos workers, logs em tempo real, alerta de intervenção humana, lista USB).
- Construir UI React (tema escuro limpo, responsivo):
  - **Operação**: KPIs do dia, controles globais, cards por celular USB, banner de CAPTCHA com **alerta sonoro** (Web Audio API) + botões Continuar/Pular/Parar/Abrir Tela, visualizador de logs.
  - **Celulares**: scan USB, apelido, navegador detectado, screenshot ao vivo, `scrcpy`, testar rede 4G, restaurar Wi-Fi.
  - **Contas**: busca, filtro de período, copiar 1-clique, exportar CSV/TXT/JSON via diálogo nativo do Windows.
  - **Configurações**: Portal Pequi (login/registro/teste), parâmetros de rede/intervalo/meta, teste de som, importação de `accounts.json` legado e abrir pasta `userData`.
- **Critério de pronto**: `npm run build` + `npm run test` verdes; app rodando no Electron com todas as 4 telas funcionais e validação com celular real se conectado.

## Fase 4 — Empacotamento Windows (`.exe` NSIS) e Validação
**Objetivo**: gerar o instalador `.exe` pronto para enviar ao cliente externo sem expor credenciais ou dados locais.

- Criar `scripts/prepare-tools.mjs` para coletar `adb` e `scrcpy` em `resources/tools/` (a partir de `C:\AutoTokTools` com validação dos arquivos obrigatórios).
- Configurar `electron-builder` (NSIS Windows x64, `extraResources` para `resources/tools`, ícone do app, exclusão garantida de `.env`, `data/`, `debug/`).
- Gerar instalador com `npm run dist:win` e verificar:
  - Conteúdo do pacote (zero `.env`, zero contas locais, ADB + scrcpy presentes).
  - Inicialização limpa do executável gerado (`release/win-unpacked/AccountFarm.exe`).
- **Critério de pronto**: instalador `.exe` gerado em `release/`, testado e validado sem depender de `node_modules` nem `C:\AutoTokTools`.
