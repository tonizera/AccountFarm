import { findEditTexts, findNodesByText, getScreenText } from '../adb.mjs';
import { openUrl, dismissFirstRunDialogs } from '../browser.mjs';
import { askLine, beep, pauseForHuman, randomBetween, sleep } from '../prompt.mjs';
import { extractTotpSecretFromText, generateTotp, isValidBase32Secret, normalizeBase32 } from '../totp.mjs';

const COOKIE_WARMUP_URL = 'https://g1.globo.com/';
const FB_REG_URL = 'https://m.facebook.com/reg/';
const OUTLOOK_INBOX_URL = 'https://outlook.live.com/mail/0/';
const FB_2FA_URL = 'https://accountscenter.facebook.com/password_and_security/two_factor';

const FB_CHALLENGE_RE =
  /(confirme que [eé] voc[eê]|verifica[cç][aã]o de seguran[cç]a|captcha|v[ií]deo selfie|envie uma foto|precisamos confirmar sua identidade|sua conta foi suspensa|digite os caracteres)/i;

const MONTHS_PT_LOWER = [
  'janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho',
  'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro',
];

function visibleNodes(nodes) {
  return nodes.filter((n) => n.bounds && n.bounds.h > 0 && n.bounds.y1 < 2070);
}

async function tapButton(adb, nodes, regex) {
  const matches = findNodesByText(visibleNodes(nodes), regex).filter((n) => n.enabled);
  if (matches.length === 0) return false;
  const target =
    matches.find((n) => /Button|RadioButton/i.test(n.className)) ||
    matches.find((n) => n.clickable) ||
    matches[0];
  await adb.humanTap(target.bounds.cx, target.bounds.cy);
  return true;
}

/**
 * Seleciona data de nascimento no DatePicker nativo do Android (WebView do m.facebook.com).
 */
async function fillAndroidDatePicker(adb, persona, onLog) {
  let { nodes } = await adb.dumpUiNodes();
  const picker = visibleNodes(nodes).find((n) => /DatePicker/i.test(n.className));
  if (!picker) return false;

  await adb.humanTap(picker.bounds.cx, picker.bounds.cy);
  await sleep(1200);

  ({ nodes } = await adb.dumpUiNodes());
  const yearHeader = nodes.find((n) => n.resourceId === 'android:id/date_picker_header_year' && n.bounds);
  if (!yearHeader) return false;

  // 1. Seleciona o ano
  await adb.humanTap(yearHeader.bounds.cx, yearHeader.bounds.cy);
  await sleep(900);

  let yearSelected = false;
  for (let i = 0; i < 15; i++) {
    ({ nodes } = await adb.dumpUiNodes());
    const yNode = findNodesByText(nodes, new RegExp(`^${persona.birthYear}$`)).find(
      (n) => n.bounds && n.bounds.h > 0 && n.bounds.y1 > 700 && n.bounds.y2 < 1660
    );
    if (yNode) {
      await adb.humanTap(yNode.bounds.cx, yNode.bounds.cy);
      yearSelected = true;
      await sleep(900);
      break;
    }
    await adb.swipe(540, 880, 540, 1580, 320);
    await sleep(600);
  }
  if (!yearSelected) return false;

  // 2. Ajusta o mês usando os botões android:id/prev e android:id/next
  for (let mStep = 0; mStep < 12; mStep++) {
    ({ nodes } = await adb.dumpUiNodes());
    const sampleDay = nodes.find((n) => n.text === '15' && n.contentDesc);
    if (!sampleDay) break;
    const descLower = sampleDay.contentDesc.toLowerCase();
    const currentMonthIdx = MONTHS_PT_LOWER.findIndex((m) => descLower.includes(m));
    if (currentMonthIdx === -1) break;
    const currentMonth = currentMonthIdx + 1;
    if (currentMonth === persona.birthMonth) break;

    const btnId = currentMonth > persona.birthMonth ? 'android:id/prev' : 'android:id/next';
    const navBtn = nodes.find((n) => n.resourceId === btnId && n.bounds);
    if (!navBtn) break;
    await adb.humanTap(navBtn.bounds.cx, navBtn.bounds.cy, { afterMinMs: 300, afterMaxMs: 500 });
  }

  // 3. Seleciona o dia e toca em DEFINIR
  ({ nodes } = await adb.dumpUiNodes());
  const dayNode = findNodesByText(nodes, new RegExp(`^${persona.birthDay}$`)).find(
    (n) => n.bounds && n.bounds.y1 > 950 && n.bounds.y2 < 1650
  );
  if (dayNode) {
    await adb.humanTap(dayNode.bounds.cx, dayNode.bounds.cy);
    await sleep(600);
  }

  const okBtn = nodes.find((n) => n.resourceId === 'android:id/button1' && n.bounds);
  if (okBtn) {
    await adb.humanTap(okBtn.bounds.cx, okBtn.bounds.cy);
    await sleep(1200);
  }

  onLog(`[Facebook] Data de nascimento definida: ${persona.birthDateBr}`);
  return true;
}

