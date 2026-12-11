import type { HumanActionDecision } from '../../shared/types.js';
import {
  ABS_MT_POSITION_X,
  ABS_MT_POSITION_Y,
  ABS_MT_PRESSURE,
  ABS_MT_TOUCH_MAJOR,
  ABS_PRESSURE,
  type TouchSensorProfile
} from './touch-telemetry.js';

const PRESS_HOLD_RE =
  /(pressione e segure|mantenha pressionado|press\s*(?:&|and)\s*hold|hold to (?:verify|continue)|press and hold)/i;

const OTHER_HUMAN_RE =
  /(vamos provar que voc[eê] [eé] um ser humano|prove que voc[eê] n[aã]o [eé] um rob[oô]|desafio contra rob[oô]s|resolver o quebra-cabe[cç]a|verify you are human|arkose)/i;

export type ScreenChallengeKind = 'press_hold' | 'other_human';

export type OperatorGestureKind = 'none' | 'tap' | 'swipe' | 'hold' | 'unclassified';

export type RawWriteAccess = 'granted' | 'denied' | 'unknown';

export type MotionEventCommand = 'present' | 'absent' | 'unknown';

export interface DeviceInputReport {
  touch: TouchSensorProfile | null;
  pointerBits: number;
  rawWrite: RawWriteAccess;
  motionEvent: MotionEventCommand;
  accelerometer: boolean | null;
  gyroscope: boolean | null;
  limitations: string[];
}

export interface OperatorSample {
  tMs: number;
  x: number | null;
  y: number | null;
  pressure: number | null;
  contactMajor: number | null;
}

export interface OperatorGesture {
  durationMs: number;
  samples: OperatorSample[];
  displacementPx: number;
}

export interface OperatorTraceSummary {
  kind: OperatorGestureKind;
  gestures: number;
  durationMs: number | null;
  sampleCount: number;
  frequencyHz: number | null;
  displacementPx: number | null;
  pressure: { min: number; max: number } | null;
  contactMajor: { min: number; max: number } | null;
}

export type PressHoldResume = 'resume' | 'retry' | 'skip' | 'stop';

export function classifyScreenChallenge(screenText: string): ScreenChallengeKind | null {
  if (PRESS_HOLD_RE.test(screenText)) return 'press_hold';
  if (OTHER_HUMAN_RE.test(screenText)) return 'other_human';
  return null;
}

export function pressHoldStillVisible(screenText: string): boolean {
  return PRESS_HOLD_RE.test(screenText);
}

const HOLD_LOADING_DOTS_RE = /(^|\n)\s*(\.{2,}|…|•{2,}|●{2,})\s*($|\n)/;

/** Dump incompleto: vazio, lixo curto, ou só o título da aba do desafio. */
export function isUnreliablePressHoldDump(screenText: string): boolean {
  const text = screenText.trim();
  if (text.length < 8) return true;
  if (
    OTHER_HUMAN_RE.test(text) &&
    !PRESS_HOLD_RE.test(text) &&
    !HOLD_LOADING_DOTS_RE.test(text) &&
    !/desafio acess[ií]vel|desafio contra rob/i.test(text)
  ) {
    return true;
  }
  return false;
}

/**
 * Liberar o dedo só com evidência positiva de que o desafio andou:
 * reticências/bolinhas no lugar de "Pressione e segure", ou saída da tela.
 * Dump vazio, curto ou só com o título da aba não libera.
 */
export function pressHoldClearSignal(screenText: string): boolean {
  const text = screenText.trim();
  if (PRESS_HOLD_RE.test(text)) return false;
  if (isUnreliablePressHoldDump(text)) return false;
  if (HOLD_LOADING_DOTS_RE.test(text)) return true;
  // Ainda no chrome do desafio, mas o texto de segurar sumiu (bolinhas fora da árvore).
  if (/desafio acess[ií]vel|desafio contra rob/i.test(text)) return true;
  // Saiu da verificação humana por completo.
  if (!OTHER_HUMAN_RE.test(text) && !/desafio/i.test(text)) return true;
  return false;
}

/**
 * No Redmi/Via, `uiautomator dump` no meio do hold cancela o toque (~3–4s por dump).
 * Por isso o aperto é contínuo num único shell (DOWN→sleep→UP), sem ler a tela no meio.
 * Fatias cobrem passes >8s; a leitura só acontece depois de soltar.
 */
