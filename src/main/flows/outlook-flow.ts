import type { HumanActionDecision } from '../../shared/types.js';
import { classifyScreenChallenge } from '../core/press-hold.js';
import {
  runPressHoldResolution,
  type ChallengeUpdate
} from '../core/press-hold-session.js';
import {
  findEditTexts,
  findNodesByText,
  focusAndTypeText,
  getScreenText,
  sleep,
  type AdbDeviceClient,
  type ScreenSize,
  type UiBounds,
  type UiNode
} from '../core/adb-client.js';
import { dismissFirstRunDialogs, openUrl } from '../core/browser.js';
import { dismissKnownSystemPopups } from '../core/popup-dismiss.js';
import type { PequiClient, PequiRecoveryAccount } from '../core/pequi-client.js';
import type { PersonaData } from '../core/persona.js';

const OUTLOOK_M365_URL =
  'https://www.microsoft.com/pt-br/microsoft-365/outlook/email-and-calendar-software-microsoft-outlook';

const CAPTCHA_RE =
  /(vamos provar que voc[eê] [eé] um ser humano|prove que voc[eê] n[aã]o [eé] um rob[oô]|pressione e segure|press and hold|desafio contra rob[oô]s|resolver o quebra-cabe[cç]a|verify you are human|arkose)/i;

const INBOX_READY_RE =
  /(email\s*[–-].*outlook|caixa de entrada|continuar para a caixa de entrada|bem-vindo ao outlook|inbox)/i;

export interface OutlookFlowContext {
  adb: Pick<
    AdbDeviceClient,
    | 'getScreenSize'
    | 'shell'
    | 'dumpUiNodes'
    | 'humanTap'
    | 'swipeProportional'
    | 'humanScrollDown'
    | 'pressKey'
    | 'typeText'
    | 'probeInputReport'
    | 'watchInput'
  >;
  browserPkg: string;
  persona: PersonaData;
  recovery: PequiRecoveryAccount;
  pequi?: Pick<PequiClient, 'waitForVerificationCode'>;
  signal?: AbortSignal;
  onLog?: (msg: string, level?: 'info' | 'warn' | 'error' | 'success') => void;
  onStage?: (stage: string) => void;
  onChallenge?: (event: ChallengeUpdate | null) => void;
  requestHumanAction: (req: {
    reason: string;
    instructions: string[];
  }) => Promise<HumanActionDecision>;
}

export interface OutlookFlowResult {
  email: string;
  password: string;
  completed: boolean;
  aborted?: boolean;
}

export function filterVisibleNodes(nodes: UiNode[], screen: ScreenSize): UiNode[] {
  const maxY = Math.round(screen.height * 0.89);
  return nodes.filter((n) => n.bounds && n.bounds.h > 0 && n.bounds.y1 < maxY);
}

/**
 * Detecta o banner de cookies da Microsoft na landing M365 mesmo quando o texto
 * "Usamos cookies opcionais" já foi rolado para fora do topo (h === 0), mas os
 * botões "Aceitar" / "Rejeitar" / "Gerenciar cookies" continuam na tela.
 */
export function findMicrosoftCookieBannerButton(nodes: UiNode[], screen: ScreenSize): UiNode | null {
  const fullText = getScreenText(nodes);
  const vis = filterVisibleNodes(nodes, screen);
  const visText = getScreenText(vis);
  const hasBanner =
    /usamos cookies opcionais/i.test(fullText) ||
    (/gerenciar cookies/i.test(visText) && /\b(aceitar|rejeitar)\b/i.test(visText));
  if (!hasBanner) return null;

  const minVisibleY = Math.round(screen.height * 0.08);
  const maxVisibleY = Math.round(screen.height * 0.89);
  const candidates = vis.filter(
    (n) =>
      n.bounds &&
      n.enabled &&
      n.bounds.h >= MIN_TAP_HEIGHT &&
      n.bounds.y1 >= minVisibleY &&
      n.bounds.y2 <= maxVisibleY
  );
  const accept = candidates.find((n) => /^aceitar$/i.test(n.text.trim()));
  if (accept) return accept;
  const reject = candidates.find((n) => /^rejeitar$/i.test(n.text.trim()));
  return reject ?? null;
}

/**
 * Detecta se o clique na landing M365 caiu por engano na página comercial de planos/ofertas
 * (ex.: "Veja a oferta >" após layout shift do banner de cookies).
 */
export function isM365WrongOfferPage(screenText: string): boolean {
  return /(comparar todos os planos e pre[cç]os|mantenha-se informado sobre ofertas especiais|assistente da loja est[aá] dispon[ií]vel|pol[ií]tica de privacidade da microsoft|privacidade da microsoft|microsoft privacy statement|dados pessoais que coletamos)/i.test(
    screenText
  );
}

const FORM_VALIDATION_ERROR_RE =
  /(j[aá] existe|j[aá] pertence|j[aá] est[aá] em uso|endereço de email inv[aá]lido|senha inv[aá]lida|obrigat[oó]ri|insira um|escolha outro|n[aã]o [eé] poss[ií]vel)/i;

