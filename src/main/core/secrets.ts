export interface SecretCipher {
  encrypt(plain: string): string;
  decrypt(stored: string): string;
}

const ENC_PREFIX = 'enc:v1:';
const PLAIN_PREFIX = 'plain:v1:';

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

/**
 * Envolve `safeStorage` do Electron para proteger senhas/tokens no banco SQLite local.
 * Em ambientes sem safeStorage (ex.: testes Vitest), mantém codificação reversível limpa.
 */
export function createSecretCipher(safeStorage?: SafeStorageLike | null): SecretCipher {
  const canEncrypt = Boolean(safeStorage && safeStorage.isEncryptionAvailable());

  return {
    encrypt(plain: string): string {
      if (!plain) return '';
      if (canEncrypt && safeStorage) {
        const buf = safeStorage.encryptString(plain);
        return `${ENC_PREFIX}${buf.toString('base64')}`;
      }
      return `${PLAIN_PREFIX}${Buffer.from(plain, 'utf8').toString('base64')}`;
    },

    decrypt(stored: string): string {
      if (!stored) return '';
      if (stored.startsWith(ENC_PREFIX)) {
        if (!canEncrypt || !safeStorage) return '';
        try {
          const buf = Buffer.from(stored.slice(ENC_PREFIX.length), 'base64');
          return safeStorage.decryptString(buf);
        } catch {
          return '';
        }
      }
      if (stored.startsWith(PLAIN_PREFIX)) {
        try {
          return Buffer.from(stored.slice(PLAIN_PREFIX.length), 'base64').toString('utf8');
        } catch {
          return '';
        }
      }
      return stored;
    }
  };
}
