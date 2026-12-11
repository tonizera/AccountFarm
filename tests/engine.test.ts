import { describe, expect, it } from 'vitest';
import {
  AdbHost,
  escapeAndroidShellText,
  focusAndTypeText,
  parseAdbDevicesOutput,
  parseUiXml,
  type UiNode
} from '../src/main/core/adb-client.js';
import { rotateIp4G } from '../src/main/core/network.js';
import { extractVerificationCode, PequiClient } from '../src/main/core/pequi-client.js';
import { generatePersona, inferGenderFromFirstName } from '../src/main/core/persona.js';
import { dismissKnownSystemPopups } from '../src/main/core/popup-dismiss.js';
import { createDatabase } from '../src/main/db/database.js';
import { AccountFarmRepository } from '../src/main/db/repositories.js';
import { computePresetStepKeys, FarmOrchestrator } from '../src/main/engine/farm-orchestrator.js';
import {
  fillAndroidDatePicker,
  findOutlookOtherTabNode,
  isMeta2faPasswordPrompt,
  isNativeDatePickerModalOpen,
  isOutlookLoggedInFolder
} from '../src/main/flows/facebook-flow.js';
import {
  canRetryAlreadyFilledFormStep,
  decideM365LandingAction,
  decideSpinnerSwipeDirection,
  filterVisibleNodes,
  findMicrosoftCookieBannerButton,
  findSpinnerOptionNode,
  getSpinnerListSwipeBox,
  isM365WrongOfferPage,
  isTitleOnlyHumanChallengeLoading,
  pickCriarContaButton,
  wrapAdbWithDumpCapture
} from '../src/main/flows/outlook-flow.js';
import { isOutlookInboxReady } from '../src/main/flows/outlook-login-flow.js';

