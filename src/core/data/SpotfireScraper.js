const fs = require('fs');
const os = require('os');
const path = require('path');
const puppeteer = require('puppeteer-core');
const EdgeProfileManager = require('../auth/EdgeProfileManager');
const { mapExportRowToDeslocamento } = require('./SpotfireExportParser');
const {
  sleep,
  discoverSpotfireTables,
  exportSingleTable
} = require('./SpotfireTableExporter');

class SpotfireScraper {
  constructor(configStore = null) {
    this._store = configStore;
    this._bookmarkUrl = (
      process.env.SPOTFIRE_BOOKMARK_URL ||
      process.env.SPOTFIRE_REPORT_URL ||
      process.env.SPOTFIRE_URL ||
      ''
    ).trim();
    this._reportUrl = this._bookmarkUrl;
    this._username = (process.env.SPOTFIRE_USERNAME || process.env.CORP_EMAIL || '').trim();
    this._password = (process.env.SPOTFIRE_PASSWORD || process.env.CORP_PASSWORD || '').trim();
    this._cacheTtlMs = 90 * 1000;
    this._lastResult = null;
    this._lastFetchedAt = 0;
    this._inflight = null;
  }

  setStore(configStore) {
    this._store = configStore;
  }

  _log(level, msg) {
    if (this._store && typeof this._store.addLog === 'function') {
      this._store.addLog(level, msg);
    }
    console.log(`[SpotfireScraper] [${level}] ${msg}`);
  }

  isSourceEnabled() {
    if (this._store && typeof this._store.isSourceEnabled === 'function') {
      return this._store.isSourceEnabled('m300');
    }
    return true;
  }

  isConfigured() {
    return Boolean(this._bookmarkUrl);
  }

  getBookmarkUrl() {
    return this._bookmarkUrl;
  }

  invalidateCache() {
    this._lastFetchedAt = 0;
  }

  async _isOnLoginPage(page) {
    try {
      if (page.url().toLowerCase().includes('login')) return true;
      return await page.evaluate(() => Boolean(document.querySelector("input[type='password']")));
    } catch {
      return false;
    }
  }

  async _doLogin(page) {
    if (!this._username || !this._password) {
      throw new Error('Credenciais do Spotfire ausentes no .env (SPOTFIRE_USERNAME / SPOTFIRE_PASSWORD).');
    }

    await page.waitForSelector("input[type='password']", { visible: true, timeout: 15000 });
    await page.waitForSelector("input[type='text'], input[name='username']", { visible: true, timeout: 15000 });

    const userSel = "input[type='text'], input[name='username']";
    const passSel = "input[type='password']";

    await page.click(userSel, { clickCount: 3 });
    await page.type(userSel, this._username, { delay: 15 });
    await page.click(passSel, { clickCount: 3 });
    await page.type(passSel, this._password, { delay: 15 });

    // Marca "Remember me" se existir
    await page.click('form span, input[type="checkbox"]').catch(() => {});

    // Clica no botão de login ou pressiona Enter
    const clickedBtn = await page.evaluate(() => {
      const btn = document.querySelector("button[type='submit'], form button, input[type='submit']");
      if (btn) {
        btn.click();
        return true;
      }
      return false;
    });
    if (!clickedBtn) {
      await page.keyboard.press('Enter');
    }

    await page.waitForFunction(
      () => !document.querySelector("input[type='password']"),
      { timeout: 30000 }
    ).catch(() => {});
  }

  async _waitForSpotfireReady(page, timeoutMs = 45000) {
    await page.waitForFunction(
      () => !document.querySelector('.sf-busy'),
      { timeout: timeoutMs }
    ).catch(() => {});

    // Aguarda pelo menos 1 tabela renderizar (ou até 2 tabelas)
    await page.waitForFunction(() => {
      const visuals = document.querySelectorAll('.sf-element-visual, .sf-element-table-view, .sfc-canvas');
      return visuals.length >= 2;
    }, { timeout: 20000 }).catch(() => {});

    await sleep(1200);
    await page.waitForFunction(
      () => !document.querySelector('.sf-busy'),
      { timeout: 15000 }
    ).catch(() => {});
  }

  async _launchBrowser(edgeExec) {
    const baseOptions = {
      executablePath: edgeExec,
      headless: 'new',
      defaultViewport: { width: 1600, height: 950 },
      protocolTimeout: 120000,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-features=TranslateUI',
        '--lang=pt-BR,pt',
        '--window-size=1600,950'
      ]
    };

