import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import { sleep, randomBetween } from './prompt.mjs';

const execFileAsync = promisify(execFile);

export function resolveAdbBinary() {
  const candidates = [
    process.env.ADB_PATH,
    'C:\\AutoTokTools\\adb\\adb.exe',
    'adb',
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (candidate === 'adb' || fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return 'adb';
}

export function decodeXmlEntities(str) {
  if (!str) return '';
  return str
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&#(\d+);/g, (_, num) => String.fromCharCode(Number(num)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

export function parseBounds(boundsStr) {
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
    cy: Math.round((y1 + y2) / 2),
  };
}

export function parseUiXml(xml) {
  const nodes = [];
  if (!xml) return nodes;

  const nodeRegex = /<node\s+([^>]+?)\/?>(?=\s|<)/g;
  const attrRegex = /([a-zA-Z0-9_-]+)="([^"]*)"/g;

  let match;
  while ((match = nodeRegex.exec(xml)) !== null) {
    const attrsStr = match[1];
    const attrs = {};
    let aMatch;
    while ((aMatch = attrRegex.exec(attrsStr)) !== null) {
      attrs[aMatch[1]] = decodeXmlEntities(aMatch[2]);
    }
    const bounds = parseBounds(attrs.bounds);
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
      bounds,
    });
  }
  return nodes;
}

