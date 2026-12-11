import crypto from 'node:crypto';

const MALE_FIRST_NAMES = [
  'Lucas', 'Gabriel', 'Matheus', 'Rafael', 'Bruno', 'Felipe', 'Gustavo',
  'Thiago', 'Rodrigo', 'Eduardo', 'Henrique', 'Leonardo', 'Diego', 'Danilo',
  'Marcelo', 'Fernando', 'Pedro', 'Guilherme', 'Caio', 'Murilo', 'Renato',
  'Anderson', 'Leandro', 'Ricardo', 'Alexandre', 'Igor', 'Samuel', 'Daniel',
];

const FEMALE_FIRST_NAMES = [
  'Mariana', 'Camila', 'Juliana', 'Fernanda', 'Amanda', 'Beatriz', 'Larissa',
  'Carolina', 'Patrícia', 'Aline', 'Renata', 'Vanessa', 'Gabriela', 'Bianca',
  'Priscila', 'Tatiane', 'Natália', 'Daniela', 'Bruna', 'Isabela', 'Rafaela',
  'Leticia', 'Carla', 'Sabrina', 'Raquel', 'Cristiane', 'Simone', 'Paula',
];

const LAST_NAMES = [
  'Silva', 'Santos', 'Oliveira', 'Souza', 'Rodrigues', 'Ferreira', 'Alves',
  'Pereira', 'Lima', 'Gomes', 'Costa', 'Ribeiro', 'Martins', 'Carvalho',
  'Almeida', 'Lopes', 'Soares', 'Fernandes', 'Vieira', 'Barbosa', 'Rocha',
  'Dias', 'Nascimento', 'Andrade', 'Moreira', 'Nunes', 'Marques', 'Mendes',
  'Freitas', 'Cardoso', 'Ramos', 'Teixeira', 'Moura', 'Cavalcante', 'Campos',
];

const MONTHS_PT = [
  'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
  'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro',
];

function randInt(min, max) {
  return crypto.randomInt(min, max + 1);
}

function pick(list) {
  return list[crypto.randomInt(0, list.length)];
}

export function stripAccents(str) {
  return str.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

/**
 * Gera senha forte compatível com Microsoft/Facebook e segura para digitação via ADB `input text`.
 */
export function generateStrongPassword(length = 12) {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '@#!._';
  const all = upper + lower + digits + symbols;

  const chars = [
    pick(upper),
    pick(upper),
    pick(lower),
    pick(lower),
    pick(digits),
    pick(digits),
    pick(symbols),
  ];

  while (chars.length < length) {
    chars.push(pick(all));
  }

  // Fisher-Yates
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

export function generatePersona(options = {}) {
  const gender = options.gender || (crypto.randomInt(0, 2) === 0 ? 'M' : 'F');
  const rawFirst = gender === 'M' ? pick(MALE_FIRST_NAMES) : pick(FEMALE_FIRST_NAMES);
  const rawLast1 = pick(LAST_NAMES);
  let rawLast2 = pick(LAST_NAMES);
  while (rawLast2 === rawLast1) {
    rawLast2 = pick(LAST_NAMES);
  }

  // Versão ASCII limpa para evitar problemas de acentuação em `adb shell input text`
  const firstName = stripAccents(rawFirst);
  const lastName = stripAccents(rawLast1);
  const fullName = `${firstName} ${lastName}`;

  const nowYear = new Date().getFullYear();
  const minAge = options.minAge ?? 23;
  const maxAge = options.maxAge ?? 43;
  const birthYear = randInt(nowYear - maxAge, nowYear - minAge);
  const birthMonth = randInt(1, 12);
  const maxDay = new Date(birthYear, birthMonth, 0).getDate();
  const birthDay = randInt(1, Math.min(maxDay, 28));
  const age = nowYear - birthYear;

  const suffix = String(randInt(100, 9999));
  const sep = pick(['.', '', '_']);
  const baseUser = `${firstName.toLowerCase()}${sep}${lastName.toLowerCase()}${suffix}`;
  const outlookLocal = baseUser.replace(/[^a-z0-9._]/g, '').slice(0, 28);
  const outlookEmail = `${outlookLocal}@outlook.com`;
  const recoveryLocal = `${firstName.toLowerCase()}${lastName.toLowerCase().slice(0, 4)}${randInt(1000, 9999)}`;

  const outlookPassword = generateStrongPassword(12);
  const fbPassword = generateStrongPassword(12);

  return {
    firstName,
    lastName,
    fullName,
    gender, // 'M' | 'F'
    genderLabelPt: gender === 'M' ? 'Masculino' : 'Feminino',
    age,
    birthDay,
    birthMonth,
    birthMonthNamePt: MONTHS_PT[birthMonth - 1],
    birthYear,
    birthDateIso: `${birthYear}-${String(birthMonth).padStart(2, '0')}-${String(birthDay).padStart(2, '0')}`,
    birthDateBr: `${String(birthDay).padStart(2, '0')}/${String(birthMonth).padStart(2, '0')}/${birthYear}`,
    outlookLocal,
    outlookEmail,
    outlookPassword,
    recoveryLocal,
    fbPassword,
  };
}
