import { describe, expect, it } from 'vitest';
import type { UiNode } from '../src/main/core/adb-client.js';
import {
  OperatorTouchRecorder,
  buildInputReport,
  classifyScreenChallenge,
  decidePressHoldResume,
  formatOperatorTrace,
  holdUntilPressClears,
  pickPressHoldButton,
  pressHoldClearSignal,
  pressHoldStillVisible
} from '../src/main/core/press-hold.js';
import { runPressHoldResolution } from '../src/main/core/press-hold-session.js';
import { parseTouchSensor } from '../src/main/core/touch-telemetry.js';

const NOTE9 = `
add device 3: /dev/input/event3
  name:     "NVTCapacitiveTouchScreen"
  events:
    ABS (0003): 002f  : value 0, min 0, max 9, fuzz 0, flat 0, resolution 0
                0030  : value 0, min 0, max 255, fuzz 0, flat 0, resolution 0
                0035  : value 0, min 0, max 1080, fuzz 0, flat 0, resolution 0
                0036  : value 0, min 0, max 2340, fuzz 0, flat 0, resolution 0
                0039  : value 0, min 0, max 65535, fuzz 0, flat 0, resolution 0
                003a  : value 0, min 0, max 1000, fuzz 0, flat 0, resolution 0
`;

function node(text: string): UiNode {
  return {
    text,
    contentDesc: '',
    resourceId: '',
    className: '',
    pkg: '',
    clickable: false,
    enabled: true,
    focused: false,
    password: false,
    checked: false,
    bounds: null
  };
}

const HOLD_TRACE = `
[   100.000000] EV_ABS       ABS_MT_TRACKING_ID   0000000a
[   100.000000] EV_ABS       ABS_MT_POSITION_X    0000021c
[   100.000000] EV_ABS       ABS_MT_POSITION_Y    00000400
[   100.000000] EV_ABS       ABS_MT_TOUCH_MAJOR   00000028
[   100.000000] EV_ABS       ABS_MT_PRESSURE      00000190
[   100.000000] EV_KEY       BTN_TOUCH            DOWN
[   100.000000] EV_SYN       SYN_REPORT           00000000
[   100.400000] EV_ABS       ABS_MT_POSITION_X    0000021e
[   100.400000] EV_ABS       ABS_MT_PRESSURE      00000210
[   100.400000] EV_ABS       ABS_MT_TOUCH_MAJOR   00000030
[   100.400000] EV_SYN       SYN_REPORT           00000000
[   101.200000] EV_ABS       ABS_MT_TRACKING_ID   ffffffff
[   101.200000] EV_KEY       BTN_TOUCH            UP
[   101.200000] EV_SYN       SYN_REPORT           00000000
`;

