import fs from 'node:fs';
import path from 'node:path';
import type { ChallengePhase, HumanActionDecision } from '../../shared/types.js';
import { getScreenText, sleep, type UiNode } from './adb-client.js';
import {
  decidePressHoldResume,
  formatInputReport,
  formatOperatorTrace,
  OperatorTouchRecorder,
  holdUntilPressClears,
  pickPressHoldButton,
  type DeviceInputReport,
  type PressHoldMetric
} from './press-hold.js';

function appendPressHoldMetric(row: PressHoldMetric & { at?: string; x?: number; y?: number }): void {
  try {
    const dir = path.join(process.cwd(), 'debug', 'ph_metrics');
    fs.mkdirSync(dir, { recursive: true });
    const line = JSON.stringify({ at: new Date().toISOString(), ...row }) + '\n';
    fs.appendFileSync(path.join(dir, 'app_hold.jsonl'), line, 'utf8');
  } catch {
    // métrica não pode derrubar o fluxo
  }
}

export interface ChallengeUpdate {
  phase: ChallengePhase;
  detail: string;
  trace?: string;
}

export interface PressHoldDevice {
  dumpUiNodes(): Promise<{ xml: string; nodes: UiNode[] }>;
  probeInputReport(): Promise<DeviceInputReport>;
  watchInput(
    devicePath: string | null,
    onLine: (line: string) => void,
    signal: AbortSignal
  ): Promise<void>;
  pointerDown?(x: number, y: number): Promise<void>;
  pointerUp?(x: number, y: number): Promise<void>;
  /** Preferível: hold contínuo sem dump no meio. */
  pointerHold?(x: number, y: number, durationMs: number): Promise<void>;
}
export type PressHoldOutcome = 'resume' | 'skip' | 'stop';

/**
 * Segura o botão do Press & Hold e só então, se o texto continuar, chama o operador.
 * Não fecha navegador nem troca a rede.
 * Retoma quando o texto do desafio sai da tela.
 */
