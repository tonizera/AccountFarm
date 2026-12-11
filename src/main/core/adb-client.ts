import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { resolveToolPaths } from './tool-paths.js';
import { buildInputReport, type DeviceInputReport } from './press-hold.js';
import {
  buildMotionEventScript,
  buildRawShellScript,
  buildRawSlices,
  canInjectRaw,
  generateSwipe,
  generateTap,
  parseTouchSensor,
  rngFromMath,
  type TouchGesture,
  type TouchSensorProfile
} from './touch-telemetry.js';

const execFileAsync = promisify(execFile);

export interface UiBounds {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
}

export interface UiNode {
  text: string;
  contentDesc: string;
  resourceId: string;
  className: string;
  pkg: string;
  clickable: boolean;
  enabled: boolean;
  focused: boolean;
  password: boolean;
  checked: boolean;
  bounds: UiBounds | null;
}

export interface ParsedAdbDevice {
  serial: string;
  state: string;
  isUsb: boolean;
  model: string;
}

export interface ScreenSize {
  width: number;
  height: number;
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Operação cancelada'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Operação cancelada'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function randomBetween(min: number, max: number): number {
  return Math.floor(min + Math.random() * (max - min + 1));
}

export function decodeXmlEntities(str: string): string {
  if (!str) return '';
  return str
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&#(\d+);/g, (_, num: string) => String.fromCharCode(Number(num)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

export function parseBounds(boundsStr: string): UiBounds | null {
  const m = String(boundsStr || '').match(/\[(\d+),(\d+)\]\[(\d+),(\d+)\]/);
  if (!m) return null;
  const x1 = Number(m[1]);
  const y1 = Number(m[2]);
  const x2 = Number(m[3]);
  const y2 = Number(m[4]);
  return {
    x1,
    y1,
    x2,
    y2,
    w: x2 - x1,
    h: y2 - y1,
    cx: Math.round((x1 + x2) / 2),
    cy: Math.round((y1 + y2) / 2)
  };
}

export function parseUiXml(xml: string): UiNode[] {
  const nodes: UiNode[] = [];
  if (!xml) return nodes;

  const nodeRegex = /<node\s+([^>]+?)\/?>(?=\s|<)/g;
  const attrRegex = /([a-zA-Z0-9_-]+)="([^"]*)"/g;

  let match: RegExpExecArray | null;
  while ((match = nodeRegex.exec(xml)) !== null) {
    const attrsStr = match[1];
    const attrs: Record<string, string> = {};
    let aMatch: RegExpExecArray | null;
    while ((aMatch = attrRegex.exec(attrsStr)) !== null) {
      attrs[aMatch[1]] = decodeXmlEntities(aMatch[2]);
    }
    nodes.push({
      text: attrs.text || '',
      contentDesc: attrs['content-desc'] || '',
      resourceId: attrs['resource-id'] || '',
      className: attrs.class || '',
      pkg: attrs.package || '',
      clickable: attrs.clickable === 'true',
      enabled: attrs.enabled !== 'false',
      focused: attrs.focused === 'true',
      password: attrs.password === 'true',
      checked: attrs.checked === 'true',
      bounds: parseBounds(attrs.bounds || '')
    });
  }
  return nodes;
}

