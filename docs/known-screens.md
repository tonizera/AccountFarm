# AccountFarm — Telas de Travamento Conhecidas e Resolvidas

Registro permanente de popups e telas reais que travaram a automação em aparelhos Android, com o diagnóstico e a regra definitiva aplicada em [popup-dismiss.ts](../src/main/core/popup-dismiss.ts).

## #01 — Popup Android "Salvar senha em Google?" (`NUNCA` / `AGORA NÃO`)
- **Sintoma**: Apareceu sobre a tela inicial do Facebook (`Comece a usar o Facebook com uma Conta da Meta`) e travou o fluxo em loop.
- **Causa raiz**: O robô procurava somente o texto `"AGORA NÃO"`, enquanto o Android/GMS exibiu o botão **`"NUNCA"`** (`resource-id="android:id/autofill_save_no"`).
- **Solução definitiva**: `dismissKnownSystemPopups` em [popup-dismiss.ts](../src/main/core/popup-dismiss.ts) agora:
  1. Detecta por `android:id/autofill_save_title` ou texto (`Salvar senha em Google` / `Gerenciador de senhas do Google`).
  2. Toca primeiro no `resourceId === 'android:id/autofill_save_no'` (independe de idioma e não sofre corte de altura).
  3. Fallback por texto (`NUNCA`, `AGORA NÃO`, `NEVER`, `NOT NOW`) e, em último caso, `KEYCODE_BACK`.
  4. Executado em **todos** os loops: Outlook, Facebook, Aquecimento e 2FA.

## #02 — Landing page Microsoft 365 rolada até o rodapé sem achar "Criar conta gratuita"
- **Sintoma**: Página abriu no 4G, o robô rolou antes de o botão hero carregar e foi descendo até *"Saiba mais sobre os produtos do Microsoft 365"* sem nunca voltar para o topo.
- **Causa raiz**: `offTop` usava `findNodesByText` (que já filtrava `h > 0`) combinado com `n.bounds.h === 0` — condição matematicamente impossível, então o robô nunca rolava para cima.
- **Solução definitiva**: Em [outlook-flow.ts](../src/main/flows/outlook-flow.ts):
  1. Dá uma espera extra (`1,6s`) na primeira leitura da landing M365 antes de rolar pela primeira vez.
  2. `shouldScrollUpOnM365Landing` inspeciona todos os `nodes` (sem filtrar `h > 0`), diferencia elemento clipado no topo (`y1 <= 24%`) vs rodapé (`y1 >= 75%`), detecta textos de meio/rodapé e limita rolagens para baixo antes de voltar ao topo.

## #03 — Data de nascimento no Facebook como campo numérico `EditText (DD/MM/AAAA)`
- **Sintoma**: Na tela *"Qual é sua data de nascimento?"* do `m.facebook.com`, em vez do `DatePicker` nativo de calendário, o WebView abriu um `EditText` com máscara `DD/MM/AAAA` e teclado numérico.
- **Solução definitiva**: `fillAndroidDatePicker` em [facebook-flow.ts](../src/main/flows/facebook-flow.ts) agora verifica primeiro se há `EditText` sem `DatePicker` na tela e digita os 8 dígitos (`DDMMAAAA`) direto em menos de 1s, mantendo o `DatePicker` como fallback para aparelhos que exibirem o calendário.

## #04 — Primeiro código de 5 dígitos do Facebook atrasado em caixa Outlook recém-criada
- **Sintoma**: Quando o cadastro do Facebook envia o código segundos após a criação da caixa do Outlook, o 1º e-mail às vezes não chega na Caixa de Entrada nem no Lixo Eletrônico.
- **Solução definitiva**: Em [facebook-flow.ts](../src/main/flows/facebook-flow.ts):
  1. `fetchFbCodeFromOutlookTab` confere tanto `Caixa de Entrada` quanto `Lixo Eletrônico` (`junkemail`).
  2. Se não chegar na 1ª rodada, volta na aba do Facebook e toca automaticamente em **"Não recebi o código" → "Reenviar código de confirmação"** antes de buscar novamente.