export async function runPressHoldResolution(ctx: {
  adb: PressHoldDevice;
  initialNodes?: UiNode[];
  signal?: AbortSignal;
  onLog?: (msg: string, level?: 'info' | 'warn' | 'error' | 'success') => void;
  onChallenge?: (event: ChallengeUpdate | null) => void;
  requestHumanAction: (req: {
    reason: string;
    instructions: string[];
  }) => Promise<HumanActionDecision>;
}): Promise<PressHoldOutcome> {
  const onLog = ctx.onLog ?? (() => {});
  const onChallenge = ctx.onChallenge ?? (() => {});

  onChallenge({
    phase: 'detected',
    detail: 'Press & Hold detectado na tela'
  });
  onLog('Press & Hold detectado.', 'warn');

  const canHold =
    (Boolean(ctx.adb.pointerHold) || (Boolean(ctx.adb.pointerDown) && Boolean(ctx.adb.pointerUp))) &&
    !ctx.signal?.aborted;

  if (canHold) {
    try {
      let point = ctx.initialNodes ? pickPressHoldButton(ctx.initialNodes) : null;
      if (!point) {
        const { nodes } = await ctx.adb.dumpUiNodes();
        point = pickPressHoldButton(nodes);
      }
      if (point) {
        onChallenge({
          phase: 'validating',
          detail: 'Segurando o botão até o Press & Hold passar'
        });
        onLog(
          `Segurando ${point.x},${point.y} em fatias contínuas (sem dump no meio) até as reticências.`,
          'info'
        );
        appendPressHoldMetric({ event: 'slice_start', heldMs: 0, x: point.x, y: point.y });

        const held = await holdUntilPressClears({
          holdFor: async (ms) => {
            onLog(`Hold contínuo ${(ms / 1000).toFixed(1)}s em ${point.x},${point.y}`, 'info');
            if (ctx.adb.pointerHold) {
              await ctx.adb.pointerHold(point.x, point.y, ms);
              return;
            }
            await ctx.adb.pointerDown!(point.x, point.y);
            try {
              await sleep(ms, ctx.signal);
            } finally {
              await ctx.adb.pointerUp!(point.x, point.y);
            }
          },
          readText: async () => {
            const dumped = await ctx.adb.dumpUiNodes();
            return getScreenText(dumped.nodes);
          },
          sleep: (ms) => sleep(ms, ctx.signal),
          signal: ctx.signal,
          onMetric: (row) => {
            appendPressHoldMetric({ ...row, x: point.x, y: point.y });
            if (row.event === 'slice_end') {
              onLog(
                `Métrica hold: fatia ${row.sliceMs}ms, total ${(row.heldMs / 1000).toFixed(1)}s, clear=${row.clear} | ${row.textPreview ?? ''}`,
                row.clear ? 'success' : 'info'
              );
            }
          }
        });
        if (held.status === 'aborted' || ctx.signal?.aborted) {
          onChallenge(null);
          onLog('Press & Hold encerrado: operação cancelada.', 'warn');
          return 'stop';
        }
        if (held.status === 'cleared') {
          onChallenge({
            phase: 'resumed',
            detail: 'Press & Hold passou (reticências / texto saiu)'
          });
          onLog(
            `Validação: desafio andou depois de ${(held.heldMs / 1000).toFixed(1)}s. Fluxo retomado.`,
            'success'
          );
          return 'resume';
        }
        onLog(
          `Pressione e segure continua depois de ${(held.heldMs / 1000).toFixed(1)}s. O fluxo passa para o operador.`,
          'warn'
        );
      } else {
        onLog('Botão do Press & Hold não apareceu na árvore. O fluxo passa para o operador.', 'warn');
      }
    } catch (err: unknown) {
      if (ctx.signal?.aborted) {
        onChallenge(null);
        return 'stop';
      }
      onLog(`Falha ao segurar o botão: ${(err as Error)?.message ?? err}`, 'warn');
    }
  }

  let report: DeviceInputReport | null = null;
  try {
    report = await ctx.adb.probeInputReport();
    onLog(formatInputReport(report), 'info');
    for (const limit of report.limitations) onLog(`Limitação do aparelho: ${limit}`, 'warn');
  } catch (err: unknown) {
    onLog(`Falha ao ler a camada de entrada: ${(err as Error)?.message ?? err}`, 'warn');
  }

  const instructions = [
    'Resolva o Press & Hold na tela do celular ou pelo scrcpy.',
    'O app só observa o toque. O navegador e a rede desta sessão ficam como estão.',
    'Clique em Continuar só quando a tela do desafio tiver saído. A barra encher não libera o fluxo.'
  ];

  while (!ctx.signal?.aborted) {
    onChallenge({
      phase: 'operator',
      detail: 'Operador no Press & Hold'
    });
    const recorder = new OperatorTouchRecorder();
    const watchAbort = new AbortController();
    const onAbort = () => watchAbort.abort();
    ctx.signal?.addEventListener('abort', onAbort, { once: true });
    const watchPromise = ctx.adb
      .watchInput(report?.touch?.devicePath ?? null, (line) => recorder.push(line), watchAbort.signal)
      .catch((err: unknown) => {
        onLog(`Leitura do toque interrompida: ${(err as Error)?.message ?? err}`, 'warn');
      });

    const decision = await ctx.requestHumanAction({
      reason: 'Press & Hold',
      instructions
    });
    watchAbort.abort();
    await watchPromise;
    ctx.signal?.removeEventListener('abort', onAbort);

    const summary = recorder.summarize();
    const trace = formatOperatorTrace(summary);
    onLog(trace, 'info');

    if (decision === 'stop' || ctx.signal?.aborted) {
      onChallenge(null);
      onLog('Press & Hold encerrado: operador parou o celular.', 'warn');
      return 'stop';
    }
    if (decision === 'skip') {
      onChallenge(null);
      onLog('Press & Hold encerrado: operador pulou a conta.', 'warn');
      return 'skip';
    }

    onChallenge({
      phase: 'validating',
      detail: 'Conferindo se o Press & Hold saiu da tela',
      trace
    });
    let screenText: string | null = null;
    try {
      const { nodes } = await ctx.adb.dumpUiNodes();
      screenText = getScreenText(nodes);
    } catch (err: unknown) {
      onLog(`Falha ao reler a tela depois do Press & Hold: ${(err as Error)?.message ?? err}`, 'error');
      screenText = null;
    }

    const next = decidePressHoldResume(decision, screenText);
    if (next === 'resume') {
      onChallenge({
        phase: 'resumed',
        detail: 'Press & Hold saiu da tela',
        trace
      });
      onLog('Validação: o texto do Press & Hold não está mais na tela. Fluxo retomado.', 'success');
      return 'resume';
    }

    onChallenge({
      phase: 'failed',
      detail: 'Press & Hold ainda na tela',
      trace
    });
    onLog(
      screenText === null
        ? 'Validação: a tela não pôde ser lida. O fluxo continua parado.'
        : 'Validação: o texto do Press & Hold continua na tela. O fluxo continua parado.',
      'warn'
    );
  }

  onChallenge(null);
  return 'stop';
}