/**
 * Permite clicar novamente em "Avançar" se um formulário já preenchido permaneceu na tela
 * (ex.: toque anterior absorvido pela animação de fechamento do teclado Android),
 * desde que os campos continuem preenchidos e não haja erro de validação.
 */
export function canRetryAlreadyFilledFormStep(
  screenText: string,
  inputs: UiNode[],
  requiredFilledCount: number
): boolean {
  if (FORM_VALIDATION_ERROR_RE.test(screenText)) return false;
  const filledCount = inputs.filter((n) => n.text.trim().length > 0).length;
  return filledCount >= requiredFilledCount;
}

/**
 * Retorna true quando o texto de verificação humana ("Vamos provar que você é um ser humano")
 * aparece apenas na barra de título do navegador (y < 11%) enquanto o corpo da página ainda
 * está no spinner "Carregando..." (ex.: logo após o Press & Hold ser aceito).
 */
export function isTitleOnlyHumanChallengeLoading(nodes: UiNode[], screen: ScreenSize): boolean {
  const vis = filterVisibleNodes(nodes, screen);
  const allText = getScreenText(vis);
  const allKind = classifyScreenChallenge(allText);
  if (allKind === 'press_hold') return false;
  if (allKind !== 'other_human' && !CAPTCHA_RE.test(allText)) return false;

  const bodyMinY = Math.round(screen.height * 0.11);
  const bodyNodes = vis.filter((n) => n.bounds && n.bounds.y1 >= bodyMinY);
  const bodyText = getScreenText(bodyNodes);
  return classifyScreenChallenge(bodyText) === null && !CAPTCHA_RE.test(bodyText);
}

export type M365LandingAction = 'tap' | 'up' | 'down' | 'wait';

/** Altura mínima (px) para considerar o botão realmente visível e seguro para tocar. */
const MIN_TAP_HEIGHT = 30;

/**
 * Decide a ação na landing M365 a partir da posição do botão "Criar conta gratuita".
 * O WebView expõe a página inteira na árvore de acessibilidade: elementos fora da tela
 * aparecem "achatados" na borda (ex.: [159,232][500,232] acima, [159,2079][500,2079] abaixo).
 * - tap: botão visível (altura >= 30px)
 * - up/down: botão cortado acima/abaixo -> rolar devagar nessa direção
 * - wait: botão ainda não está na árvore (WebView carregando / acessibilidade vazia) -> NÃO rolar às cegas
 */
const EXACT_CRIAR_CONTA_RE = /^criar conta gratuita$/i;

/** O texto exato do botão. Ignora o container "Criar conta gratuita no Outlook", cujo centro passa da palavra. */
export function pickCriarContaButton(nodes: UiNode[], screen: ScreenSize): UiNode | null {
  const maxVisibleY = Math.round(screen.height * 0.89);
  const minVisibleY = Math.round(screen.height * 0.08);
  const exact = nodes.filter(
    (n) =>
      n.bounds &&
      n.enabled &&
      EXACT_CRIAR_CONTA_RE.test(n.text.trim()) &&
      n.bounds.h >= MIN_TAP_HEIGHT &&
      n.bounds.y1 >= minVisibleY &&
      n.bounds.y2 <= maxVisibleY
  );
  exact.sort((a, b) => a.bounds!.w * a.bounds!.h - b.bounds!.w * b.bounds!.h);
  return exact[0] ?? null;
}

export function decideM365LandingAction(nodes: UiNode[], screen: ScreenSize): M365LandingAction {
  const btnNodes = nodes.filter(
    (n) => n.bounds && EXACT_CRIAR_CONTA_RE.test(n.text.trim())
  );
  if (btnNodes.length === 0) return 'wait';
  if (pickCriarContaButton(nodes, screen)) return 'tap';

  const ref = btnNodes.slice().sort((a, b) => a.bounds!.w * a.bounds!.h - b.bounds!.w * b.bounds!.h)[0];
  return ref.bounds!.y1 < screen.height * 0.5 ? 'up' : 'down';
}

/**
 * Rolagem direta e controlada (~50% da tela em ~500ms), sem fling de embalo.
 * Chega direto no botão "Criar conta gratuita" em 1 gesto em vez de descer em passos curtos.
 */
async function scrollLandingToCriarConta(
  adb: OutlookFlowContext['adb'],
  direction: 'up' | 'down'
): Promise<void> {
  if (direction === 'up') {
    const duration = 460 + Math.floor(Math.random() * 70);
    await adb.swipeProportional(0.5, 0.30, 0.5, 0.70, duration);
  } else {
    const duration = 480 + Math.floor(Math.random() * 70);
    await adb.swipeProportional(0.5, 0.78, 0.5, 0.28, duration);
  }
}

export function wrapAdbWithDumpCapture<
  T extends { dumpUiNodes: () => Promise<{ xml: string; nodes: UiNode[] }> }