export const PRESS_HOLD_MAX_MS = 30_000;
/** Fatias contínuas (ms). Soma ~30s. Primeira já cobre o caso típico >8s. */
export const PRESS_HOLD_SLICES_MS = [12_000, 10_000, 8_000] as const;
export const PRESS_HOLD_SETTLE_MS = 500;

export type PressHoldMetric = {
  event: 'slice_start' | 'slice_end' | 'cleared' | 'timeout' | 'aborted';
  sliceMs?: number;
  heldMs: number;
  clear?: boolean;
  textPreview?: string;
};

export async function holdUntilPressClears(opts: {
  /** Segura o dedo por `ms` sem dump no meio (um gesto contínuo). */
  holdFor: (ms: number) => Promise<void>;
  readText: () => Promise<string | null>;
  sleep: (ms: number) => Promise<void>;
  now?: () => number;
  slicesMs?: readonly number[];
  settleMs?: number;
  signal?: AbortSignal;
  onMetric?: (row: PressHoldMetric) => void;
}): Promise<{ status: 'cleared' | 'timeout' | 'aborted'; heldMs: number }> {
  const now = opts.now ?? (() => Date.now());
  const slices = opts.slicesMs ?? PRESS_HOLD_SLICES_MS;
  const settleMs = opts.settleMs ?? PRESS_HOLD_SETTLE_MS;
  const metric = opts.onMetric ?? (() => {});
  const started = now();
  let heldMs = 0;

  for (const sliceMs of slices) {
    if (opts.signal?.aborted) {
      metric({ event: 'aborted', heldMs });
      return { status: 'aborted', heldMs };
    }
    metric({ event: 'slice_start', sliceMs, heldMs });
    await opts.holdFor(sliceMs);
    heldMs = now() - started;
    if (settleMs > 0) await opts.sleep(settleMs);
    heldMs = now() - started;

    let text: string | null = null;
    try {
      text = await opts.readText();
    } catch {
      text = null;
    }
    // Se "Pressione e segure" sumiu e sobrou apenas o título/rodapé da aba de desafio,
    // a Microsoft costuma estar no meio do redirecionamento pós-aprovação: reconfere após 1,6s
    // antes de gastar outra fatia inteira de 10s segurando tela em transição.
    if (text !== null && text.trim().length >= 8 && isUnreliablePressHoldDump(text) && !opts.signal?.aborted) {
      await opts.sleep(1600);
      heldMs = now() - started;
      try {
        text = await opts.readText();
      } catch {
        text = null;
      }
    }
    const clear = text !== null && pressHoldClearSignal(text);
    metric({
      event: 'slice_end',
      sliceMs,
      heldMs,
      clear,
      textPreview: text ? text.replace(/\s+/g, ' ').slice(0, 160) : undefined
    });
    if (clear) {
      metric({ event: 'cleared', heldMs, textPreview: text ? text.replace(/\s+/g, ' ').slice(0, 160) : undefined });
      return { status: 'cleared', heldMs };
    }
  }

  heldMs = now() - started;
  metric({ event: 'timeout', heldMs });
  return { status: 'timeout', heldMs };
}

export interface PressHoldTargetNode {
  text: string;
  contentDesc: string;
  className: string;
  enabled: boolean;
  bounds: { w: number; h: number; cx: number; cy: number } | null;
}

/** O botão de segurar. Não usa o texto de instrução nem o "Desafio acessível". */
export function pickPressHoldButton(nodes: PressHoldTargetNode[]): { x: number; y: number } | null {
  const matches = nodes.filter(
    (node) =>
      node.bounds &&
      node.enabled &&
      node.bounds.h >= 30 &&
      node.bounds.w >= 80 &&
      PRESS_HOLD_RE.test(`${node.text} ${node.contentDesc}`)
  );
  if (matches.length === 0) return null;
  const ranked = matches.slice().sort((a, b) => {
    const aButton = /Button/i.test(a.className) ? 1 : 0;
    const bButton = /Button/i.test(b.className) ? 1 : 0;
    if (aButton !== bButton) return bButton - aButton;
    return b.bounds!.w * b.bounds!.h - a.bounds!.w * a.bounds!.h;
  });
  const chosen = ranked[0];
  return chosen.bounds ? { x: chosen.bounds.cx, y: chosen.bounds.cy } : null;
}

/**
 * Continuar só libera o fluxo com evidência positiva de que o desafio andou
 * (reticências ou saída da tela). Dump vazio/incompleto não libera.
 */
