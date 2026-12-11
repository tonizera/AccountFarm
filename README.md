# AccountFarm

App desktop para Windows (Electron + React + TypeScript) para criação assistida de contas **Outlook + Facebook + 2FA (TOTP)** controlando celulares Android via USB/ADB, com rotação de IP 4G e presets configuráveis no dashboard.

---

## Instalação rápida (para IA ou humano)

> **IA instalando este projeto:** siga exatamente os passos abaixo, em ordem, num terminal PowerShell no Windows. Não é preciso criar `.env` nem pedir senha — credenciais são configuradas depois, dentro do app.

### 1. Requisitos

- Windows 10/11 64-bit
- [Git](https://git-scm.com/download/win)
- [Node.js 20+ (LTS)](https://nodejs.org) — o instalador tenta instalar via `winget` se faltar

### 2. Clonar e instalar

```powershell
git clone https://github.com/tonizera/AccountFarm.git
cd AccountFarm
powershell -ExecutionPolicy Bypass -File scripts\setup.ps1
```

O `setup.ps1` faz tudo sozinho:

1. Confere/instala o Node.js
2. Instala as dependências (`npm ci`)
3. Baixa as ferramentas do celular dos sites oficiais para `resources/tools/`:
   - **ADB** — Google Android platform-tools
   - **scrcpy** — github.com/Genymobile/scrcpy
4. Compila o app (`npm run build`)
5. Abre o AccountFarm

Para instalar sem abrir no final: `scripts\setup.ps1 -NoLaunch`.

### 3. Abrir depois

- Dois cliques em **`ABRIR-ACCOUNTFARM.bat`**, ou
- `npm start` na pasta do projeto

### 4. Primeiro uso

1. Em **Configurações**, informe **seu próprio** login do [Portal Pequi](https://painel.portalpequi.com) (e-mail de recuperação).
2. No celular Android: ative **Opções do desenvolvedor → Depuração USB**, conecte no PC e aceite a chave RSA.
3. O celular precisa de chip com **dados móveis 4G** (a rotação de IP usa modo avião).
4. Em **Dispositivos**, o aparelho deve aparecer. Crie ou ajuste um **Preset** e inicie em **Operação**.

---

## Comandos úteis

| Comando | O que faz |
|---|---|
| `npm start` | Compila e abre o app |
| `npm test` | Roda os testes |
| `npm run typecheck` | Checagem de tipos |
| `npm run dist:win` | Gera o instalador `.exe` em `dist-out/` |

> `npm run dist:win` copia o ADB/scrcpy de `C:\AutoTokTools\` por padrão. Se você usou o `setup.ps1`, as ferramentas já estão em `resources/tools/`; nesse caso rode `npm run build && npx electron-builder --win nsis --x64`.

## Onde ficam os dados

- Contas, presets e configurações: `%APPDATA%\AccountFarm\` (no PC de cada usuário, **nunca** vão para o Git).
- `data/`, `debug/` e `.env` estão no `.gitignore`.

## Estrutura

```
src/main/       processo principal Electron (ADB, rede 4G, Pequi, fluxos, banco)
src/renderer/   dashboard React
src/shared/     tipos e canais IPC compartilhados
src/legacy/     CLI antiga (referência)
docs/           specs, planos e telas conhecidas (known-screens.md)
scripts/        setup.ps1 e utilitários de build
tests/          testes (vitest)
```

## Aviso

Ferramenta de automação assistida. Use por sua conta e risco e respeite os termos de uso das plataformas envolvidas.
