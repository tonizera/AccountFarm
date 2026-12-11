import type { HumanActionDecision } from '../../shared/types.js';
import { classifyScreenChallenge } from '../core/press-hold.js';
import { runPressHoldResolution, type ChallengeUpdate } from '../core/press-hold-session.js';
import {
  findEditTexts,
  findNodesByText,
  focusAndTypeText,
  getScreenText,
  sleep,
  type AdbDeviceClient,
  type ScreenSize,
  type UiNode
} from '../core/adb-client.js';
import { dismissFirstRunDialogs, openUrl } from '../core/browser.js';
import type { PequiClient } from '../core/pequi-client.js';
import { dismissKnownSystemPopups } from '../core/popup-dismiss.js';
import {
  filterVisibleNodes,
  isTitleOnlyHumanChallengeLoading,
  wrapAdbWithDumpCapture
} from './outlook-flow.js';

const OUTLOOK_LOGIN_URL = 'https://outlook.live.com/mail/0/?nlp=1';

const CAPTCHA_RE =
  /(vamos provar que voc[eê] [eé] um ser humano|prove que voc[eê] n[aã]o [eé] um rob[oô]|pressione e segure|press and hold|desafio contra rob[oô]s|resolver o quebra-cabe[cç]a|verify you are human|arkose)/i;

export const M365_MARKETING_LANDING_RE =
  /(sua caixa de entrada organizada|your organized inbox|seu dia planejado|gerencie v[aá]rias contas com emails|criar conta gratuita|create free account|free personal email and calendar|economize \d+%\s+no primeiro|calend[aá]rio e email pessoais do microsoft)/i;

const INBOX_READY_RE =
  /((?:email|mail)\s*[–-].*outlook|caixa de entrada|continuar para a caixa de entrada|continue to inbox|bem-vindo ao outlook|welcome to outlook|redigir novas mensagens|compose new mail|m[oó]dulo de emails|selected mail module|focused inbox)/i;

export function isOutlookInboxReady(screenText: string): boolean {
  if (M365_MARKETING_LANDING_RE.test(screenText)) return false;
  if (
    /(insira sua senha|digite sua senha|enter password|entrar (na|em) sua conta|sign in to your account|email,\s*telefone|email,\s*phone|insira seu email|escolha uma conta|pick an account|us(e|ar) sua senha|use your password)/i.test(
      screenText
    )
  ) {
    return false;
  }
  return INBOX_READY_RE.test(screenText);
}

export interface OutlookLoginContext {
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
  outlookEmail: string;
  outlookPassword: string;
  recoveryEmail?: string;
  recoveryPassword?: string;
  pequi?: Pick<PequiClient, 'waitForVerificationCode'> &
    Partial<Pick<PequiClient, 'createCustomEmail'>>;
  skipInitialOpen?: boolean;
  autoSkipOnIntervention?: boolean;
  /** Só o passo de Outlook. No meio do Facebook fica desligado. */
  resolvePressHold?: boolean;
  signal?: AbortSignal;
  onLog?: (msg: string, level?: 'info' | 'warn' | 'error' | 'success') => void;
  onStage?: (stage: string) => void;
  onChallenge?: (event: ChallengeUpdate | null) => void;
  requestHumanAction: (req: {
    reason: string;
    instructions: string[];
  }) => Promise<HumanActionDecision>;
}