export function escapeAndroidShellText(text: string): string {
  return String(text)
    .replace(/ /g, '%s')
    .replace(/([\\'"`$&|;<>()!*?#~\[\]{}])/g, '\\$1');
}

export function parseAdbDevicesOutput(stdout: string): ParsedAdbDevice[] {
  const devices: ParsedAdbDevice[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('List of devices') || trimmed.startsWith('*')) continue;
    const parts = trimmed.split(/\s+/);
    if (parts.length < 2) continue;
    const serial = parts[0];
    const state = parts[1];
    const isTcp =
      /^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(serial) || serial.includes('_adb-tls-connect');
    const modelMatch = trimmed.match(/model:(\S+)/);
    const model = modelMatch ? modelMatch[1].replace(/_/g, ' ') : 'Android';
    devices.push({
      serial,
      state,
      isUsb: !isTcp,
      model
    });
  }
  return devices;
}

export function getScreenText(nodes: UiNode[]): string {
  return nodes
    .map((n) => [n.text, n.contentDesc].filter(Boolean).join(' '))
    .filter(Boolean)
    .join('\n');
}

export function findNodesByText(nodes: UiNode[], matcher: RegExp | string): UiNode[] {
  const test =
    matcher instanceof RegExp
      ? (s: string) => matcher.test(s)
      : (s: string) => s.toLowerCase().includes(String(matcher).toLowerCase());

  return nodes.filter(
    (n) => n.bounds && n.bounds.w > 0 && n.bounds.h > 0 && (test(n.text) || test(n.contentDesc))
  );
}

export function findEditTexts(nodes: UiNode[]): UiNode[] {
  return nodes.filter(
    (n) =>
      n.bounds &&
      n.bounds.w > 20 &&
      n.bounds.h > 10 &&
      /EditText/i.test(n.className) &&
      n.enabled
  );
}

export async function focusAndTypeText(
  adb: Pick<AdbDeviceClient, 'humanTap' | 'typeText'>,
  bounds: UiBounds,
  text: string,
  opts?: { chunkSize?: number; delayMinMs?: number; delayMaxMs?: number; signal?: AbortSignal }
): Promise<void> {
  await adb.humanTap(bounds.cx, bounds.cy, {
    afterMinMs: 85,
    afterMaxMs: 125,
    signal: opts?.signal
  });
  await adb.typeText(text, opts);
}

export class AdbHost {
  readonly adbPath: string;
  readonly scrcpyPath: string;

  constructor(options?: { adbPath?: string; scrcpyPath?: string }) {
    const resolved = resolveToolPaths();
    this.adbPath = options?.adbPath ?? resolved.adbPath;
    this.scrcpyPath = options?.scrcpyPath ?? resolved.scrcpyPath;
  }

  async listDevices(): Promise<ParsedAdbDevice[]> {
    const { stdout } = await execFileAsync(this.adbPath, ['devices', '-l'], {
      timeout: 10_000,
      encoding: 'utf8',
      windowsHide: true
    });
    return parseAdbDevicesOutput(stdout);
  }

  async listUsbDevices(): Promise<ParsedAdbDevice[]> {
    const all = await this.listDevices();
    return all.filter((d) => d.isUsb);
  }

  forDevice(serial: string): AdbDeviceClient {
    return new AdbDeviceClient(serial, this.adbPath, this.scrcpyPath);
  }

  launchScrcpy(serial: string, title?: string): { ok: boolean; error?: string } {
    try {
      const child = spawn(
        this.scrcpyPath,
        [
          '-s',
          serial,
          '--no-audio',
          '--max-size',
          '820',
          '--video-bit-rate',
          '2M',
          '--max-fps',
          '30',
          '--window-title',
          title || `AccountFarm - ${serial}`
        ],
        {
          detached: true,
          stdio: 'ignore',
          windowsHide: false,
          env: {
            ...process.env,
            ADB: this.adbPath
          }
        }
      );
      child.unref();
      return { ok: true };
    } catch (err: unknown) {
      return { ok: false, error: (err as Error).message };
    }
  }
}

export class AdbDeviceClient {
  private screenSize: ScreenSize | null = null;
  private touchProfile: TouchSensorProfile | null | undefined;
  private pointerBits = 0;
  private rawInjectOk = true;
  private inputReport: DeviceInputReport | null = null;

  constructor(
    readonly serial: string,
    readonly adbPath: string,
    readonly scrcpyPath: string
  ) {}

  async exec(
    args: string[],
    opts?: { timeoutMs?: number; maxBuffer?: number }
  ): Promise<string> {
    const { stdout } = await execFileAsync(this.adbPath, ['-s', this.serial, ...args], {
      timeout: opts?.timeoutMs ?? 20_000,
      encoding: 'utf8',
      maxBuffer: opts?.maxBuffer ?? 15 * 1024 * 1024,
      windowsHide: true
    });
    return stdout;
  }

  async execBuffer(
    args: string[],
    opts?: { timeoutMs?: number; maxBuffer?: number }
  ): Promise<Buffer> {
    const { stdout } = await execFileAsync(this.adbPath, ['-s', this.serial, ...args], {
      timeout: opts?.timeoutMs ?? 20_000,
      encoding: 'buffer',
      maxBuffer: opts?.maxBuffer ?? 25 * 1024 * 1024,
      windowsHide: true
    });
    return Buffer.from(stdout);
  }

  async shell(command: string, opts?: { timeoutMs?: number }): Promise<string> {
    const out = await this.exec(['shell', command], opts);
    return out.trim();
  }

  async getScreenSize(): Promise<ScreenSize> {
    if (this.screenSize) return this.screenSize;
    const out = await this.shell('wm size');
    const m = out.match(/(\d+)x(\d+)/);
    this.screenSize = m
      ? { width: Number(m[1]), height: Number(m[2]) }
      : { width: 1080, height: 2340 };
    return this.screenSize;
  }

  async wakeScreen(signal?: AbortSignal): Promise<void> {
    // Mantém a tela sempre acesa enquanto estiver plugado no USB durante a operação e checa estado em 1 único shell
    const stateOut = await this.shell(
      '(svc power stayon usb; settings put global stay_on_while_plugged_in 7; settings put system screen_off_timeout 2147483647) >/dev/null 2>&1 || true; ' +
        'dumpsys power | grep mWakefulness; dumpsys window policy | grep -E "showing=|mIsShowing=|showingAndNotOccluded="'
    );
    const notAwake = !/Awake/i.test(stateOut);
    const keyguardShowing =
      /\bshowing=true\b/i.test(stateOut) ||
      /\bmIsShowing=true\b/i.test(stateOut) ||
      /\bshowingAndNotOccluded=true\b/i.test(stateOut);

    if (notAwake || keyguardShowing) {
      await this.shell('input keyevent KEYCODE_WAKEUP');
      await sleep(600, signal);
      const { width, height } = await this.getScreenSize();
      // Nunca usar `wm dismiss-keyguard` na MIUI (quebra UiTestAutomationBridge com null root node)
      await this.swipe(
        Math.round(width / 2),
        Math.round(height * 0.82),
        Math.round(width / 2),
        Math.round(height * 0.2),
        320
      );
      await sleep(650, signal);
    }
  }

  async turnScreenOff(): Promise<void> {
    // Desativa o "Permanecer ativo no USB", restaura timeout padrão (60s) e apaga a tela com segurança (KEYCODE_SLEEP=223, fallback POWER=26 se continuar Awake)
    await this.shell(
      '(svc power stayon false; settings put global stay_on_while_plugged_in 0; settings put system screen_off_timeout 60000) >/dev/null 2>&1 || true; ' +
        'input keyevent 223; sleep 0.2; dumpsys power | grep -q "mWakefulness=Awake" && input keyevent 26 || true'
    );
  }

  async tap(x: number, y: number): Promise<void> {
    await this.shell(`input tap ${Math.round(x)} ${Math.round(y)}`);
  }

  async humanTap(
    x: number,
    y: number,
    opts?: { jitter?: number; afterMinMs?: number; afterMaxMs?: number; signal?: AbortSignal }
  ): Promise<void> {
    const jitter = opts?.jitter ?? 5;
    try {
      const screen = await this.getScreenSize();
      const gesture = generateTap({ x, y, jitter, screen, rng: rngFromMath() });
      await this.playTouch(gesture);
    } catch {
      const tx = Math.max(1, Math.round(x + randomBetween(-jitter, jitter)));
      const ty = Math.max(1, Math.round(y + randomBetween(-jitter, jitter)));
      await this.tap(tx, ty);
    }
    await sleep(randomBetween(opts?.afterMinMs ?? 110, opts?.afterMaxMs ?? 210), opts?.signal);
  }

  /** Dedo para baixo, sem soltar e sem MOVE. */
  async pointerDown(x: number, y: number): Promise<void> {
    const px = Math.max(1, Math.round(x));
    const py = Math.max(1, Math.round(y));
    await this.shell(`input touchscreen motionevent DOWN ${px} ${py}`);
  }

  /** Solta no mesmo ponto. Sem MOVE. */
  async pointerUp(x: number, y: number): Promise<void> {
    const px = Math.max(1, Math.round(x));
    const py = Math.max(1, Math.round(y));
    await this.shell(`input touchscreen motionevent UP ${px} ${py}`);
  }

  /**
   * Hold contínuo num único shell: DOWN → sleep → UP.
   * Evita `uiautomator dump` no meio (no Redmi/Via o dump cancela o toque).
   */
  async pointerHold(x: number, y: number, durationMs: number): Promise<void> {
    const px = Math.max(1, Math.round(x));
    const py = Math.max(1, Math.round(y));
    const ms = Math.max(50, Math.round(durationMs));
    const sec = (ms / 1000).toFixed(3);
    await this.shell(
      `input touchscreen motionevent DOWN ${px} ${py}; sleep ${sec}; input touchscreen motionevent UP ${px} ${py}`,
      { timeoutMs: ms + 15_000 }
    );
  }

  async swipe(x1: number, y1: number, x2: number, y2: number, durationMs = 380): Promise<void> {
    try {
      const screen = await this.getScreenSize();
      const gesture = generateSwipe({
        x1,
        y1,
        x2,
        y2,
        durationMs,
        screen,
        rng: rngFromMath()
      });
      await this.playTouch(gesture);
    } catch {
      await this.shell(
        `input swipe ${Math.round(x1)} ${Math.round(y1)} ${Math.round(x2)} ${Math.round(y2)} ${Math.round(durationMs)}`
      );
    }
  }

  async probeInputReport(): Promise<DeviceInputReport> {
    if (this.inputReport) return this.inputReport;
    const touch = await this.ensureTouchProfile();
    const devicePath =
      touch && /^\/dev\/input\/event\d+$/.test(touch.devicePath) ? touch.devicePath : '';
    let probeText = '';
    try {
      probeText = await this.shell(
        [
          'echo @@BITS',
          'getconf LONG_BIT || true',
          'echo @@WRITE',
          devicePath ? `if test -w ${devicePath}; then echo 0; else echo 1; fi` : 'echo -1',
          'echo @@INPUT',
          'input 2>&1 || true',
          'echo @@SENSORS',
          "dumpsys sensorservice 2>/dev/null | grep -Ei 'accelerometer|gyroscope' || true"
        ].join('; '),
        { timeoutMs: 12_000 }
      );
    } catch (err: unknown) {
      probeText = (err as { stdout?: string }).stdout ?? '';
    }
    this.inputReport = buildInputReport({
      touch,
      pointerBits: this.pointerBits,
      probeText
    });
    return this.inputReport;
  }

  watchInput(
    devicePath: string | null,
    onLine: (line: string) => void,
    signal: AbortSignal
  ): Promise<void> {
    const target =
      devicePath && /^\/dev\/input\/event\d+$/.test(devicePath) ? devicePath : '';
    const command = target ? `getevent -lt ${target}` : 'getevent -lt';
    return new Promise((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      const child = spawn(this.adbPath, ['-s', this.serial, 'shell', command], {
        windowsHide: true
      });
      let buffer = '';
      const stop = () => {
        if (!child.killed) child.kill();
      };
      const onAbort = () => stop();
      signal.addEventListener('abort', onAbort, { once: true });
      child.stdout?.on('data', (chunk: Buffer | string) => {
        buffer += chunk.toString();
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';
        for (const line of lines) onLine(line);
      });
      child.on('error', () => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      });
      child.on('exit', () => {
        if (buffer.trim()) onLine(buffer);
        signal.removeEventListener('abort', onAbort);
        resolve();
      });
    });
  }

  private async ensureTouchProfile(): Promise<TouchSensorProfile | null> {
    if (this.touchProfile !== undefined) return this.touchProfile;
    try {
      const dump = await this.shell('getevent -p; echo ACCOUNTFARM_BITS:$(getconf LONG_BIT)', {
        timeoutMs: 8_000
      });
      const bits = /ACCOUNTFARM_BITS:(\d+)/.exec(dump);
      this.pointerBits = bits ? Number(bits[1]) : 0;
      this.touchProfile = parseTouchSensor(dump);
    } catch {
      this.pointerBits = 0;
      this.touchProfile = null;
    }
    return this.touchProfile;
  }

  private async playTouch(gesture: TouchGesture): Promise<void> {
    const screen = this.screenSize ?? (await this.getScreenSize());
    const profile = await this.ensureTouchProfile();
    if (this.rawInjectOk && this.pointerBits === 64 && canInjectRaw(profile) && profile) {
      try {
        const slices = buildRawSlices(
          gesture,
          profile,
          screen,
          100 + Math.floor(Math.random() * 8_000)
        );
        const script = buildRawShellScript(slices, profile.devicePath);
        await this.shell(script, { timeoutMs: gesture.releaseMs + 8_000 });
        return;
      } catch {
        this.rawInjectOk = false;
      }
    }
    try {
      await this.shell(buildMotionEventScript(gesture), {
        timeoutMs: gesture.releaseMs + 8_000
      });
    } catch {
      await this.playClassic(gesture);
    }
  }

  private async playClassic(gesture: TouchGesture): Promise<void> {
    const first = gesture.samples[0];
    const last = gesture.samples[gesture.samples.length - 1];
    if (!first || !last) return;
    if (gesture.kind === 'swipe') {
      await this.shell(
        `input swipe ${Math.round(first.x)} ${Math.round(first.y)} ${Math.round(last.x)} ${Math.round(last.y)} ${Math.max(1, Math.round(gesture.releaseMs))}`
      );
      return;
    }
    await this.shell(`input tap ${Math.round(first.x)} ${Math.round(first.y)}`);
  }

  async swipeProportional(
    x1Ratio: number,
    y1Ratio: number,
    x2Ratio: number,
    y2Ratio: number,
    durationMs = 360
  ): Promise<void> {
    const { width, height } = await this.getScreenSize();
    await this.swipe(
      Math.round(width * x1Ratio),
      Math.round(height * y1Ratio),
      Math.round(width * x2Ratio),
      Math.round(height * y2Ratio),
      durationMs
    );
  }

  async humanScrollDown(signal?: AbortSignal): Promise<void> {
    const { width, height } = await this.getScreenSize();
    const x = Math.round(width * (0.42 + Math.random() * 0.16));
    const yStart = Math.round(height * (0.72 + Math.random() * 0.08));
    const yEnd = Math.round(height * (0.24 + Math.random() * 0.1));
    await this.swipe(x, yStart, x + randomBetween(-25, 25), yEnd, randomBetween(200, 340));
    await sleep(randomBetween(320, 620), signal);
  }

  async pressKey(keycode: string): Promise<void> {
    await this.shell(`input keyevent ${keycode}`);
  }

  async typeText(
    text: string,
    opts?: { chunkSize?: number; delayMinMs?: number; delayMaxMs?: number; signal?: AbortSignal }
  ): Promise<void> {
    const str = String(text);
    const chunkSize = opts?.chunkSize ?? 8;
    for (let i = 0; i < str.length; i += chunkSize) {
      const chunk = str.slice(i, i + chunkSize);
      const escaped = escapeAndroidShellText(chunk);
      await this.shell(`input text ${escaped}`);
      if (i + chunkSize < str.length) {
        await sleep(randomBetween(opts?.delayMinMs ?? 25, opts?.delayMaxMs ?? 65), opts?.signal);
      }
    }
  }

  async listPackages(pattern?: RegExp | string): Promise<string[]> {
    const out = await this.shell('pm list packages');
    const pkgs = out
      .split(/\r?\n/)
      .map((l) => l.replace(/^package:/, '').trim())
      .filter(Boolean);
    if (!pattern) return pkgs;
    const re = pattern instanceof RegExp ? pattern : new RegExp(pattern, 'i');
    return pkgs.filter((p) => re.test(p));
  }

  async dumpUiNodes(): Promise<{ xml: string; nodes: UiNode[] }> {
    const dumpPath = '/sdcard/accountfarm_ui.xml';
    let lastError: unknown = null;

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const xml = await this.exec(
          [
            'exec-out',
            `rm -f ${dumpPath} && uiautomator dump ${dumpPath} >/dev/null 2>&1 && cat ${dumpPath}`
          ],
          { timeoutMs: 18_000 }
        );
        if (xml && xml.includes('<hierarchy')) {
          return { xml, nodes: parseUiXml(xml) };
        }
      } catch (err) {
        lastError = err;
      }

      // Limpa eventual instância zumbi do uiautomator presa no Android antes do fallback/retry
      await this.shell('pkill -f uiautomator >/dev/null 2>&1 || true', { timeoutMs: 5_000 }).catch(
        () => {}
      );
      await sleep(attempt === 0 ? 450 : 650);

      try {
        await this.shell(`rm -f ${dumpPath}; uiautomator dump ${dumpPath}`, { timeoutMs: 22_000 });
        const xml = await this.exec(['exec-out', 'cat', dumpPath], { timeoutMs: 15_000 });
        if (xml && xml.includes('<hierarchy')) {
          return { xml, nodes: parseUiXml(xml) };
        }
      } catch (err) {
        lastError = err;
        await this.shell('pkill -f uiautomator >/dev/null 2>&1 || true', { timeoutMs: 5_000 }).catch(
          () => {}
        );
        await sleep(550);
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new Error('Falha ao ler hierarquia de tela (uiautomator dump).');
  }

  async captureScreencapBase64(): Promise<{ ok: boolean; dataUrl?: string; error?: string }> {
    try {
      const buf = await this.execBuffer(['exec-out', 'screencap', '-p'], { timeoutMs: 15_000 });
      if (buf.length > 500) {
        return {
          ok: true,
          dataUrl: `data:image/png;base64,${buf.toString('base64')}`
        };
      }
      return { ok: false, error: 'Captura de tela vazia' };
    } catch (err: unknown) {
      return { ok: false, error: (err as Error).message };
    }
  }
}
