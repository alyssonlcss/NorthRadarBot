const puppeteer = require('puppeteer-core');
const EdgeProfileManager = require('./EdgeProfileManager');
const path = require('path');
const fs = require('fs');

class OpenviewAuthClient {
  constructor(configStore) {
    this._store = configStore;
    this._token = null;
    this._tokenExpiresAt = 0;
    this._authPromise = null;
    const rawPortal = process.env.OPENVIEW_PORTAL_URL || process.env.OPENVIEW_API_URL || process.env.OPENVIEW_DOMAIN_API || '';
    this._portalUrl = rawPortal ? this._derivePortalUrl(rawPortal) : '';
  }

  setStore(configStore) {
    this._store = configStore;
  }

  _requirePortalUrl() {
    if (!this._portalUrl) {
      throw new Error('Variável obrigatória ausente no .env: OPENVIEW_PORTAL_URL (ou OPENVIEW_API_URL).');
    }
    return this._portalUrl;
  }

  _log(level, msg) {
    if (this._store && typeof this._store.addLog === 'function') {
      this._store.addLog(level, msg);
    }
    console.log(`[OpenviewAuth] [${level}] ${msg}`);
  }

  _derivePortalUrl(urlStr) {
    try {
      const u = new URL(urlStr);
      u.pathname = '';
      u.search = '';
      u.hash = '';
      u.hostname = u.hostname.replace('-dapi.', '.');
      return u.toString().replace(/\/$/, '');
    } catch {
      return '';
    }
  }

  isTokenValid() {
    return this._token && (this._tokenExpiresAt === 0 || Date.now() < (this._tokenExpiresAt - 120000)); // 2 min margem
  }

  _isSourceEnabled() {
    if (this._store && typeof this._store.isSourceEnabled === 'function') {
      return this._store.isSourceEnabled('openview');
    }
    return true;
  }

  async getToken() {
    if (!this._isSourceEnabled()) {
      throw new Error('Fonte Openview DAPI desativada nas configurações gerais (login bloqueado).');
    }
    if (this.isTokenValid()) {
      return this._token;
    }

    // 1. Prioriza token das variáveis de ambiente (TOKEN_ACCESS)
    const envToken = process.env.TOKEN_ACCESS;
    if (envToken && this._validateJwt(envToken)) {
      this._token = envToken.trim();
      return this._token;
    }

    if (this._authPromise) {
      return this._authPromise;
    }

    this._log('AUTH', '🔑 [Autenticação Openview] Token corporativo ausente ou expirado. Iniciando renovação automática...');
    // 2. Se não houver token estático válido, dispara autenticação via browser em modo oculto
    await this.authenticate(false, false);
    return this._token;
  }

  async authenticate(allowInteractive = false, force = false) {
    if (!this._isSourceEnabled()) {
      throw new Error('Fonte Openview DAPI desativada nas configurações gerais (login bloqueado).');
    }
    // Se não for forçado e o TOKEN_ACCESS no ambiente ainda for válido, usa-o
    if (!force && process.env.TOKEN_ACCESS && this._validateJwt(process.env.TOKEN_ACCESS)) {
      this._token = process.env.TOKEN_ACCESS.trim();
      const expDate = this._tokenExpiresAt > 0 ? new Date(this._tokenExpiresAt).toLocaleString('pt-BR') : 'Válido';
      this._log('AUTH', `🔑 [Autenticação Openview] Token válido carregado do .env (Expira em: ${expDate}).`);
      return this._token;
    }

    if (this._authPromise) {
      return this._authPromise;
    }

    const authPromise = (async () => {
      const rejectedToken = force ? (this._token || process.env.TOKEN_ACCESS || null) : null;
      this._token = null;

      // Fast-path silencioso: extrai token ativo diretamente do Local Storage do perfil real do Edge (sem abrir browser)
      const profileDir = process.env.EDGE_PROFILE_DIRECTORY || 'Default';
      const localToken = EdgeProfileManager.extractValidTokenFromEdgeLocalStorage(
        (t) => this._validateJwt(t),
        profileDir,
        rejectedToken
      );

      if (localToken && this._validateJwt(localToken)) {
        this._token = localToken;
        this._saveTokenToEnv(localToken);
        const expDate = this._tokenExpiresAt > 0 ? new Date(this._tokenExpiresAt).toLocaleString('pt-BR') : 'Válido';
        this._log('SUCCESS', `✅ [Autenticação Openview] Token capturado diretamente do perfil do Edge (0ms, sem janela)! (Válido até: ${expDate})`);
        return this._token;
      }

      const edgeExec = EdgeProfileManager.getEdgeExecutable();
      if (!edgeExec) {
        this._log('ERROR', '❌ [Autenticação Openview] Microsoft Edge não encontrado para autenticação corporativa.');
        throw new Error('Microsoft Edge não encontrado para autenticação corporativa.');
      }

      this._log('AUTH', '🔄 [Autenticação Openview] Capturando novo token via Microsoft Edge em modo 100% oculto...');

      let captured = null;

      // 1ª Tentativa: Perfil real do Edge do usuário ('system') em modo headless
      const primaryContext = EdgeProfileManager.resolveBrowserContext();
      this._log('AUTH', `🔍 [Autenticação Openview] Tentando perfil (${primaryContext.strategy}) em modo oculto...`);
      captured = await this._runBrowserAuth(edgeExec, primaryContext);

      // 2ª Tentativa (Fallback): Se o Edge do usuário já estiver aberto/travado ou não capturou, usa cópia isolada efêmera ('copy') em modo headless
      if (!captured && primaryContext.strategy === 'system') {
        this._log('WARN', '⚠️ [Autenticação Openview] Perfil real bloqueado ou sem retorno imediato; tentando fallback com cópia isolada efêmera em modo oculto...');
        const copyContext = EdgeProfileManager.resolveBrowserContext('copy');
        captured = await this._runBrowserAuth(edgeExec, copyContext);
      }

      if (captured && this._validateJwt(captured)) {
        this._token = captured;
        this._saveTokenToEnv(captured);
        const expDate = this._tokenExpiresAt > 0 ? new Date(this._tokenExpiresAt).toLocaleString('pt-BR') : 'Válido';
        this._log('SUCCESS', `✅ [Autenticação Openview] Novo token corporativo capturado e salvo no .env com sucesso! (Válido até: ${expDate})`);
        return this._token;
      }

      const portalUrl = this._requirePortalUrl();
      this._log('ERROR', `❌ [Autenticação Openview] Falha ao capturar token em modo oculto. Verifique a sessão ativa em ${portalUrl} no Edge.`);
      throw new Error(
        `Não foi possível capturar um token válido do Openview em modo oculto. Verifique se a sessão está ativa em ${portalUrl} no Microsoft Edge.`
      );
    })();

    this._authPromise = authPromise;
    try {
      return await authPromise;
    } finally {
      if (this._authPromise === authPromise) {
        this._authPromise = null;
      }
    }
  }