async function tapButton(
  adb: OutlookLoginContext['adb'],
  nodes: UiNode[],
  screen: ScreenSize,
  regex: RegExp,
  signal?: AbortSignal
): Promise<boolean> {
  const matches = findNodesByText(filterVisibleNodes(nodes, screen), regex).filter(
    (n) =>
      n.enabled &&
      // Ignora ícones da barra inferior do navegador (ex.: seta ImageView content-desc="Avançar" no Via Browser)
      !(/ImageView/i.test(n.className) && n.bounds && n.bounds.y1 >= screen.height * 0.92)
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
  adb: OutlookLoginContext['adb'],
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

/**
 * Faz login em uma conta Outlook já existente no navegador mobile para deixar
 * a Caixa de Entrada aberta antes de iniciar a criação do Facebook + 2FA.
 */
export async function runOutlookLoginFlow(
  ctx: OutlookLoginContext
): Promise<{
  completed: boolean;
  aborted?: boolean;
  skipReason?: string;
  attachedRecovery?: { email: string; password: string };
}> {
  const {
    adb,
    browserPkg,
    outlookEmail,
    outlookPassword,
    pequi,
    signal,
    requestHumanAction
  } = ctx;
  let recoveryEmail = ctx.recoveryEmail;
  let recoveryPassword = ctx.recoveryPassword;
  let attachedRecovery: { email: string; password: string } | undefined;
  const onLog = ctx.onLog ?? (() => {});
  const onStage = ctx.onStage ?? (() => {});

  const screen = await adb.getScreenSize();

  let preloadedNodes: UiNode[] | null = null;
  if (!ctx.skipInitialOpen) {
    onStage('Abrindo login do Outlook');
    onLog(`[Outlook Login] Acessando conta existente: ${outlookEmail}`);
    await openUrl(adb, browserPkg, OUTLOOK_LOGIN_URL, signal, 550);
    preloadedNodes = await dismissFirstRunDialogs(adb, 3, signal);
  } else {
    onStage('Autenticando sessão do Outlook');
    onLog(`[Outlook Login] Autenticando sessão na aba atual: ${outlookEmail}`);
  }

  let enteredEmail = false;
  let enteredPassword = false;
  let handledRecoveryChallenge = false;
  let pendingRecoveryCreate: Promise<{ email: string; password: string }> | null = null;
  let unknownStreak = 0;
  let titleOnlyChallengeWaits = 0;

  for (let step = 0; step < 36; step++) {
    if (signal?.aborted) return { completed: false, aborted: true };

    let nodes: UiNode[];
    if (preloadedNodes) {
      nodes = preloadedNodes;
      preloadedNodes = null;
    } else {
      ({ nodes } = await adb.dumpUiNodes());
    }

    const popup = await dismissKnownSystemPopups(adb, nodes, signal);
    if (popup.dismissed) {
      unknownStreak = 0;
      continue;
    }

    const vis = filterVisibleNodes(nodes, screen);
    const screenText = getScreenText(vis);

    // 1. Já está logado na Caixa de Entrada! (exclui falso-positivo da landing "Sua caixa de entrada organizada")
    if (isOutlookInboxReady(screenText)) {
      if (/continuar para a caixa de entrada|continue to inbox/i.test(screenText)) {
        await tapButton(
          adb,
          nodes,
          screen,
          /(continuar para a caixa de entrada|continue to inbox)/i,
          signal
        );
        await sleep(800, signal);
      }
      onStage('Sessão Outlook pronta');
      onLog(`[Outlook Login] Caixa de Entrada aberta (${outlookEmail}).`, 'success');
      return { completed: true, attachedRecovery };
    }

    const loginChallenge = classifyScreenChallenge(screenText);
    if (loginChallenge === 'press_hold' && ctx.resolvePressHold !== false) {
      titleOnlyChallengeWaits = 0;
      if (ctx.autoSkipOnIntervention) {
        onLog(`[Outlook Login] Auto-pulo: Press & Hold (${outlookEmail}).`, 'warn');
        return { completed: false, skipReason: 'Press & Hold', attachedRecovery };
      }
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
      if (outcome === 'stop') return { completed: false, aborted: true, attachedRecovery };
      if (outcome === 'skip') {
        return { completed: false, skipReason: 'Press & Hold', attachedRecovery };
      }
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
      await sleep(1200, signal);
      continue;
    }

    // 2. Verificação humana / CAPTCHA. Press & Hold no meio do Facebook cai aqui.
    if (
      loginChallenge === 'other_human' ||
      loginChallenge === 'press_hold' ||
      CAPTCHA_RE.test(screenText)
    ) {
      if (
        loginChallenge !== 'press_hold' &&
        isTitleOnlyHumanChallengeLoading(nodes, screen) &&
        titleOnlyChallengeWaits < 5
      ) {
        titleOnlyChallengeWaits++;
        onLog('[Outlook Login] Aguardando redirecionamento pós-verificação da Microsoft...');
        unknownStreak = 0;
        await sleep(1200, signal);
        continue;
      }
      titleOnlyChallengeWaits = 0;
      const reason = 'Verificação humana / CAPTCHA no login do Outlook';
      if (ctx.autoSkipOnIntervention) {
        onLog(`[Outlook Login] Auto-pulo: ${reason} (${outlookEmail}).`, 'warn');
        return { completed: false, skipReason: reason, attachedRecovery };
      }
      onStage('Aguardando operador (CAPTCHA Outlook)');
      const decision = await requestHumanAction({
        reason,
        instructions: [
          'Complete a verificação na tela do celular (ou scrcpy) e clique em "Continuar".'
        ]
      });
      unknownStreak = 0;
      if (decision === 'stop') return { completed: false, aborted: true, attachedRecovery };
      if (decision === 'skip') return { completed: false, skipReason: reason, attachedRecovery };
      await sleep(1200, signal);
      continue;
    }

    // 2b. Senha inválida ou conta Outlook inexistente -> pula imediatamente sem insistir
    if (
      /(sua conta ou senha est[aá] incorreta|your account or password is incorrect|essa conta da microsoft n[aã]o existe|that microsoft account doesn't exist|tentou entrar muitas vezes|too many times with an incorrect)/i.test(
        screenText
      )
    ) {
      const reason = 'Senha incorreta ou conta Outlook inexistente';
      onLog(`[Outlook Login] ${reason}: ${outlookEmail}`, 'warn');
      return { completed: false, skipReason: reason, attachedRecovery };
    }

    // 3. Caso ainda caia na landing page comercial M365 ("Sua caixa de entrada organizada" / título truncado)
    if (
      !enteredEmail &&
      (M365_MARKETING_LANDING_RE.test(screenText) || /entre no outlook/i.test(screenText)) &&
      findEditTexts(vis).length === 0
    ) {
      const clickedSignIn = await tapButton(
        adb,
        nodes,
        screen,
        /^(entre no outlook|entrar|sign in)$/i,
        signal
      );
      if (clickedSignIn) {
        await sleep(2000, signal);
        unknownStreak = 0;
        continue;
      }
      await adb.swipeProportional(0.5, 0.72, 0.5, 0.36, 280);
      await sleep(900, signal);
      unknownStreak = 0;
      continue;
    }

    // 4. Tela de e-mail ("Entrar" / "Email, telefone ou Skype")
    if (
      !enteredEmail &&
      /(entrar|sign in|email,\s*telefone|insira seu email)/i.test(screenText) &&
      !/insira sua senha|digite sua senha|enter password/i.test(screenText)
    ) {
      const inputs = findEditTexts(vis);
      if (inputs.length > 0 && inputs[0].bounds) {
        onStage('Informando e-mail Outlook');
        await focusAndTypeText(adb, inputs[0].bounds, outlookEmail, { signal });
        await sleep(150, signal);
        await adb.pressKey('KEYCODE_BACK');
        await sleep(160, signal);
        await tapButtonFast(adb, nodes, screen, /^(avan[cç]ar|pr[oó]ximo|next|entrar)$/i, signal);
        enteredEmail = true;
        await sleep(900, signal);
        unknownStreak = 0;
        continue;
      }
    }

    // 5. Se a Microsoft oferecer login por código em vez de senha -> trocar para "Use sua senha" / "Usar sua senha"
    if (
      !enteredPassword &&
      /(us(e|ar) sua senha|use your password|outras maneiras de entrar)/i.test(screenText) &&
      !/insira sua senha|digite sua senha/i.test(screenText)
    ) {
      const switched = await tapButton(
        adb,
        nodes,
        screen,
        /(us(e|ar) sua senha|use your password)/i,
        signal
      );
      if (switched) {
        enteredEmail = true;
        await sleep(750, signal);
        unknownStreak = 0;
        continue;
      }
    }

    // 6. Tela de senha ("Insira sua senha")
    if (
      !enteredPassword &&
      /(insira sua senha|digite sua senha|enter password|senha)/i.test(screenText)
    ) {
      const inputs = findEditTexts(vis);
      if (inputs.length > 0 && inputs[0].bounds) {
        onStage('Informando senha do Outlook');
        await focusAndTypeText(adb, inputs[0].bounds, outlookPassword, { signal });
        await sleep(150, signal);
        await adb.pressKey('KEYCODE_BACK');
        await sleep(160, signal);
        await tapButtonFast(adb, nodes, screen, /^(entrar|avan[cç]ar|sign in|next)$/i, signal);
        enteredPassword = true;
        await sleep(1050, signal);
        unknownStreak = 0;
        continue;
      }
    }

    // 7. Telas opcionais pós-senha: Atualização de Termos / "Ignorar por enquanto" / Passkey / "Continuar conectado?"
    if (
      /(estamos atualizando os nossos termos|atualizamos o contrato de servi[cç]os microsoft|updating our terms)/i.test(
        screenText
      )
    ) {
      const acceptedTerms = await tapButton(
        adb,
        nodes,
        screen,
        /^(avan[cç]ar|pr[oó]ximo|next|continuar|continue)$/i,
        signal
      );
      if (acceptedTerms) {
        onLog('[Outlook Login] Aviso de atualização de termos aceito automaticamente.');
        await sleep(1000, signal);
        unknownStreak = 0;
        continue;
      }
    }

    if (/(chave de acesso|passkey|entrar mais r[aá]pido|proteger sua conta)/i.test(screenText)) {
      const skipped = await tapButton(
        adb,
        nodes,
        screen,
        /^(ignorar por enquanto|agora n[aã]o|cancelar|pular|skip for now|not now)$/i,
        signal
      );
      if (skipped) {
        await sleep(950, signal);
        unknownStreak = 0;
        continue;
      }
    }

    if (/continuar conectado|stay signed in/i.test(screenText)) {
      await tapButton(adb, nodes, screen, /^(sim|yes)$/i, signal);
      await sleep(1050, signal);
      unknownStreak = 0;
      continue;
    }

    // 8. Desafio de verificação por e-mail de recuperação ("Quase lá" -> "Envie um código para..." -> "Verifique seu email")
    if (
      !handledRecoveryChallenge &&
      recoveryEmail &&
      /(quase l[aá]|envie um c[oó]digo para|verificar sua identidade|verifique seu email|enviaremos um c[oó]digo)/i.test(
        screenText
      )
    ) {
      // 8a. Se estiver na tela "Quase lá" com botão "Envie um código para da*****@portalpequi.com"
      if (findEditTexts(vis).length === 0 && /envie um c[oó]digo para/i.test(screenText)) {
        const clickedSendTo = await tapButton(adb, nodes, screen, /envie um c[oó]digo para/i, signal);
        if (clickedSendTo) {
          await sleep(650, signal);
          unknownStreak = 0;
          continue;
        }
      }

      // 8b. Tela "Verifique seu email" com campo EditText pedindo o endereço completo de recuperação
      const mailInputs = findEditTexts(vis);
      if (mailInputs.length > 0 && mailInputs[0].bounds) {
        const sentAt = Date.now();
        onStage('Confirmando e-mail de recuperação no login');
        await focusAndTypeText(adb, mailInputs[0].bounds, recoveryEmail, { signal });
        await sleep(150, signal);
        await adb.pressKey('KEYCODE_BACK');
        await sleep(160, signal);
        await tapButtonFast(
          adb,
          nodes,
          screen,
          /^(enviar c[oó]digo|avan[cç]ar|send code|next)$/i,
          signal
        );
        handledRecoveryChallenge = true;

        if (pequi) {
          onStage('Lendo código de login no Portal Pequi');
          const found = await pequi.waitForVerificationCode(recoveryEmail, recoveryPassword || '', {
            afterMs: sentAt - 15_000,
            timeoutMs: 65_000,
            pollMs: 1800,
            signal
          });
          if (found?.code) {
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
              await tapButtonFast(
                adb,
                nodes,
                screen,
                /^(verificar|entrar|avan[cç]ar|confirmar)$/i,
                signal
              );
              await sleep(1400, signal);
            }
          }
        }
        unknownStreak = 0;
        continue;
      }
    }

    // 8b-pequi. Conta sem e-mail de recuperação pedindo para ADICIONAR um e-mail novo ("Ajude a proteger sua conta" -> "Adicionar email" -> "Adicione um endereço de email")
    if (
      !handledRecoveryChallenge &&
      pequi?.createCustomEmail &&
      (/(ajude\s+a proteger sua conta|help us protect your account)/i.test(screenText) &&
        /(adicionar email|add email)/i.test(screenText))
    ) {
      onStage('Vinculando novo e-mail Portal Pequi');
      onLog('[Outlook Login] Conta sem recuperação — clicando em "Adicionar email" e preparando Portal Pequi em paralelo...');
      if (!attachedRecovery && !pendingRecoveryCreate) {
        const prefix = outlookEmail
          .split('@')[0]
          .replace(/[^a-z0-9]/gi, '')
          .toLowerCase()
          .slice(0, 7);
        const localPart = `rec${prefix || 'ms'}${Math.floor(1000 + Math.random() * 9000)}`;
        pendingRecoveryCreate = pequi.createCustomEmail(localPart);
      }
      await tapButton(adb, nodes, screen, /^(adicionar email|add email)$/i, signal);
      await sleep(600, signal);
      unknownStreak = 0;
      continue;
    }

    if (
      !handledRecoveryChallenge &&
      pequi?.createCustomEmail &&
      /(adicione um endere[cç]o de email|add an email address)/i.test(screenText)
    ) {
      const inputs = findEditTexts(vis);
      if (inputs.length > 0 && inputs[0].bounds) {
        if (!attachedRecovery) {
          onStage('Criando e-mail de recuperação no Portal Pequi');
          if (!pendingRecoveryCreate) {
            const prefix = outlookEmail
              .split('@')[0]
              .replace(/[^a-z0-9]/gi, '')
              .toLowerCase()
              .slice(0, 7);
            const localPart = `rec${prefix || 'ms'}${Math.floor(1000 + Math.random() * 9000)}`;
            pendingRecoveryCreate = pequi.createCustomEmail(localPart);
          }
          const created = await pendingRecoveryCreate;
          pendingRecoveryCreate = null;
          attachedRecovery = created;
          recoveryEmail = created.email;
          recoveryPassword = created.password;
          onLog(`[Outlook Login] E-mail Portal Pequi pronto: ${created.email}`, 'success');
        }

        const sentAt = Date.now();
        onStage('Enviando código para e-mail Portal Pequi');
        await focusAndTypeText(adb, inputs[0].bounds, recoveryEmail!, { signal });
        await sleep(160, signal);
        await adb.pressKey('KEYCODE_BACK');
        await sleep(260, signal);
        ({ nodes } = await adb.dumpUiNodes());
        await tapButtonFast(
          adb,
          nodes,
          screen,
          /^(avan[cç]ar|pr[oó]ximo|enviar c[oó]digo|next|send code)$/i,
          signal
        );
        handledRecoveryChallenge = true;
        await sleep(950, signal);

        onStage('Aguardando código 6 dígitos no Portal Pequi');
        onLog('[Outlook Login] Aguardando código de segurança via API Portal Pequi...');
        const found = await pequi.waitForVerificationCode(recoveryEmail!, recoveryPassword || '', {
          afterMs: sentAt - 15_000,
          timeoutMs: 75_000,
          pollMs: 1800,
          signal
        });
        if (found?.code) {
          onLog(`[Outlook Login] Código recebido do Portal Pequi: ${found.code}`, 'success');
          ({ nodes } = await adb.dumpUiNodes());
          const codeInputs = findEditTexts(filterVisibleNodes(nodes, screen));
          if (codeInputs.length >= 6 && codeInputs[0].bounds) {
            // Layout de 6 caixinhas individuais (codeEntry-0..5): auto-submete no 6º dígito (nunca enviar KEYCODE_BACK)
            await focusAndTypeText(adb, codeInputs[0].bounds, found.code, {
              chunkSize: 1,
              delayMinMs: 90,
              delayMaxMs: 140,
              signal
            });
            await sleep(2800, signal);
          } else if (codeInputs.length > 0 && codeInputs[0].bounds) {
            await focusAndTypeText(adb, codeInputs[0].bounds, found.code, {
              chunkSize: 8,
              signal
            });
            await sleep(160, signal);
            await adb.pressKey('KEYCODE_BACK');
            await sleep(260, signal);
            ({ nodes } = await adb.dumpUiNodes());
            await tapButtonFast(
              adb,
              nodes,
              screen,
              /^(avan[cç]ar|verificar|confirmar|next|verify)$/i,
              signal
            );
            await sleep(1600, signal);
          }
        } else {
          onLog('[Outlook Login] Código Pequi não chegou no prazo — aguardando ação manual.', 'warn');
        }
        unknownStreak = 0;
        continue;
      }
    }

    // 8c. Conta externa sem e-mail de recuperação: pausa (ou pula direto na fila) em bloqueio/verificação obrigatória
    if (
      !recoveryEmail &&
      /(sua conta foi bloqueada|conta bloqueada|account has been locked|ajude-nos a proteger|vamos proteger sua conta|verificar sua identidade|verifique sua identidade|verify your identity|verifique seu email|envie um c[oó]digo para|enviaremos um c[oó]digo|adicione informa[cç][oõ]es de seguran[cç]a|adicionar um email|adicionar n[uú]mero de telefone)/i.test(
        screenText
      )
    ) {
      const reason = 'Microsoft exigiu verificação/desbloqueio adicional no Outlook';
      onLog(`[Outlook Login] ${reason}: "${screenText.slice(0, 120)}"`, 'warn');
      if (ctx.autoSkipOnIntervention) {
        return { completed: false, skipReason: reason, attachedRecovery };
      }
      onStage('Verificação Microsoft no login (aguardando operador)');
      const decision = await requestHumanAction({
        reason: 'Microsoft pediu verificação no login do Outlook',
        instructions: [
          `Conta: ${outlookEmail}`,
          `Tela detectada: ${screenText.slice(0, 160)}`,
          'Resolva na tela do celular (ou scrcpy) até abrir a Caixa de Entrada e confirme para continuar.'
        ]
      });
      unknownStreak = 0;
      if (decision === 'stop') return { completed: false, aborted: true, attachedRecovery };
      if (decision === 'skip') return { completed: false, skipReason: reason, attachedRecovery };
      await sleep(1200, signal);
      continue;
    }

    unknownStreak++;
    if (unknownStreak >= 7) {
      const reason = 'Tela não reconhecida ou travamento no login do Outlook';
      if (ctx.autoSkipOnIntervention) {
        onLog(`[Outlook Login] Auto-pulo após leituras desconhecidas (${outlookEmail}).`, 'warn');
        return { completed: false, skipReason: reason, attachedRecovery };
      }
      onStage('Login Outlook requer atenção manual');
      const decision = await requestHumanAction({
        reason: 'Finalizar login no Outlook manualmente',
        instructions: [
          `Conclua o login de ${outlookEmail} na tela do celular (até aparecer a Caixa de Entrada).`,
          'Depois clique em "Continuar" para o robô seguir direto para o Facebook + 2FA.'
        ]
      });
      unknownStreak = 0;
      if (decision === 'stop') return { completed: false, aborted: true, attachedRecovery };
      if (decision === 'skip') return { completed: false, skipReason: reason, attachedRecovery };
    }

    await sleep(480, signal);
  }

  return {
    completed: false,
    skipReason: 'Limite de etapas excedido no login do Outlook',
    attachedRecovery
  };
}
