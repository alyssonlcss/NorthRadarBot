/**
 * OpenbtAuthClient
 *
 * Obtém e renova os cookies de sessão do Painel BT via Microsoft SSO
 * usando puppeteer-core + Microsoft Edge (EdgeProfileManager).
 * Toda URL/credencial vem exclusivamente do .env (sem fallbacks hardcoded).
 */

const puppeteer = require('puppeteer-core');
const EdgeProfileManager = require('./EdgeProfileManager');

function hasAuthSessionCookie(cookies) {
  if (!Array.isArray(cookies) || cookies.length === 0) return false;
  return cookies.some((c) => {
    const name = String((c && c.name) || '');
    return /\.auth$/i.test(name) || /\.sessao$/i.test(name);
  });
}

function serializeCookieHeader(cookies) {
  if (!Array.isArray(cookies)) return '';
  return cookies
    .filter((c) => c && c.name && c.value !== undefined)
    .map((c) => `${c.name}=${c.value}`)
    .join('; ');
}

class OpenbtAuthClient {
  constructor(configStore) {
    this._store = configStore || null;
    this._cookieHeader = String(process.env.OPENBT_COOKIE || '').trim();
    this._obtainedAt = this._cookieHeader ? Date.now() : 0;
    this._browser = null;
    this._ephemeralProfileDir = null;
    this._authPromise = null;
  }

  _log(level, msg) {
    if (this._store && typeof this._store.addLog === 'function') {
      this._store.addLog(level, msg);
    }
    console.log(`[OpenbtAuth] [${level}] ${msg}`);
  }

  getBaseUrl() {
    return String(process.env.OPENBT_API_URL || '').trim().replace(/\/$/, '');
  }

  isConfigured() {
    return Boolean(this.getBaseUrl());
  }

  _assertAllowed() {
    if (this._store && typeof this._store.isSourceEnabled === 'function' && !this._store.isSourceEnabled('openbt')) {
      throw new Error('Fonte Painel BT está desativada nas configurações gerais.');
    }
    const baseUrl = this.getBaseUrl();
    if (!baseUrl) {
      throw new Error('Variável obrigatória ausente no .env: OPENBT_API_URL.');
    }
    return baseUrl;
  }

  invalidate() {
    this._cookieHeader = '';
    this._obtainedAt = 0;
  }

  async ensureCookie() {
    this._assertAllowed();
    if (this._cookieHeader) return this._cookieHeader;
    return this.reAuthenticate();
  }

  async reAuthenticate() {
    const baseUrl = this._assertAllowed();
    if (this._authPromise) return this._authPromise;

    const authPromise = (async () => {
      this._cookieHeader = '';
      this._obtainedAt = 0;
      await this._closeBrowser();
      await this._launchBrowser();
      try {
        const cookieHeader = await this._authenticate(baseUrl);
        this._cookieHeader = cookieHeader;
        this._obtainedAt = Date.now();
        return cookieHeader;
      } finally {
        await this._closeBrowser();
      }
    })();

    this._authPromise = authPromise;
    authPromise.finally(() => {
      if (this._authPromise === authPromise) this._authPromise = null;
    }).catch(() => {});

    return authPromise;
  }

  async _closeBrowser() {
    if (this._browser) {
      try { await this._browser.close(); } catch (_) {}
      this._browser = null;
    }
    if (this._ephemeralProfileDir) {
      EdgeProfileManager.cleanupEphemeralProfile(this._ephemeralProfileDir);
      this._ephemeralProfileDir = null;
    }
  }

  async _launchBrowser() {
    const edgeExec = EdgeProfileManager.getEdgeExecutable();
    if (!edgeExec) {
      throw new Error('Microsoft Edge não encontrado para autenticação SSO do Painel BT.');
    }
    const isHeadless = process.env.OPENBT_HEADLESS !== 'false';
    const strategy = process.env.OPENBT_PROFILE_STRATEGY || 'copy';
    let ctx = EdgeProfileManager.resolveBrowserContext(strategy);
    if (ctx.isEphemeral) this._ephemeralProfileDir = ctx.userDataDir;

    this._log('AUTH', `🔑 [Painel BT] Iniciando Edge SSO (headless=${isHeadless}, strategy=${ctx.strategy})...`);
    try {
      this._browser = await this._launchPuppeteer(edgeExec, ctx, isHeadless);
    } catch (err) {
      if (ctx.strategy === 'system') {
        this._log('WARN', `[Painel BT] Falha ao abrir perfil system (${err.message}); tentando cópia isolada...`);
        ctx = EdgeProfileManager.resolveBrowserContext('copy');
        if (ctx.isEphemeral) this._ephemeralProfileDir = ctx.userDataDir;
        this._browser = await this._launchPuppeteer(edgeExec, ctx, isHeadless);
      } else {
        throw err;
      }
    }
  }