  _attachTokenListeners(targetPage, onTokenFound) {
    // 1. Escuta passiva de cabeçalhos de requisição
    targetPage.on('request', (req) => {
      try {
        const auth = req.headers()['authorization'] || req.headers()['Authorization'];
        if (auth && auth.toLowerCase().startsWith('bearer ')) {
          onTokenFound(auth.substring(7).trim());
        }
      } catch (_) {}
    });

    // 2. Escuta passiva de respostas de autenticação
    targetPage.on('response', async (res) => {
      try {
        const url = res.url();
        if (url.includes('/autenticacao/autenticar') || url.includes('/token') || url.includes('/login')) {
          const data = await res.json().catch(() => null);
          if (data && (data.token || data.access_token)) {
            onTokenFound(data.token || data.access_token);
          }
        }
      } catch (_) {}
    });
  }

  async _runBrowserAuth(edgeExec, launchContext) {
    const context = launchContext || EdgeProfileManager.resolveBrowserContext();
    let browser = null;
    let pollInterval = null;
    let onTargetCreated = null;

    const portalUrl = this._requirePortalUrl();
    const allowlist = (process.env.AUTH_SERVER_ALLOWLIST || '*.microsoftonline.com,*.live.com').trim();

    try {
      browser = await puppeteer.launch({
        executablePath: edgeExec,
        headless: 'new',
        userDataDir: context.userDataDir,
        args: [
          '--no-sandbox',
          '--disable-setuid-sandbox',
          '--disable-dev-shm-usage',
          `--profile-directory=${context.profileDirectory}`,
          '--disable-features=TranslateUI',
          '--disable-extensions',
          '--disable-component-update',
          `--auth-server-allowlist=${allowlist}`,
          `--auth-negotiate-delegate-allowlist=${allowlist}`,
          '--lang=pt-BR,pt'
        ],
        defaultViewport: null,
        protocolTimeout: 120000
      });

      const pages = await browser.pages();
      const page = pages.length > 0 ? pages[0] : await browser.newPage();

      let resolvedToken = null;

      const onTokenCandidate = (tokenStr) => {
        if (!resolvedToken && tokenStr && typeof tokenStr === 'string' && tokenStr.length > 50) {
          if (this._validateJwt(tokenStr)) {
            resolvedToken = tokenStr.trim();
          }
        }
      };

      this._attachTokenListeners(page, onTokenCandidate);

      onTargetCreated = async (target) => {
        if (target.type() === 'page') {
          try {
            const popup = await target.page();
            if (popup && !popup.isClosed()) {
              this._attachTokenListeners(popup, onTokenCandidate);
            }
          } catch (_) {}
        }
      };
      browser.on('targetcreated', onTargetCreated);

      page.goto(portalUrl, {
        waitUntil: 'domcontentloaded',
        timeout: 60000
      }).catch(() => {});

      // 3. Polling rápido em localStorage e sessionStorage (aguarda SSO/redirect silencioso)
      const maxWaitSec = parseInt(process.env.OPENVIEW_AUTH_TIMEOUT_SECONDS, 10) || 60;
      const maxTicks = Math.ceil((maxWaitSec * 1000) / 300);

      for (let i = 0; i < maxTicks; i++) {
        if (resolvedToken) break;
        if (page.isClosed()) break;

        await new Promise((r) => setTimeout(r, 300));

        try {
          const activePages = await browser.pages().catch(() => [page]);
          for (const targetPage of activePages) {
            if (resolvedToken) break;
            if (!targetPage || targetPage.isClosed()) continue;

            const storageTokens = await targetPage.evaluate(() => {
              const found = [];
              const keys = ['api-token', 'access_token', 'id_token', 'token', 'jwt', 'authToken'];
              for (const k of keys) {
                const val = window.localStorage?.getItem(k) || window.sessionStorage?.getItem(k);
                if (val && typeof val === 'string' && val.length > 50 && val.includes('.')) {
                  found.push(val);
                }
              }
              for (let j = 0; j < (window.localStorage?.length || 0); j++) {
                const k = window.localStorage.key(j);
                const val = window.localStorage.getItem(k);
                if (val && typeof val === 'string' && val.includes('eyJ') && val.split('.').length === 3) {
                  found.push(val);
                }
              }
              return found;
            }).catch(() => []);

            for (const cand of storageTokens) {
              onTokenCandidate(cand);
              if (resolvedToken) break;
            }
          }
        } catch (_) {}
      }

      return resolvedToken;
    } catch (err) {
      this._log('WARN', `[Autenticação Openview] Erro no browser (${context.strategy}): ${err.message}`);
      return null;
    } finally {
      if (pollInterval) clearInterval(pollInterval);
      if (browser) {
        if (onTargetCreated) browser.off('targetcreated', onTargetCreated);
        const proc = typeof browser.process === 'function' ? browser.process() : null;
        await browser.close().catch(() => {});
        try {
          if (proc && !proc.killed) proc.kill('SIGKILL');
        } catch (_) {}
      }
      if (context && context.isEphemeral) {
        await new Promise((r) => setTimeout(r, 300));
        EdgeProfileManager.cleanupEphemeralProfile(context.userDataDir);
      }
    }
  }