/**
 * Abre a Caixa de Entrada do Outlook (já logada nos cookies da sessão),
 * lê o código de 5 dígitos do Facebook e volta para a aba do Facebook.
 */
async function fetchFbCodeFromOutlookTab(adb, browserPkg, onLog) {
  onLog('[Facebook] Abrindo aba do Outlook para ler código de 5 dígitos...');
  await openUrl(adb, browserPkg, OUTLOOK_INBOX_URL);
  await sleep(6000);

  let fbCode = null;
  for (let attempt = 1; attempt <= 6; attempt++) {
    const { nodes } = await adb.dumpUiNodes();
    const fullTxt = getScreenText(nodes);
    const m =
      fullTxt.match(/FB[- ]?(\d{5})\b/i) ||
      fullTxt.match(/(\d{5})\s+[eé]\s+o\s+seu\s+c[oó]digo/i) ||
      fullTxt.match(/Facebook[^\n]{0,160}\b(\d{5})\b/i) ||
      fullTxt.match(/\b(\d{5})\b[^\n]{0,160}Facebook/i);
    if (m) {
      fbCode = m[1];
      onLog(`[Facebook] Código de confirmação lido do Outlook: ${fbCode}`);
      break;
    }
    const reloadBtn = nodes.find((n) => /^recarregar$/i.test(n.contentDesc) && n.bounds);
    if (reloadBtn) await adb.humanTap(reloadBtn.bounds.cx, reloadBtn.bounds.cy);
    await sleep(5000);
  }

  // Volta para a aba do Facebook pelo botão de abas do Via Browser
  let { nodes } = await adb.dumpUiNodes();
  const tabBtn = nodes.find((n) => /^\d+\s+abas?$/i.test(n.contentDesc) && n.bounds);
  await adb.humanTap(tabBtn ? tabBtn.bounds.cx : 756, tabBtn ? tabBtn.bounds.cy : 2094);
  await sleep(1200);

  ({ nodes } = await adb.dumpUiNodes());
  const fbTab = nodes.find(
    (n) => /^(facebook|participe do facebook)$/i.test((n.text || '').trim()) && n.bounds && n.bounds.h > 0
  );
  if (fbTab) {
    await adb.humanTap(fbTab.bounds.cx, fbTab.bounds.cy);
    await sleep(2000);
  }

  return fbCode;
}

/**
 * Fase 4A: Aquecimento rápido de cookies em portal de notícias (G1).
 */
export async function runCookieWarmup({ adb, browserPkg, onLog = console.log }) {
  onLog(`[Cookies] Abrindo ${COOKIE_WARMUP_URL} para aquecimento rápido de cookies...`);
  await openUrl(adb, browserPkg, COOKIE_WARMUP_URL);
  await dismissFirstRunDialogs(adb);
  await sleep(3000);

  try {
    const { nodes } = await adb.dumpUiNodes();
    await tapButton(adb, nodes, /(prosseguir|aceitar|concordo|entendi|continuar|accept|agree)/i);
    await sleep(1500);
  } catch {
    // segue sem bloquear
  }

  const scrolls = randomBetween(4, 6);
  for (let i = 0; i < scrolls; i++) {
    await adb.humanScrollDown();
    await sleep(randomBetween(1500, 3000));
  }

  const { width, height } = await adb.getScreenSize();
  await adb.humanTap(Math.round(width * 0.5), Math.round(height * 0.48));
  await sleep(3500);
  await adb.humanScrollDown();
  await sleep(randomBetween(2000, 3000));
  onLog('[Cookies] Aquecimento de cookies concluído.');
}

