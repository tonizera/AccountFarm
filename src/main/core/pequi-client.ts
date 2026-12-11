import { sleep } from './adb-client.js';

const DEFAULT_BASE_URL = 'https://painel.portalpequi.com';

export interface PequiMessage {
  to?: string;
  subject?: string;
  body?: string;
  code?: string;
  date?: string;
}

export interface PequiAuthResponse {
  token: string;
  username: string;
}

export interface PequiRecoveryAccount {
  email: string;
  password: string;
}

interface HttpError extends Error {
  status?: number;
  payload?: unknown;
}

export function extractVerificationCode(message: PequiMessage | null | undefined): string | null {
  if (!message) return null;
  if (message.code && /^\d{4,8}$/.test(String(message.code).trim())) {
    return String(message.code).trim();
  }
  const haystack = `${message.subject || ''}\n${message.body || ''}`;
  const labeled = haystack.match(
    /(?:c[oó]digo|code|verifica[cç][aã]o|seguran[cç]a)[^\d]{0,30}(\d{4,8})\b/i
  );
  if (labeled) return labeled[1];

  const standalone = haystack.match(/\b(\d{6})\b/) || haystack.match(/\b(\d{4,8})\b/);
  return standalone ? standalone[1] : null;
}

export class PequiClient {
  baseUrl: string;
  token: string;
  username: string;
  password: string;

  constructor(options?: {
    baseUrl?: string;
    token?: string;
    username?: string;
    password?: string;
  }) {
    this.baseUrl = (options?.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.token = options?.token || '';
    this.username = options?.username || '';
    this.password = options?.password || '';
  }

  private async request<T>(
    endpoint: string,
    opts?: { method?: string; body?: unknown; auth?: boolean }
  ): Promise<T> {
    const method = opts?.method ?? 'GET';
    const auth = opts?.auth ?? true;
    const headers: Record<string, string> = {};

    if (opts?.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (auth && this.token) {
      headers['Authorization'] = `Bearer ${this.token}`;
    }

    const res = await fetch(`${this.baseUrl}${endpoint}`, {
      method,
      headers,
      body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined
    });

    const text = await res.text();
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      throw new Error(
        `Portal Pequi respondeu formato inesperado (HTTP ${res.status}): ${text.slice(0, 200)}`
      );
    }

    if (!res.ok || (data.status && data.status !== 'ok')) {
      const err: HttpError = new Error(
        String(data.message || `Erro HTTP ${res.status} em ${endpoint}`)
      );
      err.status = res.status;
      err.payload = data;
      throw err;
    }

    return data as T;
  }

  async login(username = this.username, password = this.password): Promise<PequiAuthResponse> {
    if (!username || !password) {
      throw new Error('Configure usuário e senha do Portal Pequi na aba Configurações.');
    }
    const data = await this.request<PequiAuthResponse>('/api/auth/login', {
      method: 'POST',
      body: { username, password },
      auth: false
    });
    this.token = data.token;
    this.username = data.username || username;
    this.password = password;
    return data;
  }

  async register(username: string, password: string): Promise<PequiAuthResponse> {
    const data = await this.request<PequiAuthResponse>('/api/auth/register', {
      method: 'POST',
      body: { username, password },
      auth: false
    });
    this.token = data.token;
    this.username = data.username || username;
    this.password = password;
    return data;
  }

  async listMyEmails(): Promise<unknown[]> {
    const data = await this.request<{ emails?: unknown[] }>('/api/my-emails');
    return data.emails || [];
  }

  async ensureAuthenticated(): Promise<string> {
    if (this.token) {
      try {
        await this.listMyEmails();
        return this.token;
      } catch (err: unknown) {
        if ((err as HttpError).status !== 401) throw err;
        this.token = '';
      }
    }
    await this.login();
    return this.token;
  }

  private async requestAuthed<T>(
    endpoint: string,
    opts?: { method?: string; body?: unknown }
  ): Promise<T> {
    if (!this.token) {
      await this.login();
    }
    try {
      return await this.request<T>(endpoint, opts);
    } catch (err: unknown) {
      if ((err as HttpError).status === 401) {
        this.token = '';
        await this.login();
        return this.request<T>(endpoint, opts);
      }
      throw err;
    }
  }

  async createCustomEmail(localPart: string): Promise<PequiRecoveryAccount> {
    const cleanLocal = String(localPart)
      .toLowerCase()
      .replace(/[^a-z0-9._-]/g, '');

    for (let attempt = 0; attempt < 3; attempt++) {
      const candidate =
        attempt === 0 ? cleanLocal : `${cleanLocal}${Math.floor(100 + Math.random() * 899)}`;
      try {
        const data = await this.requestAuthed<{ account?: { email?: string; password?: string } }>(
          '/api/emails/create-custom',
          {
            method: 'POST',
            body: { localPart: candidate }
          }
        );
        if (data.account?.email) {
          return {
            email: data.account.email,
            password: data.account.password || ''
          };
        }
      } catch (err) {
        if (attempt === 2) throw err;
      }
    }
    throw new Error('Não foi possível criar e-mail de recuperação no Portal Pequi.');
  }

  async getInbox(email: string, password = ''): Promise<PequiMessage[]> {
    const qs = new URLSearchParams({ email, password: password || '' });
    const data = await this.requestAuthed<{ messages?: PequiMessage[] }>(`/api/inbox?${qs.toString()}`);
    return data.messages || [];
  }

  async getLive(): Promise<PequiMessage[]> {
    const data = await this.requestAuthed<{ messages?: PequiMessage[] }>('/api/live');
    return data.messages || [];
  }

  async waitForVerificationCode(
    email: string,
    password = '',
    options?: { timeoutMs?: number; pollMs?: number; afterMs?: number; signal?: AbortSignal }
  ): Promise<{ code: string; message: PequiMessage } | null> {
    const timeoutMs = options?.timeoutMs ?? 90_000;
    const pollMs = options?.pollMs ?? 3_500;
    const afterMs = options?.afterMs ?? 0;
    const targetEmail = email.toLowerCase();
    const deadline = Date.now() + timeoutMs;

    const startedAt = Date.now();
    let pollIdx = 0;

    while (Date.now() < deadline) {
      if (options?.signal?.aborted) {
        throw new Error('Operação cancelada');
      }
      pollIdx++;
      let messages: PequiMessage[] = [];
      // Consulta /api/live primeiro: sempre retorna em tempo real (~500ms) e evita acionar
      // o cache vazio (~54s) do /api/inbox quando consultado antes do e-mail chegar.
      try {
        const live = await this.getLive();
        messages = live.filter((m) => String(m.to || '').toLowerCase().includes(targetEmail));
      } catch {
        messages = [];
      }

      // Fallback para /api/inbox se ainda não apareceu no /api/live (após 12s ou se /api/live falhou)
      if (messages.length === 0 && (Date.now() - startedAt >= 12_000 || pollIdx % 4 === 0)) {
        try {
          messages = await this.getInbox(email, password);
        } catch {
          messages = [];
        }
      }

      for (const m of messages) {
        const msgTime = m.date ? new Date(m.date).getTime() : Date.now();
        if (afterMs && msgTime + 30_000 < afterMs) continue;

        const code = extractVerificationCode(m);
        if (code) {
          return { code, message: m };
        }
      }

      await sleep(pollMs, options?.signal);
    }

    return null;
  }
}