## #05 — Login em Outlook existente em IP 4G novo ("Use sua senha" + "Quase lá" / "Verifique seu email")
- **Sintoma**: Ao retomar conta parcial em IP 4G novo, a Microsoft mostra primeiro *"Verifique seu email"* com link **`"Use sua senha"`** (e não *"Usar sua senha"*), depois *"Quase lá"* com botão **`"Envie um código para da*****@portalpequi.com"`**, e em seguida o campo `Email` para confirmar o endereço completo antes de disparar os 6 dígitos.
- **Solução definitiva**: Em [outlook-login-flow.ts](../src/main/flows/outlook-login-flow.ts):
  1. Aceita `us(e|ar) sua senha`.
  2. Toca automaticamente em `Envie um código para...`, preenche o `recoveryEmail`, toca em `Enviar código` e lê os 6 dígitos via API do Portal Pequi.

## #06 — Modal nativo `DatePicker` (`android:id/datePicker`) aberto sobre o WebView do Facebook
- **Sintoma**: Na etapa *"Qual é sua data de nascimento?"*, o modal nativo de calendário abriu após o timeout curto de `500ms`, ocultou o texto do WebView no `uiautomator dump`, estourou `unknownStreak >= 5` e disparou alerta de `"Aguardando Humano (CAPTCHA)"` enquanto estava na seleção de data. Além disso, o swipe da lista de anos começava em `0.28` (`y=655`, dentro do cabeçalho azul `476..732`) com fling rápido (`170ms`).
- **Solução definitiva**: Em [facebook-flow.ts](../src/main/flows/facebook-flow.ts), [App.tsx](../src/renderer/App.tsx) e [OperationPage.tsx](../src/renderer/pages/OperationPage.tsx):
  1. `isNativeDatePickerModalOpen` reconhece `android:id/datePicker`, `android:id/date_picker_header_year` e `android:id/date_picker_year_picker` mesmo quando o texto do WebView fica oculto atrás do modal.
  2. `fillAndroidDatePicker` faz polling de até `2,5s` para abrir o modal, pula o toque de abertura se o modal já estiver aberto, usa os `bounds` reais de `android:id/date_picker_year_picker` (`732..1662`) com swipe controlado (`340ms`) e reversão automática caso passe do ano alvo, e espera o modal fechar após `DEFINIR` antes de tocar em `Avançar`.
  3. O painel diferencia claramente `"CAPTCHA"` de `"ATENÇÃO MANUAL"` / `"Aguardando Humano"`.

## #07 — Falso-positivo de Caixa de Entrada na página comercial da Microsoft ("Sua caixa de entrada organizada")
- **Sintoma**: Na retomada de conta Outlook existente (`runOutlookLoginFlow`), `https://outlook.live.com/mail/0/` redirecionou para a landing deslogada com o texto *"Sua **caixa de entrada** organizada. Seu dia planejado."* e título truncado *"Calendário e email pessoais do Microsoft"*. A regex `/caixa de entrada/i` deu falso-positivo achando que já estava logada, pulou o login e depois abriu 12+ abas deslogadas ao procurar o código de 5 dígitos do Facebook.
- **Solução definitiva**: Em [outlook-login-flow.ts](../src/main/flows/outlook-login-flow.ts) e [facebook-flow.ts](../src/main/flows/facebook-flow.ts):
  1. Usa `https://outlook.live.com/mail/0/?nlp=1` para pular a landing comercial e ir direto à tela de login.
  2. `isOutlookInboxReady` bloqueia qualquer tela com `M365_MARKETING_LANDING_RE` (*"sua caixa de entrada organizada"*, *"criar conta gratuita"*, *"calendário e email pessoais do microsoft"*), e se cair nela rola/toca em `"Entrar"`.
  3. `fetchFbCodeFromOutlookTab` detecta se a aba do Outlook está deslogada e autentica automaticamente na hora (com suporte ao código do Portal Pequi), limitando a busca automática a 2 rodadas sem abrir abas infinitas.

## #08 — Modal de confirmação de senha no 2FA da Meta ("Para sua segurança, insira a senha novamente")
- **Sintoma**: Ao abrir `accountscenter.facebook.com/password_and_security/two_factor`, a Meta abriu o modal *"Para sua segurança, insira a senha novamente"* com `EditText` (`password="true"`) e botão `"Continuar"` inicialmente `enabled="false"`. A regex antiga procurava apenas `"insira novamente sua senha"`, e o contador usava `step >= 5` (total de ciclos) em vez de telas desconhecidas consecutivas, disparando alerta humano sem necessidade.
- **Solução definitiva**: Em [facebook-flow.ts](../src/main/flows/facebook-flow.ts):
  1. `isMeta2faPasswordPrompt` detecta qualquer `EditText` com `password="true"` ou variações como *"insira a senha novamente"*, digita `persona.fbPassword`, faz novo dump para pegar `"Continuar"` já habilitado e avança sozinho.
  2. Trocado `step >= 5` por `unknown2faStreak >= 5`, além de cobrir seletor de perfil, *"Ajude a proteger sua conta"* e rolagem automática em *"Instruções para configuração"*.

