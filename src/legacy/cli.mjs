import path from 'node:path';
import fs from 'node:fs';
import { loadEnv, saveEnvValues, ROOT_DIR } from './env.mjs';
import { AdbClient, getScreenText } from './adb.mjs';
import { detectBrowser, resetBrowser } from './browser.mjs';
import { rotateIp4G, restoreWifi } from './network.mjs';
import { generatePersona } from './persona.mjs';
import { PequiClient } from './pequi.mjs';
import { createStorage, formatAccountCard, formatBrDateTime } from './storage.mjs';
import { generateTotp } from './totp.mjs';
import { askLine } from './prompt.mjs';
import { runOutlookFlow } from './flows/outlook.mjs';
import { runFacebookFlow } from './flows/facebook.mjs';

loadEnv();

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        args[key] = next;
        i++;
      } else {
        args[key] = true;
      }
    } else {
      args._.push(token);
    }
  }
  return args;
}

function printHelp() {
  console.log(`
AccountFarm CLI (PC + Redmi 4G USB -> entrega contas p/ aguardar 24h)

Uso:
  node src/cli.mjs setup                  Configura Portal Pequi (.env) e testa Redmi + navegador
  node src/cli.mjs farm [--count N]       Cria N contas (padrão: 1) até ativar 2FA e salva CSV/JSON
  node src/cli.mjs list                   Lista contas salvas e quais já passaram das 24h
  node src/cli.mjs totp <CHAVE_2FA>       Gera código 2FA de 6 dígitos localmente (substitui 2fa.live)
  node src/cli.mjs test-net               Testa Wi-Fi OFF -> 4G -> Modo Avião -> IP novo -> restaura Wi-Fi
  node src/cli.mjs inspect                Salva XML + screenshot da tela atual do Redmi em debug/

Flags úteis em "farm":
  --count N        Quantidade de contas (ex: --count 5)
  --warmup         Ativa interação inicial (3-5 min) após criar o Facebook
  --no-warmup      Pula interação inicial (vai direto para o 2FA)
  --skip-net       Não mexe em Wi-Fi/4G/Modo Avião (útil para testes)
  --skip-outlook   Pula a criação do Outlook (pede e-mail já criado)
  --no-restore     Não religa o Wi-Fi ao finalizar
`);
}

async function cmdSetup() {
  console.log('\n=== SETUP ACCOUNTFARM ===\n');

  const adb = new AdbClient();
  const device = await adb.ensureUsbDevice();
  console.log(`✅ Redmi USB detectado: ${device.serial} (${device.model})`);

  const browser = await detectBrowser(adb);
  console.log(`✅ Navegador detectado: ${browser.name} (${browser.pkg})`);

  saveEnvValues({
    ADB_PATH: adb.adbPath,
    ADB_SERIAL: device.serial,
    BROWSER_PACKAGE: browser.pkg,
  });

  console.log('\n--- Conta de Operador no Portal Pequi (https://painel.portalpequi.com) ---');
  const mode = (await askLine('Você já tem conta lá? (s = entrar / n = criar nova conta de operador) [s]: ')).toLowerCase() || 's';
  const username = await askLine('Usuário do Portal Pequi: ');
  const password = await askLine('Senha do Portal Pequi: ');

  const pequi = new PequiClient();
  let authData;
  if (mode === 'n') {
    authData = await pequi.register(username, password);
    console.log(`✅ Conta de operador criada: ${authData.username}`);
  } else {
    authData = await pequi.login(username, password);
    console.log(`✅ Login realizado como: ${authData.username}`);
  }

  saveEnvValues({
    PEQUI_USERNAME: username,
    PEQUI_PASSWORD: password,
    PEQUI_TOKEN: authData.token,
  });

  console.log('\n✅ Configuração salva em A:\\AccountFarm\\.env (ignorado pelo git).');
  console.log('Pronto! Rode: npm run farm\n');
}

async function cmdTestNet() {
  const adb = new AdbClient();
  const device = await adb.ensureUsbDevice();
  console.log(`Testando rede 4G no Redmi USB (${device.serial})...`);

  try {
    const ip = await rotateIp4G(adb, { airplaneSeconds: 15, maxAttempts: 2 });
    console.log(`\n✅ Rotação de IP confirmada: IPv4=${ip.ipv4 || '-'} | IPv6=${ip.ipv6 || '-'}`);
  } finally {
    console.log('[Rede] Restaurando Wi-Fi original...');
    await restoreWifi(adb);
    console.log('✅ Wi-Fi restaurado.');
  }
}

async function cmdInspect() {
  const adb = new AdbClient();
  const device = await adb.ensureUsbDevice();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const debugDir = path.join(ROOT_DIR, 'debug');
  fs.mkdirSync(debugDir, { recursive: true });

  const { xml, nodes } = await adb.dumpUiNodes();
  const xmlPath = path.join(debugDir, `ui_${stamp}.xml`);
  const pngPath = path.join(debugDir, `screen_${stamp}.png`);
  fs.writeFileSync(xmlPath, xml, 'utf8');
  await adb.screenshot(pngPath);

  console.log(`Dispositivo: ${device.serial}`);
  console.log(`XML salvo:   ${xmlPath}`);
  console.log(`Print salvo: ${pngPath}`);
  console.log('\n--- Textos visíveis na tela ---');
  console.log(getScreenText(nodes).slice(0, 2500));
}

function cmdTotp(secret) {
  if (!secret) {
    console.error('Informe a chave 2FA. Exemplo: node src/cli.mjs totp "JBSW Y3DP EHPK 3PXP"');
    process.exit(1);
  }
  const { code, remainingSeconds, normalizedSecret } = generateTotp(secret);
  console.log(`Chave:  ${normalizedSecret}`);
  console.log(`Código: ${code}  (expira em ${remainingSeconds}s)`);
}