  async _launchPuppeteer(executablePath, ctx, isHeadless) {
    return puppeteer.launch({
      headless: isHeadless ? 'new' : false,
      executablePath,
      userDataDir: ctx.userDataDir,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        `--profile-directory=${ctx.profileDirectory}`,
        '--disable-features=TranslateUI',
        '--disable-extensions',
        '--disable-component-update',
        '--lang=pt-BR,pt'
      ],
      defaultViewport: null,
      protocolTimeout: 120000
    });
  }

  async _tryAdvanceSsoLogin(page, state) {
    try {
      const url = page.url() || '';
      if (url.includes('/Conta/Login') && !state.clickedPortalSso) {
        const clicked = await page.evaluate(() => {
          const btn = document.querySelector(
            'form[action*="EntrarSso"] button, form[action*="Sso"] button, form[action*="sso"] button, form[action*="EntrarSso"] input[type="submit"]'
          );
          if (btn) { btn.click(); return true; }
          return false;
        });
        if (clicked) {
          state.clickedPortalSso = true;
          this._log('INFO', '[Painel BT] Botão SSO acionado na tela de login...');
        }
        return;
      }

      if (!url.includes('login.microsoftonline.com') && !url.includes('login.live.com')) return;
      const corpEmail = String(process.env.CORP_EMAIL || process.env.AD_EMAIL || '').trim().toLowerCase();
      await page.evaluate((email) => {
        const tiles = Array.from(document.querySelectorAll('[data-test-id], .table-row, div.tile'));
        if (email) {
          const exact = tiles.find((el) => {
            const tid = (el.getAttribute('data-test-id') || '').toLowerCase();
            const txt = (el.textContent || '').toLowerCase();
            return tid === email || txt.includes(email);
          });
          if (exact) { exact.click(); return; }
        }
        const singleTile = document.querySelector('div.tile[role="button"], [data-test-id][role="button"]');
        if (singleTile && tiles.length <= 2) singleTile.click();
      }, corpEmail);
    } catch (_) {}
  }

  async _authenticate(baseUrl) {
    const startedAt = Date.now();
    const timeoutMs = Number(process.env.OPENBT_AUTH_TIMEOUT_MS || 90000);
    const targetOrigin = new URL(baseUrl).origin;
    const pages = await this._browser.pages();
    const page = pages.length > 0 ? pages[0] : await this._browser.newPage();

    let resolvedCookie = '';
    let checking = false;
    let resolveAuth;
    let rejectAuth;
    const authPromise = new Promise((res, rej) => { resolveAuth = res; rejectAuth = rej; });

    const tryResolve = async (source) => {
      if (resolvedCookie || checking || page.isClosed()) return;
      checking = true;
      try {
        const cookies = await page.cookies(targetOrigin);
        if (!resolvedCookie && hasAuthSessionCookie(cookies)) {
          const header = serializeCookieHeader(cookies);
          if (header) {
            resolvedCookie = header;
            const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
            this._log('SUCCESS', `✅ [Painel BT] Sessão SSO obtida via ${source} (${elapsed}s, ${cookies.length} cookies).`);
            resolveAuth(header);
          }
        }
      } catch (_) {
      } finally {
        checking = false;
      }
    };

    const onDisconnect = () => rejectAuth(new Error('Browser desconectado durante autenticação SSO do Painel BT.'));
    this._browser.on('disconnected', onDisconnect);

    page.on('response', async (res) => {
      try {
        const url = res.url();
        if (url.startsWith(targetOrigin) && url.includes('/api/painel/') && res.status() === 200) {
          await tryResolve('response /api/painel');
        }
      } catch (_) {}
    });

    let pollTimer = null;
    try {
      page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
      const ssoState = { clickedPortalSso: false };
      pollTimer = setInterval(async () => {
        if (resolvedCookie || page.isClosed()) { clearInterval(pollTimer); return; }
        await this._tryAdvanceSsoLogin(page, ssoState);
        await tryResolve('cookie-poll');
      }, 450);

      const timeoutPromise = new Promise((_, reject) => {
        const timer = setTimeout(() => {
          reject(new Error(`Sessão Microsoft SSO do Painel BT não obtida em ${Math.round(timeoutMs / 1000)}s.`));
        }, timeoutMs);
        authPromise.finally(() => clearTimeout(timer));
      });

      return await Promise.race([authPromise, timeoutPromise]);
    } finally {
      if (pollTimer) clearInterval(pollTimer);
      if (this._browser) this._browser.off('disconnected', onDisconnect);
      try { if (page && !page.isClosed()) await page.close(); } catch (_) {}
    }
  }
}

module.exports = OpenbtAuthClient;
