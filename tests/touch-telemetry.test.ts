import { describe, expect, it } from 'vitest';
import {
  ABS_MT_POSITION_X,
  ABS_MT_PRESSURE,
  ABS_MT_TOUCH_MAJOR,
  ABS_MT_TRACKING_ID,
  buildMotionEventScript,
  buildRawShellScript,
  buildRawSlices,
  canInjectRaw,
  contactAt,
  generateSwipe,
  generateTap,
  mapOrientation,
  mapScreenToAxis,
  parseTouchSensor,
  pressureAt,
  rngFromSeed,
  type TouchSensorProfile
} from '../src/main/core/touch-telemetry.js';

const GETEVENT = `
add device 1: /dev/input/event1
  name:     "gpio-keys"
  events:
    KEY (0001): KEY_POWER
add device 2: /dev/input/event2
  name:     "fts_ts"
  events:
    KEY (0001): BTN_TOUCH
    ABS (0003): ABS_MT_SLOT          : value 0, min 0, max 9, fuzz 0, flat 0, resolution 0
                ABS_MT_TOUCH_MAJOR   : value 0, min 0, max 255, fuzz 0, flat 0, resolution 0
                ABS_MT_TOUCH_MINOR   : value 0, min 0, max 255, fuzz 0, flat 0, resolution 0
                ABS_MT_ORIENTATION   : value 0, min -90, max 90, fuzz 0, flat 0, resolution 0
                ABS_MT_POSITION_X    : value 0, min 0, max 10799, fuzz 0, flat 0, resolution 0
                ABS_MT_POSITION_Y    : value 0, min 0, max 23999, fuzz 0, flat 0, resolution 0
                ABS_MT_TRACKING_ID   : value 0, min 0, max 65535, fuzz 0, flat 0, resolution 0
                ABS_MT_PRESSURE      : value 0, min 0, max 255, fuzz 0, flat 0, resolution 0
add device 3: /dev/input/event4
  name:     "fingerprint"
  events:
    ABS (0003): ABS_MT_POSITION_X    : value 0, min 0, max 255, fuzz 0, flat 0, resolution 0
                ABS_MT_POSITION_Y    : value 0, min 0, max 255, fuzz 0, flat 0, resolution 0
                ABS_MT_PRESSURE      : value 0, min 0, max 255, fuzz 0, flat 0, resolution 0
`;

function readEvents(frame: Buffer): { type: number; code: number; value: number }[] {
  const events = [];
  for (let offset = 0; offset + 24 <= frame.length; offset += 24) {
    events.push({
      type: frame.readUInt16LE(offset + 16),
      code: frame.readUInt16LE(offset + 18),
      value: frame.readInt32LE(offset + 20)
    });
  }
  return events;
}