function cmdList() {
  const storage = createStorage();
  const accounts = storage.loadAccounts();
  if (accounts.length === 0) {
    console.log('Nenhuma conta salva ainda em data/accounts.json.');
    return;
  }

  const now = Date.now();
  console.log(`\nTotal de contas salvas: ${accounts.length} (CSV: ${storage.csvPath})\n`);

  for (const acc of accounts) {
    const readyMs = new Date(acc.ready_at_24h).getTime();
    const diffMs = readyMs - now;
    let readyLabel;
    if (diffMs <= 0) {
      readyLabel = 'LIBERADA (+24h)';
    } else {
      const hrs = Math.floor(diffMs / 3_600_000);
      const mins = Math.floor((diffMs % 3_600_000) / 60_000);
      readyLabel = `Aguardando ${hrs}h ${mins}m (libera ${formatBrDateTime(acc.ready_at_24h)})`;
    }

    console.log(`[${readyLabel}]`);
    console.log(formatAccountCard(acc));
  }
  console.log('');
}

async function cmdFarm(args) {
  const count = Math.max(1, Number(args.count || 1));
  const skipNet = Boolean(args['skip-net']);
  const skipOutlook = Boolean(args['skip-outlook']);
  const noRestore = Boolean(args['no-restore']);
  const envWarmup = String(process.env.ENABLE_WARMUP ?? 'true').toLowerCase() !== 'false';
  const enableWarmup = args.warmup ? true : args['no-warmup'] ? false : envWarmup;
  const skipWarmup = !enableWarmup;

  const storage = createStorage();
  const adb = new AdbClient();
  const device = await adb.ensureUsbDevice();
  const browser = await detectBrowser(adb);

  console.log(`\n🚀 Iniciando Farm de ${count} conta(s)`);
  console.log(`   Redmi USB:   ${device.serial} (${device.model})`);
  console.log(`   Navegador:   ${browser.name} (${browser.pkg})`);
  console.log(`   Aquecimento: ${enableWarmup ? 'COM aquecimento (3-5 min)' : 'SEM aquecimento (direto p/ 2FA)'}`);
  console.log(`   Saída CSV:   ${storage.csvPath}\n`);

  const pequi = new PequiClient();
  if (!skipOutlook) {
    await pequi.ensureAuthenticated();
    console.log(`✅ Portal Pequi autenticado (${pequi.username || 'token ativo'})`);
  }

  try {
    for (let i = 1; i <= count; i++) {
      console.log(`\n==================== CONTA ${i} de ${count} ====================`);
      await adb.wakeScreen();

      // 1. Persona + e-mail de recuperação
      const persona = generatePersona();
      let recovery = { email: '', password: '' };
      if (!skipOutlook) {
        recovery = await pequi.createCustomEmail(persona.recoveryLocal);
        console.log(`[Pequi] E-mail de recuperação criado: ${recovery.email}`);
      }

      // 2. Troca de rede 4G + IP novo + reset do navegador
      let ip = { ipv4: '', ipv6: '' };
      if (!skipNet) {
        const usedIps = storage.loadUsedIps();
        ip = await rotateIp4G(adb, { usedIps });
        storage.recordUsedIp(ip);
      }

      console.log(`[Browser] Limpando dados de ${browser.name} (${browser.pkg})...`);
      await resetBrowser(adb, browser.pkg);

      // 3. Outlook
      try {
        if (!skipOutlook) {
          await runOutlookFlow({ adb, browserPkg: browser.pkg, persona, recovery, pequi });
        } else {
          const customEmail = await askLine('E-mail Outlook já criado para usar no Facebook: ');
          if (customEmail) persona.outlookEmail = customEmail;
        }

        // 4. Facebook + Cookies + (Interação opcional) + 2FA
        const fbResult = await runFacebookFlow({ adb, browserPkg: browser.pkg, persona, skipWarmup });

        // 5. Salva e entrega o cartão limpo (somente Outlook + Facebook)
        const saved = storage.saveAccount({
          status: fbResult.totpSecret ? 'ready_wait_24h' : 'created_no_2fa',
          outlook_email: persona.outlookEmail,
          outlook_password: persona.outlookPassword,
          fb_email: persona.outlookEmail,
          fb_password: persona.fbPassword,
          fb_2fa: fbResult.totpSecret || '',
        });

        console.log('\n' + formatAccountCard(saved) + '\n');
      } catch (err) {
        if (err.abortedByUser) {
          console.log(`\n⚠️ Conta ${i} abortada pelo operador.`);
        } else {
          throw err;
        }
      } finally {
        // Limpa o navegador após terminar cada conta
        await resetBrowser(adb, browser.pkg);
      }
    }
  } finally {
    if (!skipNet && !noRestore) {
      console.log('\n[Rede] Restaurando Wi-Fi do Redmi...');
      await restoreWifi(adb);
      console.log('✅ Wi-Fi restaurado.');
    }
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0] || 'help';

  switch (cmd) {
    case 'setup':
      await cmdSetup();
      break;
    case 'farm':
      await cmdFarm(args);
      break;
    case 'list':
      cmdList();
      break;
    case 'totp':
      cmdTotp(args._.slice(1).join(' '));
      break;
    case 'test-net':
      await cmdTestNet();
      break;
    case 'inspect':
      await cmdInspect();
      break;
    default:
      printHelp();
  }
}

main().catch((err) => {
  console.error(`\n❌ Erro: ${err.message}`);
  process.exit(1);
});
