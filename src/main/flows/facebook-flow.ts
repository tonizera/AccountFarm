import type { HumanActionDecision } from '../../shared/types.js';
import {
  findEditTexts,
  findNodesByText,
  focusAndTypeText,
  getScreenText,
  randomBetween,
  sleep,
  type AdbDeviceClient,
  type ScreenSize,
  type UiNode
} from '../core/adb-client.js';
import { dismissFirstRunDialogs, openUrl } from '../core/browser.js';
import type { PequiClient } from '../core/pequi-client.js';
import { dismissKnownSystemPopups } from '../core/popup-dismiss.js';
import type { PersonaData } from '../core/persona.js';
import { extractTotpSecretFromText, generateTotp } from '../core/totp.js';
import { filterVisibleNodes } from './outlook-flow.js';
import {
  isOutlookInboxReady,
  M365_MARKETING_LANDING_RE,
  runOutlookLoginFlow
} from './outlook-login-flow.js';

const COOKIE_WARMUP_URL = 'https://g1.globo.com/';
const FB_REG_URL = 'https://m.facebook.com/reg/';
const OUTLOOK_INBOX_URL = 'https://outlook.live.com/mail/0/';
const OUTLOOK_JUNK_URL = 'https://outlook.live.com/mail/0/junkemail';
const OUTLOOK_DELETED_URL = 'https://outlook.live.com/mail/0/deleteditems';
const FB_2FA_URL = 'https://accountscenter.facebook.com/password_and_security/two_factor';

const FB_CHALLENGE_RE =
  /(confirme que [eé] voc[eê]|verifica[cç][aã]o de seguran[cç]a|captcha|v[ií]deo selfie|envie uma foto|precisamos confirmar sua identidade|sua conta foi suspensa|digite os caracteres)/i;

const MONTHS_PT_LOWER = [
  'janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho',
  'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'
];

export interface FacebookFlowContext {
  adb: Pick<
    AdbDeviceClient,
    | 'getScreenSize'
    | 'shell'
    | 'dumpUiNodes'
    | 'tap'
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
  recoveryEmail?: string;
  recoveryPassword?: string;
  pequi?: Pick<PequiClient, 'waitForVerificationCode'> &
    Partial<Pick<PequiClient, 'createCustomEmail'>>;
  collectCookies: boolean;
  warmupFacebook: boolean;
  warmupMinSeconds?: number;
  warmupMaxSeconds?: number;
  enable2fa: boolean;
  resumeFromCurrentScreen?: boolean;
  autoSkipOnIntervention?: boolean;
  signal?: AbortSignal;
  onLog?: (msg: string, level?: 'info' | 'warn' | 'error' | 'success') => void;
  onStage?: (stage: string) => void;
  onPhaseChange?: (phase: 'cookies' | 'facebook' | 'warmup' | '2fa') => void;
  requestHumanAction: (req: {
    reason: string;
    instructions: string[];
  }) => Promise<HumanActionDecision>;
}

export interface FacebookFlowResult {
  completed: boolean;
  aborted?: boolean;
  skipReason?: string;
  fbEmail: string;
  fbPassword: string;
  totpSecret: string;
}

async function tapButton(
  adb: FacebookFlowContext['adb'],
  nodes: UiNode[],
  screen: ScreenSize,
  regex: RegExp,
  signal?: AbortSignal
): Promise<boolean> {
  const matches = findNodesByText(filterVisibleNodes(nodes, screen), regex).filter(
    (n) => n.enabled
  );
  if (matches.length === 0) return false;
  const target =
    matches.find((n) => /Button|RadioButton/i.test(n.className)) ||
    matches.find((n) => n.clickable) ||
    matches[0];
  if (!target?.bounds) return false;
  await adb.humanTap(target.bounds.cx, target.bounds.cy, { signal });
  return true;
}