describe('Core utilities (ADB parser, Pequi, Persona, Proportional UI, Presets)', () => {
  it('parses adb devices -l output distinguishing USB vs Wi-Fi', () => {
    const raw = `
List of devices attached
ABC123456              device product:redmi model:23124RA7EO device:sapphire
192.168.0.15:5555      device product:moto model:moto_g54 device:cancunf
XYZ999                 unauthorized usb:1-2
`;
    const list = parseAdbDevicesOutput(raw);
    expect(list).toHaveLength(3);
    expect(list[0]).toEqual({
      serial: 'ABC123456',
      state: 'device',
      isUsb: true,
      model: '23124RA7EO'
    });
    expect(list[1].isUsb).toBe(false);
    expect(list[2].state).toBe('unauthorized');
  });

  it('parses UI XML, escapes Android shell text and filters visible viewport proportionally', () => {
    const xml = `<hierarchy><node text="Avançar" content-desc="" class="android.widget.Button" clickable="true" enabled="true" bounds="[100,1400][600,1500]" /><node text="Rodape" class="android.view.View" enabled="true" bounds="[0,2200][1080,2340]" /></hierarchy>`;
    const nodes: UiNode[] = parseUiXml(xml);
    expect(nodes).toHaveLength(2);
    expect(nodes[0].bounds?.cx).toBe(350);

    const visibleSmall = filterVisibleNodes(nodes, { width: 720, height: 1600 });
    expect(visibleSmall.map((n) => n.text)).toEqual(['Avançar']);

    const escaped = escapeAndroidShellText('Senha@123 !ok');
    expect(escaped).toBe('Senha@123%s\\!ok');
  });

  it('generates valid ASCII persona with fbPassword and extracts Microsoft verification codes', () => {
    const persona = generatePersona();
    expect(persona.outlookEmail).toMatch(/^[a-z0-9._]+@outlook\.com$/);
    expect(persona.outlookPassword.length).toBeGreaterThanOrEqual(12);
    expect(persona.fbPassword.length).toBeGreaterThanOrEqual(12);
    expect(persona.firstName).toMatch(/^[A-Za-z]+$/);

    expect(
      extractVerificationCode({ subject: 'Código de segurança da conta Microsoft: 482910' })
    ).toBe('482910');
    expect(extractVerificationCode({ body: 'Use code 774123 to continue.' })).toBe('774123');

    expect(inferGenderFromFirstName('Daniel')).toBe('M');
    expect(inferGenderFromFirstName('Lucas')).toBe('M');
    expect(inferGenderFromFirstName('Renata')).toBe('F');
    expect(inferGenderFromFirstName('Camila')).toBe('F');
  });

  it('computes exact active step pipeline per preset', () => {
    const db = createDatabase(':memory:');
    const repo = new AccountFarmRepository(db);

    const full = repo.getPreset('preset_full')!;
    const direct = repo.getPreset('preset_direct_2fa')!;
    const outlookOnly = repo.getPreset('preset_outlook_only')!;

    expect(computePresetStepKeys(full, false)).toEqual([
      'network',
      'browser',
      'outlook',
      'cookies',
      'facebook',
      'warmup',
      '2fa'
    ]);
    expect(computePresetStepKeys(direct, false)).toEqual([
      'network',
      'browser',
      'outlook',
      'facebook',
      '2fa'
    ]);
    expect(computePresetStepKeys(outlookOnly, false)).toEqual(['network', 'browser', 'outlook']);

    db.close();
  });

  it('dismisses Google Save Password popup with NUNCA button via native resource-id', async () => {
    const xml = `<hierarchy>
      <node text="Salvar senha em Google?" resource-id="android:id/autofill_save_title" class="android.widget.TextView" enabled="true" bounds="[110,1474][1036,1533]" />
      <node text="NUNCA" resource-id="android:id/autofill_save_no" class="android.widget.Button" clickable="true" enabled="true" bounds="[551,2017][750,2110]" />
      <node text="CONTINUAR" resource-id="android:id/autofill_save_yes" class="android.widget.Button" clickable="true" enabled="true" bounds="[750,2026][1036,2110]" />
    </hierarchy>`;
    const nodes = parseUiXml(xml);
    const taps: [number, number][] = [];
    const keys: string[] = [];

    const res = await dismissKnownSystemPopups(
      {
        humanTap: async (x, y) => {
          taps.push([x, y]);
        },
        pressKey: async (k) => {
          keys.push(k);
        }
      },
      nodes
    );

    expect(res).toEqual({ dismissed: true, rule: 'google_save_password:id' });
    expect(taps).toEqual([[651, 2064]]);
    expect(keys).toEqual([]);
  });

  it('decides M365 landing action from Criar conta gratuita position (bounds reais do Redmi Note 9)', () => {
    const screen = { width: 1080, height: 2340 };
    const node = (b: string) =>
      parseUiXml(
        `<hierarchy><node text="Criar conta gratuita" class="android.widget.TextView" enabled="true" bounds="${b}" /></hierarchy>`
      );
    // Acima da tela (achatado no topo do WebView) -> subir
    expect(decideM365LandingAction(node('[159,232][500,232]'), screen)).toBe('up');
    // Só a beirinha aparecendo no topo (h=30 cortado) -> ainda subir, não tocar na borda
    expect(decideM365LandingAction(node('[159,232][500,237]'), screen)).toBe('up');
    // Abaixo da tela -> descer
    expect(decideM365LandingAction(node('[159,2079][500,2079]'), screen)).toBe('down');
    // Visível -> tocar
    expect(decideM365LandingAction(node('[159,925][500,980]'), screen)).toBe('tap');
    // Árvore do WebView ainda vazia (só barra de título) -> esperar, nunca rolar às cegas
    const titleOnly = parseUiXml(
      `<hierarchy><node text="Calendário e email pessoais do Microsoft Outlook | Microsoft 365" class="android.widget.TextView" enabled="true" bounds="[132,100][948,232]" /></hierarchy>`
    );
    expect(decideM365LandingAction(titleOnly, screen)).toBe('wait');
  });

  it('toca o texto "Criar conta gratuita" e não o centro do container que passa da palavra', () => {
    const screen = { width: 1080, height: 2340 };
    const nodes = parseUiXml(`<hierarchy>
      <node text="Criar conta gratuita no Outlook" class="android.view.View" clickable="true" enabled="true" bounds="[44,402][1036,501]" />
      <node text="Criar conta gratuita" class="android.widget.TextView" enabled="true" bounds="[159,421][500,476]" />
      <node text="Confira os planos e preços" class="android.widget.TextView" enabled="true" bounds="[569,721][1042,779]" />
    </hierarchy>`);
    expect(decideM365LandingAction(nodes, screen)).toBe('tap');
    const btn = pickCriarContaButton(nodes, screen);
    expect(btn?.text).toBe('Criar conta gratuita');
    expect(btn?.bounds?.cx).toBe(330);
    expect(btn?.bounds?.cy).toBe(449);
  });

  it('handles already-open Android DatePicker modal and scrolls within year list bounds (#06)', async () => {
    const screen = { width: 1080, height: 2340 };
    const openCalendarXml = `<hierarchy>
      <node text="" resource-id="android:id/datePicker" class="android.widget.DatePicker" enabled="true" bounds="[144,476][936,1662]" />
      <node text="2026" resource-id="android:id/date_picker_header_year" class="android.widget.TextView" clickable="true" enabled="true" bounds="[188,498][332,594]" />
      <node text="15" content-desc="15 dezembro 2026" class="android.view.View" clickable="true" enabled="true" bounds="[393,1222][490,1332]" />
      <node text="16" content-desc="16 dezembro 2026" class="android.view.View" clickable="true" enabled="true" bounds="[490,1222][587,1332]" />
      <node text="DEFINIR" resource-id="android:id/button1" class="android.widget.Button" clickable="true" enabled="true" bounds="[694,1673][903,1822]" />
    </hierarchy>`;

    const yearListHighXml = `<hierarchy>
      <node text="2026" resource-id="android:id/date_picker_header_year" class="android.widget.TextView" enabled="true" bounds="[188,498][332,594]" />
      <node text="" resource-id="android:id/date_picker_year_picker" class="android.widget.ListView" enabled="true" bounds="[144,732][936,1662]" />
      <node text="2022" resource-id="android:id/text1" class="android.widget.TextView" clickable="true" enabled="true" bounds="[144,839][936,971]" />
      <node text="2026" resource-id="android:id/text1" class="android.widget.TextView" clickable="true" enabled="true" bounds="[144,1367][936,1530]" />
    </hierarchy>`;

    const yearListTargetXml = `<hierarchy>
      <node text="2026" resource-id="android:id/date_picker_header_year" class="android.widget.TextView" enabled="true" bounds="[188,498][332,594]" />
      <node text="" resource-id="android:id/date_picker_year_picker" class="android.widget.ListView" enabled="true" bounds="[144,732][936,1662]" />
      <node text="1993" resource-id="android:id/text1" class="android.widget.TextView" clickable="true" enabled="true" bounds="[144,822][936,954]" />
    </hierarchy>`;

    const calendar1993Xml = `<hierarchy>
      <node text="" resource-id="android:id/datePicker" class="android.widget.DatePicker" enabled="true" bounds="[144,476][936,1662]" />
      <node text="1993" resource-id="android:id/date_picker_header_year" class="android.widget.TextView" enabled="true" bounds="[188,498][332,594]" />
      <node text="15" content-desc="15 dezembro 1993" class="android.view.View" clickable="true" enabled="true" bounds="[490,1222][587,1332]" />
      <node text="16" content-desc="16 dezembro 1993" class="android.view.View" clickable="true" enabled="true" bounds="[587,1222][684,1332]" />
      <node text="DEFINIR" resource-id="android:id/button1" class="android.widget.Button" clickable="true" enabled="true" bounds="[694,1673][903,1822]" />
    </hierarchy>`;

    const webViewAfterCloseXml = `<hierarchy>
      <node text="Qual é sua data de nascimento?" class="android.widget.TextView" enabled="true" bounds="[44,240][1036,340]" />
      <node text="Avançar" class="android.widget.Button" clickable="true" enabled="true" bounds="[44,960][1036,1084]" />
    </hierarchy>`;

    const initialNodes = parseUiXml(openCalendarXml);
    expect(isNativeDatePickerModalOpen(initialNodes)).toBe(true);
    expect(isNativeDatePickerModalOpen(parseUiXml(webViewAfterCloseXml))).toBe(false);

    const dumps = [
      yearListHighXml,
      yearListTargetXml,
      calendar1993Xml,
      calendar1993Xml,
      webViewAfterCloseXml
    ].map((xml) => ({ xml, nodes: parseUiXml(xml) }));
    let dumpIdx = 0;

    const taps: [number, number][] = [];
    const swipes: [number, number, number, number, number][] = [];

    const basePersona = generatePersona();
    const persona = {
      ...basePersona,
      birthDay: 16,
      birthMonth: 12,
      birthYear: 1993,
      birthDateBr: '16/12/1993'
    };

    const afterClose: { nodes?: UiNode[] } = {};
    const ok = await fillAndroidDatePicker(
      {
        getScreenSize: async () => screen,
        shell: async () => '',
        dumpUiNodes: async () => dumps[Math.min(dumpIdx++, dumps.length - 1)],
        tap: async (x, y) => {
          taps.push([x, y]);
        },
        humanTap: async (x, y) => {
          taps.push([x, y]);
        },
        swipeProportional: async (x1, y1, x2, y2, dur = 300) => {
          swipes.push([x1, y1, x2, y2, dur]);
        },
        humanScrollDown: async () => {},
        pressKey: async () => {},
        typeText: async () => {},
        probeInputReport: async () => ({
          touch: null,
          pointerBits: 64,
          rawWrite: 'unknown' as const,
          motionEvent: 'unknown' as const,
          accelerometer: null,
          gyroscope: null,
          limitations: []
        }),
        watchInput: async () => {}
      },
      screen,
      persona,
      () => {},
      undefined,
      initialNodes,
      afterClose
    );

    expect(ok).toBe(true);
    // Tocou direto no header 2026 (260, 546), depois em 1993 (540, 888), dia 16 (636, 1277) e DEFINIR (799, 1748)
    expect(taps[0]).toEqual([260, 546]);
    expect(taps).toContainEqual([540, 888]);
    expect(taps).toContainEqual([636, 1277]);
    expect(taps).toContainEqual([799, 1748]);
    // Swipe começou DENTRO da lista de anos (y1 > 732 / 2340 = 0.312), usou fling rápido (145ms p/ 29 anos) e retornou nodes pós-fechamento
    expect(swipes).toHaveLength(1);
    expect(swipes[0][1] * screen.height).toBeGreaterThan(732);
    expect(swipes[0][3] * screen.height).toBeLessThan(1662);
    expect(swipes[0][4]).toBe(145);
    expect(afterClose.nodes?.some((n) => n.text === 'Avançar')).toBe(true);
  });

  it('rejects M365 marketing landing page false-positive ("Sua caixa de entrada organizada") in isOutlookInboxReady (#07)', () => {
    const marketingLanding =
      'Calendário e email pessoais do Microsoft\nEconomize 30% no primeiro mês ou ano do Microsoft 365.\nSua caixa de entrada organizada. Seu dia planejado.\nEntrar';
    expect(isOutlookInboxReady(marketingLanding)).toBe(false);
    expect(isOutlookInboxReady('Entrar\nEmail, telefone ou Skype\nCaixa de entrada')).toBe(false);
    expect(
      isOutlookInboxReady('Email – Lucas Almeida – Outlook\nCaixa de Entrada\nRedigir novas mensagens')
    ).toBe(true);
  });

  it('detects Meta 2FA password re-entry modal ("Para sua segurança, insira a senha novamente") via password=true and phrasing (#08)', () => {
    const modalXml = `<hierarchy>
      <node text="Para sua segurança, insira a senha novamente" class="android.widget.TextView" enabled="true" bounds="[11,520][1069,639]" />
      <node text="" resource-id="_r_b_" class="android.widget.EditText" clickable="true" enabled="true" password="true" bounds="[104,958][976,1065]" />
      <node text="Continuar" class="android.widget.Button" clickable="true" enabled="false" bounds="[66,1813][1014,1937]" />
    </hierarchy>`;
    const nodes = parseUiXml(modalXml);
    expect(
      isMeta2faPasswordPrompt(nodes, 'Para sua segurança, insira a senha novamente\nSenha\nContinuar')
    ).toBe(true);
  });

  it('focusAndTypeText taps input quickly before typing without altering typing cadence, and rotateIp4G enters airplane mode immediately with knownPreviousIp', async () => {
    const events: string[] = [];
    await focusAndTypeText(
      {
        humanTap: async (x, y, opts) => {
          events.push(`tap:${x},${y}:${opts?.afterMinMs}-${opts?.afterMaxMs}`);
        },
        typeText: async (txt, opts) => {
          events.push(`type:${txt}:${opts?.chunkSize ?? 'default'}`);
        }
      },
      { x1: 100, y1: 200, x2: 500, y2: 300, w: 400, h: 100, cx: 300, cy: 250 },
      'teste@outlook.com'
    );
    expect(events).toEqual(['tap:300,250:85-125', 'type:teste@outlook.com:default']);

    const shellCmds: string[] = [];
    const ip = await rotateIp4G(
      {
        shell: async (cmd) => {
          shellCmds.push(cmd);
          if (cmd.includes('curl -4')) return '177.44.55.66';
          if (cmd.includes('curl -6')) return '';
          return '';
        }
      },
      {
        airplaneSeconds: 0.01,
        knownPreviousIp: { ipv4: '177.11.22.33', ipv6: '' }
      }
    );
    expect(ip.ipv4).toBe('177.44.55.66');
    // Não faz curl antes de ligar o Modo Avião quando knownPreviousIp já foi informado
    expect(shellCmds[0]).toBe('svc wifi disable; svc data enable');
    expect(shellCmds[1]).toBe('cmd connectivity airplane-mode enable');
  });
});