    const primaryProfile = path.join(os.tmpdir(), 'northradar-bot-spotfire-profile');
    try {
      return await puppeteer.launch({ ...baseOptions, userDataDir: primaryProfile });
    } catch (_) {
      const fallbackProfile = path.join(os.tmpdir(), `northradar-bot-spotfire-${process.pid}-${Date.now()}`);
      return puppeteer.launch({ ...baseOptions, userDataDir: fallbackProfile });
    }
  }

  /**
   * Abre dinamicamente o bookmark do Spotfire (sem cookies fixos),
   * dispara a exportação das 2 tabelas gerando sempre um novo ToolResult para cada uma,
   * e retorna o corpo completo em JSON.
   */
  async extractBookmarkTables({ forceRefresh = false } = {}) {
    if (!this.isSourceEnabled()) {
      throw new Error('Fonte Produtividade M300 (Spotfire) desativada nas configurações gerais (login bloqueado).');
    }
    if (!this.isConfigured()) {
      throw new Error('Variável obrigatória ausente no .env: SPOTFIRE_BOOKMARK_URL (ou SPOTFIRE_REPORT_URL).');
    }

    if (!forceRefresh && this._lastResult && (Date.now() - this._lastFetchedAt) < this._cacheTtlMs) {
      return this._lastResult;
    }

    if (this._inflight) {
      return this._inflight;
    }

    const runPromise = this._executeBookmarkExtraction();
    this._inflight = runPromise;
    try {
      const result = await runPromise;
      this._lastResult = result;
      this._lastFetchedAt = Date.now();
      return result;
    } finally {
      if (this._inflight === runPromise) this._inflight = null;
    }
  }

  async _executeBookmarkExtraction() {
    const edgeExec = EdgeProfileManager.getEdgeExecutable();
    if (!edgeExec) {
      throw new Error('Microsoft Edge não encontrado para carregar o Spotfire M300.');
    }

    const downloadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nrbot-sf-dl-'));
    let browser = null;

    try {
      browser = await this._launchBrowser(edgeExec);
      const page = await browser.newPage();
      await page.setExtraHTTPHeaders({
        'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7'
      });

      // Configura download automático para diretório efêmero via CDP
      const client = await page.target().createCDPSession();
      try {
        await client.send('Browser.setDownloadBehavior', {
          behavior: 'allow',
          downloadPath: downloadDir,
          eventsEnabled: true
        });
      } catch (_) {
        await client.send('Page.setDownloadBehavior', {
          behavior: 'allow',
          downloadPath: downloadDir
        }).catch(() => {});
      }

      // 1. Navega para o bookmark (abre sessão dinâmica, sem waid fixo)
      await page.goto(this._bookmarkUrl, { waitUntil: 'networkidle2', timeout: 60000 }).catch(() => {});

      // 2. Autentica dinamicamente se redirecionado para a tela de login
      if (await this._isOnLoginPage(page)) {
        this._log('AUTH', '🔑 [ProdutividadeM300] Autenticando sessão dinâmica no Spotfire...');
        await this._doLogin(page);
        await page.goto(this._bookmarkUrl, { waitUntil: 'networkidle2', timeout: 60000 }).catch(() => {});
      }

      // 3. Aguarda carregamento completo das visualizações do bookmark
      await this._waitForSpotfireReady(page, 50000);

      // 4. Descobre as 2 tabelas renderizadas no painel
      const discovered = await discoverSpotfireTables(page);
      const targetTables = discovered.slice(0, 2);

      if (targetTables.length === 0) {
        throw new Error('Nenhuma tabela visível encontrada no bookmark do Spotfire após carregamento.');
      }

      const exportedTables = [];
      for (let i = 0; i < targetTables.length; i++) {
        const tblResult = await exportSingleTable(page, targetTables[i], i, downloadDir);
        exportedTables.push(tblResult);
        await sleep(400);
      }

      return {
        fetchedAt: new Date().toISOString(),
        tablesCount: exportedTables.length,
        table1: exportedTables[0] || { index: 1, title: 'Tabela 1', headers: [], rowCount: 0, rows: [] },
        table2: exportedTables[1] || { index: 2, title: 'Tabela 2', headers: [], rowCount: 0, rows: [] },
        tables: exportedTables
      };
    } finally {
      if (browser) await browser.close().catch(() => {});
      try {
        fs.rmSync(downloadDir, { recursive: true, force: true });
      } catch (_) {}
    }
  }

  /**
   * Retorna os deslocamentos consolidados a partir das 2 tabelas do M300
   * (usado por RulesEngine e ShiftTeamsReporter, reutilizando a extração única do ciclo).
   */
  async getDeslocamentos(polo = '') {
    if (!this.isSourceEnabled() || !this.isConfigured()) {
      return [];
    }

    try {
      const payload = await this.extractBookmarkTables({ forceRefresh: false });
      const allRawRows = [
        ...((payload.table1 && Array.isArray(payload.table1.rows)) ? payload.table1.rows : []),
        ...((payload.table2 && Array.isArray(payload.table2.rows)) ? payload.table2.rows : [])
      ];

      const mapped = [];
      const targetPolo = String(polo || '').trim().toUpperCase();
      for (const raw of allRawRows) {
        const item = mapExportRowToDeslocamento(raw);
        if (!item) continue;
        if (targetPolo && item.polo && !String(item.polo).toUpperCase().includes(targetPolo)) {
          continue;
        }
        mapped.push(item);
      }
      return mapped;
    } catch (err) {
      this._log('WARN', `[SpotfireScraper] Falha ao extrair tabelas M300: ${err.message}`);
      return [];
    }
  }
}

module.exports = SpotfireScraper;