export function decidePressHoldResume(
  decision: HumanActionDecision,
  screenText: string | null
): PressHoldResume {
  if (decision === 'stop') return 'stop';
  if (decision === 'skip') return 'skip';
  if (screenText === null || !pressHoldClearSignal(screenText)) return 'retry';
  return 'resume';
}

export function describeOperatorGesture(gesture: OperatorGesture | null): OperatorGestureKind {
  if (!gesture || gesture.samples.length === 0) return 'none';
  const moved = gesture.displacementPx;
  if (gesture.durationMs >= 400 && moved < 60) return 'hold';
  if (moved >= 80) return 'swipe';
  if (gesture.durationMs < 220 && moved < 40) return 'tap';
  return 'unclassified';
}

interface AxisPending {
  x: number | null;
  y: number | null;
  pressure: number | null;
  contactMajor: number | null;
  tracking: number | null;
  btnDown: boolean | null;
  tMs: number | null;
}

function blankPending(): AxisPending {
  return {
    x: null,
    y: null,
    pressure: null,
    contactMajor: null,
    tracking: null,
    btnDown: null,
    tMs: null
  };
}

function hexValue(token: string): number {
  const value = parseInt(token, 16);
  if (!Number.isFinite(value)) return 0;
  return value > 0x7fffffff ? -1 : value;
}

function eventTimeMs(line: string): number | null {
  const match = line.match(/\[\s*(\d+)\.(\d+)\s*\]/);
  if (!match) return null;
  const frac = (match[2] + '000').slice(0, 3);
  return Number(match[1]) * 1000 + Number(frac);
}

function readNamedOrCode(line: string, name: string, code: string): number | null {
  const named = line.match(new RegExp(`\\b${name}\\b\\s+([0-9a-fA-F]+|DOWN|UP)\\b`));
  if (named) {
    if (named[1] === 'DOWN') return 1;
    if (named[1] === 'UP') return 0;
    return hexValue(named[1]);
  }
  const numeric = line.match(new RegExp(`\\b${code}\\s+([0-9a-fA-F]+)\\b`, 'i'));
  if (!numeric) return null;
  return hexValue(numeric[1]);
}

/** Consome linhas do `getevent` e fecha um gesto quando o dedo sai. */
export class OperatorTouchRecorder {
  private pending = blankPending();
  private open: OperatorSample[] | null = null;
  private openStart: number | null = null;
  private readonly closed: OperatorGesture[] = [];
  private sawPressure = false;
  private sawMajor = false;

  push(line: string): void {
    if (!line.trim()) return;
    const tMs = eventTimeMs(line);
    if (tMs !== null) this.pending.tMs = tMs;

    const tracking = readNamedOrCode(line, 'ABS_MT_TRACKING_ID', '0039');
    if (tracking !== null && /ABS_MT_TRACKING_ID|\b0039\b/i.test(line)) {
      this.pending.tracking = tracking;
    }
    const x = readNamedOrCode(line, 'ABS_MT_POSITION_X', '0035');
    if (x !== null && /ABS_MT_POSITION_X|\b0035\b/i.test(line)) this.pending.x = x;
    const y = readNamedOrCode(line, 'ABS_MT_POSITION_Y', '0036');
    if (y !== null && /ABS_MT_POSITION_Y|\b0036\b/i.test(line)) this.pending.y = y;
    const pressure = readNamedOrCode(line, 'ABS_MT_PRESSURE', '003a');
    if (pressure !== null && /ABS_MT_PRESSURE|\b003a\b/i.test(line)) {
      this.pending.pressure = pressure;
      this.sawPressure = true;
    }
    const major = readNamedOrCode(line, 'ABS_MT_TOUCH_MAJOR', '0030');
    if (major !== null && /ABS_MT_TOUCH_MAJOR|\b0030\b/i.test(line)) {
      this.pending.contactMajor = major;
      this.sawMajor = true;
    }
    if (/\bBTN_TOUCH\b|\b014a\b/i.test(line)) {
      const btn = readNamedOrCode(line, 'BTN_TOUCH', '014a');
      if (btn !== null) this.pending.btnDown = btn === 1;
    }

    if (!/SYN_REPORT|\b0000\s+0000\s+00000000\b/i.test(line)) return;
    this.commit();
  }

