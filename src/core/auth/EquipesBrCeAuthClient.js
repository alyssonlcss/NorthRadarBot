/**
 * EquipesBrCeAuthClient
 *
 * Gerencia autenticação dedicada da API EquipesBrCE via POST /api/auth/login,
 * com cache em memória respeitando a expiração do JWT e coalescing de chamadas concorrentes.
 */
const EXPIRY_MARGIN_MS = 5 * 60 * 1000;

class EquipesBrCeAuthClient {
  constructor(configStore) {
    this._store = configStore;
    this._baseUrl = (process.env.EQUIPESBRCE_API || process.env.EQUIPESBRCE_API_URL || '').replace(/\/$/, '');
    this._name = (process.env.EQUIPESBRCE_NAME || '').trim();
    this._br = (process.env.EQUIPESBRCE_BR || '').trim();
    this._profiles = (process.env.EQUIPESBRCE_PROFILES || 'GERENCIAL')
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);
    this._token = null;
    this._expiresAtMs = 0;
    this._authPromise = null;
  }

  _log(level, msg) {
    if (this._store && typeof this._store.addLog === 'function') {
      this._store.addLog(level, msg);
    }
    console.log(`[EquipesBrCeAuth] [${level}] ${msg}`);
  }

  isConfigured() {
    return Boolean(this._baseUrl && this._name && this._br);
  }

  getToken() {
    return this._token;
  }

  isTokenValid() {
    if (!this._token) return false;
    if (!this._expiresAtMs) return true;
    return Date.now() < (this._expiresAtMs - EXPIRY_MARGIN_MS);
  }

  async ensureToken() {
    if (this.isTokenValid()) return this._token;
    return this.reAuthenticate();
  }

  async reAuthenticate() {
    if (this._authPromise) {
      return this._authPromise;
    }

    this._authPromise = this._login().finally(() => {
      this._authPromise = null;
    });

    return this._authPromise;
  }

  async _login() {
    if (!this._baseUrl) {
      throw new Error('Variável obrigatória ausente no .env: EQUIPESBRCE_API.');
    }
    if (!this._name || !this._br) {
      throw new Error('Variáveis obrigatórias ausentes no .env: EQUIPESBRCE_NAME e EQUIPESBRCE_BR.');
    }

    const url = `${this._baseUrl}/api/auth/login`;
    this._log('AUTH', `🔑 [EquipesBrCE Auth] Autenticando em ${url}...`);

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: '*/*',
        Origin: this._baseUrl,
        Referer: `${this._baseUrl}/login`
      },
      body: JSON.stringify({
        name: this._name,
        br: this._br,
        profiles: this._profiles.length > 0 ? this._profiles : ['GERENCIAL']
      })
    });

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      throw new Error(`EquipesBrCE login falhou: HTTP ${response.status} ${response.statusText} — ${body.substring(0, 200)}`);
    }

    const data = await response.json();
    const token = data && typeof data.token === 'string' ? data.token.trim() : '';
    if (!token) {
      throw new Error('EquipesBrCE login não retornou token válido.');
    }

    this._token = token;
    this._expiresAtMs = this._extractExpiryMs(token);
    this._log('SUCCESS', '✅ [EquipesBrCE Auth] Token obtido com sucesso.');
    return this._token;
  }

  _extractExpiryMs(jwt) {
    try {
      const parts = String(jwt || '').split('.');
      if (parts.length < 2) return 0;
      const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
      return Number.isFinite(payload && payload.exp) ? payload.exp * 1000 : 0;
    } catch {
      return 0;
    }
  }
}

module.exports = EquipesBrCeAuthClient;