/**
 * Fase 4C: Interação inicial humanizada (3 a 5 minutos) no feed do Facebook.
 */
export async function runInitialFbWarmup({ adb, minSeconds, maxSeconds, onLog = console.log }) {
  const targetSeconds = randomBetween(
    minSeconds ?? Number(process.env.WARMUP_MIN_SECONDS || 180),
    maxSeconds ?? Number(process.env.WARMUP_MAX_SECONDS || 260)
  );
  onLog(`[Warmup FB] Interação inicial por ~${Math.round(targetSeconds / 60)} min (${targetSeconds}s)...`);
  const endAt = Date.now() + targetSeconds * 1000;
  let actions = 0;

  while (Date.now() < endAt) {
    actions++;
    if (actions % 4 === 0) {
      try {
        const { nodes } = await adb.dumpUiNodes();
        const screenText = getScreenText(nodes);
        if (FB_CHALLENGE_RE.test(screenText)) {
          await pauseForHuman('Verificação detectada durante interação inicial do Facebook', [
            'Resolva na tela do Redmi e aperte ENTER.',
          ]);
          continue;
        }
        if (Math.random() < 0.3) {
          await tapButton(adb, nodes, /^(curtir|like)$/i);
        }
      } catch {
        // segue scroll
      }
    }

    await adb.humanScrollDown();
    const waitMs = randomBetween(4500, 10500);
    await sleep(Math.min(waitMs, Math.max(1000, endAt - Date.now())));
  }

  onLog('[Warmup FB] Interação inicial concluída.');
}

/**
 * Fase 4D: Ativação do 2FA calibrada na Central de Contas da Meta com TOTP local.
 */