>(adb: T, onNodes: (nodes: UiNode[]) => void): T {
  return new Proxy(adb, {
    get(target, prop) {
      if (prop === 'dumpUiNodes') {
        return async () => {
          const res = await target.dumpUiNodes();
          onNodes(res.nodes);
          return res;
        };
      }
      const val = Reflect.get(target, prop, target);
      return typeof val === 'function' ? val.bind(target) : val;
    }
  });
}

const MONTH_NAME_TO_NUM: Record<string, number> = {
  janeiro: 1,
  fevereiro: 2,
  março: 3,
  marco: 3,
  abril: 4,
  maio: 5,
  junho: 6,
  julho: 7,
  agosto: 8,
  setembro: 9,
  outubro: 10,
  novembro: 11,
  dezembro: 12
};

/**
 * Decide a direção de rolagem no popup de Spinner de Dia (1..31) ou Mês (1..12)
 * olhando os itens já visíveis na lista para corrigir imediatamente se um pré-scroll passar.
 */
export function findSpinnerOptionNode(
  nodes: UiNode[],
  screen: ScreenSize,
  optionRegex: RegExp
): UiNode | undefined {
  const minY = Math.round(screen.height * 0.06);
  const maxCy = Math.round(screen.height * 0.94);
  return findNodesByText(nodes, optionRegex).find(
    (n) =>
      !/Spinner/i.test(n.className) &&
      n.bounds &&
      n.bounds.h >= 24 &&
      n.bounds.y1 > minY &&
      n.bounds.cy < maxCy
  );
}

export function getSpinnerListSwipeBox(
  nodes: UiNode[],
  screen: ScreenSize,
  kind: 'day' | 'month'
): { xProp: number; yTopProp: number; yBotProp: number; count: number } | null {
  const minY = Math.round(screen.height * 0.06);
  const maxY = Math.round(screen.height * 0.94);
  const items: UiBounds[] = [];

  for (const n of nodes) {
    if (/Spinner/i.test(n.className) || !n.bounds || n.bounds.h < 24) continue;
    if (n.bounds.y1 <= minY || n.bounds.cy >= maxY) continue;
    const t = n.text.trim().toLowerCase();
    if (kind === 'day') {
      if (/^\d{1,2}$/.test(t)) {
        const num = Number(t);
        if (num >= 1 && num <= 31) items.push(n.bounds);
      }
    } else if (MONTH_NAME_TO_NUM[t]) {
      items.push(n.bounds);
    }
  }

  if (items.length < 2) return null;
  const avgCx = items.reduce((acc, b) => acc + b.cx, 0) / items.length;
  const minItemY = Math.min(...items.map((b) => b.y1));
  const maxItemY = Math.max(...items.map((b) => b.y2));
  const span = Math.max(120, maxItemY - minItemY);
  const yTop = Math.min(screen.height * 0.85, minItemY + span * 0.18);
  const yBot = Math.max(yTop + 80, Math.min(screen.height * 0.86, maxItemY - span * 0.14));

  return {
    xProp: Math.max(0.08, Math.min(0.92, avgCx / Math.max(1, screen.width))),
    yTopProp: Math.max(0.12, Math.min(0.82, yTop / Math.max(1, screen.height))),
    yBotProp: Math.max(0.20, Math.min(0.88, yBot / Math.max(1, screen.height))),
    count: items.length
  };
}

export function decideSpinnerSwipeDirection(
  nodes: UiNode[],
  screen: ScreenSize,
  target: { kind: 'day' | 'month'; value: number }
): 'up' | 'down' {
  const minY = Math.round(screen.height * 0.06);
  const maxY = Math.round(screen.height * 0.94);
  const visibleValues: number[] = [];

  for (const n of nodes) {
    if (/Spinner/i.test(n.className) || !n.bounds || n.bounds.h < 24) continue;
    if (n.bounds.y1 <= minY || n.bounds.cy >= maxY) continue;
    const t = n.text.trim().toLowerCase();
    if (target.kind === 'day') {
      if (/^\d{1,2}$/.test(t)) {
        const num = Number(t);
        if (num >= 1 && num <= 31) visibleValues.push(num);
      }
    } else {
      const m = MONTH_NAME_TO_NUM[t];
      if (m) visibleValues.push(m);
    }
  }

  if (visibleValues.length > 0) {
    const minVisible = Math.min(...visibleValues);
    if (minVisible > target.value) return 'up';
  }
  return 'down';
}

async function tapButton(
  adb: OutlookFlowContext['adb'],
  nodes: UiNode[],
  screen: ScreenSize,
  regex: RegExp,
  signal?: AbortSignal
): Promise<boolean> {
  const matches = findNodesByText(filterVisibleNodes(nodes, screen), regex).filter(
    (n) => n.enabled
  );
  if (matches.length === 0) return false;
  const btn =
    matches.find((n) => /Button/i.test(n.className)) ||
    matches.find((n) => n.clickable) ||
    matches[0];
  if (!btn?.bounds) return false;
  await adb.humanTap(btn.bounds.cx, btn.bounds.cy, { signal });
  return true;
}