## #09 — Tela de bloqueio de deslizar da MIUI (`mWakefulness=Awake` + `showingAndNotOccluded=true`) e dump XML obsoleto
- **Sintoma**: Durante os 18s de Modo Avião na Redmi Note 9 (`M2003J15SC`), a tela caía no bloqueio de deslizar mantendo `mWakefulness=Awake` (por estar no USB). Além disso, `wm dismiss-keyguard` na MIUI deixava `showingAndNotOccluded=true`, fazendo `uiautomator dump` falhar com `ERROR: null root node` mas retornando `EXIT: 0`, lendo XML antigo do `/sdcard/accountfarm_ui.xml`.
- **Solução definitiva**: Em [adb-client.ts](../src/main/core/adb-client.ts) e [farm-orchestrator.ts](../src/main/engine/farm-orchestrator.ts):
  1. `wakeScreen` verifica tanto `mWakefulness` quanto `showing=/mIsShowing=/showingAndNotOccluded=` em `dumpsys window policy`, desbloqueando com `KEYCODE_WAKEUP` + swipe real (sem `wm dismiss-keyguard`) e é re-executado após `rotateIp4G`.
  2. `dumpUiNodes` sempre executa `rm -f /sdcard/accountfarm_ui.xml` antes do `uiautomator dump` para eliminar leituras de XML congelado.

## #10 — Contas Outlook externas (interface em Inglês, Termos Microsoft, sem e-mail de recuperação, 6 caixinhas OTP, código na aba "Other" e e-mail já usado no Facebook)
- **Sintoma**: Em contas `email:senha` vindas de fora: (a) a caixa abre em inglês (`Mail - ... - Outlook` e código do Facebook caindo na aba `Other`), (b) a Microsoft exibe *"Estamos atualizando os nossos termos"* e *"Ajude a proteger sua conta → Adicionar email"*, (c) a tela de 6 caixinhas `codeEntry-0..5` auto-submete no 6º dígito (enviar `KEYCODE_BACK` logo após invalida o código), e (d) alguns e-mails reciclados já possuem conta antiga no Facebook (*"Já existe uma conta associada a este email"*).
- **Solução definitiva**: Em [outlook-login-flow.ts](../src/main/flows/outlook-login-flow.ts), [facebook-flow.ts](../src/main/flows/facebook-flow.ts) e [persona.ts](../src/main/core/persona.ts):
  1. Aceite automático da tela de atualização de termos + criação e vinculação automática de e-mail Portal Pequi na tela *"Adicionar email"*, digitando 1 dígito por vez sem `KEYCODE_BACK` quando houver 6 caixas `EditText`.
  2. Reconhecimento da Caixa de Entrada em PT e EN (`isOutlookInboxReady` blindado contra falso-positivo de *"Entrar em sua conta"* e landing em inglês).
  3. Varredura completa de código no Outlook reutilizando a aba já logada: `Principal/Focused → Other/Outros → Busca Global ("facebook") → Spam/Lixo Eletrônico → Lixeira/Itens Excluídos` + reenvio automático.
  4. Persona brasileira real garantida quando o prefixo do e-mail não é nome próprio (`isKnownFirstName`), e descarte imediato quando o Facebook informa *"Já existe uma conta associada a este email"*.

