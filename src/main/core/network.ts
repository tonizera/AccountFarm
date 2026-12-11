import { sleep, type AdbDeviceClient } from './adb-client.js';

export interface PublicIpInfo {
  ipv4: string;
  ipv6: string;
}

export interface RotateIpOptions {
  airplaneSeconds?: number;
  maxAttempts?: number;
  knownPreviousIp?: PublicIpInfo;
  isIpUsed?: (ipv4: string, ipv6: string) => boolean;
  onLog?: (msg: string) => void;
  signal?: AbortSignal;
}

export async function getPublicIp(adb: Pick<AdbDeviceClient, 'shell'>): Promise<PublicIpInfo> {
  const [ipv4Raw, ipv6Raw] = await Promise.all([
    adb.shell('curl -4 -s --max-time 4 https://ipv4.icanhazip.com/ 2>/dev/null || true'),
    adb.shell('curl -6 -s --max-time 4 https://ipv6.icanhazip.com/ 2>/dev/null || true')
  ]);

  const ipv4 = /^\d{1,3}(?:\.\d{1,3}){3}$/.test(ipv4Raw) ? ipv4Raw : '';
  const ipv6 = /^[0-9a-fA-F:]+$/.test(ipv6Raw) && ipv6Raw.includes(':') ? ipv6Raw : '';
  return { ipv4, ipv6 };
}

export function ipv6Tail(ipv6: string): string {
  if (!ipv6) return '';
  return ipv6.replace(/:/g, '').slice(-8);
}

export async function switchTo4G(
  adb: Pick<AdbDeviceClient, 'shell'>,
  waitSeconds = 6,
  signal?: AbortSignal
): Promise<void> {
  await adb.shell('svc wifi disable');
  await adb.shell('svc data enable');
  await sleep(waitSeconds * 1000, signal);
}

export async function restoreWifi(adb: Pick<AdbDeviceClient, 'shell'>): Promise<void> {
  try {
    await adb.shell('cmd connectivity airplane-mode disable');
  } catch {
    // best effort
  }
  try {
    await adb.shell('svc data disable');
  } catch {
    // best effort
  }
  try {
    await adb.shell('svc wifi enable');
  } catch {
    // best effort
  }
  await sleep(2500);
}

/**
 * Desliga Wi-Fi, ativa 4G, cicla Modo Avião e confirma IP novo inédito.
 */
export async function rotateIp4G(
  adb: Pick<AdbDeviceClient, 'shell'>,
  options: RotateIpOptions = {}
): Promise<PublicIpInfo> {
  const airplaneSeconds = options.airplaneSeconds ?? 18;
  const maxAttempts = options.maxAttempts ?? 4;
  const isIpUsed = options.isIpUsed ?? (() => false);
  const onLog = options.onLog ?? (() => {});
  const signal = options.signal;

  onLog('Desligando Wi-Fi e preparando rotação 4G...');
  await adb.shell('svc wifi disable; svc data enable');

  const knownPrev = options.knownPreviousIp;
  const previousIp =
    knownPrev && (knownPrev.ipv4 || knownPrev.ipv6) ? knownPrev : await getPublicIp(adb);
  if (previousIp.ipv4 || previousIp.ipv6) {
    onLog(
      `IP antes do Modo Avião: IPv4=${previousIp.ipv4 || '-'} | IPv6=${previousIp.ipv6 || '-'}`
    );
  }

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    onLog(`Modo Avião ON (${airplaneSeconds}s) — tentativa ${attempt}/${maxAttempts}...`);
    await adb.shell('cmd connectivity airplane-mode enable');
    await sleep(airplaneSeconds * 1000, signal);

    onLog('Modo Avião OFF — aguardando reconexão 4G...');
    await adb.shell('cmd connectivity airplane-mode disable; svc wifi disable; svc data enable');

    let nextIp: PublicIpInfo = { ipv4: '', ipv6: '' };
    for (let poll = 0; poll < 9; poll++) {
      await sleep(poll === 0 ? 1700 : 2200, signal);
      nextIp = await getPublicIp(adb);
      if (nextIp.ipv4 || nextIp.ipv6) break;
    }

    if (!nextIp.ipv4 && !nextIp.ipv6) {
      onLog('Sem resposta de internet no 4G ainda, tentando novamente...');
      continue;
    }

    const changedFromPrev =
      (!previousIp.ipv4 && !previousIp.ipv6) ||
      (Boolean(nextIp.ipv6) && nextIp.ipv6 !== previousIp.ipv6) ||
      (Boolean(nextIp.ipv4) && nextIp.ipv4 !== previousIp.ipv4);

    const alreadyUsed = isIpUsed(nextIp.ipv4, nextIp.ipv6);

    onLog(
      `Novo IP: IPv4=${nextIp.ipv4 || '-'} | IPv6=${nextIp.ipv6 || '-'} (final: ${ipv6Tail(nextIp.ipv6) || '-'})`
    );

    if (changedFromPrev && !alreadyUsed) {
      return nextIp;
    }

    if (!changedFromPrev) {
      onLog('IP igual ao anterior — repetindo Modo Avião...');
    } else if (alreadyUsed) {
      onLog('IP já utilizado em conta anterior — repetindo Modo Avião...');
    }
  }

  throw new Error('Não foi possível obter um IP 4G novo após o limite de tentativas.');
}
