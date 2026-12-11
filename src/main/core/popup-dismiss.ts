import {
  findNodesByText,
  getScreenText,
  sleep,
  type AdbDeviceClient,
  type UiNode
} from './adb-client.js';

export interface DismissPopupResult {
  dismissed: boolean;
  rule?: string;
}

/**
 * Detecta e dispensa popups bloqueantes conhecidos do Android / Google / navegador
 * (ex.: "Salvar senha em Google?" com botão NUNCA / AGORA NÃO / NEVER / NOT NOW).
 * Busca primeiro por resource-id nativo (independe de idioma/altura), depois texto e por fim BACK.
 */
export async function dismissKnownSystemPopups(
  adb: Pick<AdbDeviceClient, 'humanTap' | 'pressKey'>,
  nodes: UiNode[],
  signal?: AbortSignal
): Promise<DismissPopupResult> {
  const fullText = getScreenText(nodes);

  // 1. Popup Android / GMS "Salvar senha em Google?" (NUNCA / AGORA NÃO / NEVER / NOT NOW)
  const hasAutofillTitle =
    nodes.some((n) => n.resourceId === 'android:id/autofill_save_title') ||
    /(salvar senha em google|save password to google|gerenciador de senhas do google)/i.test(
      fullText
    );

  if (hasAutofillTitle) {
    const noById = nodes.find(
      (n) => n.resourceId === 'android:id/autofill_save_no' && n.enabled && n.bounds
    );
    if (noById?.bounds) {
      await adb.humanTap(noById.bounds.cx, noById.bounds.cy, {
        afterMinMs: 140,
        afterMaxMs: 260,
        signal
      });
      await sleep(550, signal);
      return { dismissed: true, rule: 'google_save_password:id' };
    }

    const noByText = findNodesByText(
      nodes,
      /^(nunca|agora n[aã]o|n[aã]o|never|not now|no thanks)$/i
    ).find((n) => n.enabled && n.bounds);
    if (noByText?.bounds) {
      await adb.humanTap(noByText.bounds.cx, noByText.bounds.cy, {
        afterMinMs: 140,
        afterMaxMs: 260,
        signal
      });
      await sleep(550, signal);
      return { dismissed: true, rule: 'google_save_password:text' };
    }

    await adb.pressKey('KEYCODE_BACK');
    await sleep(550, signal);
    return { dismissed: true, rule: 'google_save_password:back' };
  }

  // 2. Dialog nativo de permissão Android (notificações / localização / mídia)
  const isPermissionDialog = nodes.some(
    (n) =>
      n.pkg === 'com.android.permissioncontroller' ||
      n.pkg === 'com.google.android.permissioncontroller'
  );
  if (isPermissionDialog) {
    const denyBtn =
      nodes.find(
        (n) =>
          (n.resourceId.endsWith('permission_deny_button') ||
            n.resourceId.endsWith('permission_deny_and_dont_ask_again_button')) &&
          n.enabled &&
          n.bounds
      ) ||
      findNodesByText(nodes, /^(n[aã]o permitir|negar|don't allow|deny|agora n[aã]o)$/i).find(
        (n) => n.enabled && n.bounds
      );
    if (denyBtn?.bounds) {
      await adb.humanTap(denyBtn.bounds.cx, denyBtn.bounds.cy, {
        afterMinMs: 140,
        afterMaxMs: 240,
        signal
      });
      await sleep(450, signal);
      return { dismissed: true, rule: 'android_permission_dialog' };
    }
  }

  // 3. Popup "Atualizar senha salva?" / Google Smart Lock
  if (/(atualizar senha salva|update saved password|google smart lock)/i.test(fullText)) {
    const closeBtn = findNodesByText(
      nodes,
      /^(nunca|agora n[aã]o|fechar|cancelar|never|not now|no thanks)$/i
    ).find((n) => n.enabled && n.bounds);
    if (closeBtn?.bounds) {
      await adb.humanTap(closeBtn.bounds.cx, closeBtn.bounds.cy, {
        afterMinMs: 140,
        afterMaxMs: 240,
        signal
      });
      await sleep(450, signal);
      return { dismissed: true, rule: 'google_update_password' };
    }
    await adb.pressKey('KEYCODE_BACK');
    await sleep(450, signal);
    return { dismissed: true, rule: 'google_update_password:back' };
  }

  return { dismissed: false };
}