## #11 — Landing M365 do Outlook: robô subindo e descendo sem achar "Criar conta gratuita"
- **Sintoma**: Na landing `microsoft.com/pt-br/microsoft-365/outlook/...` (Via Browser, Redmi Note 9 `M2003J15SC`), o robô gastava muito tempo rolando para cima e para baixo. O botão hero "Criar conta gratuita" fica abaixo da dobra (`[159,2079][500,2079]`); o swipe rápido antigo (~1100px em 270ms) gerava embalo (fling) e o botão pulava direto para **acima** da tela (`[159,232][500,232]`); a correção para cima (0.25→0.82 em 240ms) também passava do ponto. A regra `downScrolls >= 3` + regex de rodapé (`perguntas frequentes`, sempre presente na árvore do WebView) mantinha o vai-e-volta até acertar por sorte. Mais abaixo existe outro bloco "Entrar no Outlook" / "Entrar", que é o que aparecia na tela durante a oscilação. Além disso, o 1º dump após `pm clear` às vezes vem só com a barra de título (árvore do WebView vazia), e o título "Calendário e email pessoais do Microsoft Outlook" casava com a regex da landing, causando rolagem às cegas.
- **Solução definitiva**: Em [outlook-flow.ts](../src/main/flows/outlook-flow.ts):
  1. `decideM365LandingAction` decide `tap` / `up` / `down` / `wait` pela posição real do nó "Criar conta gratuita" (o WebView expõe a página inteira, achatando na borda o que está fora da tela). Só toca com altura >= 30px.
  2. `slowLandingScroll`: rolagem lenta e curta (~30% da tela em 0,8-1s, sem fling). Validado no aparelho: botão visível em 1-3 correções; no fluxo real, 1 rolada.
  3. Sem o botão na árvore -> espera 0,8s e re-lê (não rola); após 6 esperas recarrega a página (máx. 2x). Após 8 rolagens loga aviso.

## #12 — Press & Hold no Outlook
- **Sintoma**: A tela pede "Pressione e segure" / "Press and hold". O worker pausava como CAPTCHA genérico e o botão Continuar retomava o fluxo mesmo com o desafio ainda na tela. Na 1ª tentativa automática, o robô apertava e soltava rápido: o poll com `uiautomator dump` logo após o `DOWN` devolvia árvore incompleta (sem o texto) e o código tratava como "passou".
- **Solução definitiva**: Em `press-hold.ts` e `press-hold-session.ts`, o texto do Press & Hold é separado de puzzle e de outras verificações. Vale só para o passo de Outlook (criação e login da fila). O Facebook, inclusive o re-login do Outlook para buscar o código, não usa esse aperto. No Redmi/Via, `uiautomator dump` no meio do hold cancela o toque (~3–4s/dump); o aperto é contínuo num único shell (`DOWN; sleep; UP`) em fatias 12s+10s+8s, e a tela só é lida depois de soltar. Libera com evidência positiva: reticências/bolinhas, chrome do desafio sem "Pressione e segure", ou saída da tela — dump vazio/só título não libera. Métricas em `debug/ph_metrics/app_hold.jsonl`. Continuar usa a mesma regra. A barra de progresso não entra nessa decisão.

## #13 — Banner de cookies atrasado na landing M365 desviando o clique de "Criar conta gratuita" para "Veja a oferta >"
- **Sintoma**: O banner `"Usamos cookies opcionais..."` (~950px) carregava com atraso no topo da landing M365 enquanto o robô rolava/clicava em `"Criar conta gratuita"`. O layout shift colocou `"Veja a oferta >"` na coordenada do clique, abrindo *"Comparar todos os planos e preços do Microsoft 365"* e travando em *"Tela não reconhecida"*. Além disso, após rolar um pouco, `"Usamos cookies opcionais"` ficava com `h=0` no topo e o robô ignorava `Rejeitar` / `Gerenciar cookies` ainda visíveis.
- **Solução definitiva**: Em [outlook-flow.ts](../src/main/flows/outlook-flow.ts):
  1. `findMicrosoftCookieBannerButton` detecta o banner também quando `"Usamos cookies opcionais"` rolou para `h=0` mas `Aceitar`/`Rejeitar` + `Gerenciar cookies` seguem visíveis.
  2. Antes de clicar em `"Criar conta gratuita"`, confirma após `450ms` em um 2º dump que o botão permaneceu estável (`|Δy| <= 16px`) e que o banner de cookies não apareceu.
  3. `isM365WrongOfferPage` recupera automaticamente voltando para a landing M365 se cair na página comercial de planos/ofertas.

## #14 — Falso-positivo de CAPTCHA após Press & Hold passar (título da aba durante "Carregando...")
- **Sintoma**: Após o Press & Hold passar em ~5,8s, o loop lia a tela imediatamente enquanto o spinner `"Carregando..."` ainda estava no ar e o título da barra do navegador (`y < 11%`) mantinha `"Vamos provar que você é um ser humano"`, disparando pausa de CAPTCHA sem desafio real.
- **Solução definitiva**: Em [outlook-flow.ts](../src/main/flows/outlook-flow.ts) e [outlook-login-flow.ts](../src/main/flows/outlook-login-flow.ts):
  1. Aguarda `1,6s` após `runPressHoldResolution` retornar `'resume'`.
  2. `isTitleOnlyHumanChallengeLoading` identifica quando o texto de desafio está apenas na barra superior (`y < 11%`) sem nenhum texto de desafio no corpo da página, aguardando até 5 leituras (`~6s`) antes de pausar.