async function tapButtonFast(
  adb: OutlookFlowContext['adb'],
  cachedNodes: UiNode[],
  screen: ScreenSize,
  regex: RegExp,
  signal?: AbortSignal
): Promise<boolean> {
  if (await tapButton(adb, cachedNodes, screen, regex, signal)) {
    return true;
  }
  const { nodes } = await adb.dumpUiNodes();
  return tapButton(adb, nodes, screen, regex, signal);
}

async function selectSpinnerOption(
  adb: OutlookFlowContext['adb'],
  screen: ScreenSize,
  spinnerBounds: UiBounds,
  optionRegex: RegExp,
  signal?: AbortSignal,
  opts?: {
    currentText?: string;
    target?: { kind: 'day' | 'month'; value: number };
  }
): Promise<boolean> {
  if (opts?.currentText && optionRegex.test(opts.currentText.trim())) {
    return true;
  }

  await adb.humanTap(spinnerBounds.cx, spinnerBounds.cy, {
    afterMinMs: 90,
    afterMaxMs: 140,
    signal
  });
  await sleep(340, signal);

  let reopenCount = 0;

  for (let attempt = 0; attempt < 7; attempt++) {
    const { nodes } = await adb.dumpUiNodes();
    const match = findSpinnerOptionNode(nodes, screen, optionRegex);
    if (match?.bounds) {
      await adb.humanTap(match.bounds.cx, match.bounds.cy, {
        afterMinMs: 90,
        afterMaxMs: 140,
        signal
      });
      await sleep(220, signal);
      return true;
    }

    const box = opts?.target ? getSpinnerListSwipeBox(nodes, screen, opts.target.kind) : null;
    if (!box && reopenCount < 2) {
      reopenCount++;
      await adb.humanTap(spinnerBounds.cx, spinnerBounds.cy, {
        afterMinMs: 90,
        afterMaxMs: 140,
        signal
      });
      await sleep(380, signal);
      continue;
    }

    const swipeX = box ? box.xProp : Math.max(0.12, Math.min(0.88, spinnerBounds.cx / Math.max(1, screen.width)));
    const yTop = box ? box.yTopProp : 0.26;
    const yBot = box ? box.yBotProp : 0.76;
    const dir = opts?.target ? decideSpinnerSwipeDirection(nodes, screen, opts.target) : 'down';
    if (dir === 'up') {
      await adb.swipeProportional(swipeX, yTop, swipeX, yBot, 220);
    } else {
      await adb.swipeProportional(swipeX, yBot, swipeX, yTop, 220);
    }
    await sleep(220, signal);
  }
  return false;
}

/**
 * Fluxo calibrado de criação de conta Outlook em navegador mobile Android.
 * - Coordenadas 100% proporcionais à resolução real do aparelho.
 * - Pausa automaticamente em CAPTCHAs / verificação humana sem tentar burlar.
 */