export async function runFacebook2faSetup({ adb, browserPkg, fbPassword, onLog = console.log }) {
  onLog('\n[2FA] Abrindo Central de Contas da Meta...');
  await openUrl(adb, browserPkg, FB_2FA_URL);
  await sleep(4500);

  let totpSecret = '';

  for (let step = 0; step < 20; step++) {
    let { nodes } = await adb.dumpUiNodes();
    const screenText = getScreenText(visibleNodes(nodes));

    // 1. Concluído
    if (
      totpSecret &&
      /(a autentica[cç][aã]o de dois fatores est[aá] configurada|autentica[cç][aã]o de dois fatores est[aá] ativada|two-factor authentication is on)/i.test(
        screenText
      )
    ) {
      await tapButton(adb, nodes, /^(concluir|conclu[ií]do|done)$/i);
      await sleep(2000);
      onLog('[2FA] Autenticação de dois fatores configurada com sucesso!');
      return totpSecret;
    }

    // 2. Tela de confirmação de senha
    if (/(insira novamente sua senha|digite sua senha|confirme sua senha)/i.test(screenText)) {
      const inputs = findEditTexts(visibleNodes(nodes));
      if (inputs.length > 0) {
        await adb.humanTap(inputs[0].bounds.cx, inputs[0].bounds.cy);
        await adb.typeText(fbPassword);
        await sleep(600);
        await adb.pressKey('KEYCODE_BACK');
        await sleep(600);
        ({ nodes } = await adb.dumpUiNodes());
        await tapButton(adb, nodes, /^(continuar|enviar|avan[cç]ar|continue)$/i);
        await sleep(3500);
        continue;
      }
    }

    // 3. Tela inicial "Configure uma proteção extra" -> Começar
    if (/configure uma prote[cç][aã]o extra/i.test(screenText) && /come[cç]ar/i.test(screenText)) {
      await tapButton(adb, nodes, /^come[cç]ar$/i);
      await sleep(3000);
      continue;
    }

    // 4. Tela "Escolha como confirmar que é você" (App de autenticação já vem marcado por padrão -> Continuar)
    if (/escolha como confirmar que [eé] voc[eê]/i.test(screenText) && !totpSecret) {
      await tapButton(adb, nodes, /^continuar$/i);
      await sleep(3500);
      continue;
    }

    // 5. Tela "Instruções para configuração" -> captura chave Base32 e clica "Inserir código"
    const detectedSecret = extractTotpSecretFromText(screenText);
    if (detectedSecret) {
      if (!totpSecret) {
        totpSecret = detectedSecret;
        onLog(`[2FA] Chave 2FA capturada: ${totpSecret}`);
      }
      await tapButton(adb, nodes, /^(inserir c[oó]digo|avan[cç]ar|continuar|next)$/i);
      await sleep(2500);
      continue;
    }

    // 6. Tela "Receba um código no app de autenticação" -> digita os 6 dígitos gerados localmente
    if (totpSecret && /(receba um c[oó]digo|insira o c[oó]digo de 6 d[ií]gitos|insira o c[oó]digo)/i.test(screenText)) {
      const inputs = findEditTexts(visibleNodes(nodes));
      if (inputs.length > 0) {
        let { code, remainingSeconds } = generateTotp(totpSecret);
        if (remainingSeconds < 7) {
          await sleep((remainingSeconds + 1) * 1000);
          ({ code, remainingSeconds } = generateTotp(totpSecret));
        }
        onLog(`[2FA] Inserindo código TOTP local: ${code} (${remainingSeconds}s)`);
        await adb.humanTap(inputs[0].bounds.cx, inputs[0].bounds.cy);
        await adb.typeText(code);
        await sleep(700);
        await adb.pressKey('KEYCODE_BACK');
        await sleep(700);
        ({ nodes } = await adb.dumpUiNodes());
        await tapButton(adb, nodes, /^(avan[cç]ar|continuar|confirmar|next)$/i);
        await sleep(4500);
        continue;
      }
    }

    // Fallback assistido caso layout varie
    if (step >= 4 && !totpSecret) {
      beep(2);
      console.log('\n[2FA ASSISTIDO] Navegue até a tela da chave 2FA no Redmi.');
      const inputVal = await askLine('>> Cole a chave 2FA (ou ENTER para tentar ler a tela / "pular"): ');
      if (inputVal.toLowerCase() === 'pular') return '';
      if (inputVal && isValidBase32Secret(inputVal, 16)) {
        totpSecret = normalizeBase32(inputVal);
        const { code, remainingSeconds } = generateTotp(totpSecret);
        console.log(`Código 6 dígitos agora: ${code} (${remainingSeconds}s)`);
        await askLine('>> Conclua o 2FA no Redmi e aperte ENTER: ');
        return totpSecret;
      }
    }

    await sleep(2000);
  }

  return totpSecret;
}

/**
 * Fluxo completo calibrado da Fase 4: Cookies (G1) -> Cadastro m.facebook.com -> Código via Outlook -> Warmup -> 2FA.
 */