describe('FarmOrchestrator multi-device engine with presets & 2FA', () => {
  it('runs selected USB devices in parallel with chosen preset and persists 2FA', async () => {
    const db = createDatabase(':memory:');
    const repo = new AccountFarmRepository(db);
    repo.saveSettings({ delayMinSeconds: 0, delayMaxSeconds: 0, skipNetworkRotation: true });

    let captchaTriggered = false;
    const seenPresets: string[] = [];

    const orchestrator = new FarmOrchestrator(
      repo,
      new AdbHost({ adbPath: 'adb', scrcpyPath: 'scrcpy' }),
      {
        runner: async ({ serial, preset, persona, requestHumanAction }) => {
          seenPresets.push(`${serial}:${preset.id}`);
          if (serial === 'USB_A' && !captchaTriggered) {
            captchaTriggered = true;
            const decision = await requestHumanAction({
              reason: 'CAPTCHA Microsoft',
              instructions: ['Resolva no celular']
            });
            if (decision === 'stop') {
              return {
                completed: false,
                aborted: true,
                ip: { ipv4: '', ipv6: '' },
                recovery: { email: '', password: '' }
              };
            }
          }
          return {
            completed: true,
            ip: { ipv4: serial === 'USB_A' ? '177.1.1.1' : '177.2.2.2', ipv6: '' },
            recovery: { email: `${serial.toLowerCase()}@pequi.test`, password: 'p' },
            fbEmail: persona.outlookEmail,
            fbPassword: persona.fbPassword,
            fb2fa: preset.enable2fa ? 'JBSWY3DPEHPK3PXP' : ''
          };
        }
      }
    );

    orchestrator.on('humanAlert', (req) => {
      setTimeout(() => orchestrator.resolveHumanAction(req.serial, 'continue'), 20);
    });

    orchestrator.startWorker({
      serial: 'USB_A',
      mode: 'batch',
      batchTarget: 1,
      presetId: 'preset_direct_2fa'
    });
    orchestrator.startWorker({
      serial: 'USB_B',
      mode: 'batch',
      batchTarget: 1,
      presetId: 'preset_outlook_only'
    });

    await Promise.all([orchestrator.waitForIdle('USB_A'), orchestrator.waitForIdle('USB_B')]);

    expect(seenPresets).toContain('USB_A:preset_direct_2fa');
    expect(seenPresets).toContain('USB_B:preset_outlook_only');

    const accounts = repo.listAccounts();
    expect(accounts).toHaveLength(2);
    const accA = accounts.find((a) => a.deviceSerial === 'USB_A')!;
    const accB = accounts.find((a) => a.deviceSerial === 'USB_B')!;
    expect(accA.fb2fa).toBe('JBSWY3DPEHPK3PXP');
    expect(accB.fb2fa).toBe('');

    db.close();
  });

  it('keeps continuous mode running past dailyGoal until operator stops, and turns screen off once', async () => {
    const db = createDatabase(':memory:');
    const repo = new AccountFarmRepository(db);
    repo.saveSettings({
      dailyGoal: 2,
      delayMinSeconds: 0,
      delayMaxSeconds: 0,
      skipNetworkRotation: true
    });

    let count = 0;
    const screenOffCalls: string[] = [];
    const orchestrator = new FarmOrchestrator(
      repo,
      new AdbHost({ adbPath: 'adb', scrcpyPath: 'scrcpy' }),
      {
        turnScreenOff: async (serial) => {
          screenOffCalls.push(serial);
        },
        runner: async () => {
          count++;
          return {
            completed: true,
            ip: { ipv4: `177.5.5.${count}`, ipv6: '' },
            recovery: { email: `rec${count}@pequi.test`, password: '' }
          };
        }
      }
    );

    orchestrator.on('accountCreated', () => {
      if (repo.countAccountsToday() >= 4) {
        orchestrator.stopWorker('USB_CONT');
      }
    });

    orchestrator.startWorker({ serial: 'USB_CONT', mode: 'continuous' });
    await orchestrator.waitForIdle('USB_CONT');

    // Ultrapassou dailyGoal=2 sem parar até o operador pedir parada na 4ª conta
    expect(count).toBeGreaterThanOrEqual(4);
    expect(repo.countAccountsToday()).toBeGreaterThanOrEqual(4);
    expect(orchestrator.getWorkerState('USB_CONT').status).toBe('idle');
    expect(screenOffCalls).toEqual(['USB_CONT']);

    db.close();
  });

  it('completes exact N accounts shared across multiple phones in batch mode (even with skips) and stops automatically', async () => {
    const db = createDatabase(':memory:');
    const repo = new AccountFarmRepository(db);
    repo.saveSettings({
      dailyGoal: 2, // não interfere no modo N contas
      delayMinSeconds: 0,
      delayMaxSeconds: 0,
      skipNetworkRotation: true
    });

    let attempt = 0;
    const screenOffCalls: string[] = [];
    const orchestrator = new FarmOrchestrator(
      repo,
      new AdbHost({ adbPath: 'adb', scrcpyPath: 'scrcpy' }),
      {
        turnScreenOff: async (serial) => {
          screenOffCalls.push(serial);
        },
        runner: async ({ serial }) => {
          const cur = ++attempt;
          await new Promise((r) => setTimeout(r, serial === 'USB_A' ? 12 : 18));
          // Simula 1 pulo no meio para garantir que a vaga volta para o pool até fechar 5 concluídas
          if (cur === 2) {
            return {
              completed: false,
              skipReason: 'Conta pulada no meio da rodada',
              ip: { ipv4: '177.6.6.0', ipv6: '' },
              recovery: { email: '', password: '' }
            };
          }
          return {
            completed: true,
            ip: { ipv4: `177.6.6.${cur}`, ipv6: '' },
            recovery: { email: `rec_pool_${cur}@pequi.test`, password: '' }
          };
        }
      }
    );

    orchestrator.startWorkers({
      serials: ['USB_A', 'USB_B'],
      mode: 'batch',
      batchTarget: 5,
      presetId: 'preset_outlook_only'
    });

    await Promise.all([orchestrator.waitForIdle('USB_A'), orchestrator.waitForIdle('USB_B')]);

    // Exatamente 5 contas salvas no total somando os 2 celulares (nunca 5 por celular = 10, nem 6)
    expect(repo.countAllAccounts()).toBe(5);
    const stateA = orchestrator.getWorkerState('USB_A');
    const stateB = orchestrator.getWorkerState('USB_B');
    expect(stateA.createdInRun + stateB.createdInRun).toBe(5);
    expect(stateA.batchCompleted).toBe(5);
    expect(stateB.batchCompleted).toBe(5);
    expect(stateA.status).toBe('idle');
    expect(stateB.status).toBe('idle');
    expect(screenOffCalls.sort()).toEqual(['USB_A', 'USB_B']);

    db.close();
  });

  it('persists Outlook checkpoint immediately via onOutlookCompleted even if Facebook step later fails', async () => {
    const db = createDatabase(':memory:');
    const repo = new AccountFarmRepository(db);
    repo.saveSettings({
      delayMinSeconds: 0,
      delayMaxSeconds: 0,
      skipNetworkRotation: true
    });

    const orchestrator = new FarmOrchestrator(
      repo,
      new AdbHost({ adbPath: 'adb', scrcpyPath: 'scrcpy' }),
      {
        runner: async ({ onOutlookCompleted }) => {
          onOutlookCompleted({
            ip: { ipv4: '177.9.9.9', ipv6: '' },
            recovery: { email: 'rec_partial@pequi.test', password: 'abc' }
          });
          return {
            completed: false,
            aborted: true,
            ip: { ipv4: '177.9.9.9', ipv6: '' },
            recovery: { email: 'rec_partial@pequi.test', password: 'abc' }
          };
        }
      }
    );

    orchestrator.startWorker({
      serial: 'USB_PARTIAL',
      mode: 'batch',
      batchTarget: 1,
      presetId: 'preset_direct_2fa'
    });
    await orchestrator.waitForIdle('USB_PARTIAL');

    const accs = repo.listAccounts();
    expect(accs).toHaveLength(1);
    expect(accs[0].status).toBe('partial');
    expect(accs[0].recoveryEmail).toBe('rec_partial@pequi.test');
    expect(accs[0].outlookPassword.length).toBeGreaterThanOrEqual(12);

    db.close();
  });

  it('resumes a partial Outlook account for Facebook + 2FA and stops when thenContinue=false, or continues creating new accounts when thenContinue=true', async () => {
    const db = createDatabase(':memory:');
    const repo = new AccountFarmRepository(db);
    repo.saveSettings({
      delayMinSeconds: 0,
      delayMaxSeconds: 0,
      skipNetworkRotation: true
    });

    const p1 = repo.saveAccount({
      outlookEmail: 'parcial1@outlook.com',
      outlookPassword: 'PassOut1@123',
      firstName: 'Daniel',
      lastName: 'Cavalcante',
      birthDateBr: '02/07/1993',
      status: 'partial'
    });

    const p2 = repo.saveAccount({
      outlookEmail: 'parcial2@outlook.com',
      outlookPassword: 'PassOut2@123',
      status: 'partial'
    });

    const seenGenders: Record<string, string> = {};

    const orchestrator = new FarmOrchestrator(
      repo,
      new AdbHost({ adbPath: 'adb', scrcpyPath: 'scrcpy' }),
      {
        runner: async ({ persona }) => {
          seenGenders[persona.outlookEmail] = persona.gender;
          return {
            completed: true,
            ip: { ipv4: '177.8.8.8', ipv6: '' },
            recovery: { email: 'rec@pequi.test', password: '' },
            fbEmail: persona.outlookEmail,
            fbPassword: persona.fbPassword,
            fb2fa: 'JBSWY3DPEHPK3PXP'
          };
        }
      }
    );

    // Caso 1: Criar FB + 2FA e PARAR
    orchestrator.resumePartialAccount({
      accountId: p1.id,
      serial: 'USB_RES',
      presetId: 'preset_direct_2fa',
      thenContinue: false
    });
    await orchestrator.waitForIdle('USB_RES');

    expect(repo.getAccountById(p1.id)?.fb2fa).toBe('JBSWY3DPEHPK3PXP');
    expect(repo.getAccountById(p1.id)?.status).toBe('ready_wait_24h');
    expect(seenGenders['parcial1@outlook.com']).toBe('M'); // Daniel -> sempre Masculino!
    expect(repo.countAllAccounts()).toBe(2); // não criou novas contas

    // Caso 2: Criar FB + 2FA e CONTINUAR (lote de +2 novas contas)
    orchestrator.resumePartialAccount({
      accountId: p2.id,
      serial: 'USB_RES',
      presetId: 'preset_direct_2fa',
      thenContinue: true,
      continueMode: 'batch',
      continueBatchTarget: 2
    });
    await orchestrator.waitForIdle('USB_RES');

    expect(repo.getAccountById(p2.id)?.fb2fa).toBe('JBSWY3DPEHPK3PXP');
    expect(repo.countAllAccounts()).toBe(4); // 2 parciais retomadas + 2 novas contas criadas

    db.close();
  });

  it('processes pending Outlook queue across multiple phones in parallel and auto-skips blocked or existing-FB accounts without pausing', async () => {
    const db = createDatabase(':memory:');
    const repo = new AccountFarmRepository(db);
    repo.saveSettings({
      delayMinSeconds: 0,
      delayMaxSeconds: 0,
      skipNetworkRotation: true,
      dailyGoal: 0
    });

    repo.importExternalOutlookList(`
      q1_ok@outlook.com:Pass111
      q2_existing_fb@outlook.com:Pass222
      q3_locked@outlook.com:Pass333
      q4_ok@outlook.com:Pass444
    `);

    const processedByDevice: Record<string, string[]> = { USB_A: [], USB_B: [] };
    let humanAlertsFired = 0;

    const orchestrator = new FarmOrchestrator(
      repo,
      new AdbHost({ adbPath: 'adb', scrcpyPath: 'scrcpy' }),
      {
        runner: async ({ serial, persona, requestHumanAction }) => {
          processedByDevice[serial].push(persona.outlookEmail);
          await new Promise((r) => setTimeout(r, 15));

          if (persona.outlookEmail === 'q2_existing_fb@outlook.com') {
            return {
              completed: false,
              skipReason: 'Já existe conta no Facebook associada a este e-mail',
              ip: { ipv4: '177.1.1.2', ipv6: '' },
              recovery: { email: 'rec2@pequi.test', password: '' }
            };
          }

          if (persona.outlookEmail === 'q3_locked@outlook.com') {
            const decision = await requestHumanAction({
              reason: 'Microsoft pediu SMS obrigatório',
              instructions: ['Teste auto-pulo']
            });
            expect(decision).toBe('skip');
            return {
              completed: false,
              skipReason: 'Microsoft pediu SMS obrigatório',
              ip: { ipv4: '177.1.1.3', ipv6: '' },
              recovery: { email: '', password: '' }
            };
          }

          return {
            completed: true,
            ip: { ipv4: '177.1.1.9', ipv6: '' },
            recovery: { email: 'rec_ok@pequi.test', password: 'p' },
            fbEmail: persona.outlookEmail,
            fbPassword: persona.fbPassword,
            fb2fa: 'JBSWY3DPEHPK3PXP'
          };
        }
      }
    );

    orchestrator.on('humanAlert', () => {
      humanAlertsFired++;
    });

    orchestrator.startWorker({
      serial: 'USB_A',
      mode: 'continuous',
      source: 'outlook_queue',
      presetId: 'preset_direct_2fa'
    });
    orchestrator.startWorker({
      serial: 'USB_B',
      mode: 'continuous',
      source: 'outlook_queue',
      presetId: 'preset_direct_2fa'
    });

    await Promise.all([orchestrator.waitForIdle('USB_A'), orchestrator.waitForIdle('USB_B')]);

    // Nenhuma pausa humana emitida e nenhuma conta processada em duplicidade pelos 2 aparelhos
    expect(humanAlertsFired).toBe(0);
    const allSeen = [...processedByDevice.USB_A, ...processedByDevice.USB_B];
    expect(allSeen).toHaveLength(4);
    expect(new Set(allSeen).size).toBe(4);

    expect(repo.countPendingOutlookQueue()).toBe(0);
    expect(repo.listAccounts({ statusGroup: 'ready' })).toHaveLength(2);

    const skipped = repo.listAccounts({ statusGroup: 'skipped' });
    expect(skipped).toHaveLength(2);
    expect(skipped.map((s) => s.notes).join(' | ')).toContain('Já existe conta no Facebook');
    expect(skipped.map((s) => s.notes).join(' | ')).toContain('SMS obrigatório');

    db.close();
  });
});