  _validateJwt(jwtString) {
    try {
      const parts = String(jwtString).trim().split('.');
      if (parts.length !== 3) return false;
      const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
      if (!payload || !payload.exp) return false;

      // Rejeita tokens intermediários do Azure AD e de outros serviços Microsoft
      if (payload.iss && (payload.iss.includes('microsoftonline.com') || payload.iss.includes('sts.windows.net'))) {
        return false;
      }
      if (payload.aud === '00000003-0000-0000-c000-000000000000') return false;
      if (typeof payload.aud === 'string' && (
        payload.aud.includes('office.com') ||
        payload.aud.includes('office.net') ||
        payload.aud.includes('skype.com') ||
        payload.aud.includes('teams.microsoft.com') ||
        payload.aud.startsWith('00000003-0000-')
      )) {
        return false;
      }

      if ((payload.exp * 1000) <= (Date.now() + 120000)) return false;

      const expectedAud = (process.env.AUTH_TOKEN_AUD || process.env.OPENVIEW_JWT_AUD || '').trim();
      const expectedIss = (process.env.AUTH_TOKEN_ISS || process.env.OPENVIEW_JWT_ISS || '').trim();
      if (!expectedAud && !expectedIss) {
        throw new Error('Variáveis obrigatórias ausentes no .env: AUTH_TOKEN_AUD e/ou AUTH_TOKEN_ISS.');
      }

      const isExpectedJwt =
        (expectedAud && payload.aud === expectedAud) ||
        (expectedIss && payload.iss === expectedIss);
      if (isExpectedJwt) {
        this._tokenExpiresAt = (payload.exp || 0) * 1000;
        return true;
      }
      return false;
    } catch (err) {
      if (err && String(err.message || '').includes('Variáveis obrigatórias ausentes')) throw err;
      return false;
    }
  }

  _saveTokenToEnv(token) {
    try {
      const envPath = path.resolve(process.cwd(), '.env');
      if (fs.existsSync(envPath)) {
        let content = fs.readFileSync(envPath, 'utf8');
        if (content.match(/^TOKEN_ACCESS=.*/m)) {
          content = content.replace(/^TOKEN_ACCESS=.*/m, `TOKEN_ACCESS=${token}`);
        } else {
          content += `\nTOKEN_ACCESS=${token}\n`;
        }
        fs.writeFileSync(envPath, content, 'utf8');
      }
      process.env.TOKEN_ACCESS = token;
    } catch (_) {}
  }
}

module.exports = OpenviewAuthClient;