export function escapeAndroidShellText(text) {
  // Para `input text`, espaços viram %s e caracteres especiais de sh são escapados com barra invertida
  return String(text)
    .replace(/ /g, '%s')
    .replace(/([\\'"`$&|;<>()!*?#~\[\]{}])/g, '\\$1');
}

export class AdbClient {
  constructor(options = {}) {
    this.adbPath = options.adbPath || resolveAdbBinary();
    this.serial = options.serial || process.env.ADB_SERIAL || '';
    this.screenSize = null;
  }

  async exec(args, { timeoutMs = 20_000, encoding = 'utf8', maxBuffer = 10 * 1024 * 1024 } = {}) {
    const fullArgs = this.serial ? ['-s', this.serial, ...args] : args;
    const { stdout } = await execFileAsync(this.adbPath, fullArgs, {
      timeout: timeoutMs,
      encoding,
      maxBuffer,
      windowsHide: true,
    });
    return stdout;
  }

  async listDevices() {
    const { stdout } = await execFileAsync(this.adbPath, ['devices', '-l'], {
      timeout: 10_000,
      encoding: 'utf8',
      windowsHide: true,
    });

    const devices = [];
    for (const line of stdout.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('List of devices')) continue;
      const parts = trimmed.split(/\s+/);
      if (parts.length < 2) continue;
      const serial = parts[0];
      const state = parts[1];
      const isTcp = /^\d+\.\d+\.\d+\.\d+:\d+$/.test(serial);
      const modelMatch = trimmed.match(/model:(\S+)/);
      devices.push({
        serial,
        state,
        isUsb: !isTcp,
        model: modelMatch ? modelMatch[1] : 'unknown',
      });
    }
    return devices;
  }

  async ensureUsbDevice() {
    const devices = await this.listDevices();
    const onlineUsb = devices.filter((d) => d.state === 'device' && d.isUsb);

    if (this.serial) {
      const exact = onlineUsb.find((d) => d.serial === this.serial);
      if (exact) return exact;
      throw new Error(`Dispositivo USB "${this.serial}" não encontrado. Conectados: ${onlineUsb.map((d) => d.serial).join(', ') || 'nenhum'}`);
    }

    if (onlineUsb.length === 0) {
      throw new Error('Nenhum dispositivo Android conectado via cabo USB. Conecte o Redmi por USB (não Wi-Fi).');
    }

    this.serial = onlineUsb[0].serial;
    return onlineUsb[0];
  }

  async shell(command, opts = {}) {
    const out = await this.exec(['shell', command], opts);
    return typeof out === 'string' ? out.trim() : out;
  }

  async getScreenSize() {
    if (this.screenSize) return this.screenSize;
    const out = await this.shell('wm size');
    const m = out.match(/(\d+)x(\d+)/);
    this.screenSize = m ? { width: Number(m[1]), height: Number(m[2]) } : { width: 1080, height: 2340 };
    return this.screenSize;
  }

  async wakeScreen() {
    const power = await this.shell('dumpsys power | grep mWakefulness');
    if (!/Awake/i.test(power)) {
      await this.shell('input keyevent KEYCODE_WAKEUP');
      await sleep(600);
      const { width, height } = await this.getScreenSize();
      await this.swipe(Math.round(width / 2), Math.round(height * 0.8), Math.round(width / 2), Math.round(height * 0.25), 350);
      await sleep(500);
    }
  }

  async tap(x, y) {
    await this.shell(`input tap ${Math.round(x)} ${Math.round(y)}`);
  }

  async humanTap(x, y, { jitter = 5, afterMinMs = 450, afterMaxMs = 950 } = {}) {
    const tx = Math.max(1, Math.round(x + randomBetween(-jitter, jitter)));
    const ty = Math.max(1, Math.round(y + randomBetween(-jitter, jitter)));
    await this.tap(tx, ty);
    await sleep(randomBetween(afterMinMs, afterMaxMs));
  }

  async swipe(x1, y1, x2, y2, durationMs = 380) {
    await this.shell(`input swipe ${Math.round(x1)} ${Math.round(y1)} ${Math.round(x2)} ${Math.round(y2)} ${Math.round(durationMs)}`);
  }

  async humanScrollDown() {
    const { width, height } = await this.getScreenSize();
    const x = Math.round(width * (0.42 + Math.random() * 0.16));
    const yStart = Math.round(height * (0.72 + Math.random() * 0.08));
    const yEnd = Math.round(height * (0.24 + Math.random() * 0.1));
    await this.swipe(x, yStart, x + randomBetween(-25, 25), yEnd, randomBetween(280, 520));
    await sleep(randomBetween(700, 1600));
  }

  async pressKey(keycode) {
    await this.shell(`input keyevent ${keycode}`);
  }

  async typeText(text, { chunkSize = 3, delayMinMs = 45, delayMaxMs = 125 } = {}) {
    const str = String(text);
    for (let i = 0; i < str.length; i += chunkSize) {
      const chunk = str.slice(i, i + chunkSize);
      const escaped = escapeAndroidShellText(chunk);
      await this.shell(`input text ${escaped}`);
      await sleep(randomBetween(delayMinMs, delayMaxMs));
    }
  }

  async clearFocusedInput(maxBackspaces = 30) {
    await this.pressKey('KEYCODE_MOVE_END');
    await sleep(150);
    // Seleciona tudo (Ctrl+A) e apaga, com fallback de backspaces
    await this.shell('input keyevent --longpress KEYCODE_DEL');
    for (let i = 0; i < Math.min(maxBackspaces, 6); i++) {
      await this.pressKey('KEYCODE_DEL');
    }
  }

  async listPackages(pattern = null) {
    const out = await this.shell('pm list packages');
    const pkgs = out
      .split(/\r?\n/)
      .map((l) => l.replace(/^package:/, '').trim())
      .filter(Boolean);
    if (!pattern) return pkgs;
    const re = pattern instanceof RegExp ? pattern : new RegExp(pattern, 'i');
    return pkgs.filter((p) => re.test(p));
  }

  async dumpUiNodes() {
    const dumpPath = '/sdcard/accountfarm_ui.xml';
    await this.shell(`uiautomator dump ${dumpPath}`);
    const xml = await this.exec(['exec-out', 'cat', dumpPath], { timeoutMs: 15_000 });
    return { xml, nodes: parseUiXml(xml) };
  }

  async screenshot(outputFilePath) {
    fs.mkdirSync(path.dirname(outputFilePath), { recursive: true });
    const pngBuf = await this.exec(['exec-out', 'screencap', '-p'], {
      encoding: 'buffer',
      timeoutMs: 15_000,
    });
    fs.writeFileSync(outputFilePath, pngBuf);
    return outputFilePath;
  }
}

export function getScreenText(nodes) {
  return nodes
    .map((n) => [n.text, n.contentDesc].filter(Boolean).join(' '))
    .filter(Boolean)
    .join('\n');
}

export function findNodesByText(nodes, matcher) {
  const test =
    matcher instanceof RegExp
      ? (s) => matcher.test(s)
      : (s) => s.toLowerCase().includes(String(matcher).toLowerCase());

  return nodes.filter(
    (n) => n.bounds && n.bounds.w > 0 && n.bounds.h > 0 && (test(n.text) || test(n.contentDesc))
  );
}

export function findEditTexts(nodes) {
  return nodes.filter(
    (n) =>
      n.bounds &&
      n.bounds.w > 20 &&
      n.bounds.h > 10 &&
      /EditText/i.test(n.className) &&
      n.enabled
  );
}