describe('Press & Hold', () => {
  it('separa o texto do desafio de tap, swipe e de outro captcha', () => {
    expect(classifyScreenChallenge('Pressione e segure o botão')).toBe('press_hold');
    expect(classifyScreenChallenge('Press and hold to verify')).toBe('press_hold');
    expect(classifyScreenChallenge('Prove que você não é um robô')).toBe('other_human');
    expect(classifyScreenChallenge('Criar conta gratuita')).toBeNull();
    expect(pressHoldStillVisible('mantenha pressionado')).toBe(true);
    expect(pressHoldStillVisible('Caixa de entrada')).toBe(false);
  });

  it('só libera o hold com dump confiável: reticências ou saída do desafio; dump vazio/título não conta', () => {
    expect(pressHoldClearSignal('')).toBe(false);
    expect(pressHoldClearSignal('Via')).toBe(false);
    expect(
      pressHoldClearSignal('Vamos provar que você é um ser humano\nbeatriz@outlook.com')
    ).toBe(false);
    expect(
      pressHoldClearSignal(
        'Vamos provar que você é um ser humano\nPressione e segure o botão.\nDesafio acessível'
      )
    ).toBe(false);
    expect(
      pressHoldClearSignal('Vamos provar que você é um ser humano\n...\nDesafio acessível')
    ).toBe(true);
    expect(
      pressHoldClearSignal('Vamos provar que você é um ser humano\n…\nDesafio acessível')
    ).toBe(true);
    expect(pressHoldClearSignal('Ajude a proteger sua conta\nAdicionar email')).toBe(true);
  });

  it('só retoma quando a tela lida não tem mais o texto do desafio', () => {
    expect(decidePressHoldResume('continue', 'Pressione e segure')).toBe('retry');
    expect(decidePressHoldResume('continue', null)).toBe('retry');
    expect(
      decidePressHoldResume('continue', 'Vamos provar que você é um ser humano\nemail@outlook.com')
    ).toBe('retry');
    expect(decidePressHoldResume('continue', 'Qual é o seu nome?')).toBe('resume');
    expect(
      decidePressHoldResume('continue', 'Vamos provar que você é um ser humano\n...\nDesafio acessível')
    ).toBe('resume');
    expect(decidePressHoldResume('skip', 'Qual é o seu nome?')).toBe('skip');
    expect(decidePressHoldResume('stop', null)).toBe('stop');
  });

  it('lê o gesto do operador no getevent e descreve hold, tap e swipe', () => {
    const hold = new OperatorTouchRecorder();
    for (const line of HOLD_TRACE.split(/\n/)) hold.push(line);
    const summary = hold.summarize();
    expect(summary.kind).toBe('hold');
    expect(summary.durationMs).toBe(1200);
    expect(summary.sampleCount).toBe(2);
    expect(summary.pressure).toEqual({ min: 0x190, max: 0x210 });
    expect(summary.contactMajor).toEqual({ min: 0x28, max: 0x30 });
    expect(summary.frequencyHz).toBeGreaterThan(0);
    expect(formatOperatorTrace(summary)).toContain('hold');

    const tap = new OperatorTouchRecorder();
    tap.push('[    10.000000] EV_ABS ABS_MT_TRACKING_ID 00000001');
    tap.push('[    10.000000] EV_ABS ABS_MT_POSITION_X 00000100');
    tap.push('[    10.000000] EV_ABS ABS_MT_POSITION_Y 00000200');
    tap.push('[    10.000000] EV_SYN SYN_REPORT 00000000');
    tap.push('[    10.080000] EV_ABS ABS_MT_TRACKING_ID ffffffff');
    tap.push('[    10.080000] EV_SYN SYN_REPORT 00000000');
    expect(tap.summarize().kind).toBe('tap');

    const swipe = new OperatorTouchRecorder();
    swipe.push('[    20.000000] 0003 0039 00000001');
    swipe.push('[    20.000000] 0003 0035 00000064');
    swipe.push('[    20.000000] 0003 0036 00000320');
    swipe.push('[    20.000000] 0000 0000 00000000');
    swipe.push('[    20.300000] 0003 0035 000001f4');
    swipe.push('[    20.300000] 0003 0036 0000012c');
    swipe.push('[    20.300000] 0000 0000 00000000');
    swipe.push('[    20.360000] 0003 0039 ffffffff');
    swipe.push('[    20.360000] 0000 0000 00000000');
    const swipeSummary = swipe.summarize();
    expect(swipeSummary.kind).toBe('swipe');
    expect(swipeSummary.pressure).toBeNull();
    expect(swipeSummary.contactMajor).toBeNull();
  });

  it('monta o relatório com o que o aparelho publicou', () => {
    const report = buildInputReport({
      touch: parseTouchSensor(NOTE9),
      pointerBits: 64,
      probeText: [
        '@@BITS',
        '64',
        '@@WRITE',
        '1',
        '@@INPUT',
        'input tap x y',
        'input motionevent DOWN x y',
        '@@SENSORS',
        'ICM20690 Accelerometer',
        ''
      ].join('\n')
    });
    expect(report.touch?.devicePath).toBe('/dev/input/event3');
    expect(report.rawWrite).toBe('denied');
    expect(report.motionEvent).toBe('present');
    expect(report.accelerometer).toBe(true);
    expect(report.gyroscope).toBe(false);
    expect(report.limitations.some((line) => line.includes('Escrita em /dev/input/event3'))).toBe(true);
    expect(report.limitations.some((line) => line.includes('Giroscópio'))).toBe(true);
    expect(report.limitations.some((line) => line.includes('pressão'))).toBe(false);
  });

  it('escolhe o botão de segurar e não o desafio acessível', () => {
    const point = pickPressHoldButton([
      {
        text: 'Pressione e segure o botão.',
        contentDesc: '',
        className: 'android.widget.TextView',
        enabled: true,
        bounds: { w: 482, h: 47, cx: 540, cy: 1385 }
      },
      {
        text: 'Desafio acessível',
        contentDesc: '',
        className: 'android.widget.Button',
        enabled: true,
        bounds: { w: 113, h: 113, cx: 218, cy: 1558 }
      },
      {
        text: 'Pressione e segure Desafio contra robôs',
        contentDesc: '',
        className: 'android.widget.Button',
        enabled: true,
        bounds: { w: 624, h: 113, cx: 606, cy: 1559 }
      }
    ]);
    expect(point).toEqual({ x: 606, y: 1559 });
  });

  it('segura em fatias contínuas sem ler no meio; só confere depois e aceita reticências', async () => {
    async function run(reads: Array<string | null>, slicesMs: number[]) {
      let t = 0;
      let holds = 0;
      const holdMsList: number[] = [];
      const seen: Array<string | null> = [];
      const result = await holdUntilPressClears({
        holdFor: async (ms) => {
          holds += 1;
          holdMsList.push(ms);
          t += ms;
        },
        readText: async () => {
          const next = reads[seen.length] ?? reads[reads.length - 1];
          seen.push(next);
          return next;
        },
        sleep: async (ms) => {
          t += ms;
        },
        now: () => t,
        slicesMs,
        settleMs: 100
      });
      return { result, holds, holdMsList, reads: seen.length, t };
    }

    const holdText =
      'Vamos provar que você é um ser humano\nPressione e segure o botão.\nDesafio acessível';
    const dotsText = 'Vamos provar que você é um ser humano\n...\nDesafio acessível';

    // 1ª fatia: dump ruim; 2ª: ainda hold; 3ª: reticências
    const flaky = await run(['', holdText, dotsText], [2000, 2000, 2000]);
    expect(flaky.result.status).toBe('cleared');
    expect(flaky.holds).toBe(3);
    expect(flaky.holdMsList).toEqual([2000, 2000, 2000]);
    expect(flaky.result.heldMs).toBeGreaterThanOrEqual(6000);

    // Passa na 1ª fatia longa (>8s) com reticências
    const longHold = await run([dotsText], [9000, 5000]);
    expect(longHold.result.status).toBe('cleared');
    expect(longHold.holds).toBe(1);
    expect(longHold.result.heldMs).toBeGreaterThanOrEqual(9000);

    const stuck = await run([holdText], [800, 800]);
    expect(stuck.result.status).toBe('timeout');
    expect(stuck.holds).toBe(2);
  });

  it('segura o botão e retoma quando o texto sai, sem chamar o operador', async () => {
    const screens = [
      'Pressione e segure Desafio contra robôs',
      'Ajude a proteger sua conta'
    ];
    let dumps = 0;
    const pointer: string[] = [];
    let asked = false;
    const outcome = await runPressHoldResolution({
      adb: {
        dumpUiNodes: async () => {
          const text = screens[Math.min(dumps, screens.length - 1)];
          dumps += 1;
          const button = text.startsWith('Pressione')
            ? {
                ...node(text),
                className: 'android.widget.Button',
                bounds: {
                  x1: 294,
                  y1: 1502,
                  x2: 918,
                  y2: 1615,
                  w: 624,
                  h: 113,
                  cx: 606,
                  cy: 1559
                }
              }
            : node(text);
          return { xml: '', nodes: [button] };
        },
        probeInputReport: async () => ({
          touch: null,
          pointerBits: 0,
          rawWrite: 'unknown' as const,
          motionEvent: 'unknown' as const,
          accelerometer: null,
          gyroscope: null,
          limitations: []
        }),
        watchInput: async () => {},
        pointerHold: async (x, y, ms) => {
          pointer.push(`hold ${x},${y} ${ms}`);
        }
      },
      requestHumanAction: async () => {
        asked = true;
        return 'continue';
      }
    });
    expect(outcome).toBe('resume');
    expect(pointer).toEqual(['hold 606,1559 12000']);
    expect(asked).toBe(false);
    expect(dumps).toBe(2);
  });

  it('não retoma enquanto o texto segue na tela e não mexe em outra sessão', async () => {
    const screens = ['Pressione e segure para confirmar', 'Criar uma senha'];
    let dumps = 0;
    const phases: Array<string | null> = [];
    const watches: string[] = [];
    const outcome = await runPressHoldResolution({
      adb: {
        dumpUiNodes: async () => {
          const text = screens[Math.min(dumps, screens.length - 1)];
          dumps += 1;
          return { xml: '', nodes: [node(text)] };
        },
        probeInputReport: async () => ({
          touch: parseTouchSensor(NOTE9),
          pointerBits: 64,
          rawWrite: 'denied',
          motionEvent: 'present',
          accelerometer: true,
          gyroscope: false,
          limitations: ['Escrita em /dev/input/event3 negada para o shell.']
        }),
        watchInput: async (devicePath, onLine, signal) => {
          watches.push(devicePath ?? '');
          for (const line of HOLD_TRACE.split(/\n/)) onLine(line);
          await new Promise<void>((resolve) => {
            if (signal.aborted) {
              resolve();
              return;
            }
            signal.addEventListener('abort', () => resolve(), { once: true });
          });
        }
      },
      onChallenge: (event) => phases.push(event?.phase ?? null),
      requestHumanAction: async () => 'continue'
    });

    expect(outcome).toBe('resume');
    expect(dumps).toBe(2);
    expect(watches).toEqual(['/dev/input/event3', '/dev/input/event3']);
    expect(phases).toContain('detected');
    expect(phases).toContain('operator');
    expect(phases).toContain('failed');
    expect(phases).toContain('validating');
    expect(phases.at(-1)).toBe('resumed');
  });

  it('pula sem tratar a barra como validação', async () => {
    let dumps = 0;
    const outcome = await runPressHoldResolution({
      adb: {
        dumpUiNodes: async () => {
          dumps += 1;
          return { xml: '', nodes: [node('Pressione e segure')] };
        },
        probeInputReport: async () => ({
          touch: null,
          pointerBits: 0,
          rawWrite: 'unknown',
          motionEvent: 'unknown',
          accelerometer: null,
          gyroscope: null,
          limitations: []
        }),
        watchInput: async (_devicePath, _onLine, signal) => {
          await new Promise<void>((resolve) => {
            if (signal.aborted) {
              resolve();
              return;
            }
            signal.addEventListener('abort', () => resolve(), { once: true });
          });
        }
      },
      requestHumanAction: async () => 'skip'
    });
    expect(outcome).toBe('skip');
    expect(dumps).toBe(0);
  });

  it('reconfere após 1,6s quando o fim da 1ª fatia está em transição (título sem Pressione e segure) e evita 2ª fatia à toa', async () => {
    let t = 0;
    let holds = 0;
    const reads = [
      'Informações do site Vamos provar que você é um ser humano Recarregar Microsoft Ajuda e comentários Termos de uso',
      'Ajude a proteger sua conta Adicionar email'
    ];
    let readIdx = 0;
    const res = await holdUntilPressClears({
      holdFor: async (ms) => {
        holds += 1;
        t += ms;
      },
      readText: async () => reads[Math.min(readIdx++, reads.length - 1)],
      sleep: async (ms) => {
        t += ms;
      },
      now: () => t,
      slicesMs: [12_000, 10_000],
      settleMs: 500
    });
    expect(res.status).toBe('cleared');
    expect(holds).toBe(1);
    expect(readIdx).toBe(2);
    expect(t).toBe(14_100);
  });

  it('reaproveita initialNodes em runPressHoldResolution sem dump duplicado antes do hold', async () => {
    let dumps = 0;
    const initialNodes: UiNode[] = [
      {
        ...node('Pressione e segure Desafio contra robôs'),
        className: 'android.widget.Button',
        bounds: { x1: 294, y1: 1502, x2: 918, y2: 1615, w: 624, h: 113, cx: 606, cy: 1559 }
      }
    ];
    const outcome = await runPressHoldResolution({
      adb: {
        dumpUiNodes: async () => {
          dumps += 1;
          return { xml: '', nodes: [node('Ajude a proteger sua conta')] };
        },
        probeInputReport: async () => ({
          touch: null,
          pointerBits: 0,
          rawWrite: 'unknown',
          motionEvent: 'unknown',
          accelerometer: null,
          gyroscope: null,
          limitations: []
        }),
        watchInput: async () => {},
        pointerHold: async () => {}
      },
      initialNodes,
      requestHumanAction: async () => 'stop'
    });
    expect(outcome).toBe('resume');
    expect(dumps).toBe(1);
  });
});
