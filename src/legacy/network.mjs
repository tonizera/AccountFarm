import { sleep } from './prompt.mjs';

export async function getPublicIp(adb) {
  const ipv4Raw = await adb.shell('curl -4 -s --max-time 8 https://ipv4.icanhazip.com/ 2>/dev/null || true');
  const ipv6Raw = await adb.shell('curl -6 -s --max-time 8 https://ipv6.icanhazip.com/ 2>/dev/null || true');

  const ipv4 = /^\d{1,3}(?:\.\d{1,3}){3}$/.test(ipv4Raw) ? ipv4Raw : '';
  const ipv6 = /^[0-9a-fA-F:]+$/.test(ipv6Raw) && ipv6Raw.includes(':') ? ipv6Raw : '';
  return { ipv4, ipv6 };
}

export function ipv6Tail(ipv6) {
  if (!ipv6) return '';
  return ipv6.replace(/:/g, '').slice(-8);
}

export async function switchTo4G(adb, { waitSeconds = 8 } = {}) {
  await adb.shell('svc wifi disable');
  await adb.shell('svc data enable');
  await sleep(waitSeconds * 1000);
}

export async function restoreWifi(adb) {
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
 * Desliga Wi-Fi, ativa 4G, cicla Modo Avião e confirma que o IP mudou
 * e ainda não foi usado nesta operação.
 */
export async function rotateIp4G(adb, options = {}) {
  const airplaneSeconds = options.airplaneSeconds ?? Number(process.env.AIRPLANE_WAIT_SECONDS || 18);
  const maxAttempts = options.maxAttempts ?? 4;
  const usedIps = options.usedIps || [];
  const onLog = options.onLog || console.log;

  const usedSet = new Set();
  for (const item of usedIps) {
    if (item.ipv4) usedSet.add(item.ipv4);
    if (item.ipv6) usedSet.add(item.ipv6);
  }

  onLog('[Rede] Desligando Wi-Fi e ativando 4G...');
  await switchTo4G(adb, { waitSeconds: 6 });

  const previousIp = await getPublicIp(adb);
  if (previousIp.ipv4 || previousIp.ipv6) {
    onLog(`[Rede] IP antes do Modo Avião: IPv4=${previousIp.ipv4 || '-'} | IPv6=${previousIp.ipv6 || '-'}`);
  }

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    onLog(`[Rede] Modo Avião ON (${airplaneSeconds}s) — tentativa ${attempt}/${maxAttempts}...`);
    await adb.shell('cmd connectivity airplane-mode enable');
    await sleep(airplaneSeconds * 1000);

    onLog('[Rede] Modo Avião OFF — aguardando reconexão 4G...');
    await adb.shell('cmd connectivity airplane-mode disable');
    await adb.shell('svc wifi disable');
    await adb.shell('svc data enable');

    // Aguarda até 20s o 4G subir com IP válido
    let nextIp = { ipv4: '', ipv6: '' };
    for (let poll = 0; poll < 7; poll++) {
      await sleep(3000);
      nextIp = await getPublicIp(adb);
      if (nextIp.ipv4 || nextIp.ipv6) break;
    }

    if (!nextIp.ipv4 && !nextIp.ipv6) {
      onLog('[Rede] Sem resposta de internet no 4G ainda, tentando novamente...');
      continue;
    }

    const changedFromPrev =
      (nextIp.ipv6 && nextIp.ipv6 !== previousIp.ipv6) ||
      (nextIp.ipv4 && nextIp.ipv4 !== previousIp.ipv4);

    const alreadyUsed =
      (nextIp.ipv6 && usedSet.has(nextIp.ipv6)) ||
      (nextIp.ipv4 && usedSet.has(nextIp.ipv4));

    onLog(
      `[Rede] Novo IP: IPv4=${nextIp.ipv4 || '-'} | IPv6=${nextIp.ipv6 || '-'} (final: ${ipv6Tail(nextIp.ipv6) || '-'})`
    );

    if (changedFromPrev && !alreadyUsed) {
      return nextIp;
    }

    if (!changedFromPrev) {
      onLog('[Rede] IP igual ao anterior — repetindo Modo Avião...');
    } else if (alreadyUsed) {
      onLog('[Rede] IP já usado em conta anterior — repetindo Modo Avião...');
    }
  }

  throw new Error('Não foi possível obter um IP 4G novo após o limite de tentativas.');
}