  summarize(): OperatorTraceSummary {
    this.finishOpen();
    const gesture = this.closed[this.closed.length - 1] ?? null;
    const samples = gesture?.samples ?? [];
    const pressures = samples
      .map((sample) => sample.pressure)
      .filter((value): value is number => value !== null);
    const majors = samples
      .map((sample) => sample.contactMajor)
      .filter((value): value is number => value !== null);
    const times = samples.map((sample) => sample.tMs);
    const frequencyHz =
      times.length >= 2 && times[times.length - 1] > times[0]
        ? ((times.length - 1) * 1000) / (times[times.length - 1] - times[0])
        : null;
    return {
      kind: describeOperatorGesture(gesture),
      gestures: this.closed.length,
      durationMs: gesture?.durationMs ?? null,
      sampleCount: samples.length,
      frequencyHz,
      displacementPx: gesture?.displacementPx ?? null,
      pressure:
        this.sawPressure && pressures.length > 0
          ? { min: Math.min(...pressures), max: Math.max(...pressures) }
          : null,
      contactMajor:
        this.sawMajor && majors.length > 0
          ? { min: Math.min(...majors), max: Math.max(...majors) }
          : null
    };
  }

  private commit(): void {
    const lift = this.pending.tracking === -1 || this.pending.btnDown === false;
    if (lift) {
      if (this.open && this.open.length > 0 && this.pending.tMs !== null) {
        this.open[this.open.length - 1].tMs = this.pending.tMs;
      }
      this.finishOpen();
      this.pending = blankPending();
      return;
    }
    const down = this.pending.tracking !== null && this.pending.tracking >= 0;
    const finger = down || this.pending.btnDown === true || this.open !== null;
    if (!finger || (this.pending.x === null && this.pending.y === null)) {
      this.pending.tracking = null;
      this.pending.btnDown = null;
      return;
    }
    const tMs = this.pending.tMs ?? 0;
    if (!this.open) {
      this.open = [];
      this.openStart = tMs;
    }
    this.open.push({
      tMs,
      x: this.pending.x,
      y: this.pending.y,
      pressure: this.pending.pressure,
      contactMajor: this.pending.contactMajor
    });
    this.pending.tracking = null;
    this.pending.btnDown = null;
  }

  private finishOpen(): void {
    if (!this.open || this.open.length === 0) {
      this.open = null;
      this.openStart = null;
      return;
    }
    const first = this.open[0];
    const last = this.open[this.open.length - 1];
    let displacement = 0;
    for (const sample of this.open) {
      if (sample.x === null || sample.y === null || first.x === null || first.y === null) continue;
      displacement = Math.max(
        displacement,
        Math.hypot(sample.x - first.x, sample.y - first.y)
      );
    }
    this.closed.push({
      durationMs: Math.max(0, last.tMs - (this.openStart ?? first.tMs)),
      samples: this.open,
      displacementPx: displacement
    });
    this.open = null;
    this.openStart = null;
  }
}

function section(probeText: string, name: string): string | null {
  const match = probeText.match(new RegExp(`@@${name}\\r?\\n([\\s\\S]*?)(?=@@|$)`));
  return match ? match[1].trim() : null;
}

export function buildInputReport(input: {
  touch: TouchSensorProfile | null;
  pointerBits: number;
  probeText: string;
}): DeviceInputReport {
  const writeSection = section(input.probeText, 'WRITE');
  const writeCode = writeSection?.match(/-?\d+/)?.[0];
  const rawWrite: RawWriteAccess =
    writeCode === '0' ? 'granted' : writeCode === '1' ? 'denied' : 'unknown';
  const inputHelp = section(input.probeText, 'INPUT');
  const motionEvent: MotionEventCommand =
    inputHelp === null ? 'unknown' : /motionevent/i.test(inputHelp) ? 'present' : 'absent';
  const sensors = section(input.probeText, 'SENSORS');
  const accelerometer = sensors === null ? null : /accelerometer/i.test(sensors);
  const gyroscope = sensors === null ? null : /gyroscope/i.test(sensors);
  const bitsLine = section(input.probeText, 'BITS')?.match(/\d+/)?.[0];
  const pointerBits = bitsLine ? Number(bitsLine) : input.pointerBits;

  const limitations: string[] = [];
  const touch = input.touch;
  if (!touch) {
    limitations.push('Nenhum touchscreen com ABS_MT_POSITION_X encontrado no getevent -p.');
  } else {
    if (!touch.trusted) {
      limitations.push(`O device ${touch.name} tem eixos de toque, mas o nome não foi reconhecido como painel.`);
    }
    if (!touch.hasPressure) limitations.push('O painel não publica eixo de pressão.');
    if (!touch.hasTouchMajor) limitations.push('O painel não publica raio de contato.');
  }
  if (rawWrite === 'denied' && touch) {
    limitations.push(`Escrita em ${touch.devicePath} negada para o shell.`);
  } else if (rawWrite === 'unknown') {
    limitations.push('Não foi possível testar a escrita no sensor de toque.');
  }
  if (motionEvent === 'absent') {
    limitations.push('O comando input deste aparelho não oferece motionevent.');
  } else if (motionEvent === 'unknown') {
    limitations.push('Não foi possível ler a ajuda do comando input.');
  }
  if (accelerometer === false) limitations.push('Acelerômetro não apareceu no dumpsys sensorservice.');
  if (gyroscope === false) limitations.push('Giroscópio não apareceu no dumpsys sensorservice.');
  if (accelerometer === null || gyroscope === null) {
    limitations.push('A lista de sensores não voltou do aparelho.');
  }
  if (pointerBits > 0 && pointerBits !== 64) {
    limitations.push(`Ponteiro do kernel em ${pointerBits} bits.`);
  }

  return {
    touch,
    pointerBits,
    rawWrite,
    motionEvent,
    accelerometer,
    gyroscope,
    limitations
  };
}

