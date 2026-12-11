import { findEditTexts, findNodesByText, getScreenText } from '../adb.mjs';
import { openUrl, dismissFirstRunDialogs } from '../browser.mjs';
import { pauseForHuman, sleep } from '../prompt.mjs';

const OUTLOOK_M365_URL =
  'https://www.microsoft.com/pt-br/microsoft-365/outlook/email-and-calendar-software-microsoft-outlook';

const CAPTCHA_RE =
  /(vamos provar que voc[eê] [eé] um ser humano|prove que voc[eê] n[aã]o [eé] um rob[oô]|pressione e segure|press and hold|desafio contra rob[oô]s|resolver o quebra-cabe[cç]a|verify you are human|arkose)/i;

const INBOX_READY_RE =
  /(email\s*[–-].*outlook|caixa de entrada|continuar para a caixa de entrada|bem-vindo ao outlook)/i;

function visibleNodes(nodes) {
  return nodes.filter((n) => n.bounds && n.bounds.h > 0 && n.bounds.y1 < 2070);
}

async function tapButton(adb, nodes, regex) {
  const matches = findNodesByText(visibleNodes(nodes), regex).filter((n) => n.enabled);
  if (matches.length === 0) return false;
  const btn = matches.find((n) => /Button/i.test(n.className)) || matches.find((n) => n.clickable) || matches[0];
  await adb.humanTap(btn.bounds.cx, btn.bounds.cy);
  return true;
}

async function selectSpinnerOption(adb, spinnerBounds, optionRegex) {
  await adb.humanTap(spinnerBounds.cx, spinnerBounds.cy);
  await sleep(1000);
  for (let attempt = 0; attempt < 5; attempt++) {
    const { nodes } = await adb.dumpUiNodes();
    const match = findNodesByText(nodes, optionRegex).find(
      (n) => n.bounds && n.bounds.h > 0 && n.bounds.y1 > 200 && n.bounds.y2 < 2050
    );
    if (match) {
      await adb.humanTap(match.bounds.cx, match.bounds.cy);
      await sleep(800);
      return true;
    }
    await adb.swipe(540, 1500, 540, 600, 350);
    await sleep(700);
  }
  return false;
}

/**
 * Fluxo calibrado de criação de conta Outlook no Via Browser (Redmi 4G).
 * Pausa automaticamente em CAPTCHAs / verificação humana.
 */
