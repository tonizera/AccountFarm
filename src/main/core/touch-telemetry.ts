/**
 * Telemetria de toque.
 *
 * Gera um gesto com microvariação, curva de pressão, raio de contato e tempo
 * de soltura. O perfil do sensor sai do `getevent -p` (eixos reais do painel).
 * A injeção crua grava esses eixos em /dev/input. O `input motionevent` não
 * carrega pressão nem raio. No toque, a reserva é um DOWN e um UP no mesmo
 * ponto: cada comando é um processo, e MOVE a mais segura o dedo até o Via
 * abrir o menu de toque longo. O deslize mantém o trajeto.
 *
 * O kernel troca o timeval do evento pelo relógio dele na hora do write.
 * O intervalo entre amostras tem que ser sleep de verdade, não timestamp.
 * O layout binário é o input_event de 24 bytes do arm64.
 */

export const ABS_X = 0;
export const ABS_Y = 1;
export const ABS_PRESSURE = 24;
export const ABS_MT_SLOT = 47;
export const ABS_MT_TOUCH_MAJOR = 48;
export const ABS_MT_TOUCH_MINOR = 49;
export const ABS_MT_ORIENTATION = 52;
export const ABS_MT_POSITION_X = 53;
export const ABS_MT_POSITION_Y = 54;
export const ABS_MT_TRACKING_ID = 57;
export const ABS_MT_PRESSURE = 58;

const EV_SYN = 0;
const EV_KEY = 1;
const EV_ABS = 3;
const SYN_REPORT = 0;
const BTN_TOUCH = 330;
const INPUT_EVENT_BYTES = 24;

const AXIS_NAMES: Record<string, number> = {
  ABS_X,
  ABS_Y,
  ABS_PRESSURE,
  ABS_MT_SLOT,
  ABS_MT_TOUCH_MAJOR,
  ABS_MT_TOUCH_MINOR,
  ABS_MT_WIDTH_MAJOR: 50,
  ABS_MT_WIDTH_MINOR: 51,
  ABS_MT_ORIENTATION,
  ABS_MT_POSITION_X,
  ABS_MT_POSITION_Y,
  ABS_MT_TRACKING_ID,
  ABS_MT_PRESSURE
};

const TOUCH_NAME =
  /touch|fts|(?:^|[_-])ts\b|goodix|synaptics|novatek|nt36|nvt|himax|focal|atmel|sec_touch|ilitek|chipone|msg2|gt9xx|samsung_ts/;

export interface Rng {
  next(): number;
  normal(): number;
}

export interface TouchScreen {
  width: number;
  height: number;
}

export interface AxisRange {
  code: number;
  min: number;
  max: number;
}

export interface TouchSensorProfile {
  devicePath: string;
  name: string;
  trusted: boolean;
  axes: Record<number, AxisRange>;
  hasSlot: boolean;
  hasTrackingId: boolean;
  hasPressure: boolean;
  hasTouchMajor: boolean;
  hasTouchMinor: boolean;
  hasOrientation: boolean;
}

export type TouchPhase = 'down' | 'move' | 'up';

export interface TouchSample {
  phase: TouchPhase;
  tMs: number;
  x: number;
  y: number;
  /** 0..1. Zero na soltura. */
  pressure: number;
  /** 0..1 no eixo de raio maior do sensor. */
  contactMajor: number;
  /** 0..1 no eixo de raio menor do sensor. */
  contactMinor: number;
  orientationRad: number;
}

export interface TouchGesture {
  kind: 'tap' | 'swipe';
  releaseMs: number;
  samples: TouchSample[];
}

export interface RawSlice {
  delayBeforeMs: number;
  frame: Buffer;
}

export function rngFromSeed(seed: number): Rng {
  let state = seed >>> 0;
  let spare: number | null = null;
  const next = (): number => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    normal() {
      if (spare !== null) {
        const value = spare;
        spare = null;
        return value;
      }
      let u = 0;
      let v = 0;
      while (u <= 1e-12) u = next();
      while (v <= 1e-12) v = next();
      const mag = Math.sqrt(-2 * Math.log(u));
      const ang = Math.PI * 2 * v;
      spare = mag * Math.sin(ang);
      return mag * Math.cos(ang);
    }
  };
}

