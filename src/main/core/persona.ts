import crypto from 'node:crypto';

export interface PersonaData {
  firstName: string;
  lastName: string;
  fullName: string;
  gender: 'M' | 'F';
  genderLabelPt: string;
  age: number;
  birthDay: number;
  birthMonth: number;
  birthMonthNamePt: string;
  birthYear: number;
  birthDateIso: string;
  birthDateBr: string;
  outlookLocal: string;
  outlookEmail: string;
  outlookPassword: string;
  fbPassword: string;
  recoveryLocal: string;
}

const MALE_FIRST_NAMES = [
  'Lucas', 'Gabriel', 'Matheus', 'Rafael', 'Bruno', 'Felipe', 'Gustavo',
  'Thiago', 'Rodrigo', 'Eduardo', 'Henrique', 'Leonardo', 'Diego', 'Danilo',
  'Marcelo', 'Fernando', 'Pedro', 'Guilherme', 'Caio', 'Murilo', 'Renato',
  'Anderson', 'Leandro', 'Ricardo', 'Alexandre', 'Igor', 'Samuel', 'Daniel'
];

const FEMALE_FIRST_NAMES = [
  'Mariana', 'Camila', 'Juliana', 'Fernanda', 'Amanda', 'Beatriz', 'Larissa',
  'Carolina', 'Patrícia', 'Aline', 'Renata', 'Vanessa', 'Gabriela', 'Bianca',
  'Priscila', 'Tatiane', 'Natália', 'Daniela', 'Bruna', 'Isabela', 'Rafaela',
  'Leticia', 'Carla', 'Sabrina', 'Raquel', 'Cristiane', 'Simone', 'Paula'
];

const LAST_NAMES = [
  'Silva', 'Santos', 'Oliveira', 'Souza', 'Rodrigues', 'Ferreira', 'Alves',
  'Pereira', 'Lima', 'Gomes', 'Costa', 'Ribeiro', 'Martins', 'Carvalho',
  'Almeida', 'Lopes', 'Soares', 'Fernandes', 'Vieira', 'Barbosa', 'Rocha',
  'Dias', 'Nascimento', 'Andrade', 'Moreira', 'Nunes', 'Marques', 'Mendes',
  'Freitas', 'Cardoso', 'Ramos', 'Teixeira', 'Moura', 'Cavalcante', 'Campos'
];

const MONTHS_PT = [
  'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
  'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'
];

function randInt(min: number, max: number): number {
  return crypto.randomInt(min, max + 1);
}

function pick<T>(list: readonly T[]): T {
  return list[crypto.randomInt(0, list.length)];
}

export function stripAccents(str: string): string {
  return str.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

const MALE_SET = new Set(MALE_FIRST_NAMES.map((n) => stripAccents(n).toLowerCase()));
const FEMALE_SET = new Set(FEMALE_FIRST_NAMES.map((n) => stripAccents(n).toLowerCase()));

export function isKnownFirstName(firstName: string): boolean {
  const clean = stripAccents(String(firstName || '').trim().split(/\s+/)[0] || '').toLowerCase();
  return Boolean(clean) && (MALE_SET.has(clean) || FEMALE_SET.has(clean));
}

/**
 * Infere o gênero ('M' | 'F') pelo primeiro nome caso a conta antiga não tenha a coluna salva.
 */
export function inferGenderFromFirstName(firstName: string): 'M' | 'F' {
  const clean = stripAccents(String(firstName || '').trim().split(/\s+/)[0] || '').toLowerCase();
  if (!clean) return 'M';
  if (MALE_SET.has(clean)) return 'M';
  if (FEMALE_SET.has(clean)) return 'F';
  if (clean.endsWith('a') && clean !== 'luca') return 'F';
  return 'M';
}

export function generateStrongPassword(length = 12): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '@#!._';
  const all = upper + lower + digits + symbols;

  const chars = [
    pick([...upper]),
    pick([...upper]),
    pick([...lower]),
    pick([...lower]),
    pick([...digits]),
    pick([...digits]),
    pick([...symbols])
  ];

  while (chars.length < length) {
    chars.push(pick([...all]));
  }

  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

export function generatePersona(options?: {
  gender?: 'M' | 'F';
  minAge?: number;
  maxAge?: number;
}): PersonaData {
  const gender: 'M' | 'F' = options?.gender || (crypto.randomInt(0, 2) === 0 ? 'M' : 'F');
  const rawFirst = gender === 'M' ? pick(MALE_FIRST_NAMES) : pick(FEMALE_FIRST_NAMES);
  const rawLast1 = pick(LAST_NAMES);

  const firstName = stripAccents(rawFirst);
  const lastName = stripAccents(rawLast1);
  const fullName = `${firstName} ${lastName}`;

  const nowYear = new Date().getFullYear();
  const minAge = options?.minAge ?? 23;
  const maxAge = options?.maxAge ?? 43;
  const birthYear = randInt(nowYear - maxAge, nowYear - minAge);
  const birthMonth = randInt(1, 12);
  const maxDay = new Date(birthYear, birthMonth, 0).getDate();
  const birthDay = randInt(1, Math.min(maxDay, 28));
  const age = nowYear - birthYear;

  const suffix = String(randInt(100, 9999));
  const sep = pick(['.', '', '_'] as const);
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
    gender,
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
    fbPassword,
    recoveryLocal
  };
}