export async function runFacebookFlow({ adb, browserPkg, persona, skipWarmup = false, onLog = console.log }) {
  await runCookieWarmup({ adb, browserPkg, onLog });

  onLog('\n[Facebook] Abrindo m.facebook.com/reg/ ...');
  await openUrl(adb, browserPkg, FB_REG_URL);
  await sleep(4000);

  let enteredName = false;
  let enteredBirthDate = false;
  let enteredEmail = false;
  let enteredPassword = false;
  let confirmedCode = false;
  let unknownStreak = 0;

  for (let step = 0; step < 35; step++) {
    let { nodes } = await adb.dumpUiNodes();
    const screenText = getScreenText(visibleNodes(nodes));

    // 1. Popup Google salvar senha
    if (/salvar senha em google/i.test(screenText)) {
      await tapButton(adb, nodes, /^agora n[aã]o$/i);
      await sleep(1500);
      unknownStreak = 0;
      continue;
    }

    // 2. Desafio humano / Checkpoint -> pausa para operador
    if (FB_CHALLENGE_RE.test(screenText)) {
      const action = await pauseForHuman('Verificação humana / Checkpoint do Facebook detectado', [
        'Resolva na tela do Redmi (ou digite "abortar" se o perfil caiu).',
      ]);
      unknownStreak = 0;
      if (action === 'skip') break;
      await sleep(2000);
      continue;
    }

    // 3. Tela inicial "Comece a usar o Facebook" -> Começar
    if (!enteredName && /comece a usar o facebook|come[cç]ar/i.test(screenText) && !/qual [eé] o? ?seu nome/i.test(screenText)) {
      await tapButton(adb, nodes, /^come[cç]ar$/i);
      await sleep(3000);
      unknownStreak = 0;
      continue;
    }

    // 4. Nome e Sobrenome
    if (!enteredName && /qual [eé] o? ?seu nome/i.test(screenText)) {
      const inputs = findEditTexts(visibleNodes(nodes));
      if (inputs.length >= 2) {
        onLog(`[Facebook] Preenchendo nome: ${persona.firstName} ${persona.lastName}`);
        await adb.humanTap(inputs[0].bounds.cx, inputs[0].bounds.cy);
        await adb.typeText(persona.firstName);
        await sleep(500);
        await adb.humanTap(inputs[1].bounds.cx, inputs[1].bounds.cy);
        await adb.typeText(persona.lastName);
        await sleep(600);
        await adb.pressKey('KEYCODE_BACK');
        await sleep(600);
        ({ nodes } = await adb.dumpUiNodes());
        await tapButton(adb, nodes, /^avan[cç]ar$/i);
        enteredName = true;
        await sleep(3000);
        unknownStreak = 0;
        continue;
      }
    }

    // 5. Data de nascimento (DatePicker nativo)
    if (!enteredBirthDate && /qual [eé] a? ?sua data de nascimento/i.test(screenText)) {
      const ok = await fillAndroidDatePicker(adb, persona, onLog);
      if (ok) {
        ({ nodes } = await adb.dumpUiNodes());
        await tapButton(adb, nodes, /^avan[cç]ar$/i);
        enteredBirthDate = true;
        await sleep(3000);
        unknownStreak = 0;
        continue;
      }
    }

    // 6. Gênero
    if (/qual [eé] o? ?seu g[eê]nero/i.test(screenText)) {
      const genderRe = persona.gender === 'M' ? /^masculino$/i : /^feminino$/i;
      onLog(`[Facebook] Selecionando gênero: ${persona.genderLabelPt}`);
      await tapButton(adb, nodes, genderRe);
      await sleep(700);
      await tapButton(adb, nodes, /^avan[cç]ar$/i);
      await sleep(3000);
      unknownStreak = 0;
      continue;
    }

    // 7. Número do celular -> "Cadastrar-se com o email"
    if (!enteredEmail && /cadastr(e|ar)-se com.*email|sign up with email/i.test(screenText)) {
      onLog('[Facebook] Trocando para "Cadastrar-se com o email"...');
      await tapButton(adb, nodes, /cadastr(e|ar)-se com.*email|sign up with email/i);
      await sleep(2500);
      unknownStreak = 0;
      continue;
    }

    // 8. E-mail Outlook
    if (!enteredEmail && /qual [eé] o? ?seu (endere[cç]o de )?email/i.test(screenText)) {
      const inputs = findEditTexts(visibleNodes(nodes));
      if (inputs.length > 0) {
        onLog(`[Facebook] Preenchendo e-mail: ${persona.outlookEmail}`);
        await adb.humanTap(inputs[0].bounds.cx, inputs[0].bounds.cy);
        await adb.typeText(persona.outlookEmail);
        await sleep(600);
        await adb.pressKey('KEYCODE_BACK');
        await sleep(600);
        ({ nodes } = await adb.dumpUiNodes());
        await tapButton(adb, nodes, /^avan[cç]ar$/i);
        enteredEmail = true;
        await sleep(3000);
        unknownStreak = 0;
        continue;
      }
    }

    // 9. Senha do Facebook
    if (!enteredPassword && /crie uma senha|criar uma senha/i.test(screenText)) {
      const inputs = findEditTexts(visibleNodes(nodes));
      if (inputs.length > 0) {
        onLog('[Facebook] Preenchendo senha...');
        await adb.humanTap(inputs[0].bounds.cx, inputs[0].bounds.cy);
        await adb.typeText(persona.fbPassword);
        await sleep(600);
        await adb.pressKey('KEYCODE_BACK');
        await sleep(600);
        ({ nodes } = await adb.dumpUiNodes());
        await tapButton(adb, nodes, /^avan[cç]ar$/i);
        enteredPassword = true;
        await sleep(3000);
        unknownStreak = 0;
        continue;
      }
    }

    // 10. Salvar informações de login
    if (/salvar suas informa[cç][oõ]es de login/i.test(screenText)) {
      await tapButton(adb, nodes, /^(salvar|agora n[aã]o)$/i);
      await sleep(3000);
      unknownStreak = 0;
      continue;
    }

    // 11. Termos -> Concordo
    if (enteredPassword && /concordar com os termos|ao tocar em\s+concordo/i.test(screenText)) {
      onLog('[Facebook] Aceitando termos ("Concordo")...');
      await tapButton(adb, nodes, /^(concordo|eu concordo|cadastre-se)$/i);
      await sleep(6000);
      unknownStreak = 0;
      continue;
    }

    // 12. Código de confirmação de 5 dígitos -> lê automaticamente na aba do Outlook!
    if (!confirmedCode && /insira o c[oó]digo de confirma[cç][aã]o|c[oó]digo de 5 d[ií]gitos/i.test(screenText)) {
      const code = await fetchFbCodeFromOutlookTab(adb, browserPkg, onLog);
      if (code) {
        ({ nodes } = await adb.dumpUiNodes());
        const inputs = findEditTexts(visibleNodes(nodes));
        if (inputs.length > 0) {
          await adb.humanTap(inputs[0].bounds.cx, inputs[0].bounds.cy);
          await adb.typeText(code);
          await sleep(600);
          await adb.pressKey('KEYCODE_BACK');
          await sleep(600);
          ({ nodes } = await adb.dumpUiNodes());
          await tapButton(adb, nodes, /^avan[cç]ar$/i);
          confirmedCode = true;
          await sleep(6000);
          unknownStreak = 0;
          continue;
        }
      }
    }

    // 13. Pós-confirmação: modal "O Facebook é melhor no app" / onboarding / feed
    if (
      confirmedCode &&
      /(o facebook [eé] melhor no app|pular|no que voc[eê] est[aá] pensando|reels|pessoas que voc[eê] talvez conhe[cç]a)/i.test(
        screenText
      )
    ) {
      for (let pass = 0; pass < 5; pass++) {
        ({ nodes } = await adb.dumpUiNodes());
        const skipped = await tapButton(adb, nodes, /^(agora n[aã]o|pular|not now|skip)$/i);
        if (!skipped) break;
        await sleep(2200);
      }
      onLog('[Facebook] Conta criada e logada!');
      break;
    }

    unknownStreak++;
    if (unknownStreak >= 3) {
      const action = await pauseForHuman('Tela do Facebook precisa de atenção manual', [
        `Login: ${persona.outlookEmail}`,
        `Senha: ${persona.fbPassword}`,
        'Complete a etapa atual no Redmi e aperte ENTER (ou digite "pular" se já estiver no feed).',
      ]);
      unknownStreak = 0;
      if (action === 'skip') break;
    }
    await sleep(2000);
  }

  if (skipWarmup) {
    onLog('[Warmup FB] Pulado (modo sem aquecimento).');
  } else {
    await runInitialFbWarmup({ adb, onLog });
  }
  const totpSecret = await runFacebook2faSetup({
    adb,
    browserPkg,
    fbPassword: persona.fbPassword,
    onLog,
  });

  return { totpSecret };
}
