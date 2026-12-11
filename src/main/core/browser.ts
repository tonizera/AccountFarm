import { findNodesByText, sleep, type AdbDeviceClient, type UiNode } from './adb-client.js';

export interface BrowserInfo {
  pkg: string;
  name: string;
}

export const PREFERRED_BROWSERS: BrowserInfo[] = [
  { pkg: 'mark.via.gp', name: 'Via Browser' },
  { pkg: 'org.mozilla.focus', name: 'Firefox Focus' },
  { pkg: 'org.mozilla.firefox', name: 'Firefox' },
  { pkg: 'com.brave.browser', name: 'Brave' },
  { pkg: 'com.duckduckgo.mobile.android', name: 'DuckDuckGo' },
  { pkg: 'com.android.chrome', name: 'Chrome' }
];

export async function detectBrowser(
  adb: Pick<AdbDeviceClient, 'listPackages'>,
  forcedPackage?: string
): Promise<BrowserInfo> {
  const installed = new Set(await adb.listPackages());

  if (forcedPackage?.trim()) {
    const target = forcedPackage.trim();
    if (!installed.has(target)) {
      throw new Error(`Navegador configurado "${target}" não está instalado no aparelho.`);
    }
    const known = PREFERRED_BROWSERS.find((b) => b.pkg === target);
    return known ?? { pkg: target, name: target };
  }

  for (const candidate of PREFERRED_BROWSERS) {
    if (installed.has(candidate.pkg)) {
      return candidate;
    }
  }

  throw new Error(
    'Nenhum navegador suportado encontrado no aparelho. Instale o Via Browser pela Play Store.'
  );
}

export async function resetBrowser(
  adb: Pick<AdbDeviceClient, 'pressKey' | 'shell'>,
  browserPkg: string,
  signal?: AbortSignal
): Promise<void> {
  await adb.pressKey('KEYCODE_HOME');
  await sleep(150, signal);
  await adb.shell(`am force-stop ${browserPkg}`, { timeoutMs: 25_000 });
  await sleep(120, signal);
  await adb.shell(`pm clear ${browserPkg}`, { timeoutMs: 90_000 });
  await sleep(220, signal);
}

/** Apps do Facebook que também podem segurar a sessão da conta criada. */
export const FACEBOOK_PACKAGES = ['com.facebook.katana', 'com.facebook.lite', 'com.facebook.orca'];

/**
 * Fecha a sessão do navegador e do Facebook no aparelho (Home + force-stop).
 * Evita que a página da conta recém-criada continue aberta durante o Modo Avião
 * e reconecte no IP novo antes do reset do próximo ciclo.
 * `am force-stop` em pacote não instalado é inofensivo, então fecha todos os conhecidos.
 */
export async function closeBrowserSession(
  adb: Pick<AdbDeviceClient, 'pressKey' | 'shell'>,
  extraPackages: string[] = []
): Promise<void> {
  const pkgs = Array.from(
    new Set([...PREFERRED_BROWSERS.map((b) => b.pkg), ...FACEBOOK_PACKAGES, ...extraPackages])
  ).filter((p) => /^[\w.]+$/.test(p));
  await adb.pressKey('KEYCODE_HOME');
  await adb.shell(pkgs.map((p) => `am force-stop ${p}`).join('; '), { timeoutMs: 30_000 });
}

export async function openUrl(
  adb: Pick<AdbDeviceClient, 'shell'>,
  browserPkg: string,
  url: string,
  signal?: AbortSignal,
  waitMs = 650
): Promise<void> {
  const safeUrl = url.replace(/'/g, "'\\''");
  await adb.shell(`am start -a android.intent.action.VIEW -d '${safeUrl}' ${browserPkg}`);
  await sleep(waitMs, signal);
}

export async function dismissFirstRunDialogs(
  adb: Pick<AdbDeviceClient, 'dumpUiNodes' | 'humanTap'>,
  maxPasses = 4,
  signal?: AbortSignal
): Promise<UiNode[] | null> {
  const patterns = [
    /^(usar sem uma conta|use without an account)$/i,
    /^(concordar e continuar|aceitar e continuar|accept & continue|concordar|agree|entendi|got it)$/i,
    /^(agora n[aã]o|not now|n[aã]o, obrigado|no thanks|pular|skip|fechar|close)$/i,
    /^(permitir|allow|enquanto usa o app|while using the app)$/i
  ];

  let lastNodes: UiNode[] | null = null;
  for (let pass = 0; pass < maxPasses; pass++) {
    let clicked = false;
    try {
      const { nodes } = await adb.dumpUiNodes();
      lastNodes = nodes;
      for (const re of patterns) {
        const matches = findNodesByText(nodes, re).filter((n) => n.enabled);
        if (matches.length > 0 && matches[0].bounds) {
          await adb.humanTap(matches[0].bounds.cx, matches[0].bounds.cy, {
            afterMinMs: 90,
            afterMaxMs: 150,
            signal
          });
          await sleep(320, signal);
          lastNodes = null;
          clicked = true;
          break;
        }
      }
    } catch {
      break;
    }
    if (!clicked) break;
  }
  return lastNodes;
}
