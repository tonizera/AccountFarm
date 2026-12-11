import crypto from 'node:crypto';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function normalizeBase32(secret) {
  return String(secret || '')
    .toUpperCase()
    .replace(/[\s\-_]/g, '')
    .replace(/=+$/, '');
}

export function isValidBase32Secret(secret, minLength = 16) {
  const clean = normalizeBase32(secret);
  if (clean.length < minLength) return false;
  return /^[A-Z2-7]+$/.test(clean);
}

export function base32Decode(secret) {
  const clean = normalizeBase32(secret);
  if (!clean || !/^[A-Z2-7]+$/.test(clean)) {
    throw new Error(`Chave 2FA Base32 inválida: "${secret}"`);
  }

  let bits = 0;
  let value = 0;
  const bytes = [];

  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }

  return Buffer.from(bytes);
}

/**
 * Gera código TOTP (RFC 6238 / Google Authenticator / 2fa.live) localmente.
 */
export function generateTotp(secret, options = {}) {
  const digits = options.digits ?? 6;
  const period = options.period ?? 30;
  const algorithm = options.algorithm ?? 'sha1';
  const timestampMs = options.timestampMs ?? Date.now();

  const key = base32Decode(secret);
  const epochSeconds = Math.floor(timestampMs / 1000);
  const counter = Math.floor(epochSeconds / period);
  const remainingSeconds = period - (epochSeconds % period);

  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter), 0);

  const hmac = crypto.createHmac(algorithm, key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);

  const otp = String(binary % 10 ** digits).padStart(digits, '0');
  return {
    code: otp,
    remainingSeconds,
    normalizedSecret: normalizeBase32(secret),
  };
}

/**
 * Tenta extrair uma chave secreta Base32 (16 a 64 chars, com ou sem espaços a cada 4 chars)
 * de um texto capturado da tela do Facebook.
 */
export function extractTotpSecretFromText(text) {
  if (!text) return null;

  // Padrão típico do Facebook/Meta: blocos de 4 chars Base32 separados por espaço (ex: "ABCD EFGH IJKL MNOP QRST UVWX YZ23 4567")
  const groupedMatch = text.match(/\b([A-Z2-7]{4}(?:[\s-][A-Z2-7]{4}){3,15})\b/);
  if (groupedMatch) {
    const clean = normalizeBase32(groupedMatch[1]);
    if (isValidBase32Secret(clean, 16)) return clean;
  }

  // Padrão contínuo (16 a 64 chars Base32 maiúsculos)
  const continuousMatches = text.match(/\b[A-Z2-7]{16,64}\b/g) || [];
  for (const candidate of continuousMatches) {
    // Evita palavras puramente de letras muito curtas que pareçam texto comum
    const hasDigitOrLong = /[2-7]/.test(candidate) || candidate.length >= 24;
    if (hasDigitOrLong && isValidBase32Secret(candidate, 16)) {
      return candidate;
    }
  }

  return null;
}
