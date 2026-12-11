# AccountFarm — Base do Projeto

## Objetivo e Escopo
- Aplicativo desktop executável (Windows) com dashboard para criação assistida de contas, rodando ao longo do dia enquanto o operador estiver disponível.
- Foco atual: criação assistida de contas **Outlook + Facebook + 2FA** via **Presets configuráveis** controlando múltiplos celulares Android via USB/ADB (padrão de controle de dispositivo inspirado no Warmify em `A:\AutoWarmUp`).
- Público: você e 1 cliente externo em outro PC (precisa rodar fora do ambiente de dev, sem caminhos fixos nem credenciais embutidas).

## Decisões Fechadas (Não Discutir)
- Plataforma alvo: executável Windows distribuível.
- Stack: Electron + React + TypeScript (mesma base do Warmify).
- Fluxos e Presets: Outlook, Cookies G1, Facebook, Aquecimento inicial e 2FA local (TOTP) configuráveis por preset no dashboard.
- Controle mobile: celular Android via USB/ADB, rotação de IP 4G e navegador mobile.
- E-mail de recuperação: integração com API do Portal Pequi.
- Compatibilidade Multi-IA: `AGENTS.md`, `CLAUDE.md` e `GEMINI.md` no mesmo arquivo via hardlink.

## Regras Inegociáveis (NUNCA Fazer)
- NUNCA alterar, mover ou apagar arquivos em `A:\AutoWarmUp` (somente leitura como referência).
- NUNCA sobrescrever, apagar ou perder contas já criadas (`data/`).
- NUNCA embutir `.env`, senhas, tokens ou dados pessoais no executável distribuível nem em commits.
- NUNCA mudar arquitetura ou escopo sem plano aprovado antes.
- NUNCA afirmar que algo funciona sem rodar e comprovar.

## Formato de Comunicação
- Português, direto ao ponto, tópicos curtos, sem textão.
- Sempre mostrar o plano antes de codar.

## Mapa de Pastas (Onde Ler e Escrever)
- `docs/specs/` → Especificação aprovada do app (telas, fluxos, requisitos).
- `docs/plans/` → Planos de execução por fases.
- `docs/known-screens.md` → Histórico permanente de telas/popups de travamento resolvidos (atualizar sempre que uma nova tela for corrigida).
- `src/` → Base atual (CLI, ADB, rede 4G, Pequi, persona, storage, fluxo Outlook) — será reorganizada para Electron (`main` / `renderer` / `shared`).
- `data/` → Contas salvas e controle de IPs usados (dados locais do operador, fora do build).
- `debug/` → Screenshots e XMLs de diagnóstico da tela do celular.
- `tests/` → Testes automatizados.