## #15 — Erro pós-cadastro Microsoft "Site temporariamente indisponível para manutenção"
- **Sintoma**: Após passar o Press & Hold, a Microsoft eventualmente redirecionou para *"Site temporariamente indisponível para manutenção. Tente novamente mais tarde."* e o robô travava em *"Tela não reconhecida"*.
- **Solução definitiva**: Em [outlook-flow.ts](../src/main/flows/outlook-flow.ts), ao detectar a tela após `enteredPassword`, verifica 1x se `outlook.live.com/mail/0/?nlp=1` já entrou logado; caso caia na tela de login (`Entrar em sua conta`), encerra a tentativa limpo (`completed: false`) sem travar o operador.

## #16 — `uiautomator dump` travando em `futex_wait_queue_me` e falhando com `Killed`
- **Sintoma**: Na landing M365 (árvore XML ~360 KB), quando a 1ª leitura de `dumpUiNodes()` estourava os 18s, o processo `uiautomator` permanecia zumbi no Android (`futex_wait_queue_me`), e o fallback disparava outro `uiautomator dump` logo em seguida recebendo `Killed`, abortando a conta inteira de volta ao Modo Avião.
- **Solução definitiva**: Em [adb-client.ts](../src/main/core/adb-client.ts), `dumpUiNodes()` agora limpa eventuais processos zumbis (`pkill -f uiautomator >/dev/null 2>&1 || true`) antes do fallback e faz até 2 tentativas limpas antes de propagar erro.

## #17 — Tela "Adicione seu nome" preenchida mas não avançava após `KEYCODE_BACK` curto
- **Sintoma**: Após preencher Primeiro e Último nome, `sleep(120)` depois de `KEYCODE_BACK` era curto demais para a animação do teclado da MIUI recolher, fazendo o toque em `"Avançar"` (`y=1574..1678`) ser absorvido pelo teclado descendo. Como `enteredName = true` já tinha sido marcado, o loop ignorava a tela e pedia validação humana (*"Tela não reconhecida"*), mesmo depois de o operador clicar em `Continuar`.
- **Solução definitiva**: Em [outlook-flow.ts](../src/main/flows/outlook-flow.ts):
  1. `sleep` após `KEYCODE_BACK` elevado para `280–320ms` antes de tocar em `"Avançar"` (tempo real da animação do teclado na MIUI).
  2. `canRetryAlreadyFilledFormStep` permite re-clicar automaticamente em `"Avançar"` (até 2–3x) caso a tela de Nome/Data/Senha/Email continue aberta com campos preenchidos e sem erro de validação.

## #18 — Dropdown de "Mês" no cadastro Outlook fechando no pré-scroll (`birthMonth >= 8`)
- **Sintoma**: Em contas com mês de nascimento de agosto a dezembro (ex.: `08/12/1986`, 42% das personas), o robô selecionava o Dia mas ficava em loop infinito (~50s por tentativa, até pausar em *"Tela não reconhecida"*) sem conseguir selecionar o Mês.
- **Causa raiz**: No Via Browser/MIUI, o popup do Spinner de `Mês` abre **alinhado à esquerda** (`bounds=[0,553][376,1673]`) já exibindo todos os 12 meses visíveis. O `monthPreScroll = 'medium'` fazia swipe cego em `x=0.5` (`540px`), fora do popup, fechando-o antes da 1ª leitura. Além disso, `selectSpinnerOption` não excluía nós `android.widget.Spinner` ao buscar a opção, clicando no próprio Spinner em retentativas.
- **Solução definitiva**: Em [outlook-flow.ts](../src/main/flows/outlook-flow.ts):
  1. Removido o pré-scroll cego; `selectSpinnerOption` lê o dump primeiro, pula o campo se já estiver no valor certo e exclui `Spinner` via `findSpinnerOptionNode`.
  2. Quando precisa rolar (ex.: `Dia` 21..31), `getSpinnerListSwipeBox` calcula o `x` real do centro dos itens visíveis do popup para nunca tocar fora dele, e reabre o dropdown caso feche.
  3. Ao estourar o limite de 46 passos sem chegar na Caixa de Entrada, `runOutlookFlow` retorna `completed: false` (nunca salva conta inexistente).