export function rngFromMath(): Rng {
  let spare: number | null = null;
  const next = (): number => Math.random();
  return {
    next,
    normal() {
      if (spare !== null) {
        const value = spare;
        spare = null;
        return value;
      }
      let u = 0;
      let v = 0;
      while (u <= 1e-12) u = next();
      while (v <= 1e-12) v = next();
      const mag = Math.sqrt(-2 * Math.log(u));
      const ang = Math.PI * 2 * v;
      spare = mag * Math.sin(ang);
      return mag * Math.cos(ang);
    }
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function smoothstep(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

/** Curva de um toque: sobe até o pico, segura e cai antes da soltura. */
export function pressureAt(unit: number, start: number, peak: number): number {
  if (unit >= 1) return 0;
  if (unit < 0.28) return start + (peak - start) * smoothstep(unit / 0.28);
  if (unit < 0.68) return peak * (1 - 0.05 * ((unit - 0.28) / 0.4));
  const fall = smoothstep((unit - 0.68) / 0.32);
  return (peak * (1 - fall) * 0.9 + 0.04) * (1 - fall);
}

/** Raio cresce com a pressão. Major e minor são a elipse de contato. */
export function contactAt(
  pressure: number,
  baseMajor: number,
  aspect: number
): { major: number; minor: number } {
  if (pressure <= 0) return { major: 0, minor: 0 };
  const major = clamp(baseMajor * (0.62 + 0.55 * pressure), 0.08, 0.92);
  const minor = clamp(major * aspect, 0.05, major);
  return { major, minor };
}

function clampToScreen(value: number, screenMax: number | undefined): number {
  if (screenMax && screenMax > 4) return clamp(value, 1, screenMax - 2);
  return Math.max(1, value);
}

function finalizeSamples(samples: TouchSample[]): TouchSample[] {
  let lastT = -1;
  return samples.map((sample, index) => {
    let tMs = Math.round(sample.tMs);
    if (tMs <= lastT) tMs = lastT + 1;
    lastT = tMs;
    const phase: TouchPhase = index === 0 ? 'down' : index === samples.length - 1 ? 'up' : 'move';
    return { ...sample, tMs, phase };
  });
}

export function generateTap(opts: {
  x: number;
  y: number;
  /** Desvio máximo do alvo, em px. */
  jitter?: number;
  screen?: TouchScreen;
  rng?: Rng;
}): TouchGesture {
  const rng = opts.rng ?? rngFromMath();
  const jitter = opts.jitter ?? 5;
  const mu = Math.log(92);
  const releaseMs = clamp(Math.exp(mu + 0.22 * rng.normal()), 48, 210);
  const placeX = opts.x + clamp(rng.normal() * jitter * 0.45, -jitter, jitter);
  const placeY = opts.y + clamp(rng.normal() * jitter * 0.45, -jitter, jitter);
  const driftAng = rng.next() * Math.PI * 2;
  const driftMag = 0.4 + rng.next() * 1.3;
  const tremorHz = 8.5 + rng.next() * 3.5;
  const tremorAmp = 1.15 + rng.next() * 0.7;
  const phaseX = rng.next() * Math.PI * 2;
  const phaseY = rng.next() * Math.PI * 2;
  const startP = 0.2 + rng.next() * 0.1;
  const peakP = 0.48 + rng.next() * 0.32;
  const baseMajor = 0.34 + rng.next() * 0.18;
  const aspect = 0.74 + rng.next() * 0.14;
  const orient = (rng.next() - 0.5) * 0.7;

  const steps = clamp(Math.round(releaseMs / 18), 4, 10);
  const raw: TouchSample[] = [];
  for (let i = 0; i <= steps; i++) {
    const unit = i / steps;
    const tMs = releaseMs * unit;
    const tremorX = Math.sin(Math.PI * 2 * tremorHz * (tMs / 1000) + phaseX) * tremorAmp;
    const tremorY = Math.sin(Math.PI * 2 * tremorHz * (tMs / 1000) + phaseY) * tremorAmp * 0.8;
    const x = clampToScreen(
      clamp(placeX + Math.cos(driftAng) * driftMag * unit + tremorX, opts.x - jitter, opts.x + jitter),
      opts.screen?.width
    );
    const y = clampToScreen(
      clamp(placeY + Math.sin(driftAng) * driftMag * unit + tremorY, opts.y - jitter, opts.y + jitter),
      opts.screen?.height
    );
    const pressure = pressureAt(unit, startP, peakP);
    const contact = contactAt(pressure, baseMajor, aspect);
    raw.push({
      phase: 'move',
      tMs,
      x,
      y,
      pressure,
      contactMajor: contact.major,
      contactMinor: contact.minor,
      orientationRad: orient
    });
  }
  const samples = finalizeSamples(raw);
  return { kind: 'tap', releaseMs: samples[samples.length - 1].tMs, samples };
}

export function generateSwipe(opts: {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  durationMs?: number;
  screen?: TouchScreen;
  rng?: Rng;
}): TouchGesture {
  const rng = opts.rng ?? rngFromMath();
  const requested = Math.max(80, opts.durationMs ?? 320);
  const releaseMs = requested * (0.94 + rng.next() * 0.12);
  const dx = opts.x2 - opts.x1;
  const dy = opts.y2 - opts.y1;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  const bow = (rng.next() < 0.5 ? -1 : 1) * clamp(len * 0.04, 4, 26);
  const tremorAmp = 0.6 + rng.next() * 0.5;
  const phase = rng.next() * Math.PI * 2;
  const startP = 0.22 + rng.next() * 0.08;
  const peakP = 0.5 + rng.next() * 0.28;
  const baseMajor = 0.36 + rng.next() * 0.16;
  const aspect = 0.76 + rng.next() * 0.12;
  const orient = (rng.next() - 0.5) * 0.5;
  const steps = clamp(Math.round(releaseMs / 16), 6, 22);

  const raw: TouchSample[] = [];
  for (let i = 0; i <= steps; i++) {
    const unit = i / steps;
    const eased = unit < 0.5 ? 2 * unit * unit : 1 - ((-2 * unit + 2) ** 2) / 2;
    const edge = i === 0 || i === steps;
    const arc = edge ? 0 : Math.sin(Math.PI * unit) * bow;
    const tremor = edge ? 0 : Math.sin(Math.PI * 2 * 10 * unit + phase) * tremorAmp;
    const x = clampToScreen(opts.x1 + dx * eased + nx * arc + tremor, opts.screen?.width);
    const y = clampToScreen(opts.y1 + dy * eased + ny * arc + tremor * 0.6, opts.screen?.height);
    const pressure = pressureAt(unit, startP, peakP);
    const contact = contactAt(pressure, baseMajor, aspect);
    raw.push({
      phase: 'move',
      tMs: releaseMs * unit,
      x,
      y,
      pressure,
      contactMajor: contact.major,
      contactMinor: contact.minor,
      orientationRad: orient
    });
  }
  const samples = finalizeSamples(raw);
  return { kind: 'swipe', releaseMs: samples[samples.length - 1].tMs, samples };
}

function axisCode(token: string): number | null {
  const named = AXIS_NAMES[token];
  if (named !== undefined) return named;
  if (/^[0-9a-fA-F]{4}$/.test(token)) return parseInt(token, 16);
  return null;
}

function isRejectedName(name: string): boolean {
  return /gpio|button|power|fingerprint|fp_|hall|keypad|vol_|accel|gyro|sensorhub|proximity|light sensor/.test(
    name.toLowerCase()
  );
}

export function parseTouchSensor(dump: string): TouchSensorProfile | null {
  const blocks = dump.split(/add device\s+\d+:\s*/i).slice(1);
  let best: TouchSensorProfile | null = null;
  let bestScore = 0;

  for (const block of blocks) {
    const lines = block.split(/\r?\n/).map((line) => line.trimEnd());
    const devicePath = (lines[0] ?? '').trim();
    if (!/^\/dev\/input\/event\d+$/.test(devicePath)) continue;
    const nameLine = lines.find((line) => /^\s*name:\s*/i.test(line));
    const name = nameLine ? nameLine.replace(/^\s*name:\s*/i, '').replace(/^"|"$/g, '').trim() : '';
    if (!name || isRejectedName(name)) continue;

    const axes: Record<number, AxisRange> = {};
    for (const line of lines) {
      const cleaned = line.replace(/^\s*(?:ABS|KEY|REL|MSC|SW|LED)\s*\([^)]*\):\s*/, '');
      const match = cleaned.match(
        /^\s*([A-Za-z0-9_]+)\s*:\s*value\s+-?\d+,\s*min\s+(-?\d+),\s*max\s+(-?\d+)/
      );
      if (!match) continue;
      const code = axisCode(match[1]);
      if (code === null) continue;
      axes[code] = { code, min: Number(match[2]), max: Number(match[3]) };
    }

    const xAxis = axes[ABS_MT_POSITION_X];
    const yAxis = axes[ABS_MT_POSITION_Y];
    if (!xAxis || !yAxis) continue;

    const trusted = TOUCH_NAME.test(name.toLowerCase());
    const hasPressure = axes[ABS_MT_PRESSURE] !== undefined || axes[ABS_PRESSURE] !== undefined;
    const profile: TouchSensorProfile = {
      devicePath,
      name,
      trusted,
      axes,
      hasSlot: axes[ABS_MT_SLOT] !== undefined,
      hasTrackingId: axes[ABS_MT_TRACKING_ID] !== undefined,
      hasPressure,
      hasTouchMajor: axes[ABS_MT_TOUCH_MAJOR] !== undefined,
      hasTouchMinor: axes[ABS_MT_TOUCH_MINOR] !== undefined,
      hasOrientation: axes[ABS_MT_ORIENTATION] !== undefined
    };

    let score = trusted ? 10 : 1;
    if (hasPressure) score += 5;
    if (profile.hasTouchMajor) score += 3;
    if (profile.hasTrackingId) score += 2;
    if (score > bestScore) {
      best = profile;
      bestScore = score;
    }
  }

  return best;
}

export function canInjectRaw(profile: TouchSensorProfile | null | undefined): boolean {
  return Boolean(profile?.trusted && (profile.hasPressure || profile.hasTouchMajor));
}

export function mapScreenToAxis(px: number, screenPx: number, axis: AxisRange): number {
  if (screenPx <= 0) return axis.min;
  const t = clamp(px / screenPx, 0, 1);
  return Math.round(axis.min + t * (axis.max - axis.min));
}

export function mapUnitToAxis(unit: number, axis: AxisRange): number {
  return Math.round(axis.min + clamp(unit, 0, 1) * (axis.max - axis.min));
}

export function mapOrientation(rad: number, axis: AxisRange): number {
  const n = clamp(rad / (Math.PI / 2), -1, 1);
  const mid = (axis.min + axis.max) / 2;
  const half = (axis.max - axis.min) / 2;
  return Math.round(mid + n * half);
}

function encodeInputEvent(type: number, code: number, value: number): Buffer {
  const buf = Buffer.alloc(INPUT_EVENT_BYTES);
  buf.writeUInt16LE(type, 16);
  buf.writeUInt16LE(code, 18);
  buf.writeInt32LE(value, 20);
  return buf;
}

function pushAxis(events: Buffer[], code: number, value: number, axis: AxisRange | undefined): void {
  if (!axis) return;
  events.push(encodeInputEvent(EV_ABS, code, clamp(Math.round(value), axis.min, axis.max)));
}

export function buildRawSlices(
  gesture: TouchGesture,
  profile: TouchSensorProfile,
  screen: TouchScreen,
  trackingId = 17
): RawSlice[] {
  const pressureAxis = profile.axes[ABS_MT_PRESSURE] ?? profile.axes[ABS_PRESSURE];
  const pressureCode = profile.axes[ABS_MT_PRESSURE] ? ABS_MT_PRESSURE : ABS_PRESSURE;
  let previous = 0;

  return gesture.samples.map((sample, index) => {
    const events: Buffer[] = [];
    const isDown = index === 0;
    const isUp = index === gesture.samples.length - 1;

    if (isDown && profile.hasSlot) {
      pushAxis(events, ABS_MT_SLOT, profile.axes[ABS_MT_SLOT].min, profile.axes[ABS_MT_SLOT]);
    }
    if (isDown && profile.hasTrackingId) {
      pushAxis(events, ABS_MT_TRACKING_ID, trackingId, profile.axes[ABS_MT_TRACKING_ID]);
    }

    if (!isUp) {
      pushAxis(
        events,
        ABS_MT_POSITION_X,
        mapScreenToAxis(sample.x, screen.width, profile.axes[ABS_MT_POSITION_X]),
        profile.axes[ABS_MT_POSITION_X]
      );
      pushAxis(
        events,
        ABS_MT_POSITION_Y,
        mapScreenToAxis(sample.y, screen.height, profile.axes[ABS_MT_POSITION_Y]),
        profile.axes[ABS_MT_POSITION_Y]
      );
      if (pressureAxis) {
        pushAxis(events, pressureCode, mapUnitToAxis(sample.pressure, pressureAxis), pressureAxis);
      }
      if (profile.hasTouchMajor) {
        pushAxis(
          events,
          ABS_MT_TOUCH_MAJOR,
          mapUnitToAxis(sample.contactMajor, profile.axes[ABS_MT_TOUCH_MAJOR]),
          profile.axes[ABS_MT_TOUCH_MAJOR]
        );
      }
      if (profile.hasTouchMinor) {
        pushAxis(
          events,
          ABS_MT_TOUCH_MINOR,
          mapUnitToAxis(sample.contactMinor, profile.axes[ABS_MT_TOUCH_MINOR]),
          profile.axes[ABS_MT_TOUCH_MINOR]
        );
      }
      if (profile.hasOrientation) {
        pushAxis(
          events,
          ABS_MT_ORIENTATION,
          mapOrientation(sample.orientationRad, profile.axes[ABS_MT_ORIENTATION]),
          profile.axes[ABS_MT_ORIENTATION]
        );
      }
      if (isDown) events.push(encodeInputEvent(EV_KEY, BTN_TOUCH, 1));
    } else {
      if (profile.hasTrackingId) {
        events.push(encodeInputEvent(EV_ABS, ABS_MT_TRACKING_ID, -1));
      }
      events.push(encodeInputEvent(EV_KEY, BTN_TOUCH, 0));
    }

    events.push(encodeInputEvent(EV_SYN, SYN_REPORT, 0));
    const delayBeforeMs = Math.max(0, sample.tMs - previous);
    previous = sample.tMs;
    return { delayBeforeMs: index === 0 ? 0 : delayBeforeMs, frame: Buffer.concat(events) };
  });
}

export function buildRawShellScript(slices: RawSlice[], devicePath: string): string {
  if (!/^\/dev\/input\/event\d+$/.test(devicePath)) {
    throw new Error('Caminho de sensor de toque inválido');
  }
  const lines: string[] = [];
  slices.forEach((slice, index) => {
    if (slice.delayBeforeMs > 0) lines.push(`sleep ${(slice.delayBeforeMs / 1000).toFixed(3)}`);
    const write = `printf '%s' '${slice.frame.toString('base64')}' | base64 -d > ${devicePath}`;
    lines.push(index === 0 ? `${write} || exit 1` : write);
  });
  return lines.join('; ');
}

export function buildMotionEventScript(gesture: TouchGesture): string {
  const down = gesture.samples[0];
  const up = gesture.samples[gesture.samples.length - 1];
  if (!down || !up) return '';
  if (gesture.kind === 'tap') {
    const x = Math.round(down.x);
    const y = Math.round(down.y);
    const hold = Math.max(0.048, gesture.releaseMs / 1000).toFixed(3);
    return [
      `input touchscreen motionevent DOWN ${x} ${y}`,
      `sleep ${hold}`,
      `input touchscreen motionevent UP ${x} ${y}`
    ].join('; ');
  }
  const lines: string[] = [];
  let previous = 0;
  for (const sample of gesture.samples) {
    const wait = Math.max(0, sample.tMs - previous);
    if (wait > 0 && lines.length > 0) lines.push(`sleep ${(wait / 1000).toFixed(3)}`);
    const action = sample.phase === 'down' ? 'DOWN' : sample.phase === 'up' ? 'UP' : 'MOVE';
    lines.push(
      `input touchscreen motionevent ${action} ${Math.round(sample.x)} ${Math.round(sample.y)}`
    );
    previous = sample.tMs;
  }
  return lines.join('; ');
}
