import { findNodesByText } from './adb.mjs';
import { sleep } from './prompt.mjs';

export const PREFERRED_BROWSERS = [
  { pkg: 'mark.via.gp', name: 'Via Browser' },
  { pkg: 'org.mozilla.focus', name: 'Firefox Focus' },
  { pkg: 'org.mozilla.firefox', name: 'Firefox' },
  { pkg: 'com.brave.browser', name: 'Brave' },
  { pkg: 'com.duckduckgo.mobile.android', name: 'DuckDuckGo' },
  { pkg: 'com.android.chrome', name: 'Chrome' },
];

export async function detectBrowser(adb, forcedPackage = process.env.BROWSER_PACKAGE) {
  const installed = new Set(await adb.listPackages());

  if (forcedPackage) {
    if (!installed.has(forcedPackage)) {
      throw new Error(`Navegador configurado "${forcedPackage}" não está instalado no Redmi.`);
    }
    const known = PREFERRED_BROWSERS.find((b) => b.pkg === forcedPackage);
    return known || { pkg: forcedPackage, name: forcedPackage };
  }

  for (const candidate of PREFERRED_BROWSERS) {
    if (installed.has(candidate.pkg)) {
      return candidate;
    }
  }

  throw new Error('Nenhum navegador suportado encontrado no Redmi. Instale o Via Browser pela Play Store.');
}

export async function resetBrowser(adb, browserPkg) {
  await adb.pressKey('KEYCODE_HOME');
  await sleep(500);
  await adb.shell(`am force-stop ${browserPkg}`, { timeoutMs: 25_000 });
  await sleep(400);
  await adb.shell(`pm clear ${browserPkg}`, { timeoutMs: 90_000 });
  await sleep(800);
}

export async function openUrl(adb, browserPkg, url) {
  // Usa aspas simples para proteger & e ? na URL dentro do shell Android
  const safeUrl = url.replace(/'/g, "'\\''");
  await adb.shell(`am start -a android.intent.action.VIEW -d '${safeUrl}' ${browserPkg}`);
  await sleep(3000);
}

/**
 * Dispensa eventuais telas de primeiro uso do navegador após `pm clear`
 * (ex: "Concordar", "Aceitar e continuar", "Usar sem uma conta", "Permitir").
 */
export async function dismissFirstRunDialogs(adb, maxPasses = 4) {
  const patterns = [
    /^(usar sem uma conta|use without an account)$/i,
    /^(concordar e continuar|aceitar e continuar|accept & continue|concordar|agree|entendi|got it)$/i,
    /^(agora n[aã]o|not now|n[aã]o, obrigado|no thanks|pular|skip|fechar|close)$/i,
    /^(permitir|allow|enquanto usa o app|while using the app)$/i,
  ];

  for (let pass = 0; pass < maxPasses; pass++) {
    let clicked = false;
    try {
      const { nodes } = await adb.dumpUiNodes();
      for (const re of patterns) {
        const matches = findNodesByText(nodes, re).filter((n) => n.enabled);
        if (matches.length > 0) {
          await adb.humanTap(matches[0].bounds.cx, matches[0].bounds.cy);
          await sleep(1000);
          clicked = true;
          break;
        }
      }
    } catch {
      break;
    }
    if (!clicked) break;
  }
}