export async function runOutlookFlow({ adb, browserPkg, persona, recovery, pequi, onLog = console.log }) {
  onLog('\n[Outlook] Iniciando criação da conta Outlook...');
  await openUrl(adb, browserPkg, OUTLOOK_M365_URL);
  await sleep(2000);
  await dismissFirstRunDialogs(adb);
  await sleep(5000);

  let enteredEmail = false;
  let enteredPassword = false;
  let enteredBirthDate = false;
  let enteredName = false;
  let enteredRecovery = false;
  let unknownStreak = 0;

  for (let step = 0; step < 35; step++) {
    let { nodes } = await adb.dumpUiNodes();
    const vis = visibleNodes(nodes);
    const screenText = getScreenText(vis);

    // 1. Caixa de entrada / Welcome Outlook -> concluído!
    if (enteredPassword && INBOX_READY_RE.test(screenText) && !/criar a sua senha|crie sua conta/i.test(screenText)) {
      if (/continuar para a caixa de entrada/i.test(screenText)) {
        await tapButton(adb, nodes, /continuar para a caixa de entrada/i);
        await sleep(1500);
      }
      onLog('[Outlook] Conta Outlook criada e Caixa de Entrada pronta!');
      return {
        email: persona.outlookEmail,
        password: persona.outlookPassword,
        completed: true,
      };
    }

    // 2. Popup Android "Salvar senha em Google?" -> AGORA NÃO
    if (/salvar senha em google/i.test(screenText)) {
      await tapButton(adb, nodes, /^agora n[aã]o$/i);
      await sleep(1500);
      unknownStreak = 0;
      continue;
    }

    // 3. Verificação humana Microsoft -> SEMPRE pausa para humano
    if (CAPTCHA_RE.test(screenText)) {
      const action = await pauseForHuman('Verificação humana da Microsoft detectada', [
        'Resolva o desafio ("Pressione e segure") manualmente na tela do Redmi.',
        'Assim que avançar para a próxima tela, aperte ENTER aqui.',
      ]);
      unknownStreak = 0;
      if (action === 'skip') break;
      await sleep(2500);
      continue;
    }

    // 4. Banner de cookies da Microsoft na landing page M365 (só se o botão Aceitar estiver visível)
    if (!enteredEmail && /usamos cookies opcionais/i.test(screenText)) {
      const clickedAccept = await tapButton(adb, nodes, /^aceitar$/i);
      if (clickedAccept) {
        onLog('[Outlook] Aceitando banner de cookies da Microsoft...');
        await sleep(1800);
        unknownStreak = 0;
        continue;
      }
    }

    // 5. Landing page M365 -> rolar e clicar em "Criar conta gratuita"
    if (!enteredEmail && /calend[aá]rio e email pessoais do microsoft outlook|entre no outlook/i.test(screenText)) {
      const clicked = await tapButton(adb, nodes, /criar conta gratuita/i);
      if (clicked) {
        onLog('[Outlook] Clicando em "Criar conta gratuita"...');
        await sleep(4500);
        unknownStreak = 0;
        continue;
      }
      // Se o botão estiver acima do viewport, rola para cima; senão rola para baixo
      const offTop = findNodesByText(nodes, /criar conta gratuita/i).some((n) => n.bounds && n.bounds.y1 <= 250 && n.bounds.h === 0);
      if (offTop) {
        await adb.swipe(540, 600, 540, 1700, 350);
      } else {
        await adb.humanScrollDown();
      }
      await sleep(1000);
      unknownStreak = 0;
      continue;
    }

    // 6. Tela "Crie sua conta da Microsoft" (Novo email)
    if (!enteredEmail && /(crie sua conta da microsoft|insira seu novo endere[cç]o de email)/i.test(screenText)) {
      const inputs = findEditTexts(visibleNodes(nodes));
      if (inputs.length > 0) {
        const hasDomainSpinner = visibleNodes(nodes).some(
          (n) => /Spinner/i.test(n.className) && /outlook\.com/i.test(n.text)
        );
        const valueToType = hasDomainSpinner ? persona.outlookLocal : persona.outlookEmail;
        onLog(`[Outlook] Preenchendo e-mail: ${persona.outlookEmail}`);
        await adb.humanTap(inputs[0].bounds.cx, inputs[0].bounds.cy);
        await adb.typeText(valueToType);
        await sleep(700);
        await adb.pressKey('KEYCODE_BACK');
        await sleep(600);
        ({ nodes } = await adb.dumpUiNodes());
        await tapButton(adb, nodes, /^avan[cç]ar$/i);
        enteredEmail = true;
        await sleep(3500);
        unknownStreak = 0;
        continue;
      }
    }

    // 7. Tela "Criar a sua senha"
    if (!enteredPassword && /(criar a sua senha|criar uma senha|create a password)/i.test(screenText)) {
      const inputs = findEditTexts(visibleNodes(nodes));
      if (inputs.length > 0) {
        onLog('[Outlook] Preenchendo senha...');
        await adb.humanTap(inputs[0].bounds.cx, inputs[0].bounds.cy);
        await adb.typeText(persona.outlookPassword);
        await sleep(700);
        await adb.pressKey('KEYCODE_BACK');
        await sleep(600);
        ({ nodes } = await adb.dumpUiNodes());
        await tapButton(adb, nodes, /^avan[cç]ar$/i);
        enteredPassword = true;
        await sleep(3500);
        unknownStreak = 0;
        continue;
      }
    }

    // 8. Tela "Adicionar alguns detalhes" (País, Dia, Mês, Ano)
    if (!enteredBirthDate && /adicionar alguns\s+detalhes|data de nascimento/i.test(screenText)) {
      const vis = visibleNodes(nodes);
      const spinners = vis.filter((n) => /Spinner/i.test(n.className));
      const inputs = findEditTexts(vis);
      // Spinners: [0]=País/Região, [1]=Dia, [2]=Mês; EditText [0]=Ano
      if (spinners.length >= 3 && inputs.length >= 1) {
        onLog(`[Outlook] Preenchendo data de nascimento: ${persona.birthDateBr}`);
        const okDay = await selectSpinnerOption(adb, spinners[1].bounds, new RegExp(`^${persona.birthDay}$`));
        const okMonth = await selectSpinnerOption(adb, spinners[2].bounds, new RegExp(`^${persona.birthMonthNamePt}$`, 'i'));
        if (okDay && okMonth) {
          await adb.humanTap(inputs[0].bounds.cx, inputs[0].bounds.cy);
          await adb.typeText(String(persona.birthYear));
          await sleep(700);
          await adb.pressKey('KEYCODE_BACK');
          await sleep(600);
          ({ nodes } = await adb.dumpUiNodes());
          await tapButton(adb, nodes, /^avan[cç]ar$/i);
          enteredBirthDate = true;
          await sleep(3500);
          unknownStreak = 0;
          continue;
        }
      }
    }

    // 9. Tela "Adicione seu nome" (Primeiro nome, Último nome)
    if (!enteredName && /adicione seu nome|primeiro nome/i.test(screenText)) {
      const inputs = findEditTexts(visibleNodes(nodes));
      if (inputs.length >= 2) {
        onLog(`[Outlook] Preenchendo nome: ${persona.firstName} ${persona.lastName}`);
        await adb.humanTap(inputs[0].bounds.cx, inputs[0].bounds.cy);
        await adb.typeText(persona.firstName);
        await sleep(500);
        await adb.humanTap(inputs[1].bounds.cx, inputs[1].bounds.cy);
        await adb.typeText(persona.lastName);
        await sleep(600);
        await adb.pressKey('KEYCODE_BACK');
        await sleep(600);
        ({ nodes } = await adb.dumpUiNodes());
        if (!(await tapButton(adb, nodes, /^avan[cç]ar$/i))) {
          await adb.humanScrollDown();
          ({ nodes } = await adb.dumpUiNodes());
          await tapButton(adb, nodes, /^avan[cç]ar$/i);
        }
        enteredName = true;
        await sleep(4500);
        unknownStreak = 0;
        continue;
      }
    }

    // 10. Tela "Ajude a proteger sua conta" -> botão "Adicionar email"
    if (!enteredRecovery && /ajude\s+a proteger sua conta/i.test(screenText) && /adicionar email/i.test(screenText)) {
      onLog('[Outlook] Clicando em "Adicionar email" (recuperação)...');
      await tapButton(adb, nodes, /^adicionar email$/i);
      await sleep(3000);
      unknownStreak = 0;
      continue;
    }

    // 11. Tela "Adicione um endereço de email" -> digita e-mail Pequi e busca código na API
    if (!enteredRecovery && /adicione um endere[cç]o de email/i.test(screenText)) {
      const inputs = findEditTexts(visibleNodes(nodes));
      if (inputs.length > 0 && recovery?.email) {
        const sentAt = Date.now();
        onLog(`[Outlook] Informando e-mail de recuperação: ${recovery.email}`);
        await adb.humanTap(inputs[0].bounds.cx, inputs[0].bounds.cy);
        await adb.typeText(recovery.email);
        await sleep(600);
        await adb.pressKey('KEYCODE_BACK');
        await sleep(600);
        ({ nodes } = await adb.dumpUiNodes());
        await tapButton(adb, nodes, /^avan[cç]ar$/i);
        enteredRecovery = true;
        await sleep(3500);

        if (pequi) {
          onLog('[Outlook] Aguardando código de segurança via API Portal Pequi...');
          const found = await pequi.waitForVerificationCode(recovery.email, recovery.password, {
            afterMs: sentAt - 15_000,
            timeoutMs: 75_000,
            pollMs: 3000,
          });
          if (found?.code) {
            onLog(`[Outlook] Código recebido: ${found.code}`);
            ({ nodes } = await adb.dumpUiNodes());
            const codeInputs = findEditTexts(visibleNodes(nodes));
            if (codeInputs.length > 0) {
              await adb.humanTap(codeInputs[0].bounds.cx, codeInputs[0].bounds.cy);
              await adb.typeText(found.code);
              await sleep(700);
              await adb.pressKey('KEYCODE_BACK');
              await sleep(600);
              ({ nodes } = await adb.dumpUiNodes());
              await tapButton(adb, nodes, /^(avan[cç]ar|verificar|confirmar)$/i);
              await sleep(5000);
            }
          }
        }
        unknownStreak = 0;
        continue;
      }
    }

    // 12. Tela "Continuar conectado?" -> Sim
    if (/continuar conectado|stay signed in/i.test(screenText)) {
      await tapButton(adb, nodes, /^(sim|yes)$/i);
      await sleep(3000);
      unknownStreak = 0;
      continue;
    }

    unknownStreak++;
    if (unknownStreak >= 3) {
      const action = await pauseForHuman('Tela do Outlook precisa de atenção manual', [
        `E-mail:      ${persona.outlookEmail}`,
        `Senha:       ${persona.outlookPassword}`,
        `Nome:        ${persona.firstName} ${persona.lastName}`,
        `Nascimento:  ${persona.birthDateBr}`,
        `Recuperação: ${recovery.email}`,
        'Complete a tela atual no Redmi e aperte ENTER (ou digite "pular" se já estiver na Caixa de Entrada).',
      ]);
      unknownStreak = 0;
      if (action === 'skip') break;
    }
    await sleep(2000);
  }

  return {
    email: persona.outlookEmail,
    password: persona.outlookPassword,
    completed: true,
  };
}
