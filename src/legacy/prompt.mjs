import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';

export function beep(times = 2) {
  for (let i = 0; i < times; i++) {
    process.stdout.write('\x07');
  }
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function randomBetween(min, max) {
  return Math.floor(min + Math.random() * (max - min + 1));
}

export async function askLine(question) {
  const rl = readline.createInterface({ input, output });
  try {
    const answer = await rl.question(question);
    return answer.trim();
  } finally {
    rl.close();
  }
}

/**
 * Pausa explícita para intervenção humana (ex: CAPTCHA, verificação humana, checkpoint).
 * Nunca tenta burlar CAPTCHA — apenas notifica o operador e aguarda confirmação.
 */
export async function pauseForHuman(title, instructions = []) {
  beep(3);
  console.log('\n' + '!'.repeat(62));
  console.log(` [AÇÃO HUMANA NECESSÁRIA] ${title}`);
  for (const line of instructions) {
    console.log(`  - ${line}`);
  }
  console.log('  - Digite "pular" para avançar esta etapa ou "abortar" para cancelar esta conta.');
  console.log('!'.repeat(62));
  const resp = (await askLine('>> Resolva no Redmi e aperte ENTER para continuar: ')).toLowerCase();
  if (resp === 'abortar' || resp === 'cancelar' || resp === 'sair') {
    const err = new Error('Conta abortada pelo operador.');
    err.abortedByUser = true;
    throw err;
  }
  return resp === 'pular' ? 'skip' : 'continue';
}
