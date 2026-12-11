# AccountFarm V1 — Especificação (Desktop Windows · Outlook)

## 1. Visão Geral
Aplicativo desktop Windows (`.exe` instalável via NSIS) com dashboard para criação assistida de contas **Outlook** controlando múltiplos celulares Android via cabo USB/ADB, rodando ao longo do dia enquanto o operador estiver disponível.

- **Público**: operador principal + cliente externo em outro PC (zero dependência de ambiente dev, caminhos fixos ou `.env`).
- **Regra central de operação**: sempre que surgir CAPTCHA ou verificação humana, o worker daquele celular pausa automaticamente, dispara alerta visual + sonoro no dashboard e aguarda o operador resolver (no aparelho ou via janela `scrcpy`) e clicar em **Continuar**.
- **Arquitetura extensível**: motor de fluxos desacoplado (`flows/outlook-flow.ts`) para plugar novos fluxos (ex.: Facebook/2FA) em versões futuras sem refatorar o app.

---

## 2. Arquitetura Técnica
- **Stack**: Electron + React 19 + Vite + TypeScript + Vitest + `node-sqlite3-wasm`.
- **Segurança Electron**: `contextIsolation: true`, `nodeIntegration: false`, comunicação exclusiva via `preload.cjs` e canais tipados (`src/shared/ipc-channels.ts`).
- **Armazenamento local (`app.getPath('userData')`, ex.: `%APPDATA%\AccountFarm\`)**:
  - `accountfarm.db` (SQLite): tabelas `accounts`, `used_ips`, `devices`, `settings`, `run_logs`.
  - Credenciais sensíveis (senha/token Portal Pequi): protegidas com `safeStorage` do Electron antes de gravar no banco.
  - Migração/Importação segura: botão nas Configurações para importar contas/IPs antigos de `data/accounts.json` e `data/used_ips.json` sem apagar nem sobrescrever nada.
- **Binários embutidos no instalador (`extraResources`)**:
  - `adb.exe` (+ DLLs do platform-tools) e `scrcpy.exe` (+ `scrcpy-server` e DLLs) empacotados em `resources/tools/`.
  - Ordem de resolução: `process.resourcesPath/tools` → `<repo>/resources/tools` → `C:\AutoTokTools` → `PATH`.

---

## 3. Telas da V1 (4 abas)

### 3.1 Operação (Dashboard)
- **Barra de resumo do dia**: contas criadas hoje, meta diária, celulares ativos, celulares aguardando humano, taxa de sucesso.
- **Controles globais**: Iniciar Todos / Pausar Todos / Parar Todos + seletor de modo padrão (**Lote N contas** ou **Contínuo até pausar/meta**).
- **Cards de celulares USB (1 card por aparelho conectado)**:
  - Status colorido (`Ocioso`, `Rotacionando 4G`, `Criando Outlook`, `Aguardando Humano`, `Intervalo`, `Pausado`, `Erro`).
  - Etapa atual, e-mail em criação, IP 4G atual e contador `criadas / meta`.
  - Ações no card: Iniciar Lote / Iniciar Contínuo / Pausar / Parar / Abrir `scrcpy`.
  - **Banner de Intervenção Humana** (quando cair CAPTCHA ou tela desconhecida): alerta visual destacado + **som de notificação** + dados da conta atual (para consulta rápida) + botões **Continuar**, **Pular** e **Parar**.
  - Painel expansível com log em tempo real daquele celular.

### 3.2 Celulares (padrão Warmify)
- Botão **Escanear USB Agora** + atualização periódica automática.
- Lista de aparelhos detectados (USB conectados + histórico salvo):
  - Estado ADB (`device` / `unauthorized` / `offline`), modelo, serial e **apelido editável**.
  - Detecção do navegador instalado (prioridade: Via Browser `mark.via.gp`).
  - Ações rápidas por aparelho: **Espelhar Tela (`scrcpy`)**, **Capturar Screenshot**, **Testar Rede 4G (Modo Avião)**, **Restaurar Wi-Fi**.

### 3.3 Contas
- Tabela com todas as contas salvas: data/hora, e-mail Outlook, senha, e-mail de recuperação (Pequi), IP usado, celular, status.
- Busca por e-mail/celular e filtro por período (Hoje / 7 dias / Todas).
- Botão de **copiar credenciais** com 1 clique.
- **Exportação** em `CSV`, `TXT` (`email:senha` ou detalhado) e `JSON` escolhendo o local de salvamento.

### 3.4 Configurações
- **Portal Pequi**: URL base (padrão `https://painel.portalpequi.com`), usuário, senha, botão **Testar Login** e opção **Criar Conta de Operador**.
- **Operação & Rede**:
  - Navegador preferido (automático ou pacote específico).
  - Tempo de Modo Avião (segundos, padrão `18s`) e máximo de tentativas de IP novo (`4`).
  - Opção de pular rotação 4G (somente para testes).
  - Intervalo entre contas (mín/máx em segundos) e meta diária padrão.
  - Restaurar Wi-Fi automaticamente ao finalizar/parar.
- **Alertas & Dados**:
  - Ativar/desativar som de CAPTCHA + botão **Testar Som**.
  - Botão **Abrir Pasta de Dados** (`userData`) e **Importar `accounts.json` legado**.

---

## 4. Motor Multi-Celular (Regras de Execução)
- Cada celular USB roda seu próprio worker assíncrono dentro do `FarmOrchestrator` (pausar/CAPTCHA em um celular não bloqueia os demais).
- **Fluxo por conta (Outlook)**:
  1. Acordar tela + verificar navegador.
  2. Rotacionar IP 4G (Wi-Fi OFF → 4G ON → Modo Avião → validar IPv4/IPv6 inédito no SQLite).
  3. Limpar navegador (`am force-stop` + `pm clear`).
  4. Gerar persona ASCII-safe + criar e-mail de recuperação customizado via API Portal Pequi.
  5. Executar `outlook-flow.ts` (coordenadas proporcionais à resolução real `getScreenSize()`).
  6. Pausar com alerta sempre que detectar CAPTCHA ou tela inesperada.
  7. Ao confirmar Caixa de Entrada: salvar conta e IP imediatamente no SQLite (nunca perder progresso) e aguardar intervalo antes da próxima conta.
  8. Ao encerrar lote/parar: restaurar Wi-Fi se configurado.

---

## 5. Evolução V1.1 (Aprovada e Implementada)
- **Aba Fluxo & Presets**: presets prontos (`Completo`, `Direto c/ 2FA`, `Só Outlook`) + editor de presets customizados (toggles individuais por etapa) + visualização passo a passo do pipeline.
- **Seleção flexível em Operação**: checkbox por celular + `Selecionar Todos` + `Limpar` + `Marcar N` celulares + iniciar/pausar/parar selecionados.
- **Facebook + 2FA + TOTP local**: fluxo `facebook-flow.ts` (cookies G1 opcionais, cadastro FB + leitura de código via aba Outlook, aquecimento opcional, ativação de 2FA) e gerador TOTP de 6 dígitos ao vivo na aba **Contas** (com status 24h e exportação CSV/TXT/JSON incluindo `fb_2fa`).
- **Fora de escopo atual**: conexão ADB via Wi-Fi (incompatível com rotação 4G + Modo Avião) e auto-update online.