## #19 — Busca do código de 5 dígitos do Facebook no Outlook: falso-positivo de "deslogada" (`?nlp=1`), Spam redirecionado e aba "Outros" ignorada
- **Sintoma**: Ao buscar o código de confirmação de 5 dígitos no Outlook, o robô disparou 4x `"Aba do Outlook estava deslogada"`, abriu 9 abas no Via Browser, nunca entrou em **"Outros"** nem em **"Spam / Lixo Eletrônico"** (só Principal e Lixeira) e pausou pedindo ação manual. Em contas recém-criadas, o código também pode só chegar no 3º envio.
- **Causa raiz**: `OUTLOOK_INBOX_URL` e `OUTLOOK_JUNK_URL` usavam `?nlp=1`, forçando redirecionamento via `login.live.com` (que disparava falso-positivo de deslogada e jogava `junkemail` de volta para a Caixa de Entrada). Além disso, `isOutlookInboxReady` não reconhecia pastas `Lixo Eletrônico` / `Itens Excluídos`, e a regex da aba `"Outros"` não cobria variações PT-BR com contador.
- **Solução definitiva**: Em [facebook-flow.ts](../src/main/flows/facebook-flow.ts):
  1. Removido `?nlp=1` das URLs de leitura da sessão já logada (`OUTLOOK_INBOX_URL`, `OUTLOOK_JUNK_URL`, `OUTLOOK_DELETED_URL`).
  2. `isOutlookLoggedInFolder` reconhece `Lixo Eletrônico` / `Junk Email` / `Itens Excluídos`, e `ensureOutlookAuthenticatedOnCurrentTab` confirma após `2,2s` antes de acionar re-login (se re-logar na etapa de Spam, reabre `junkemail`).
  3. `findOutlookOtherTabNode` amplia detecção de `"Outros"` / `"Other"`, busca sobe para até 3 rodadas (2 reenvios automáticos com espera de `5,5s`) e pausa registra `[WARN]` no log.

## #20 — Clique em "Criar conta gratuita" desviado para "Política de privacidade da Microsoft"
- **Sintoma**: Durante o carregamento da landing M365, o banner de cookies inseriu o link *"Política de privacidade"* sob o toque de *"Criar conta gratuita"*, abrindo *"Política de privacidade da Microsoft – Privacidade da Microsoft"* e travando em *"Tela não reconhecida"*.
- **Solução definitiva**: `isM365WrongOfferPage` em [outlook-flow.ts](../src/main/flows/outlook-flow.ts) agora também reconhece `Política de privacidade da Microsoft` / `Privacidade da Microsoft` / `Dados pessoais que coletamos`, recuperando automaticamente de volta à landing M365, e a checagem de estabilidade pré-clique roda sempre que o banner de cookies ainda não foi dispensado.

## #21 — `DatePicker` nativo do Facebook aberto na tela mas invisível no `uiautomator dump` (MIUI/Via Browser)
- **Sintoma**: Ao tocar no campo de data de nascimento no Facebook, o modal nativo `DatePicker` abria visualmente na tela, mas `uiautomator dump` continuava retornando apenas a janela do WebView ao fundo (sem `android:id/datePicker`). O robô retentava tocar no campo por trás do modal 7 vezes (~2 min) até pausar em *"Tela do Facebook precisa de atenção manual"*.
- **Solução definitiva**: Em `fillAndroidDatePicker` ([facebook-flow.ts](../src/main/flows/facebook-flow.ts)), se após abrir o campo o `dumpUiNodes` não enxergar `android:id/date_picker_header_year` / `date_picker_year_picker`, envia `KEYCODE_BACK` (`450ms`) para fechar o modal sem foco e reabre o campo (`550ms`), expondo imediatamente a janela do `DatePicker` ao `uiautomator`.

## #22 — Dígito residual no campo do código de 5 dígitos do Facebook ("O código é muito longo")
- **Sintoma**: Ao digitar `75381`, o `EditText` ficou com `975381` (dígito residual), exibindo *"O código é muito longo. Confira se ele está correto e tente novamente."*. Como `confirmedCode = true` já tinha sido marcado, o robô não redigitava e pausava em *"Tela do Facebook precisa de atenção manual"*.
- **Solução definitiva**: Em [facebook-flow.ts](../src/main/flows/facebook-flow.ts), limpa o campo via botão `"Limpar Código de confirmação"` se já houver texto antes de digitar, guarda `lastTypedFbCode` e, caso apareça `"O código é muito longo"` / `"tente novamente"` com `confirmedCode = true`, limpa e redigita automaticamente (até 2x).
