# Plano — Dashboard Glass (visual novo)

> Status: **Fases 1 e 2 concluídas (2026-12-10)** — aguardando teste do operador antes da Fase 3. Visual aprovado via protótipo `docs/prototypes/dashboard-glass.html`. Backup do tema antigo: `src/renderer/styles.v1.css.bak` e `App.v1.tsx.bak`.

## Objetivo
Trocar o visual do renderer pelo estilo "vidro âmbar/laranja" do protótipo e adicionar as telas **Visão geral** e **Relatórios**, sem mudar backend, fluxos nem dados salvos.

## Fora do escopo
- Nenhuma mudança em `src/main/engine`, `flows`, ADB, Pequi ou no formato de `data/`.
- Sem libs novas de gráfico/ícone: SVG próprio (igual ao protótipo), pra não inchar o executável.
- "Falhas por etapa" com dado real → fase 4 (exige registrar falhas, hoje não persistidas).

## Fase 1 — Base visual (sem mudar comportamento)
- `styles.css`: novos tokens (cores, vidro, raios) no lugar da paleta azul atual.
- `App.tsx`: sidebar fina de ícones **embutida no canto esquerdo da janela** (altura total, logo AF no topo, Relatórios/Config no rodapé) + abas em pílula no topo + janela de vidro.
- Manter os mesmos badges atuais (CAPTCHA/ATENÇÃO, USB, Pequi) adaptados ao novo layout.
- Transição de entrada dos painéis ao trocar de aba.
- Componentes compartilhados em `src/renderer/ui/`: `Icon` (feito na Fase 1); `GlassCard`, `Kpi`, `Sparkline`, `Ring`, `BarChart`, `LineChart` entram na Fase 2/3 quando forem usados.
- Páginas existentes (Operação, Presets, Celulares, Contas, Config) só ganham o novo estilo; lógica intacta.

## Fase 2 — Tela "Visão geral" (nova aba inicial)
Tudo com dados que já existem (`DashboardSummary`, `workers`, `devices`, contas):
- 6 KPIs: contas hoje, taxa de sucesso (`createdInRun` / `createdInRun + failedInRun`), celulares online, fila Outlook, erros hoje, IPs usados.
- Cartão "Operação ativa": preset em execução, progresso vs meta diária, contas por hora, botões Pausar / Ver logs (reusam ações da Operação).
- Cartões por celular: status do worker, etapa atual, contas hoje, IP atual.
- "Últimas contas": 3 mais recentes com etapas Outlook/FB/2FA pelo `status`.
- "Continue de onde parou": workers pausados ou em `waiting_human`.

## Fase 3 — Tela "Relatórios"
- Novo IPC somente leitura `getReports(rangeDays)` agregando as contas: contas por dia, tempo médio, por celular, por preset, IPs únicos.
- Filtro 7d / 30d / 90d.
- Exportar CSV reaproveita o export que já existe.

## Fase 4 — Falhas por etapa (opcional, depois)
- Registrar falha (etapa + motivo) numa tabela nova, separada das contas (não toca contas existentes).
- Liga o gráfico "Falhas por etapa" e a taxa de sucesso histórica.

## Verificação (cada fase)
- `npm run build` + testes (`vitest`) passando.
- Abrir o app real, print de cada tela e conferência com 1+ celular conectado.
- Conferir que `data/` não foi alterado (contagem de contas antes/depois).

## Ordem de entrega
Fase 1 → você testa → Fase 2 → você testa → Fase 3. Fase 4 só se aprovar.
