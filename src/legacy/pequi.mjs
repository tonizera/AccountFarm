const DEFAULT_BASE_URL = 'https://painel.portalpequi.com';

export class PequiClient {
  constructor(options = {}) {
    this.baseUrl = (options.baseUrl || process.env.PEQUI_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.token = options.token || process.env.PEQUI_TOKEN || '';
    this.username = options.username || process.env.PEQUI_USERNAME || '';
    this.password = options.password || process.env.PEQUI_PASSWORD || '';
  }

  async _request(endpoint, { method = 'GET', body, auth = true } = {}) {
    const headers = {};
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (auth && this.token) {
      headers['Authorization'] = `Bearer ${this.token}`;
    }

    const res = await fetch(`${this.baseUrl}${endpoint}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(`Portal Pequi respondeu formato inesperado (HTTP ${res.status}): ${text.slice(0, 200)}`);
    }

    if (!res.ok || (data.status && data.status !== 'ok')) {
      const err = new Error(data.message || `Erro HTTP ${res.status} em ${endpoint}`);
      err.status = res.status;
      err.payload = data;
      throw err;
    }
    return data;
  }

  async login(username = this.username, password = this.password) {
    if (!username || !password) {
      throw new Error('Credenciais do Portal Pequi não configuradas. Rode "npm run setup".');
    }
    const data = await this._request('/api/auth/login', {
      method: 'POST',
      body: { username, password },
      auth: false,
    });
    this.token = data.token;
    this.username = data.username || username;
    this.password = password;
    return data;
  }

  async register(username, password) {
    const data = await this._request('/api/auth/register', {
      method: 'POST',
      body: { username, password },
      auth: false,
    });
    this.token = data.token;
    this.username = data.username || username;
    this.password = password;
    return data;
  }

  async ensureAuthenticated() {
    if (this.token) {
      try {
        await this.listMyEmails();
        return this.token;
      } catch (err) {
        if (err.status !== 401) throw err;
        this.token = '';
      }
    }
    await this.login();
    return this.token;
  }

  async createCustomEmail(localPart) {
    await this.ensureAuthenticated();
    const cleanLocal = String(localPart).toLowerCase().replace(/[^a-z0-9._-]/g, '');

    for (let attempt = 0; attempt < 3; attempt++) {
      const candidate = attempt === 0 ? cleanLocal : `${cleanLocal}${Math.floor(100 + Math.random() * 899)}`;
      try {
        const data = await this._request('/api/emails/create-custom', {
          method: 'POST',
          body: { localPart: candidate },
        });
        if (data.account?.email) {
          return {
            email: data.account.email,
            password: data.account.password || '',
          };
        }
      } catch (err) {
        if (attempt === 2) throw err;
      }
    }
    throw new Error('Não foi possível criar e-mail customizado no Portal Pequi.');
  }

  async listMyEmails() {
    const data = await this._request('/api/my-emails');
    return data.emails || [];
  }

  async getInbox(email, password = '') {
    await this.ensureAuthenticated();
    const qs = new URLSearchParams({ email, password: password || '' });
    const data = await this._request(`/api/inbox?${qs.toString()}`);
    return data.messages || [];
  }

  async getLive() {
    await this.ensureAuthenticated();
    const data = await this._request('/api/live');
    return data.messages || [];
  }

  /**
   * Aguarda chegar um código de verificação (4 a 8 dígitos) para o e-mail informado.
   */
  async waitForVerificationCode(email, password = '', options = {}) {
    const timeoutMs = options.timeoutMs ?? 90_000;
    const pollMs = options.pollMs ?? 4_000;
    const afterMs = options.afterMs ?? 0;
    const targetEmail = email.toLowerCase();
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      let messages = [];
      try {
        messages = await this.getInbox(email, password);
      } catch {
        // Fallback para /api/live caso /api/inbox falhe por senha vazia
        const live = await this.getLive();
        messages = live.filter((m) => String(m.to || '').toLowerCase().includes(targetEmail));
      }

      for (const m of messages) {
        const msgTime = m.date ? new Date(m.date).getTime() : Date.now();
        if (afterMs && msgTime + 30_000 < afterMs) continue;

        const code = extractVerificationCode(m);
        if (code) {
          return { code, message: m };
        }
      }

      await new Promise((r) => setTimeout(r, pollMs));
    }

    return null;
  }
}

export function extractVerificationCode(message) {
  if (!message) return null;
  if (message.code && /^\d{4,8}$/.test(String(message.code).trim())) {
    return String(message.code).trim();
  }
  const haystack = `${message.subject || ''}\n${message.body || ''}`;
  // Padrão Microsoft ("Código de segurança: 123456" / "Security code: 123456") ou genérico 4-8 dígitos
  const labeled = haystack.match(/(?:c[oó]digo|code|verifica[cç][aã]o|seguran[cç]a)[^\d]{0,30}(\d{4,8})\b/i);
  if (labeled) return labeled[1];

  const standalone = haystack.match(/\b(\d{6})\b/) || haystack.match(/\b(\d{4,8})\b/);
  return standalone ? standalone[1] : null;
}