describe('closeBrowserSession', () => {
  it('vai para Home e força o fechamento de navegadores + Facebook num único shell', async () => {
    const { closeBrowserSession } = await import('../src/main/core/browser.js');
    const calls: string[] = [];
    await closeBrowserSession(
      {
        pressKey: async (k: string) => {
          calls.push(`key:${k}`);
        },
        shell: async (cmd: string) => {
          calls.push(`shell:${cmd}`);
          return '';
        }
      } as never,
      ['custom.browser', 'bad;rm -rf']
    );
    expect(calls[0]).toBe('key:KEYCODE_HOME');
    expect(calls).toHaveLength(2);
    expect(calls[1]).toContain('am force-stop mark.via.gp');
    expect(calls[1]).toContain('am force-stop com.facebook.katana');
    expect(calls[1]).toContain('am force-stop custom.browser');
    expect(calls[1]).not.toContain('rm -rf');
  });
});

describe('M365 cookie banner, wrong offer recovery and post-Press&Hold loading guard', () => {
  const screen = { width: 1080, height: 2340 };

  it('detecta banner de cookies mesmo quando "Usamos cookies opcionais" rolou para h=0 (usa Rejeitar visível)', () => {
    const xml = `<hierarchy>
      <node text="Usamos cookies opcionais para melhorar sua experiência" class="android.widget.TextView" enabled="true" bounds="[170,232][943,232]" />
      <node text="Aceitar" class="android.widget.Button" enabled="true" bounds="[38,232][1042,240]" />
      <node text="Rejeitar" class="android.widget.Button" enabled="true" bounds="[38,273][1042,372]" />
      <node text="Gerenciar cookies" class="android.widget.Button" enabled="true" bounds="[38,400][1042,499]" />
    </hierarchy>`;
    const nodes = parseUiXml(xml);
    const btn = findMicrosoftCookieBannerButton(nodes, screen);
    expect(btn?.text).toBe('Rejeitar');
    expect(btn?.bounds?.cy).toBe(323);
  });

  it('reconhece página comercial de planos/ofertas da Microsoft Store para recuperação automática', () => {
    expect(
      isM365WrongOfferPage('Comparar todos os planos e preços do Microsoft 365 (Antigo Office 365)')
    ).toBe(true);
    expect(
      isM365WrongOfferPage('Política de privacidade da Microsoft – Privacidade da Microsoft')
    ).toBe(true);
    expect(isM365WrongOfferPage('Calendário e email pessoais do Microsoft Outlook')).toBe(false);
  });

  it('identifica título de aba pós-Press&Hold sem desafio no corpo como tela de carregamento (não CAPTCHA)', () => {
    const loadingXml = `<hierarchy>
      <node text="Vamos provar que você é um ser humano" class="android.widget.TextView" enabled="true" bounds="[132,100][948,232]" />
      <node text="" content-desc="Microsoft" class="android.widget.Image" enabled="true" bounds="[382,298][698,364]" />
      <node text="Termos de uso" class="android.widget.TextView" enabled="true" bounds="[613,1832][836,1873]" />
    </hierarchy>`;
    expect(isTitleOnlyHumanChallengeLoading(parseUiXml(loadingXml), screen)).toBe(true);

    const realPuzzleXml = `<hierarchy>
      <node text="Vamos provar que você é um ser humano" class="android.widget.TextView" enabled="true" bounds="[132,100][948,232]" />
      <node text="Resolver o quebra-cabeça para continuar" class="android.widget.TextView" enabled="true" bounds="[120,600][960,720]" />
    </hierarchy>`;
    expect(isTitleOnlyHumanChallengeLoading(parseUiXml(realPuzzleXml), screen)).toBe(false);
  });

  it('decide direção correta no Spinner de Dia e Mês (inverte para cima se pré-scroll passou)', () => {
    const daysXml = `<hierarchy>
      <node text="18" class="android.widget.CheckedTextView" enabled="true" bounds="[100,400][900,500]" />
      <node text="19" class="android.widget.CheckedTextView" enabled="true" bounds="[100,500][900,600]" />
      <node text="20" class="android.widget.CheckedTextView" enabled="true" bounds="[100,600][900,700]" />
    </hierarchy>`;
    expect(decideSpinnerSwipeDirection(parseUiXml(daysXml), screen, { kind: 'day', value: 14 })).toBe(
      'up'
    );
    expect(decideSpinnerSwipeDirection(parseUiXml(daysXml), screen, { kind: 'day', value: 28 })).toBe(
      'down'
    );

    const monthsXml = `<hierarchy>
      <node text="agosto" class="android.widget.CheckedTextView" enabled="true" bounds="[100,400][900,500]" />
      <node text="setembro" class="android.widget.CheckedTextView" enabled="true" bounds="[100,500][900,600]" />
    </hierarchy>`;
    expect(
      decideSpinnerSwipeDirection(parseUiXml(monthsXml), screen, { kind: 'month', value: 5 })
    ).toBe('up');
    expect(
      decideSpinnerSwipeDirection(parseUiXml(monthsXml), screen, { kind: 'month', value: 11 })
    ).toBe('down');
  });

  it('wrapAdbWithDumpCapture captura nós de dumpUiNodes mantendo métodos de classe intactos', async () => {
    class FakeDevice {
      private tag = 'ok';
      getTag() {
        return this.tag;
      }
      async dumpUiNodes() {
        const xml = `<hierarchy><node text="Adicionar email" class="android.widget.Button" enabled="true" bounds="[100,800][900,900]" /></hierarchy>`;
        return { xml, nodes: parseUiXml(xml) };
      }
    }
    const dev = new FakeDevice();
    let captured: UiNode[] = [];
    const wrapped = wrapAdbWithDumpCapture(dev, (nodes) => {
      captured = nodes;
    });
    expect(wrapped.getTag()).toBe('ok');
    await wrapped.dumpUiNodes();
    expect(captured).toHaveLength(1);
    expect(captured[0].text).toBe('Adicionar email');
  });

  it('canRetryAlreadyFilledFormStep libera retentativa de Avançar quando nome já está preenchido e sem erro', () => {
    const filled = parseUiXml(`<hierarchy>
      <node text="Thiago" class="android.widget.EditText" enabled="true" bounds="[88,837][990,947]" />
      <node text="Costa" class="android.widget.EditText" enabled="true" bounds="[88,1018][990,1128]" />
    </hierarchy>`);
    expect(canRetryAlreadyFilledFormStep('Adicione seu nome Thiago Costa Avançar', filled, 2)).toBe(
      true
    );
    expect(
      canRetryAlreadyFilledFormStep('Adicione seu nome Insira um nome válido', filled, 2)
    ).toBe(false);
    const partial = parseUiXml(`<hierarchy>
      <node text="Thiago" class="android.widget.EditText" enabled="true" bounds="[88,837][990,947]" />
      <node text="" class="android.widget.EditText" enabled="true" bounds="[88,1018][990,1128]" />
    </hierarchy>`);
    expect(canRetryAlreadyFilledFormStep('Adicione seu nome', partial, 2)).toBe(false);
  });

  it('findSpinnerOptionNode e getSpinnerListSwipeBox localizam mês alinhado à esquerda e ignoram Spinner já preenchido', () => {
    const screen = { width: 1080, height: 2340 };
    const monthXml = parseUiXml(`<hierarchy>
      <node text="8" class="android.widget.Spinner" enabled="true" bounds="[66,1059][360,1167]" />
      <node text="janeiro" class="android.view.View" enabled="true" bounds="[0,553][376,641]" />
      <node text="novembro" class="android.view.View" enabled="true" bounds="[0,1488][376,1576]" />
      <node text="dezembro" class="android.view.View" enabled="true" bounds="[0,1579][376,1673]" />
    </hierarchy>`);
    const dec = findSpinnerOptionNode(monthXml, screen, /^dezembro$/i);
    expect(dec?.text).toBe('dezembro');
    expect(dec?.bounds?.cx).toBe(188);
    const box = getSpinnerListSwipeBox(monthXml, screen, 'month');
    expect(box).not.toBeNull();
    expect(box!.xProp).toBeLessThan(0.3);

    const dayXml = parseUiXml(`<hierarchy>
      <node text="8" class="android.widget.Spinner" enabled="true" bounds="[66,1059][316,1167]" />
      <node text="7" class="android.view.View" enabled="true" bounds="[332,804][753,894]" />
      <node text="8" class="android.view.View" enabled="true" bounds="[332,897][753,988]" />
    </hierarchy>`);
    const day8 = findSpinnerOptionNode(dayXml, screen, /^8$/);
    expect(day8?.className).toBe('android.view.View');
    expect(day8?.bounds?.cx).toBe(543);
  });

  it('isOutlookLoggedInFolder reconhece Spam/Lixeira e findOutlookOtherTabNode encontra aba Outros PT/EN', () => {
    expect(isOutlookLoggedInFolder('Lixo Eletrônico Pesquisar Redigir')).toBe(true);
    expect(isOutlookLoggedInFolder('Junk Email Search')).toBe(true);
    expect(isOutlookLoggedInFolder('Itens Excluídos')).toBe(true);
    expect(isOutlookLoggedInFolder('Entrar em sua conta Email, telefone ou Skype')).toBe(false);
    expect(
      isOutlookLoggedInFolder('Sua caixa de entrada organizada Criar conta gratuita')
    ).toBe(false);

    const nodes = parseUiXml(`<hierarchy>
      <node text="Destaques" content-desc="" class="android.view.View" enabled="true" bounds="[40,300][240,380]" />
      <node text="Outros: 2" content-desc="" class="android.view.View" enabled="true" bounds="[260,300][460,380]" />
    </hierarchy>`);
    const other = findOutlookOtherTabNode(nodes);
    expect(other?.text).toBe('Outros: 2');
  });

  it('PequiClient.waitForVerificationCode consulta getLive primeiro sem disparar getInbox no t=0', async () => {
    const client = new PequiClient({ baseUrl: 'https://example.test', token: 'tok' });
    let inboxCalls = 0;
    let liveCalls = 0;
    client.getInbox = async () => {
      inboxCalls++;
      return [];
    };
    client.getLive = async () => {
      liveCalls++;
      return [
        {
          to: 'alvo123@portalpequi.com',
          code: '774411',
          date: new Date().toISOString()
        }
      ];
    };
    const found = await client.waitForVerificationCode('alvo123@portalpequi.com', '', {
      afterMs: Date.now() - 10_000,
      timeoutMs: 5_000,
      pollMs: 50
    });
    expect(found?.code).toBe('774411');
    expect(liveCalls).toBe(1);
    expect(inboxCalls).toBe(0);
  });
});