describe('telemetria do toque', () => {
  it('monta toque com soltura, pressão, raio e microvariação', () => {
    const tap = generateTap({ x: 500, y: 1000, jitter: 6, rng: rngFromSeed(3) });
    const again = generateTap({ x: 500, y: 1000, jitter: 6, rng: rngFromSeed(3) });
    expect(again).toEqual(tap);

    expect(tap.kind).toBe('tap');
    expect(tap.samples[0].phase).toBe('down');
    expect(tap.samples.at(-1)?.phase).toBe('up');
    expect(tap.samples.at(-1)?.tMs).toBe(tap.releaseMs);
    expect(tap.releaseMs).toBeGreaterThanOrEqual(48);
    expect(tap.releaseMs).toBeLessThanOrEqual(210);
    expect(tap.samples.at(-1)?.pressure).toBe(0);
    expect(tap.samples.at(-1)?.contactMajor).toBe(0);

    const held = tap.samples.filter((sample) => sample.phase !== 'up');
    const peak = held.reduce((best, sample) => (sample.pressure > best.pressure ? sample : best));
    const low = held.reduce((best, sample) => (sample.pressure < best.pressure ? sample : best));
    expect(peak.pressure).toBeGreaterThan(tap.samples[0].pressure);
    expect(peak.contactMajor).toBeGreaterThan(low.contactMajor);
    expect(peak.contactMinor).toBeLessThanOrEqual(peak.contactMajor);

    const xs = new Set(tap.samples.map((sample) => Math.round(sample.x)));
    const ys = new Set(tap.samples.map((sample) => Math.round(sample.y)));
    expect(xs.size + ys.size).toBeGreaterThan(2);
    for (const sample of tap.samples) {
      expect(Math.abs(sample.x - 500)).toBeLessThanOrEqual(6);
      expect(Math.abs(sample.y - 1000)).toBeLessThanOrEqual(6);
      expect(sample.tMs).toBeGreaterThanOrEqual(0);
    }
    for (let i = 1; i < tap.samples.length; i++) {
      expect(tap.samples[i].tMs).toBeGreaterThan(tap.samples[i - 1].tMs);
    }
  });

  it('arrasta com arco e termina no alvo, perto da duração pedida', () => {
    const swipe = generateSwipe({
      x1: 100,
      y1: 800,
      x2: 140,
      y2: 220,
      durationMs: 300,
      rng: rngFromSeed(4)
    });
    const last = swipe.samples.at(-1)!;
    expect(swipe.kind).toBe('swipe');
    expect(swipe.samples[0].x).toBeCloseTo(100, 5);
    expect(swipe.samples[0].y).toBeCloseTo(800, 5);
    expect(last.x).toBeCloseTo(140, 5);
    expect(last.y).toBeCloseTo(220, 5);
    expect(last.pressure).toBe(0);
    expect(swipe.releaseMs).toBeGreaterThan(270);
    expect(swipe.releaseMs).toBeLessThan(340);

    const dx = 40;
    const dy = -580;
    const len = Math.hypot(dx, dy);
    const off = swipe.samples.filter((sample) => sample.phase === 'move').map((sample) => {
      const px = sample.x - 100;
      const py = sample.y - 800;
      return Math.abs(px * dy - py * dx) / len;
    });
    expect(Math.max(...off)).toBeGreaterThan(3);
  });

  it('curva de pressão sobe e o raio acompanha', () => {
    expect(pressureAt(0, 0.2, 0.7)).toBeCloseTo(0.2, 5);
    expect(pressureAt(0.4, 0.2, 0.7)).toBeGreaterThan(pressureAt(0.05, 0.2, 0.7));
    expect(pressureAt(1, 0.2, 0.7)).toBe(0);
    const soft = contactAt(0.2, 0.4, 0.8);
    const hard = contactAt(0.8, 0.4, 0.8);
    expect(hard.major).toBeGreaterThan(soft.major);
    expect(hard.minor).toBeLessThanOrEqual(hard.major);
    expect(contactAt(0, 0.4, 0.8)).toEqual({ major: 0, minor: 0 });
  });

  it('lê o sensor de toque e ignora gpio e digital', () => {
    const profile = parseTouchSensor(GETEVENT);
    expect(profile?.devicePath).toBe('/dev/input/event2');
    expect(profile?.name).toBe('fts_ts');
    expect(profile?.trusted).toBe(true);
    expect(profile?.hasPressure).toBe(true);
    expect(profile?.hasTouchMajor).toBe(true);
    expect(profile?.axes[ABS_MT_POSITION_X].max).toBe(10799);
    expect(canInjectRaw(profile)).toBe(true);

    const hex = parseTouchSensor(`
add device 1: /dev/input/event6
  name:     "nvt-ts"
  events:
    ABS (0003): 0035  : value 0, min 0, max 1080, fuzz 0, flat 0, resolution 0
                0036  : value 0, min 0, max 2400, fuzz 0, flat 0, resolution 0
                0030  : value 0, min 0, max 255, fuzz 0, flat 0, resolution 0
                003a  : value 0, min 0, max 255, fuzz 0, flat 0, resolution 0
`);
    expect(hex?.devicePath).toBe('/dev/input/event6');
    expect(hex?.axes[ABS_MT_TOUCH_MAJOR].max).toBe(255);
    expect(hex?.hasPressure).toBe(true);

    expect(parseTouchSensor('add device 1: /dev/input/event1\n  name: "gpio-keys"\n')).toBeNull();
    expect(canInjectRaw(null)).toBe(false);
  });

  it('reconhece o painel Novatek do Redmi Note 9', () => {
    const profile = parseTouchSensor(`
add device 1: /dev/input/event5
  name:     "uinput-fpc"
  events:
    ABS (0003): 0002  : value 0, min 0, max 255, fuzz 0, flat 0, resolution 0
add device 3: /dev/input/event3
  name:     "NVTCapacitiveTouchScreen"
  events:
    ABS (0003): 002f  : value 0, min 0, max 9, fuzz 0, flat 0, resolution 0
                0030  : value 0, min 0, max 255, fuzz 0, flat 0, resolution 0
                0035  : value 0, min 0, max 1080, fuzz 0, flat 0, resolution 0
                0036  : value 0, min 0, max 2340, fuzz 0, flat 0, resolution 0
                0039  : value 0, min 0, max 65535, fuzz 0, flat 0, resolution 0
                003a  : value 0, min 0, max 1000, fuzz 0, flat 0, resolution 0
add device 4: /dev/input/event4
  name:     "fpc_irq@fingerprint"
  events:
    KEY (0001): 0074
`);
    expect(profile?.devicePath).toBe('/dev/input/event3');
    expect(profile?.trusted).toBe(true);
    expect(profile?.hasSlot).toBe(true);
    expect(profile?.hasTouchMinor).toBe(false);
    expect(profile?.hasOrientation).toBe(false);
    expect(profile?.axes[ABS_MT_PRESSURE].max).toBe(1000);
    expect(canInjectRaw(profile)).toBe(true);
  });

  it('grava pressão e raio no frame cru e solta o dedo no fim', () => {
    const profile = parseTouchSensor(GETEVENT) as TouchSensorProfile;
    const gesture = generateTap({
      x: 540,
      y: 1200,
      jitter: 4,
      screen: { width: 1080, height: 2400 },
      rng: rngFromSeed(8)
    });
    const slices = buildRawSlices(gesture, profile, { width: 1080, height: 2400 }, 17);
    expect(slices[0].delayBeforeMs).toBe(0);
    expect(slices[1].delayBeforeMs).toBeGreaterThan(0);

    const down = readEvents(slices[0].frame);
    expect(down.some((event) => event.code === ABS_MT_POSITION_X && event.value === mapScreenToAxis(gesture.samples[0].x, 1080, profile.axes[ABS_MT_POSITION_X]))).toBe(true);
    const pressure = down.find((event) => event.code === ABS_MT_PRESSURE);
    const major = down.find((event) => event.code === ABS_MT_TOUCH_MAJOR);
    expect(pressure?.value).toBeGreaterThan(0);
    expect(pressure?.value).toBeLessThanOrEqual(255);
    expect(major?.value).toBeGreaterThan(0);
    expect(down.some((event) => event.type === 1 && event.code === 330 && event.value === 1)).toBe(true);
    expect(down.at(-1)).toMatchObject({ type: 0, code: 0, value: 0 });
    expect(slices[0].frame.length % 24).toBe(0);

    const up = readEvents(slices.at(-1)!.frame);
    expect(up.some((event) => event.code === ABS_MT_TRACKING_ID && event.value === -1)).toBe(true);
    expect(up.some((event) => event.type === 1 && event.code === 330 && event.value === 0)).toBe(true);

    const script = buildRawShellScript(slices, profile.devicePath);
    expect(script.startsWith("printf '%s' '")).toBe(true);
    expect(script).toContain('|| exit 1');
    expect(script).toContain('base64 -d > /dev/input/event2');
    expect(script).not.toContain('event1');
    expect(() => buildRawShellScript(slices, '/dev/input/event2; rm -rf /')).toThrow();
  });

  it('toque no motionevent é DOWN e UP no mesmo ponto, sem MOVE', () => {
    const tap = generateTap({ x: 200, y: 400, jitter: 5, rng: rngFromSeed(2) });
    const x = Math.round(tap.samples[0].x);
    const y = Math.round(tap.samples[0].y);
    const hold = Math.max(0.048, tap.releaseMs / 1000).toFixed(3);
    const script = buildMotionEventScript(tap);
    expect(script).toBe(
      `input touchscreen motionevent DOWN ${x} ${y}; sleep ${hold}; input touchscreen motionevent UP ${x} ${y}`
    );
    expect(script).not.toContain('MOVE');
  });

  it('deslize no motionevent mantém o trajeto e a soltura', () => {
    const swipe = generateSwipe({
      x1: 100,
      y1: 800,
      x2: 100,
      y2: 400,
      durationMs: 320,
      rng: rngFromSeed(4)
    });
    const script = buildMotionEventScript(swipe);
    expect(script.startsWith('input touchscreen motionevent DOWN ')).toBe(true);
    expect(script).toContain('motionevent MOVE ');
    expect(script).toContain('motionevent UP ');
    const sleeps = [...script.matchAll(/sleep (\d+\.\d+)/g)].map((match) => Number(match[1]));
    const totalMs = sleeps.reduce((sum, sec) => sum + sec, 0) * 1000;
    expect(totalMs).toBeGreaterThan(swipe.releaseMs - swipe.samples.length);
    expect(totalMs).toBeLessThan(swipe.releaseMs + 5);
  });

  it('mapeia pixel e orientação para a escala do sensor', () => {
    expect(mapScreenToAxis(540, 1080, { code: 53, min: 0, max: 10799 })).toBe(5400);
    expect(mapScreenToAxis(0, 1080, { code: 53, min: 0, max: 10799 })).toBe(0);
    expect(mapOrientation(0, { code: 52, min: -90, max: 90 })).toBe(0);
    expect(mapOrientation(Math.PI / 2, { code: 52, min: -90, max: 90 })).toBe(90);
    expect(mapOrientation(-Math.PI / 2, { code: 52, min: -90, max: 90 })).toBe(-90);
  });
});