async function tapButtonFast(
  adb: FacebookFlowContext['adb'],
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

export function isNativeDatePickerModalOpen(nodes: UiNode[]): boolean {
  return nodes.some(
    (n) =>
      n.resourceId === 'android:id/datePicker' ||
      n.resourceId === 'android:id/date_picker_header_year' ||
      n.resourceId === 'android:id/date_picker_year_picker'
  );
}

export async function fillAndroidDatePicker(
  adb: FacebookFlowContext['adb'],
  screen: ScreenSize,
  persona: PersonaData,
  onLog: (msg: string) => void,
  signal?: AbortSignal,
  initialNodes?: UiNode[],
  outAfterClose?: { nodes?: UiNode[] }
): Promise<boolean> {
  let nodes = initialNodes ?? (await adb.dumpUiNodes()).nodes;
  const vis = filterVisibleNodes(nodes, screen);

  // Novo layout mobile: campo numérico direto EditText (DD/MM/AAAA) — digita os 8 dígitos em <1s
  if (!isNativeDatePickerModalOpen(nodes)) {
    const dateInputs = findEditTexts(vis);
    if (
      dateInputs.length > 0 &&
      dateInputs[0].bounds &&
      !vis.some((n) => /DatePicker|Spinner/i.test(n.className))
    ) {
      const digitsOnly = persona.birthDateBr.replace(/\D/g, '');
      await focusAndTypeText(adb, dateInputs[0].bounds, digitsOnly, {
        chunkSize: 10,
        signal
      });
      await sleep(150, signal);
      onLog(`[Facebook] Data de nascimento digitada: ${persona.birthDateBr}`);
      return true;
    }
  }

  let yearHeader = nodes.find(
    (n) => n.resourceId === 'android:id/date_picker_header_year' && n.bounds
  );
  let inYearPicker = nodes.some((n) => n.resourceId === 'android:id/date_picker_year_picker');

  // Abre o modal nativo somente se ainda não estiver aberto na tela
  if (!yearHeader?.bounds && !inYearPicker) {
    const pickerField =
      vis.find((n) => /DatePicker|Spinner/i.test(n.className) && n.bounds) ||
      findNodesByText(vis, /data de nascimento/i).find((n) => n.clickable && n.bounds);
    if (!pickerField?.bounds) return false;

    for (let openTry = 0; openTry < 2; openTry++) {
      if (openTry > 0) {
        // MIUI/WebView às vezes abre o AlertDialog do DatePicker sem dar foco de acessibilidade ao uiautomator;
        // fechar com BACK e reabrir força o foco na janela do modal imediatamente.
        await adb.pressKey('KEYCODE_BACK');
        await sleep(450, signal);
      }
      await adb.humanTap(pickerField.bounds.cx, pickerField.bounds.cy, {
        afterMinMs: 90,
        afterMaxMs: 150,
        signal
      });
      await sleep(550, signal);

      for (let poll = 0; poll < 4; poll++) {
        ({ nodes } = await adb.dumpUiNodes());
        yearHeader = nodes.find(
          (n) => n.resourceId === 'android:id/date_picker_header_year' && n.bounds
        );
        inYearPicker = nodes.some((n) => n.resourceId === 'android:id/date_picker_year_picker');
        if (yearHeader?.bounds || inYearPicker) break;
        await sleep(240, signal);
      }
      if (yearHeader?.bounds || inYearPicker) break;
    }
  }

  const targetYearStr = String(persona.birthYear);
  let yearSelected = !inYearPicker && yearHeader?.text.trim() === targetYearStr;

  if (!yearSelected) {
    if (!inYearPicker) {
      if (!yearHeader?.bounds) return false;
      await adb.humanTap(yearHeader.bounds.cx, yearHeader.bounds.cy, {
        afterMinMs: 90,
        afterMaxMs: 140,
        signal
      });
      await sleep(220, signal);
    }

    for (let i = 0; i < 16; i++) {
      ({ nodes } = await adb.dumpUiNodes());
      const listContainer = nodes.find(
        (n) =>
          (n.resourceId === 'android:id/date_picker_year_picker' ||
            n.resourceId === 'android:id/animator') &&
          n.bounds
      );
      const yMin = listContainer?.bounds
        ? listContainer.bounds.y1 + 8
        : Math.round(screen.height * 0.31);
      const yMax = listContainer?.bounds
        ? listContainer.bounds.y2 - 8
        : Math.round(screen.height * 0.71);

      const yNode = nodes.find(
        (n) =>
          n.resourceId !== 'android:id/date_picker_header_year' &&
          n.text.trim() === targetYearStr &&
          n.bounds &&
          n.bounds.h > 0 &&
          n.bounds.y1 >= yMin &&
          n.bounds.y2 <= yMax
      );
      if (yNode?.bounds) {
        await adb.humanTap(yNode.bounds.cx, yNode.bounds.cy, {
          afterMinMs: 90,
          afterMaxMs: 140,
          signal
        });
        yearSelected = true;
        await sleep(200, signal);
        break;
      }

      const visibleYears = nodes
        .filter(
          (n) =>
            n.resourceId !== 'android:id/date_picker_header_year' &&
            /^\d{4}$/.test(n.text.trim()) &&
            n.bounds &&
            n.bounds.h > 0 &&
            n.bounds.y1 >= yMin &&
            n.bounds.y2 <= yMax
        )
        .map((n) => Number(n.text.trim()));

      const minVis = visibleYears.length > 0 ? Math.min(...visibleYears) : persona.birthYear + 20;
      const maxVis = visibleYears.length > 0 ? Math.max(...visibleYears) : persona.birthYear + 20;
      const needScrollToHigherYears = visibleYears.length > 0 && maxVis < persona.birthYear;
      const yearsAway = needScrollToHigherYears
        ? persona.birthYear - maxVis
        : Math.max(1, minVis - persona.birthYear);

      // Longe (>= 9 anos): fling controlado dentro da lista; perto (< 9 anos): arrasto preciso sem passar do ponto
      const isFar = yearsAway >= 9;
      const topRatioInList = isFar ? 0.14 : 0.24;
      const botRatioInList = isFar ? 0.86 : 0.74;
      const swipeDuration = yearsAway >= 18 ? 145 : yearsAway >= 9 ? 205 : 310;

      const topProp = listContainer?.bounds
        ? (listContainer.bounds.y1 + listContainer.bounds.h * topRatioInList) / screen.height
        : 0.36;
      const botProp = listContainer?.bounds
        ? (listContainer.bounds.y1 + listContainer.bounds.h * botRatioInList) / screen.height
        : 0.67;

      if (needScrollToHigherYears) {
        await adb.swipeProportional(0.5, botProp, 0.5, topProp, swipeDuration);
      } else {
        await adb.swipeProportional(0.5, topProp, 0.5, botProp, swipeDuration);
      }
      await sleep(220, signal);
    }
  }
  if (!yearSelected) return false;

  // Lê o mês atual e salta direto o número exato de meses em um único comando shell
  ({ nodes } = await adb.dumpUiNodes());
  let changedMonth = false;
  const sampleDay = nodes.find((n) => n.text === '15' && n.contentDesc);
  if (sampleDay) {
    const descLower = sampleDay.contentDesc.toLowerCase();
    const currentMonthIdx = MONTHS_PT_LOWER.findIndex((m) => descLower.includes(m));
    if (currentMonthIdx !== -1) {
      const currentMonth = currentMonthIdx + 1;
      const diff = persona.birthMonth - currentMonth;
      if (diff !== 0) {
        const btnId = diff < 0 ? 'android:id/prev' : 'android:id/next';
        const navBtn = nodes.find((n) => n.resourceId === btnId && n.bounds);
        if (navBtn?.bounds) {
          const clicks = Math.abs(diff);
          const cx = Math.round(navBtn.bounds.cx);
          const cy = Math.round(navBtn.bounds.cy);
          if (clicks === 1) {
            await adb.tap(cx, cy);
          } else {
            const batchedCmd = Array.from({ length: clicks }, () => `input tap ${cx} ${cy}`).join(
              '; sleep 0.06; '
            );
            await adb.shell(batchedCmd);
          }
          changedMonth = true;
          await sleep(180, signal);
        }
      }
    }
  }

  if (changedMonth) {
    ({ nodes } = await adb.dumpUiNodes());
  }
  const dayMinY = Math.round(screen.height * 0.36);
  const dayMaxY = Math.round(screen.height * 0.75);
  const dayContentRe = new RegExp(`^0?${persona.birthDay}\\s+\\S+\\s+\\d{4}`, 'i');
  const dayNode =
    nodes.find(
      (n) =>
        n.text.trim() === String(persona.birthDay) &&
        dayContentRe.test(n.contentDesc) &&
        n.bounds
    ) ||
    findNodesByText(nodes, new RegExp(`^${persona.birthDay}$`)).find(
      (n) => n.bounds && n.bounds.y1 > dayMinY && n.bounds.y2 < dayMaxY
    );

  if (dayNode?.bounds) {
    await adb.humanTap(dayNode.bounds.cx, dayNode.bounds.cy, {
      afterMinMs: 80,
      afterMaxMs: 130,
      signal
    });
  }

  const okBtn =
    nodes.find((n) => n.resourceId === 'android:id/button1' && n.bounds) ||
    findNodesByText(nodes, /^(definir|ok|set)$/i).find((n) => n.bounds);
  if (okBtn?.bounds) {
    await adb.humanTap(okBtn.bounds.cx, okBtn.bounds.cy, {
      afterMinMs: 90,
      afterMaxMs: 140,
      signal
    });
    for (let w = 0; w < 5; w++) {
      await sleep(160, signal);
      ({ nodes } = await adb.dumpUiNodes());
      if (!isNativeDatePickerModalOpen(nodes)) {
        if (outAfterClose) outAfterClose.nodes = nodes;
        break;
      }
    }
  }

  onLog(`[Facebook] Data de nascimento definida: ${persona.birthDateBr}`);
  return true;
}

async function switchBackToFacebookTab(
  adb: FacebookFlowContext['adb'],
  screen: ScreenSize,
  signal?: AbortSignal
): Promise<void> {
  let { nodes } = await adb.dumpUiNodes();
  const tabBtn = nodes.find((n) => /^\d+\s+(abas?|tabs?)$/i.test(n.contentDesc) && n.bounds);
  const tabX = tabBtn?.bounds ? tabBtn.bounds.cx : Math.round(screen.width * 0.7);
  const tabY = tabBtn?.bounds ? tabBtn.bounds.cy : Math.round(screen.height * 0.9);
  await adb.humanTap(tabX, tabY, { signal });
  await sleep(1100, signal);

  for (let scrollTry = 0; scrollTry < 3; scrollTry++) {
    ({ nodes } = await adb.dumpUiNodes());
    const fbTab = nodes.find(
      (n) =>
        /^(facebook|participe do facebook|join facebook|confirme sua conta|insira o c[oó]digo)/i.test(
          (n.text || '').trim()
        ) &&
        n.bounds &&
        n.bounds.h > 0 &&
        n.bounds.y1 > screen.height * 0.14
    );
    if (fbTab?.bounds) {
      await adb.humanTap(fbTab.bounds.cx, fbTab.bounds.cy, { signal });
      await sleep(1800, signal);
      return;
    }
    await adb.swipeProportional(0.5, 0.35, 0.5, 0.78, 280);
    await sleep(600, signal);
  }
}

async function switchToExistingOutlookTab(
  adb: FacebookFlowContext['adb'],
  screen: ScreenSize,
  signal?: AbortSignal
): Promise<boolean> {
  let { nodes } = await adb.dumpUiNodes();
  const tabBtn = nodes.find((n) => /^\d+\s+(abas?|tabs?)$/i.test(n.contentDesc) && n.bounds);
  if (!tabBtn?.bounds) return false;

  await adb.humanTap(tabBtn.bounds.cx, tabBtn.bounds.cy, { signal });
  await sleep(1000, signal);

  for (let scrollTry = 0; scrollTry < 3; scrollTry++) {
    ({ nodes } = await adb.dumpUiNodes());
    const loggedOutlookTab = nodes.find((n) => {
      const t = (n.text || '').trim();
      return (
        /((?:mail|email)\s*[–-].*outlook|caixa de entrada.*outlook)/i.test(t) &&
        !/entrar|sign in/i.test(t) &&
        n.bounds &&
        n.bounds.h > 0 &&
        n.bounds.y1 > screen.height * 0.14
      );
    });
    if (loggedOutlookTab?.bounds) {
      await adb.humanTap(loggedOutlookTab.bounds.cx, loggedOutlookTab.bounds.cy, { signal });
      await sleep(1800, signal);
      return true;
    }
    await adb.swipeProportional(0.5, 0.35, 0.5, 0.78, 280);
    await sleep(600, signal);
  }

  // Fecha o seletor de abas caso não ache
  await adb.pressKey('KEYCODE_BACK');
  await sleep(500, signal);
  return false;
}

export function extractFb5DigitCode(fullTxt: string): string | null {
  const patterns = [
    /\bFB[- ]?(\d{5})\b/i,
    /\b(\d{5})\s+(?:[eé]\s+o?\s*seu\s+c[oó]digo|is\s+your\s+Facebook\s+confirmation\s+code|is\s+your\s+confirmation\s+code)/i,
    /Facebook,\s*(\d{5})\b/i,
    /(?:c[oó]digo\s+de\s+confirma[cç][aã]o|confirmation\s+code)[^0-9]{0,45}\b(\d{5})\b/i
  ];
  for (const re of patterns) {
    const m = fullTxt.match(re);
    if (m?.[1] && m[1] !== '94025') {
      return m[1];
    }
  }
  return null;
}

export function isOutlookLoggedInFolder(screenText: string): boolean {
  if (isOutlookInboxReady(screenText)) return true;
  if (M365_MARKETING_LANDING_RE.test(screenText)) return false;
  if (
    /(insira sua senha|digite sua senha|enter password|entrar (na|em) sua conta|sign in to your account|email,\s*telefone|email,\s*phone|insira seu email|escolha uma conta|pick an account)/i.test(
      screenText
    )
  ) {
    return false;
  }
  return /(lixo eletr[oô]nico|junk email|itens exclu[ií]dos|deleted items|redigir|compose|pesquisar|search)/i.test(
    screenText
  );
}

export function findOutlookOtherTabNode(nodes: UiNode[]): UiNode | undefined {
  return nodes.find((n) => {
    const label = `${n.text} ${n.contentDesc}`.trim();
    if (!label || !n.bounds || n.bounds.h <= 0) return false;
    return /(focused inbox,\s*toggle to go to other|toggle to go to other inbox|alternar para (?:a caixa de entrada )?outros|ir para outros|^outros(?:\s*[:(]?\s*\d+\)?)?$|^other(?:\s*[:(]?\s*\d+\)?)?$|\boutros\b.*caixa de entrada|caixa de entrada.*\boutros\b)/i.test(
      label
    );
  });
}

async function ensureOutlookAuthenticatedOnCurrentTab(
  ctx: FacebookFlowContext,
  screen: ScreenSize
): Promise<{ didRelogin: boolean; nodes: UiNode[] }> {
  const { adb, browserPkg, persona, signal, requestHumanAction } = ctx;
  const onLog = ctx.onLog ?? (() => {});
  const onStage = ctx.onStage ?? (() => {});

  const checkUnlogged = (txt: string): boolean =>
    !isOutlookLoggedInFolder(txt) &&
    (M365_MARKETING_LANDING_RE.test(txt) ||
      /(entrar|sign in|email,\s*telefone|email,\s*phone|insira seu email|insira sua senha|enter password|us(e|ar) sua senha|escolha uma conta)/i.test(
        txt
      ));

  let { nodes } = await adb.dumpUiNodes();
  let initialTxt = getScreenText(filterVisibleNodes(nodes, screen));
  if (!checkUnlogged(initialTxt)) return { didRelogin: false, nodes };

  // Aguarda um breve redirecionamento SSO antes de concluir que a sessão caiu de fato
  await sleep(2200, signal);
  ({ nodes } = await adb.dumpUiNodes());
  initialTxt = getScreenText(filterVisibleNodes(nodes, screen));

  if (checkUnlogged(initialTxt) && persona.outlookEmail && persona.outlookPassword) {
    onLog(
      `[Facebook] Aba do Outlook estava deslogada — autenticando ${persona.outlookEmail} automaticamente...`,
      'warn'
    );
    await runOutlookLoginFlow({
      adb,
      browserPkg,
      outlookEmail: persona.outlookEmail,
      outlookPassword: persona.outlookPassword,
      recoveryEmail: ctx.recoveryEmail,
      recoveryPassword: ctx.recoveryPassword,
      pequi: ctx.pequi,
      skipInitialOpen: true,
      signal,
      onLog,
      onStage,
      resolvePressHold: false,
      requestHumanAction
    });
    await sleep(2200, signal);
    ({ nodes } = await adb.dumpUiNodes());
    return { didRelogin: true, nodes };
  }
  return { didRelogin: false, nodes };
}

async function fetchFbCodeFromOutlookTab(
  ctx: FacebookFlowContext,
  screen: ScreenSize
): Promise<string | null> {
  const { adb, browserPkg, signal } = ctx;
  const onLog = ctx.onLog ?? (() => {});

  onLog('[Facebook] Indo para a aba logada do Outlook para buscar código de 5 dígitos...');
  const reusedTab = await switchToExistingOutlookTab(adb, screen, signal);
  if (!reusedTab) {
    await openUrl(adb, browserPkg, OUTLOOK_INBOX_URL, signal);
    await sleep(3600, signal);
  }

  const inboxAuth = await ensureOutlookAuthenticatedOnCurrentTab(ctx, screen);

  const checkNodesForCode = (nodes: UiNode[], whereLabel: string): string | null => {
    const code = extractFb5DigitCode(getScreenText(nodes));
    if (code) {
      onLog(`[Facebook] Código de confirmação (${code}) encontrado em: ${whereLabel}!`, 'success');
      return code;
    }
    return null;
  };

  const readCurrentCode = async (whereLabel: string): Promise<string | null> => {
    const { nodes } = await adb.dumpUiNodes();
    return checkNodesForCode(nodes, whereLabel);
  };

  // 0. Leitura imediata (sem recarregar à toa se o e-mail já estiver visível na Caixa de Entrada)
  const immediateCode = checkNodesForCode(inboxAuth.nodes, 'Caixa de Entrada (Principal/Focused)');
  if (immediateCode) {
    await switchBackToFacebookTab(adb, screen, signal);
    return immediateCode;
  }

  // 1. Caixa Principal / Destaques (Focused): recarrega e garante topo da lista
  {
    const reloadBtn = inboxAuth.nodes.find(
      (n) => /^(recarregar|reload|refresh)$/i.test(n.contentDesc) && n.bounds
    );
    if (reloadBtn?.bounds) {
      await adb.humanTap(reloadBtn.bounds.cx, reloadBtn.bounds.cy, { signal });
      await sleep(3400, signal);
    }
    await adb.swipeProportional(0.5, 0.34, 0.5, 0.78, 260);
    await sleep(800, signal);
    const c1 = await readCurrentCode('Caixa de Entrada (Principal/Focused)');
    if (c1) {
      await switchBackToFacebookTab(adb, screen, signal);
      return c1;
    }
  }

  // 2. Aba "Other" / "Outros" (Focused Inbox toggle do Outlook)
  {
    const { nodes } = await adb.dumpUiNodes();
    const otherToggle = findOutlookOtherTabNode(nodes);
    if (otherToggle?.bounds) {
      onLog('[Facebook] Vasculhando aba "Other / Outros" do Outlook...');
      await adb.humanTap(otherToggle.bounds.cx, otherToggle.bounds.cy, { signal });
      await sleep(2800, signal);
      const c2 = await readCurrentCode('Aba Other / Outros');
      if (c2) {
        await switchBackToFacebookTab(adb, screen, signal);
        return c2;
      }
    }
  }

  // 3. Busca global no Outlook ("Search" / "Pesquisar" -> "facebook") — varre todas as pastas de uma vez
  {
    const { nodes } = await adb.dumpUiNodes();
    const searchBtn = nodes.find((n) => {
      const label = `${n.text} ${n.contentDesc}`.trim();
      return /^(search|pesquisar|buscar)$/i.test(label) && n.bounds && n.bounds.h > 0;
    });
    if (searchBtn?.bounds) {
      onLog('[Facebook] Vasculhando via Busca global do Outlook ("facebook")...');
      await adb.humanTap(searchBtn.bounds.cx, searchBtn.bounds.cy, { signal });
      await sleep(1100, signal);
      await adb.typeText('facebook', { signal });
      await sleep(250, signal);
      await adb.pressKey('KEYCODE_ENTER');
      await sleep(3400, signal);
      const c3 = await readCurrentCode('Busca Global Outlook');
      if (c3) {
        await switchBackToFacebookTab(adb, screen, signal);
        return c3;
      }
    }
  }

  // 4. Lixo Eletrônico / Spam (junkemail)
  {
    onLog('[Facebook] Vasculhando pasta Spam / Lixo Eletrônico...');
    await openUrl(adb, browserPkg, OUTLOOK_JUNK_URL, signal);
    await sleep(4000, signal);
    const spamAuth = await ensureOutlookAuthenticatedOnCurrentTab(ctx, screen);
    let c4: string | null = null;
    if (spamAuth.didRelogin) {
      await openUrl(adb, browserPkg, OUTLOOK_JUNK_URL, signal);
      await sleep(3400, signal);
      c4 = await readCurrentCode('Spam / Lixo Eletrônico');
    } else {
      c4 = checkNodesForCode(spamAuth.nodes, 'Spam / Lixo Eletrônico');
    }
    if (c4) {
      await switchBackToFacebookTab(adb, screen, signal);
      return c4;
    }
  }

  // 5. Lixeira / Itens Excluídos (deleteditems)
  {
    onLog('[Facebook] Vasculhando pasta Lixeira / Itens Excluídos...');
    await openUrl(adb, browserPkg, OUTLOOK_DELETED_URL, signal);
    await sleep(3600, signal);
    const c5 = await readCurrentCode('Lixeira / Itens Excluídos');
    if (c5) {
      await switchBackToFacebookTab(adb, screen, signal);
      return c5;
    }
  }

  await switchBackToFacebookTab(adb, screen, signal);
  return null;
}

export async function runCookieWarmup(
  adb: FacebookFlowContext['adb'],
  screen: ScreenSize,
  browserPkg: string,
  onLog: (msg: string) => void,
  signal?: AbortSignal
): Promise<void> {
  onLog(`[Cookies] Abrindo ${COOKIE_WARMUP_URL} para aquecimento rápido de cookies...`);
  await openUrl(adb, browserPkg, COOKIE_WARMUP_URL, signal);
  await dismissFirstRunDialogs(adb, 3, signal);
  await sleep(1400, signal);

  try {
    const { nodes } = await adb.dumpUiNodes();
    await tapButton(
      adb,
      nodes,
      screen,
      /(prosseguir|aceitar|concordo|entendi|continuar|accept|agree)/i,
      signal
    );
    await sleep(700, signal);
  } catch {
    // segue sem bloquear
  }

  const scrolls = randomBetween(3, 4);
  for (let i = 0; i < scrolls; i++) {
    await adb.humanScrollDown(signal);
    await sleep(randomBetween(600, 1200), signal);
  }

  await adb.humanTap(Math.round(screen.width * 0.5), Math.round(screen.height * 0.48), { signal });
  await sleep(1800, signal);
  await adb.humanScrollDown(signal);
  await sleep(randomBetween(800, 1400), signal);
  onLog('[Cookies] Aquecimento de cookies concluído.');
}

async function runInitialFbWarmup(
  ctx: FacebookFlowContext,
  screen: ScreenSize
): Promise<boolean> {
  const { adb, signal, requestHumanAction } = ctx;
  const onLog = ctx.onLog ?? (() => {});
  const onStage = ctx.onStage ?? (() => {});

  const minSec = Math.max(15, ctx.warmupMinSeconds ?? 180);
  const maxSec = Math.max(minSec, ctx.warmupMaxSeconds ?? 260);
  const targetSeconds = randomBetween(minSec, maxSec);

  onStage(`Aquecimento inicial no Facebook (~${Math.round(targetSeconds / 60)} min)`);
  onLog(`[Warmup FB] Interação inicial por ${targetSeconds}s...`);
  const endAt = Date.now() + targetSeconds * 1000;
  let actions = 0;

  while (Date.now() < endAt) {
    if (signal?.aborted) return false;
    actions++;
    const remSec = Math.max(0, Math.round((endAt - Date.now()) / 1000));
    onStage(`Aquecendo Facebook (${remSec}s restantes)`);

    if (actions % 4 === 0) {
      try {
        const { nodes } = await adb.dumpUiNodes();
        const popup = await dismissKnownSystemPopups(adb, nodes, signal);
        if (popup.dismissed) continue;
        const screenText = getScreenText(nodes);
        if (FB_CHALLENGE_RE.test(screenText)) {
          const decision = await requestHumanAction({
            reason: 'Verificação durante aquecimento do Facebook',
            instructions: [
              'Verifique a tela do celular (ou abra via scrcpy).',
              'Resolva o desafio e clique em "Continuar".'
            ]
          });
          if (decision === 'stop') return false;
          if (decision === 'skip') break;
          continue;
        }
        if (Math.random() < 0.3) {
          await tapButton(adb, nodes, screen, /^(curtir|like)$/i, signal);
        }
      } catch {
        // segue scroll
      }
    }

    await adb.humanScrollDown(signal);
    const waitMs = randomBetween(4500, 10500);
    await sleep(Math.min(waitMs, Math.max(1000, endAt - Date.now())), signal);
  }

  onLog('[Warmup FB] Aquecimento inicial concluído.', 'success');
  return true;
}

export function isMeta2faPasswordPrompt(visNodes: UiNode[], screenText: string): boolean {
  const inputs = findEditTexts(visNodes);
  if (inputs.length === 0 || !inputs[0].bounds) return false;
  if (inputs.some((n) => n.password)) return true;
  return /(insira (a |sua )?senha|senha novamente|digite (a |sua )?senha|confirme (a |sua )?senha|re-?enter your password)/i.test(
    screenText
  );
}

async function runFacebook2faSetup(
  ctx: FacebookFlowContext,
  screen: ScreenSize
): Promise<{ totpSecret: string; aborted?: boolean }> {
  const { adb, browserPkg, persona, signal, requestHumanAction } = ctx;
  const onLog = ctx.onLog ?? (() => {});
  const onStage = ctx.onStage ?? (() => {});

  onStage('Abrindo Central de Contas da Meta (2FA)');
  onLog('[2FA] Abrindo Central de Contas da Meta...');
  await openUrl(adb, browserPkg, FB_2FA_URL, signal, 600);
  await sleep(900, signal);

  let totpSecret = '';
  let unknown2faStreak = 0;

  for (let step = 0; step < 34; step++) {
    if (signal?.aborted) return { totpSecret, aborted: true };

    let { nodes } = await adb.dumpUiNodes();
    const popup2fa = await dismissKnownSystemPopups(adb, nodes, signal);
    if (popup2fa.dismissed) {
      onLog(`[Popup] Dispensado automaticamente no 2FA (${popup2fa.rule}).`);
      unknown2faStreak = 0;
      continue;
    }
    const vis = filterVisibleNodes(nodes, screen);
    const screenText = getScreenText(vis);

    // 1. Concluído
    if (
      totpSecret &&
      /(a autentica[cç][aã]o de dois fatores est[aá] configurada|autentica[cç][aã]o de dois fatores est[aá] ativada|two-factor authentication is on)/i.test(
        screenText
      )
    ) {
      await tapButton(adb, nodes, screen, /^(concluir|conclu[ií]do|done)$/i, signal);
      await sleep(450, signal);
      onStage('2FA ativado com sucesso');
      onLog('[2FA] Autenticação de dois fatores configurada com sucesso!', 'success');
      return { totpSecret };
    }

    // 2. Confirmação de senha ("Para sua segurança, insira a senha novamente" / EditText password=true)
    if (!totpSecret && isMeta2faPasswordPrompt(vis, screenText)) {
      const inputs = findEditTexts(vis);
      if (inputs.length > 0 && inputs[0].bounds) {
        onStage('2FA: confirmando senha do Facebook');
        onLog('[2FA] Confirmando senha do Facebook na Central de Contas...');
        await focusAndTypeText(adb, inputs[0].bounds, persona.fbPassword, { signal });
        await sleep(160, signal);
        await adb.pressKey('KEYCODE_BACK');
        await sleep(260, signal);
        ({ nodes } = await adb.dumpUiNodes());
        await tapButtonFast(
          adb,
          nodes,
          screen,
          /^(continuar|enviar|avan[cç]ar|confirmar|continue)$/i,
          signal
        );
        await sleep(1100, signal);
        unknown2faStreak = 0;
        continue;
      }
    }

    // 3. Tela inicial "Configure uma proteção extra" -> Começar
    if (/configure uma prote[cç][aã]o extra/i.test(screenText) && /come[cç]ar/i.test(screenText)) {
      await tapButton(adb, nodes, screen, /^come[cç]ar$/i, signal);
      await sleep(850, signal);
      unknown2faStreak = 0;
      continue;
    }

    // 4. "Ajude a proteger sua conta" / "Escolha como confirmar que é você" -> Continuar
    if (
      /(escolha como confirmar que [eé] voc[eê]|ajude a proteger sua conta|escolha um m[eé]todo de seguran[cç]a)/i.test(
        screenText
      ) &&
      !totpSecret
    ) {
      if (/app de autentica[cç][aã]o|authenticator app/i.test(screenText)) {
        await tapButton(adb, nodes, screen, /(app de autentica[cç][aã]o|authenticator app)/i, signal);
        await sleep(160, signal);
      }
      const clickedCont = await tapButton(
        adb,
        nodes,
        screen,
        /^(continuar|avan[cç]ar|continue|next)$/i,
        signal
      );
      if (clickedCont) {
        await sleep(900, signal);
        unknown2faStreak = 0;
        continue;
      }
    }

    // 5. Captura da chave Base32 na tela ("Instruções para configuração")
    const detectedSecret = extractTotpSecretFromText(screenText);
    if (detectedSecret) {
      if (!totpSecret) {
        totpSecret = detectedSecret;
        onStage('2FA: chave Base32 capturada');
        onLog(`[2FA] Chave 2FA capturada: ${totpSecret}`, 'success');
      }
      await tapButton(adb, nodes, screen, /^(inserir c[oó]digo|avan[cç]ar|continuar|next)$/i, signal);
      await sleep(550, signal);
      unknown2faStreak = 0;
      continue;
    }

    // 5b. Se estiver em "Instruções para configuração" mas a chave estiver abaixo da dobra, rola um pouco
    if (
      !totpSecret &&
      /instru[cç][oõ]es para configura[cç][aã]o|baixe um app de autentica[cç][aã]o/i.test(screenText)
    ) {
      await adb.swipeProportional(0.5, 0.72, 0.5, 0.36, 260);
      await sleep(550, signal);
      unknown2faStreak = 0;
      continue;
    }

    // 5c. Se abrir seletor de perfil da Central de Contas (ex.: card com nome/Facebook), toca no perfil
    if (
      !totpSecret &&
      findEditTexts(vis).length === 0 &&
      /autentica[cç][aã]o de dois fatores/i.test(screenText) &&
      new RegExp(`(${persona.firstName}|1 perfil)`, 'i').test(screenText)
    ) {
      const clickedProfile = await tapButton(
        adb,
        nodes,
        screen,
        new RegExp(`(${persona.firstName}|facebook)`, 'i'),
        signal
      );
      if (clickedProfile) {
        await sleep(950, signal);
        unknown2faStreak = 0;
        continue;
      }
    }

    // 6. Inserir código de 6 dígitos gerado localmente via TOTP
    if (
      totpSecret &&
      /(receba um c[oó]digo|insira o c[oó]digo de 6 d[ií]gitos|insira o c[oó]digo|digite o c[oó]digo)/i.test(
        screenText
      )
    ) {
      const inputs = findEditTexts(vis);
      if (inputs.length > 0 && inputs[0].bounds) {
        let { code, remainingSeconds } = generateTotp(totpSecret);
        if (remainingSeconds <= 3) {
          await sleep((remainingSeconds + 1) * 1000, signal);
          ({ code, remainingSeconds } = generateTotp(totpSecret));
        }
        onStage(`2FA: inserindo código TOTP (${code})`);
        onLog(`[2FA] Inserindo código TOTP local: ${code} (${remainingSeconds}s)`);
        await focusAndTypeText(adb, inputs[0].bounds, code, { chunkSize: 8, signal });
        await sleep(160, signal);
        await adb.pressKey('KEYCODE_BACK');
        await sleep(240, signal);
        ({ nodes } = await adb.dumpUiNodes());
        await tapButtonFast(adb, nodes, screen, /^(avan[cç]ar|continuar|confirmar|next)$/i, signal);
        await sleep(900, signal);
        unknown2faStreak = 0;
        continue;
      }
    }

    // Fallback assistido via dashboard somente após leituras seguidas sem reconhecer a tela
    unknown2faStreak++;
    if (unknown2faStreak >= 7 && !totpSecret) {
      if (ctx.autoSkipOnIntervention) {
        onLog('[2FA] Auto-pulo: chave 2FA não localizada após leituras — salvando conta sem 2FA.', 'warn');
        return { totpSecret };
      }
      onStage('2FA precisa de atenção manual');
      const decision = await requestHumanAction({
        reason: '2FA do Facebook precisa de ajuda na tela',
        instructions: [
          'Abra a tela do celular (ou scrcpy) e navegue até a tela onde aparece a chave 2FA (App de autenticação).',
          'Assim que a chave Base32 estiver visível na tela, clique em "Continuar" para o robô capturar e validar automaticamente (ou "Pular" para salvar sem 2FA).'
        ]
      });
      unknown2faStreak = 0;
      if (decision === 'stop') return { totpSecret, aborted: true };
      if (decision === 'skip') return { totpSecret };
    }

    await sleep(500, signal);
  }

  return { totpSecret };
}

/**
 * Fluxo configurável do Facebook controlado pelo Preset:
 * - collectCookies (opcional: G1)
 * - Cadastro m.facebook.com + código 5 dígitos via aba do Outlook
 * - warmupFacebook (opcional: 3–5 min)
 * - enable2fa (opcional: captura Base32 + valida código TOTP local)
 */
export async function runFacebookFlow(ctx: FacebookFlowContext): Promise<FacebookFlowResult> {
  const { adb, browserPkg, persona, signal, requestHumanAction } = ctx;
  const onLog = ctx.onLog ?? (() => {});
  const onStage = ctx.onStage ?? (() => {});
  const onPhaseChange = ctx.onPhaseChange ?? (() => {});

  const screen = await adb.getScreenSize();

  if (ctx.collectCookies) {
    onPhaseChange('cookies');
    onStage('Coletando cookies (navegação prévia G1)');
    await runCookieWarmup(adb, screen, browserPkg, (m) => onLog(m, 'info'), signal);
  } else {
    onLog('[Cookies] Etapa pulada conforme preset selecionado.');
  }

  onPhaseChange('facebook');
  if (!ctx.resumeFromCurrentScreen) {
    onStage('Abrindo cadastro do Facebook');
    onLog('[Facebook] Abrindo m.facebook.com/reg/ ...');
    await openUrl(adb, browserPkg, FB_REG_URL, signal, 600);
    await sleep(650, signal);
  } else {
    onStage('Retomando cadastro do Facebook na tela atual');
    onLog('[Facebook] Retomando cadastro a partir da tela atual...');
  }

  let enteredName = Boolean(ctx.resumeFromCurrentScreen);
  let enteredBirthDate = Boolean(ctx.resumeFromCurrentScreen);
  let enteredEmail = false;
  let enteredPassword = false;
  let confirmedCode = false;
  let lastTypedFbCode = '';
  let fbCodeRetryCount = 0;
  let reachedFbLoggedIn = false;
  let resendCount = 0;
  let codeFetchRounds = 0;
  let hadHumanIntervention = false;
  let unknownStreak = 0;

  for (let step = 0; step < 44; step++) {
    if (signal?.aborted) {
      return {
        completed: false,
        aborted: true,
        fbEmail: persona.outlookEmail,
        fbPassword: persona.fbPassword,
        totpSecret: ''
      };
    }

    let { nodes } = await adb.dumpUiNodes();
    const popupFb = await dismissKnownSystemPopups(adb, nodes, signal);
    if (popupFb.dismissed) {
      onLog(`[Popup] Dispensado automaticamente (${popupFb.rule}).`);
      unknownStreak = 0;
      continue;
    }
    const vis = filterVisibleNodes(nodes, screen);
    const screenText = getScreenText(vis);

    if (FB_CHALLENGE_RE.test(screenText)) {
      const reason = 'Checkpoint / verificação de segurança do Facebook';
      if (ctx.autoSkipOnIntervention) {
        onLog(`[Facebook] Auto-pulo: ${reason} (${persona.outlookEmail}).`, 'warn');
        return {
          completed: false,
          skipReason: reason,
          fbEmail: persona.outlookEmail,
          fbPassword: persona.fbPassword,
          totpSecret: ''
        };
      }
      onStage('Aguardando operador (verificação Facebook)');
      onLog('[Facebook] Verificação humana / checkpoint detectado — pausando.', 'warn');
      const decision = await requestHumanAction({
        reason: 'Verificação humana / Checkpoint do Facebook',
        instructions: [
          'Resolva o desafio na tela do celular ou via scrcpy.',
          'Clique em "Continuar" após avançar (ou "Pular" se quiser descartar esta conta).'
        ]
      });
      unknownStreak = 0;
      hadHumanIntervention = true;
      if (decision === 'stop') {
        return {
          completed: false,
          aborted: true,
          fbEmail: persona.outlookEmail,
          fbPassword: persona.fbPassword,
          totpSecret: ''
        };
      }
      if (decision === 'skip') {
        return {
          completed: false,
          skipReason: reason,
          fbEmail: persona.outlookEmail,
          fbPassword: persona.fbPassword,
          totpSecret: ''
        };
      }
      await sleep(2000, signal);
      continue;
    }

    if (
      !enteredName &&
      /comece a usar o facebook|come[cç]ar/i.test(screenText) &&
      !/qual [eé] o? ?seu nome/i.test(screenText)
    ) {
      await tapButton(adb, nodes, screen, /^come[cç]ar$/i, signal);
      await sleep(750, signal);
      unknownStreak = 0;
      continue;
    }

    if (!enteredName && /qual [eé] o? ?seu nome/i.test(screenText)) {
      const inputs = findEditTexts(vis);
      if (inputs.length >= 2 && inputs[0].bounds && inputs[1].bounds) {
        onStage('Facebook: preenchendo nome');
        onLog(`[Facebook] Preenchendo nome: ${persona.firstName} ${persona.lastName}`);
        await focusAndTypeText(adb, inputs[0].bounds, persona.firstName, { signal });
        await sleep(110, signal);
        await focusAndTypeText(adb, inputs[1].bounds, persona.lastName, { signal });
        await sleep(150, signal);
        await adb.pressKey('KEYCODE_BACK');
        await sleep(160, signal);
        await tapButtonFast(adb, nodes, screen, /^avan[cç]ar$/i, signal);
        enteredName = true;
        await sleep(650, signal);
        unknownStreak = 0;
        continue;
      }
    }

    if (
      !enteredBirthDate &&
      (/qual [eé] a? ?sua data de nascimento/i.test(screenText) ||
        isNativeDatePickerModalOpen(nodes))
    ) {
      onStage('Facebook: selecionando data de nascimento');
      const afterClose: { nodes?: UiNode[] } = {};
      const ok = await fillAndroidDatePicker(
        adb,
        screen,
        persona,
        (m) => onLog(m, 'info'),
        signal,
        nodes,
        afterClose
      );
      if (ok) {
        nodes = afterClose.nodes ?? (await adb.dumpUiNodes()).nodes;
        await tapButtonFast(adb, nodes, screen, /^avan[cç]ar$/i, signal);
        enteredBirthDate = true;
        await sleep(650, signal);
        unknownStreak = 0;
        continue;
      }
    }

    if (/qual [eé] o? ?seu g[eê]nero/i.test(screenText)) {
      const genderRe = persona.gender === 'M' ? /^masculino$/i : /^feminino$/i;
      onStage('Facebook: selecionando gênero');
      onLog(`[Facebook] Selecionando gênero: ${persona.genderLabelPt}`);
      await tapButton(adb, nodes, screen, genderRe, signal);
      await sleep(120, signal);
      await tapButtonFast(adb, nodes, screen, /^avan[cç]ar$/i, signal);
      await sleep(600, signal);
      unknownStreak = 0;
      continue;
    }

    const emailSwitchRe = /cadastr(e|ar)-se com.*email|sign up with email|usar (o )?email/i;
    const fullWebText = getScreenText(
      nodes.filter((n) => n.bounds && n.bounds.h > 0 && n.bounds.y1 < screen.height * 0.94)
    );
    if (!enteredEmail && (emailSwitchRe.test(screenText) || emailSwitchRe.test(fullWebText))) {
      onLog('[Facebook] Trocando para "Cadastrar-se com o email"...');
      const switchTarget = findNodesByText(
        nodes.filter((n) => n.bounds && n.bounds.h > 0 && n.bounds.y1 < screen.height * 0.94),
        emailSwitchRe
      ).find((n) => n.enabled && n.bounds);
      if (switchTarget?.bounds) {
        await adb.humanTap(switchTarget.bounds.cx, switchTarget.bounds.cy, {
          afterMinMs: 85,
          afterMaxMs: 130,
          signal
        });
      } else {
        await tapButton(adb, nodes, screen, emailSwitchRe, signal);
      }
      await sleep(450, signal);
      unknownStreak = 0;
      continue;
    }

    if (!enteredEmail && /qual [eé] o? ?seu (endere[cç]o de )?email/i.test(screenText)) {
      const inputs = findEditTexts(vis);
      if (inputs.length > 0 && inputs[0].bounds) {
        onStage('Facebook: informando e-mail Outlook');
        onLog(`[Facebook] Preenchendo e-mail: ${persona.outlookEmail}`);
        await focusAndTypeText(adb, inputs[0].bounds, persona.outlookEmail, { signal });
        await sleep(150, signal);
        await adb.pressKey('KEYCODE_BACK');
        await sleep(160, signal);
        await tapButtonFast(adb, nodes, screen, /^avan[cç]ar$/i, signal);
        enteredEmail = true;
        await sleep(650, signal);
        unknownStreak = 0;
        continue;
      }
    }

    if (
      enteredEmail &&
      /(j[aá] existe uma conta associada a este email|already an account associated with this email)/i.test(
        screenText
      )
    ) {
      const reason = 'Já existe conta no Facebook associada a este e-mail';
      onLog(`[Facebook] ${reason} (${persona.outlookEmail}) — pulando.`, 'warn');
      return {
        completed: false,
        skipReason: reason,
        fbEmail: persona.outlookEmail,
        fbPassword: persona.fbPassword,
        totpSecret: ''
      };
    }

    if (!enteredPassword && /crie uma senha|criar uma senha/i.test(screenText)) {
      const inputs = findEditTexts(vis);
      if (inputs.length > 0 && inputs[0].bounds) {
        onStage('Facebook: definindo senha');
        onLog('[Facebook] Preenchendo senha...');
        await focusAndTypeText(adb, inputs[0].bounds, persona.fbPassword, { signal });
        await sleep(150, signal);
        await adb.pressKey('KEYCODE_BACK');
        await sleep(160, signal);
        await tapButtonFast(adb, nodes, screen, /^avan[cç]ar$/i, signal);
        enteredPassword = true;
        await sleep(850, signal);
        unknownStreak = 0;
        continue;
      }
    }

    if (/salvar suas informa[cç][oõ]es de login/i.test(screenText)) {
      await tapButton(adb, nodes, screen, /^(salvar|agora n[aã]o)$/i, signal);
      await sleep(750, signal);
      unknownStreak = 0;
      continue;
    }

    if (enteredPassword && /concordar com os termos|ao tocar em\s+concordo/i.test(screenText)) {
      onStage('Facebook: aceitando termos');
      onLog('[Facebook] Aceitando termos ("Concordo")...');
      await tapButton(adb, nodes, screen, /^(concordo|eu concordo|cadastre-se)$/i, signal);
      await sleep(4200, signal);
      unknownStreak = 0;
      continue;
    }

    if (
      confirmedCode &&
      lastTypedFbCode &&
      fbCodeRetryCount < 2 &&
      /insira o c[oó]digo de confirma[cç][aã]o|c[oó]digo de 5 d[ií]gitos/i.test(screenText) &&
      /(c[oó]digo [eé] muito longo|c[oó]digo.*incorreto|tente novamente|code is too long)/i.test(
        screenText
      )
    ) {
      fbCodeRetryCount++;
      onLog(
        `[Facebook] Campo do código apresentou dígito extra/erro — limpando e redigitando ${lastTypedFbCode} (${fbCodeRetryCount}/2)...`,
        'warn'
      );
      const clearBtn = nodes.find(
        (n) => /limpar c[oó]digo|clear.*code/i.test(`${n.text} ${n.contentDesc}`) && n.bounds
      );
      if (clearBtn?.bounds) {
        await adb.humanTap(clearBtn.bounds.cx, clearBtn.bounds.cy, { signal });
        await sleep(220, signal);
      }
      const inputs = findEditTexts(filterVisibleNodes(nodes, screen));
      if (inputs.length > 0 && inputs[0].bounds) {
        await adb.humanTap(inputs[0].bounds.cx, inputs[0].bounds.cy, { signal });
        await sleep(160, signal);
        if (!clearBtn?.bounds && inputs[0].text.trim().length > 0) {
          const delCount = Math.min(12, inputs[0].text.trim().length + 2);
          await adb.shell(
            Array.from({ length: delCount }, () => 'input keyevent KEYCODE_DEL').join('; ')
          );
          await sleep(150, signal);
        }
        await adb.typeText(lastTypedFbCode, { chunkSize: 8, signal });
        await sleep(160, signal);
        await adb.pressKey('KEYCODE_BACK');
        await sleep(220, signal);
        await tapButtonFast(adb, nodes, screen, /^avan[cç]ar$/i, signal);
        await sleep(2200, signal);
        unknownStreak = 0;
        continue;
      }
    }

    if (
      !confirmedCode &&
      /insira o c[oó]digo de confirma[cç][aã]o|c[oó]digo de 5 d[ií]gitos/i.test(screenText)
    ) {
      if (codeFetchRounds < 3) {
        codeFetchRounds++;
        onStage(`Facebook: lendo código 5 dígitos no Outlook (${codeFetchRounds}/3)`);
        const code = await fetchFbCodeFromOutlookTab(ctx, screen);
        if (code) {
          ({ nodes } = await adb.dumpUiNodes());
          const inputs = findEditTexts(filterVisibleNodes(nodes, screen));
          if (inputs.length > 0 && inputs[0].bounds) {
            if (inputs[0].text.trim().length > 0) {
              const clearBtn = nodes.find(
                (n) => /limpar c[oó]digo|clear.*code/i.test(`${n.text} ${n.contentDesc}`) && n.bounds
              );
              if (clearBtn?.bounds) {
                await adb.humanTap(clearBtn.bounds.cx, clearBtn.bounds.cy, { signal });
                await sleep(180, signal);
              }
            }
            await focusAndTypeText(adb, inputs[0].bounds, code, { chunkSize: 8, signal });
            lastTypedFbCode = code;
            await sleep(160, signal);
            await adb.pressKey('KEYCODE_BACK');
            await sleep(220, signal);
            await tapButtonFast(adb, nodes, screen, /^avan[cç]ar$/i, signal);
            confirmedCode = true;
            await sleep(2200, signal);
            unknownStreak = 0;
            continue;
          }
        } else if (resendCount < 2) {
          resendCount++;
          onLog(`[Facebook] Código não chegou (tentativa ${resendCount}/2) — solicitando reenvio no Facebook...`);
          ({ nodes } = await adb.dumpUiNodes());
          const clickedNoCode = await tapButton(
            adb,
            nodes,
            screen,
            /n[aã]o recebi o c[oó]digo|didn't get a code/i,
            signal
          );
          if (clickedNoCode) {
            await sleep(1400, signal);
            ({ nodes } = await adb.dumpUiNodes());
            await tapButton(
              adb,
              nodes,
              screen,
              /reenviar c[oó]digo|enviar c[oó]digo novamente|resend confirmation code/i,
              signal
            );
            await sleep(5500, signal);
          }
          unknownStreak = 0;
          continue;
        }
      }

      if (ctx.autoSkipOnIntervention) {
        const reason = 'Código de 5 dígitos do Facebook não chegou no Outlook após reenvios';
        onLog(`[Facebook] Auto-pulo: ${reason} (${persona.outlookEmail}).`, 'warn');
        return {
          completed: false,
          skipReason: reason,
          fbEmail: persona.outlookEmail,
          fbPassword: persona.fbPassword,
          totpSecret: ''
        };
      }

      // Se após 3 rodadas completas (com 2 reenvios) ainda não veio código, pede ação única e clara sem abrir mais abas
      onStage('Facebook: aguardando código de 5 dígitos');
      onLog('[Facebook] Código de 5 dígitos não localizado após 3 rodadas — aguardando operador.', 'warn');
      const decision = await requestHumanAction({
        reason: 'Código de 5 dígitos do Facebook não localizado automaticamente',
        instructions: [
          `Confira o código de 5 dígitos em ${persona.outlookEmail}, digite no campo e toque em "Avançar".`,
          'Depois clique em "Continuar" (ou "Pular" se já estiver no feed).'
        ]
      });
      hadHumanIntervention = true;
      codeFetchRounds = 0;
      unknownStreak = 0;
      if (decision === 'stop') {
        return {
          completed: false,
          aborted: true,
          fbEmail: persona.outlookEmail,
          fbPassword: persona.fbPassword,
          totpSecret: ''
        };
      }
      if (decision === 'skip') break;
      await sleep(1500, signal);
      continue;
    }

    if (
      (confirmedCode &&
        /(o facebook [eé] melhor no app|adicionar uma foto do perfil|pular|no que voc[eê] est[aá] pensando|reels|pessoas que voc[eê] talvez conhe[cç]a)/i.test(
          screenText
        )) ||
      ((enteredPassword || hadHumanIntervention) &&
        /(o facebook [eé] melhor no app|adicionar uma foto do perfil|no que voc[eê] est[aá] pensando|reels|pessoas que voc[eê] talvez conhe[cç]a)/i.test(
          screenText
        ))
    ) {
      for (let pass = 0; pass < 5; pass++) {
        if (pass > 0) {
          ({ nodes } = await adb.dumpUiNodes());
        }
        const skipped = await tapButton(
          adb,
          nodes,
          screen,
          /^(agora n[aã]o|pular|not now|skip)$/i,
          signal
        );
        if (!skipped) break;
        await sleep(900, signal);
      }
      onLog('[Facebook] Conta criada e logada!', 'success');
      reachedFbLoggedIn = true;
      break;
    }

    unknownStreak++;
    if (unknownStreak >= 7) {
      if (ctx.autoSkipOnIntervention) {
        const reason = 'Tela do Facebook travou ou não foi reconhecida no cadastro';
        onLog(`[Facebook] Auto-pulo: ${reason} (${persona.outlookEmail}).`, 'warn');
        return {
          completed: false,
          skipReason: reason,
          fbEmail: persona.outlookEmail,
          fbPassword: persona.fbPassword,
          totpSecret: ''
        };
      }
      onStage('Facebook: tela requer atenção manual');
      const decision = await requestHumanAction({
        reason: 'Tela do Facebook precisa de atenção manual',
        instructions: [
          'Complete a etapa atual no celular (ou via scrcpy) e clique em "Continuar".',
          'Se já estiver no feed, clique em "Pular" para avançar para a próxima etapa.'
        ]
      });
      unknownStreak = 0;
      hadHumanIntervention = true;
      if (decision === 'stop') {
        return {
          completed: false,
          aborted: true,
          fbEmail: persona.outlookEmail,
          fbPassword: persona.fbPassword,
          totpSecret: ''
        };
      }
      if (decision === 'skip') break;
    }
    await sleep(450, signal);
  }

  if (ctx.autoSkipOnIntervention && !reachedFbLoggedIn && !confirmedCode) {
    return {
      completed: false,
      skipReason: 'Cadastro do Facebook não concluiu dentro do limite de etapas',
      fbEmail: persona.outlookEmail,
      fbPassword: persona.fbPassword,
      totpSecret: ''
    };
  }

  if (ctx.warmupFacebook) {
    onPhaseChange('warmup');
    const okWarmup = await runInitialFbWarmup(ctx, screen);
    if (!okWarmup) {
      return {
        completed: false,
        aborted: true,
        fbEmail: persona.outlookEmail,
        fbPassword: persona.fbPassword,
        totpSecret: ''
      };
    }
  } else {
    onLog('[Warmup FB] Etapa pulada conforme preset selecionado.');
  }

  let totpSecret = '';
  if (ctx.enable2fa) {
    onPhaseChange('2fa');
    const res2fa = await runFacebook2faSetup(ctx, screen);
    if (res2fa.aborted) {
      return {
        completed: false,
        aborted: true,
        fbEmail: persona.outlookEmail,
        fbPassword: persona.fbPassword,
        totpSecret: res2fa.totpSecret
      };
    }
    totpSecret = res2fa.totpSecret;
  } else {
    onLog('[2FA] Etapa pulada conforme preset selecionado.');
  }

  return {
    completed: true,
    fbEmail: persona.outlookEmail,
    fbPassword: persona.fbPassword,
    totpSecret
  };
}