export async function runOutlookFlow(ctx: OutlookFlowContext): Promise<OutlookFlowResult> {
  const { adb, browserPkg, persona, recovery, pequi, signal, requestHumanAction } = ctx;
  const onLog = ctx.onLog ?? (() => {});
  const onStage = ctx.onStage ?? (() => {});

  const screen = await adb.getScreenSize();

  onStage('Abrindo página do Outlook');
  onLog('Abrindo página inicial do Outlook no navegador...');
  await openUrl(adb, browserPkg, OUTLOOK_M365_URL, signal, 550);
  let preloadedNodes = await dismissFirstRunDialogs(adb, 4, signal);

  let enteredEmail = false;
  let enteredPassword = false;
  let enteredBirthDate = false;
  let enteredName = false;
  let enteredRecovery = false;
  let checkedUnavailableInbox = false;
  let cookieBannerDismissed = false;
  let unknownStreak = 0;
  let titleOnlyChallengeWaits = 0;
  let landingWaits = 0;
  let landingReloads = 0;
  let landingScrolls = 0;
  let wrongOfferRecoveries = 0;
  let emailSubmitRetries = 0;
  let passwordSubmitRetries = 0;
  let birthSubmitRetries = 0;
  let nameSubmitRetries = 0;

  for (let step = 0; step < 46; step++) {
    if (signal?.aborted) {
      return { email: persona.outlookEmail, password: persona.outlookPassword, completed: false, aborted: true };
    }

    let nodes: UiNode[];
    if (preloadedNodes) {
      nodes = preloadedNodes;
      preloadedNodes = null;
    } else {
      ({ nodes } = await adb.dumpUiNodes());
    }
    const vis = filterVisibleNodes(nodes, screen);
    const screenText = getScreenText(vis);

    // 1. Caixa de entrada / Welcome Outlook -> concluído!
    if (
      enteredPassword &&
      INBOX_READY_RE.test(screenText) &&
      !/criar a sua senha|crie sua conta|sua caixa de entrada organizada|criar conta gratuita/i.test(
        screenText
      )
    ) {
      if (/continuar para a caixa de entrada/i.test(screenText)) {
        await tapButton(adb, nodes, screen, /continuar para a caixa de entrada/i, signal);
        await sleep(800, signal);
      }
      onStage('Conta criada com sucesso');
      onLog(`Conta Outlook criada: ${persona.outlookEmail}`, 'success');
      return {
        email: persona.outlookEmail,
        password: persona.outlookPassword,
        completed: true
      };
    }

    // 2. Popups conhecidos do Android / Google (ex.: "Salvar senha em Google?" -> NUNCA / AGORA NÃO)
    const popupRes = await dismissKnownSystemPopups(adb, nodes, signal);
    if (popupRes.dismissed) {
      onLog(`[Popup] Dispensado automaticamente (${popupRes.rule}).`);
      unknownStreak = 0;
      continue;
    }

    // 3. Press & Hold: o app segura o botão. Se o texto continuar, pausa. Outra verificação humana também pausa.
    const challengeKind = classifyScreenChallenge(screenText);
    if (challengeKind === 'press_hold') {
      titleOnlyChallengeWaits = 0;
      let lastChallengeNodes: UiNode[] | null = null;
      const trackedAdb = wrapAdbWithDumpCapture(adb, (captured) => {
        lastChallengeNodes = captured;
      });
      const outcome = await runPressHoldResolution({
        adb: trackedAdb,
        initialNodes: nodes,
        signal,
        onLog,
        onChallenge: ctx.onChallenge,
        requestHumanAction
      });
      unknownStreak = 0;
      if (outcome === 'stop') {
        return { email: persona.outlookEmail, password: persona.outlookPassword, completed: false, aborted: true };
      }
      if (outcome === 'skip') {
        return { email: persona.outlookEmail, password: persona.outlookPassword, completed: false };
      }
      // Se o último dump já trouxe a tela seguinte (ex.: "Ajude a proteger sua conta"), reaproveita sem sleep nem dump extra
      if (lastChallengeNodes) {
        const postVis = filterVisibleNodes(lastChallengeNodes, screen);
        const postText = getScreenText(postVis);
        const postChallenge = classifyScreenChallenge(postText);
        if (
          postChallenge === null &&
          !CAPTCHA_RE.test(postText) &&
          !isTitleOnlyHumanChallengeLoading(lastChallengeNodes, screen)
        ) {
          preloadedNodes = lastChallengeNodes;
          continue;
        }
      }
      // Caso contrário, aguarda transição pós-verificação sair do spinner "Carregando..."
      await sleep(1200, signal);
      continue;
    }
    if (challengeKind === 'other_human' || CAPTCHA_RE.test(screenText)) {
      if (isTitleOnlyHumanChallengeLoading(nodes, screen) && titleOnlyChallengeWaits < 5) {
        titleOnlyChallengeWaits++;
        onLog('Aguardando redirecionamento pós-verificação da Microsoft...');
        unknownStreak = 0;
        await sleep(1200, signal);
        continue;
      }
      titleOnlyChallengeWaits = 0;
      onStage('Aguardando resolução humana (CAPTCHA)');
      onLog('Verificação humana da Microsoft detectada — pausando para operador.', 'warn');
      const decision = await requestHumanAction({
        reason: 'Verificação humana da Microsoft (CAPTCHA)',
        instructions: [
          'Resolva o desafio na tela do celular ou via scrcpy.',
          'Assim que a tela do desafio sair, clique em "Continuar" no dashboard.'
        ]
      });
      unknownStreak = 0;
      if (decision === 'stop') {
        return { email: persona.outlookEmail, password: persona.outlookPassword, completed: false, aborted: true };
      }
      if (decision === 'skip') {
        return { email: persona.outlookEmail, password: persona.outlookPassword, completed: false };
      }
      await sleep(1200, signal);
      continue;
    }
    titleOnlyChallengeWaits = 0;

    // 3b. Pós-cadastro: Microsoft retornou "Site temporariamente indisponível"
    if (
      enteredPassword &&
      /(site temporariamente indispon[ií]vel|temporarily unavailable)/i.test(screenText)
    ) {
      if (!checkedUnavailableInbox) {
        checkedUnavailableInbox = true;
        onLog(
          'Microsoft retornou "Site temporariamente indisponível" — verificando se a caixa já foi criada...',
          'warn'
        );
        await openUrl(adb, browserPkg, 'https://outlook.live.com/mail/0/?nlp=1', signal, 1800);
        unknownStreak = 0;
        continue;
      }
      onLog('Microsoft manteve "Site temporariamente indisponível" — descartando tentativa.', 'warn');
      return { email: persona.outlookEmail, password: persona.outlookPassword, completed: false };
    }

    if (
      checkedUnavailableInbox &&
      /(entrar em sua conta|email,\s*telefone ou skype|sign in to your account)/i.test(screenText)
    ) {
      onLog(
        'Conta não foi concluída após erro temporário da Microsoft — descartando tentativa.',
        'warn'
      );
      return { email: persona.outlookEmail, password: persona.outlookPassword, completed: false };
    }

    // 4. Banner de cookies da Microsoft na landing page M365 (mesmo se o texto do topo rolou para h=0)
    if (!enteredEmail) {
      const cookieBtn = findMicrosoftCookieBannerButton(nodes, screen);
      if (cookieBtn?.bounds) {
        onLog(`Dispensando banner de cookies da Microsoft ("${cookieBtn.text.trim()}")...`);
        await adb.humanTap(cookieBtn.bounds.cx, cookieBtn.bounds.cy, { signal });
        cookieBannerDismissed = true;
        await sleep(650, signal);
        unknownStreak = 0;
        continue;
      }
    }

    // 4b. Recuperação se um layout shift abriu "Comparar todos os planos e preços" / Microsoft Store
    if (!enteredEmail && isM365WrongOfferPage(screenText) && wrongOfferRecoveries < 2) {
      wrongOfferRecoveries++;
      onLog(
        'Navegador caiu na página de planos/ofertas da Microsoft — voltando para a página do Outlook...',
        'warn'
      );
      await openUrl(adb, browserPkg, OUTLOOK_M365_URL, signal, 1200);
      landingWaits = 0;
      landingScrolls = 0;
      unknownStreak = 0;
      continue;
    }

    // 5. Landing page M365 -> ir direto ao botão "Criar conta gratuita" e clicar sem dumps redundantes
    if (
      !enteredEmail &&
      /calend[aá]rio e email pessoais do microsoft outlook|entre no outlook|saiba mais sobre os produtos do microsoft 365/i.test(
        screenText
      )
    ) {
      onStage('Acessando cadastro gratuito');
      const action = decideM365LandingAction(nodes, screen);
      if (action === 'tap') {
        const btn = pickCriarContaButton(nodes, screen);
        if (btn?.bounds) {
          let targetBounds = btn.bounds;
          // Confirma estabilidade num 2º dump sempre que o banner de cookies ainda não foi dispensado
          if (!cookieBannerDismissed) {
            await sleep(350, signal);
            const { nodes: confirmNodes } = await adb.dumpUiNodes();
            const lateCookieBtn = findMicrosoftCookieBannerButton(confirmNodes, screen);
            if (lateCookieBtn?.bounds) {
              onLog(
                `Banner de cookies apareceu antes do clique — dispensando ("${lateCookieBtn.text.trim()}")...`
              );
              await adb.humanTap(lateCookieBtn.bounds.cx, lateCookieBtn.bounds.cy, { signal });
              cookieBannerDismissed = true;
              await sleep(650, signal);
              unknownStreak = 0;
              continue;
            }
            const confirmBtn = pickCriarContaButton(confirmNodes, screen);
            if (!confirmBtn?.bounds || Math.abs(confirmBtn.bounds.cy - targetBounds.cy) > 16) {
              onLog('Layout da página mudou durante o carregamento — reavaliando botão...');
              unknownStreak = 0;
              continue;
            }
            targetBounds = confirmBtn.bounds;
          }
          onLog('Clicando em "Criar conta gratuita"...');
          await adb.humanTap(targetBounds.cx, targetBounds.cy, { jitter: 2, signal });
          await sleep(750, signal);
          landingScrolls = 0;
          unknownStreak = 0;
          continue;
        }
      }

      if (action === 'wait') {
        landingWaits++;
        if (landingWaits === 6 && landingReloads < 2) {
          landingReloads++;
          landingWaits = 0;
          onLog('Landing do Outlook sem o botão "Criar conta gratuita" — recarregando a página...', 'warn');
          await openUrl(adb, browserPkg, OUTLOOK_M365_URL, signal, 1500);
        } else {
          await sleep(800, signal);
        }
        unknownStreak = 0;
        continue;
      }

      landingScrolls++;
      if (landingScrolls === 8) {
        onLog('Muitas rolagens na landing do Outlook — verifique a tela (versão diferente da página?).', 'warn');
      }
      onLog(
        action === 'up'
          ? 'Botão "Criar conta gratuita" acima da tela — subindo até o botão...'
          : 'Botão "Criar conta gratuita" abaixo da tela — descendo direto até o botão...'
      );
      await scrollLandingToCriarConta(adb, action === 'up' ? 'up' : 'down');
      await sleep(240, signal);
      unknownStreak = 0;
      continue;
    }

    // 6. Tela "Crie sua conta da Microsoft" (Novo email)
    if (/(crie sua conta da microsoft|insira seu novo endere[cç]o de email)/i.test(screenText)) {
      const inputs = findEditTexts(vis);
      if (!enteredEmail && inputs.length > 0 && inputs[0].bounds) {
        const hasDomainSpinner = vis.some(
          (n) => /Spinner/i.test(n.className) && /outlook\.com/i.test(n.text)
        );
        const valueToType = hasDomainSpinner ? persona.outlookLocal : persona.outlookEmail;
        onStage('Preenchendo novo e-mail');
        onLog(`Preenchendo e-mail: ${persona.outlookEmail}`);
        await focusAndTypeText(adb, inputs[0].bounds, valueToType, { signal });
        await sleep(140, signal);
        await adb.pressKey('KEYCODE_BACK');
        await sleep(280, signal);
        await tapButtonFast(adb, nodes, screen, /^avan[cç]ar$/i, signal);
        enteredEmail = true;
        await sleep(850, signal);
        unknownStreak = 0;
        continue;
      }
      if (
        enteredEmail &&
        emailSubmitRetries < 2 &&
        canRetryAlreadyFilledFormStep(screenText, inputs, 1)
      ) {
        emailSubmitRetries++;
        onLog('Tela de e-mail ainda aberta após preencher — clicando em "Avançar" novamente...');
        await tapButtonFast(adb, nodes, screen, /^avan[cç]ar$/i, signal);
        await sleep(950, signal);
        unknownStreak = 0;
        continue;
      }
    }

    // 7. Tela "Criar a sua senha"
    if (/(criar a sua senha|criar uma senha|create a password)/i.test(screenText)) {
      const inputs = findEditTexts(vis);
      if (!enteredPassword && inputs.length > 0 && inputs[0].bounds) {
        onStage('Definindo senha');
        onLog('Preenchendo senha...');
        await focusAndTypeText(adb, inputs[0].bounds, persona.outlookPassword, { signal });
        await sleep(140, signal);
        await adb.pressKey('KEYCODE_BACK');
        await sleep(280, signal);
        await tapButtonFast(adb, nodes, screen, /^avan[cç]ar$/i, signal);
        enteredPassword = true;
        await sleep(850, signal);
        unknownStreak = 0;
        continue;
      }
      if (
        enteredPassword &&
        passwordSubmitRetries < 2 &&
        canRetryAlreadyFilledFormStep(screenText, inputs, 1)
      ) {
        passwordSubmitRetries++;
        onLog('Tela de senha ainda aberta após preencher — clicando em "Avançar" novamente...');
        await tapButtonFast(adb, nodes, screen, /^avan[cç]ar$/i, signal);
        await sleep(950, signal);
        unknownStreak = 0;
        continue;
      }
    }

    // 8. Tela "Adicionar alguns detalhes" (País, Dia, Mês, Ano)
    if (/adicionar alguns\s+detalhes|data de nascimento/i.test(screenText)) {
      const spinners = vis.filter((n) => /Spinner/i.test(n.className));
      const inputs = findEditTexts(vis);
      if (
        !enteredBirthDate &&
        spinners.length >= 3 &&
        spinners[1].bounds &&
        spinners[2].bounds &&
        inputs.length >= 1 &&
        inputs[0].bounds
      ) {
        onStage('Preenchendo data de nascimento');
        onLog(`Preenchendo data de nascimento: ${persona.birthDateBr}`);
        const okDay = await selectSpinnerOption(
          adb,
          screen,
          spinners[1].bounds,
          new RegExp(`^${persona.birthDay}$`),
          signal,
          { currentText: spinners[1].text, target: { kind: 'day', value: persona.birthDay } }
        );
        const okMonth = await selectSpinnerOption(
          adb,
          screen,
          spinners[2].bounds,
          new RegExp(`^${persona.birthMonthNamePt}$`, 'i'),
          signal,
          { currentText: spinners[2].text, target: { kind: 'month', value: persona.birthMonth } }
        );
        if (okDay && okMonth) {
          await focusAndTypeText(adb, inputs[0].bounds, String(persona.birthYear), {
            chunkSize: 8,
            signal
          });
          await sleep(80, signal);
          await adb.pressKey('KEYCODE_BACK');
          await sleep(300, signal);
          await tapButtonFast(adb, nodes, screen, /^avan[cç]ar$/i, signal);
          enteredBirthDate = true;
          await sleep(650, signal);
          unknownStreak = 0;
          continue;
        }
      }
      if (
        enteredBirthDate &&
        birthSubmitRetries < 2 &&
        canRetryAlreadyFilledFormStep(screenText, inputs, 1)
      ) {
        birthSubmitRetries++;
        onLog('Tela de data de nascimento ainda aberta — clicando em "Avançar" novamente...');
        await tapButtonFast(adb, nodes, screen, /^avan[cç]ar$/i, signal);
        await sleep(850, signal);
        unknownStreak = 0;
        continue;
      }
    }

    // 9. Tela "Adicione seu nome" (Primeiro nome, Último nome)
    if (/adicione seu nome|primeiro nome/i.test(screenText)) {
      const inputs = findEditTexts(vis);
      if (!enteredName && inputs.length >= 2 && inputs[0].bounds && inputs[1].bounds) {
        onStage('Preenchendo nome');
        onLog(`Preenchendo nome: ${persona.firstName} ${persona.lastName}`);
        const hadVisibleNext =
          findNodesByText(vis, /^avan[cç]ar$/i).filter((n) => n.enabled).length > 0;
        await focusAndTypeText(adb, inputs[0].bounds, persona.firstName, { signal });
        await sleep(60, signal);
        await focusAndTypeText(adb, inputs[1].bounds, persona.lastName, { signal });
        await sleep(90, signal);
        await adb.pressKey('KEYCODE_BACK');
        await sleep(320, signal);
        if (hadVisibleNext) {
          await tapButton(adb, nodes, screen, /^avan[cç]ar$/i, signal);
        } else {
          await adb.humanScrollDown(signal);
          ({ nodes } = await adb.dumpUiNodes());
          await tapButton(adb, nodes, screen, /^avan[cç]ar$/i, signal);
        }
        enteredName = true;
        await sleep(950, signal);
        unknownStreak = 0;
        continue;
      }
      if (
        enteredName &&
        nameSubmitRetries < 3 &&
        canRetryAlreadyFilledFormStep(screenText, inputs, 2)
      ) {
        nameSubmitRetries++;
        onLog('Tela de nome ainda aberta após preencher — clicando em "Avançar" novamente...');
        if (!(await tapButton(adb, nodes, screen, /^avan[cç]ar$/i, signal))) {
          await adb.humanScrollDown(signal);
          ({ nodes } = await adb.dumpUiNodes());
          await tapButton(adb, nodes, screen, /^avan[cç]ar$/i, signal);
        }
        await sleep(1100, signal);
        unknownStreak = 0;
        continue;
      }
    }

    // 10. Tela "Ajude a proteger sua conta" -> botão "Adicionar email"
    if (
      !enteredRecovery &&
      /ajude\s+a proteger sua conta/i.test(screenText) &&
      /adicionar email/i.test(screenText)
    ) {
      onStage('Configurando e-mail de recuperação');
      onLog('Clicando em "Adicionar email" (recuperação)...');
      await tapButton(adb, nodes, screen, /^adicionar email$/i, signal);
      await sleep(600, signal);
      unknownStreak = 0;
      continue;
    }

    // 11. Tela "Adicione um endereço de email" -> digita e-mail Pequi e busca código na API
    if (!enteredRecovery && /adicione um endere[cç]o de email/i.test(screenText)) {
      const inputs = findEditTexts(vis);
      if (inputs.length > 0 && inputs[0].bounds && recovery.email) {
        const sentAt = Date.now();
        onStage('Enviando código de recuperação (Pequi)');
        onLog(`Informando e-mail de recuperação: ${recovery.email}`);
        await focusAndTypeText(adb, inputs[0].bounds, recovery.email, { signal });
        await sleep(160, signal);
        await adb.pressKey('KEYCODE_BACK');
        await sleep(180, signal);
        await tapButtonFast(adb, nodes, screen, /^avan[cç]ar$/i, signal);
        enteredRecovery = true;
        await sleep(950, signal);

        if (pequi) {
          onStage('Aguardando código no Portal Pequi');
          onLog('Aguardando código de segurança via API Portal Pequi...');
          const found = await pequi.waitForVerificationCode(recovery.email, recovery.password, {
            afterMs: sentAt - 15_000,
            timeoutMs: 75_000,
            pollMs: 1800,
            signal
          });
          if (found?.code) {
            onLog(`Código recebido do Portal Pequi: ${found.code}`, 'success');
            ({ nodes } = await adb.dumpUiNodes());
            const codeInputs = findEditTexts(filterVisibleNodes(nodes, screen));
            if (codeInputs.length > 0 && codeInputs[0].bounds) {
              await focusAndTypeText(adb, codeInputs[0].bounds, found.code, {
                chunkSize: 8,
                signal
              });
              await sleep(160, signal);
              await adb.pressKey('KEYCODE_BACK');
              await sleep(180, signal);
              await tapButtonFast(adb, nodes, screen, /^(avan[cç]ar|verificar|confirmar)$/i, signal);
              await sleep(1600, signal);
            }
          } else {
            onLog('Código não chegou no prazo — aguardando ação manual.', 'warn');
          }
        }
        unknownStreak = 0;
        continue;
      }
    }

    // 12. Tela "Continuar conectado?" -> Sim
    if (/continuar conectado|stay signed in/i.test(screenText)) {
      await tapButton(adb, nodes, screen, /^(sim|yes)$/i, signal);
      await sleep(950, signal);
      unknownStreak = 0;
      continue;
    }

    unknownStreak++;
    if (unknownStreak >= 7) {
      onStage('Tela requer atenção manual');
      onLog('Tela não reconhecida — aguardando operador.', 'warn');
      const decision = await requestHumanAction({
        reason: 'Tela do Outlook precisa de atenção manual',
        instructions: [
          'Verifique a tela atual do aparelho (ou abra o espelhamento scrcpy).',
          'Complete a etapa manualmente e clique em "Continuar" (ou "Pular" para ir para a próxima conta).'
        ]
      });
      unknownStreak = 0;
      if (decision === 'stop') {
        return { email: persona.outlookEmail, password: persona.outlookPassword, completed: false, aborted: true };
      }
      if (decision === 'skip') {
        return { email: persona.outlookEmail, password: persona.outlookPassword, completed: false };
      }
    }
    await sleep(480, signal);
  }

  return {
    email: persona.outlookEmail,
    password: persona.outlookPassword,
    completed: false
  };
}
