/**
 * EquipesBrCeAuthClient
 *
 * Gerencia autenticação dedicada da API EquipesBrCE via POST /api/auth/login-ad,
 * extraindo o cookie de sessão `mapa_session` (JWT) com cache em memória e coalescing.
 */
const EXPIRY_MARGIN_MS = 5 * 60 * 1000;
const RATE_LIMIT_COOLDOWN_MS = 15 * 60 * 1000;
const AUTH_ERROR_COOLDOWN_MS = 3 * 60 * 1000;

class EquipesBrCeAuthClient {
  constructor(configStore) {
    this._store = configStore;
    this._baseUrl = (process.env.EQUIPESBRCE_API || process.env.EQUIPESBRCE_API_URL || '').replace(/\/$/, '');
    this._email = (process.env.CORP_EMAIL || process.env.EQUIPESBRCE_EMAIL || process.env.SPOTFIRE_USERNAME || '').trim();
    this._password = (process.env.CORP_PASSWORD || process.env.EQUIPESBRCE_PASSWORD || process.env.SPOTFIRE_PASSWORD || '').trim();
    this._token = null;
    this._expiresAtMs = 0;
    this._authPromise = null;
    this._cooldownUntilMs = 0;
    this._lastCooldownReason = '';
  }

  _log(level, msg) {
    if (this._store && typeof this._store.addLog === 'function') {
      this._store.addLog(level, msg);
    }
    console.log(`[EquipesBrCeAuth] [${level}] ${msg}`);
  }

  isSourceEnabled() {
    if (this._store && typeof this._store.isSourceEnabled === 'function') {
      return this._store.isSourceEnabled('equipesBrCe');
    }
    return true;
  }

  isConfigured() {
    return Boolean(this._baseUrl && this._email && this._password);
  }

  getToken() {
    return this._token;
  }

  getAuthHeaders(tokenOverride) {
    const tok = tokenOverride || this._token;
    if (!tok) return {};
    return {
      Cookie: `mapa_session=${tok}`,
      Authorization: `Bearer ${tok}`
    };
  }

  isTokenValid() {
    if (!this._token) return false;
    if (!this._expiresAtMs) return true;
    return Date.now() < (this._expiresAtMs - EXPIRY_MARGIN_MS);
  }

  async ensureToken() {
    if (!this.isSourceEnabled()) {
      throw new Error('Fonte EquipesBrCE desativada nas configurações gerais (login bloqueado).');
    }
    if (this.isTokenValid()) return this._token;
    return this.reAuthenticate();
  }

  async reAuthenticate() {
    if (!this.isSourceEnabled()) {
      throw new Error('Fonte EquipesBrCE desativada nas configurações gerais (login bloqueado).');
    }
    if (this._cooldownUntilMs > Date.now()) {
      const waitSec = Math.ceil((this._cooldownUntilMs - Date.now()) / 1000);
      throw new Error(`EquipesBrCE Auth em cooldown (${waitSec}s restantes): ${this._lastCooldownReason}`);
    }

    if (this._authPromise) {
      return this._authPromise;
    }

    this._authPromise = this._login().finally(() => {
      this._authPromise = null;
    });

    return this._authPromise;
  }

  _activateCooldown(ms, reason) {
    this._cooldownUntilMs = Date.now() + ms;
    this._lastCooldownReason = reason;
    const min = Math.max(1, Math.round(ms / 60000));
    this._log('WARN', `⏳ [EquipesBrCE Auth] Cooldown ativado por ${min} min para evitar bloqueio (motivo: ${reason}).`);
  }

  _extractSessionCookie(response) {
    const setCookies = typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie()
      : (response.headers.get('set-cookie') ? [response.headers.get('set-cookie')] : []);

    for (const raw of setCookies) {
      const m = String(raw || '').match(/mapa_session=([^;,\s]+)/i);
      if (m && m[1]) return m[1].trim();
    }
    return '';
  }

  async _login() {
    if (!this._baseUrl) {
      throw new Error('Variável obrigatória ausente no .env: EQUIPESBRCE_API.');
    }
    if (!this._email || !this._password) {
      throw new Error('Variáveis obrigatórias ausentes no .env: CORP_EMAIL e CORP_PASSWORD.');
    }

    const url = `${this._baseUrl}/api/auth/login-ad`;
    this._log('AUTH', '🔑 [EquipesBrCE Auth] Autenticando via /api/auth/login-ad...');

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: '*/*',
        Origin: this._baseUrl,
        Referer: `${this._baseUrl}/login?next=%2Fteams`
      },
      body: JSON.stringify({
        email: this._email,
        senha: this._password
      })
    });

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      const msg = `EquipesBrCE login-ad falhou: HTTP ${response.status} ${response.statusText} — ${body.substring(0, 200)}`;
      if (response.status === 429) {
        const retryAfterSec = parseInt(response.headers.get('retry-after') || '0', 10);
        const cooldownMs = Math.max(RATE_LIMIT_COOLDOWN_MS, (Number.isFinite(retryAfterSec) ? retryAfterSec * 1000 : 0));
        this._activateCooldown(cooldownMs, 'HTTP 429 Too Many Requests');
      } else {
        this._activateCooldown(AUTH_ERROR_COOLDOWN_MS, `HTTP ${response.status}`);
      }
      throw new Error(msg);
    }

    let token = this._extractSessionCookie(response);
    if (!token) {
      const data = await response.json().catch(() => null);
      if (data && typeof data.token === 'string') token = data.token.trim();
      else if (data && typeof data.access_token === 'string') token = data.access_token.trim();
    }

    if (!token) {
      this._activateCooldown(AUTH_ERROR_COOLDOWN_MS, 'cookie mapa_session ausente');
      throw new Error('EquipesBrCE login-ad não retornou cookie mapa_session nem token válido.');
    }

    this._token = token;
    this._expiresAtMs = this._extractExpiryMs(token);
    this._cooldownUntilMs = 0;
    this._lastCooldownReason = '';
    this._log('SUCCESS', '✅ [EquipesBrCE Auth] Sessão mapa_session obtida com sucesso.');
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