export function formatInputReport(report: DeviceInputReport): string {
  const touch = report.touch;
  const panel = touch
    ? `${touch.name} em ${touch.devicePath}`
    : 'painel não identificado';
  const pressure = touch?.hasPressure
    ? `pressão ${touch.axes[ABS_MT_PRESSURE]?.min ?? touch.axes[ABS_PRESSURE]?.min ?? 0}-${touch.axes[ABS_MT_PRESSURE]?.max ?? touch.axes[ABS_PRESSURE]?.max ?? 0}`
    : 'sem eixo de pressão';
  const major = touch?.hasTouchMajor
    ? `raio maior ${touch.axes[ABS_MT_TOUCH_MAJOR].min}-${touch.axes[ABS_MT_TOUCH_MAJOR].max}`
    : 'sem eixo de raio';
  const position =
    touch?.axes[ABS_MT_POSITION_X] && touch.axes[ABS_MT_POSITION_Y]
      ? `X ${touch.axes[ABS_MT_POSITION_X].min}-${touch.axes[ABS_MT_POSITION_X].max}, Y ${touch.axes[ABS_MT_POSITION_Y].min}-${touch.axes[ABS_MT_POSITION_Y].max}`
      : 'sem faixa de posição';
  const accel =
    report.accelerometer === null ? 'acelerômetro não lido' : report.accelerometer ? 'acelerômetro presente' : 'acelerômetro ausente';
  const gyro =
    report.gyroscope === null ? 'giroscópio não lido' : report.gyroscope ? 'giroscópio presente' : 'giroscópio ausente';
  const write =
    report.rawWrite === 'granted' ? 'escrita no sensor permitida' : report.rawWrite === 'denied' ? 'escrita no sensor negada' : 'escrita no sensor não testada';
  const motion =
    report.motionEvent === 'present'
      ? 'comando motionevent presente'
      : report.motionEvent === 'absent'
        ? 'comando motionevent ausente'
        : 'comando motionevent não lido';
  return `Camada de entrada: ${panel}. ${position}. ${pressure}. ${major}. ${write}. ${motion}. ${accel}. ${gyro}.`;
}

export function formatOperatorTrace(summary: OperatorTraceSummary): string {
  if (summary.kind === 'none') {
    return 'Toque do operador: nenhum evento de toque lido no sensor durante a espera.';
  }
  const duration = summary.durationMs === null ? 'duração indisponível' : `${summary.durationMs} ms`;
  const hz =
    summary.frequencyHz === null ? 'frequência indisponível' : `${summary.frequencyHz.toFixed(1)} Hz`;
  const pressure = summary.pressure
    ? `pressão ${summary.pressure.min}-${summary.pressure.max}`
    : 'pressão não veio no evento';
  const major = summary.contactMajor
    ? `raio maior ${summary.contactMajor.min}-${summary.contactMajor.max}`
    : 'raio de contato não veio no evento';
  const move =
    summary.displacementPx === null ? 'deslocamento indisponível' : `deslocamento ${Math.round(summary.displacementPx)} px`;
  return `Toque do operador: ${summary.kind}. ${duration}. ${summary.sampleCount} amostras. ${hz}. ${pressure}. ${major}. ${move}.`;
}
