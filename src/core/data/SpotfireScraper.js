const fs = require('fs');
const os = require('os');
const path = require('path');
const puppeteer = require('puppeteer-core');
const EdgeProfileManager = require('../auth/EdgeProfileManager');
const {
  mergePainelWithDeslocamentos,
  groupEquipesByShiftStatus,
  buildM300ArtifactsFromEquipes
} = require('./SpotfireExportParser');
const { buildEmTurnoPorBase } = require('./SpotfireBaseGrouping');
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

    // Sessão persistente para evitar relogin/reabertura do Edge a cada ciclo (~2-3s por extração)
    this._browser = null;
    this._page = null;
    this._downloadDir = null;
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

  async shutdown() {
    if (this._page) {
      await this._page.close().catch(() => {});
      this._page = null;
    }
    if (this._browser) {
      await this._browser.close().catch(() => {});
      this._browser = null;
    }
    if (this._downloadDir) {
      try { fs.rmSync(this._downloadDir, { recursive: true, force: true }); } catch (_) {}
      this._downloadDir = null;
    }
  }

  async _isOnLoginPage(page) {
    try {
      if (page.url().toLowerCase().includes('login')) return true;
      return await page.evaluate(() => Boolean(document.querySelector("input[type='password']")));
    } catch {
      return false;
    }
  }

  async _isSessionAlive() {
    if (!this._browser || !this._browser.connected) return false;
    if (!this._page || this._page.isClosed()) return false;
    try {
      const ok = await this._page.evaluate(() => {
        if (document.querySelector("input[type='password']")) return false;
        const hasCells = Boolean(
          document.querySelector('.sf-element-visual.sfc-graphical-table .sfc-value-cell') ||
          document.querySelector('.sf-element-visual.sfc-table .sfc-value-cell, .sf-element-visual.sfc-table .sf-element-table-cell')
        );
        return hasCells;
      });
      return Boolean(ok);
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

    await page.click('form span, input[type="checkbox"]').catch(() => {});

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

    await page.waitForFunction(() => {
      const t1 = document.querySelector('.sf-element-visual.sfc-graphical-table .sfc-value-cell');
      const t2 = document.querySelector('.sf-element-visual.sfc-table .sfc-value-cell, .sf-element-visual.sfc-table .sf-element-table-cell');
      return Boolean(t1 && t2);
    }, { timeout: 30000 }).catch(() => {});

    await sleep(600);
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

  async _ensureReadyPage() {
    if (await this._isSessionAlive()) {
      // Aguarda eventual atualização automática do Spotfire terminar
      await this._page.waitForFunction(() => !document.querySelector('.sf-busy'), { timeout: 15000 }).catch(() => {});
      return { page: this._page, downloadDir: this._downloadDir, reusedSession: true };
    }

    await this.shutdown();

    const edgeExec = EdgeProfileManager.getEdgeExecutable();
    if (!edgeExec) {
      throw new Error('Microsoft Edge não encontrado para carregar o Spotfire M300.');
    }

    this._downloadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nrbot-sf-dl-'));
    this._browser = await this._launchBrowser(edgeExec);
    this._page = await this._browser.newPage();
    await this._page.setExtraHTTPHeaders({
      'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7'
    });

    const client = await this._page.target().createCDPSession();
    try {
      await client.send('Browser.setDownloadBehavior', {
        behavior: 'allow',
        downloadPath: this._downloadDir,
        eventsEnabled: true
      });
    } catch (_) {
      await client.send('Page.setDownloadBehavior', {
        behavior: 'allow',
        downloadPath: this._downloadDir
      }).catch(() => {});
    }

    await this._page.goto(this._bookmarkUrl, { waitUntil: 'networkidle2', timeout: 60000 }).catch(() => {});

    if (await this._isOnLoginPage(this._page)) {
      this._log('AUTH', '🔑 [ProdutividadeM300] Autenticando sessão dinâmica no Spotfire...');
      await this._doLogin(this._page);
      await this._page.goto(this._bookmarkUrl, { waitUntil: 'networkidle2', timeout: 60000 }).catch(() => {});
    }

    await this._waitForSpotfireReady(this._page, 50000);
    return { page: this._page, downloadDir: this._downloadDir, reusedSession: false };
  }

  /**
   * Extrai dinamicamente as 2 tabelas do bookmark (sempre gerando um novo ToolResult para cada uma),
   * reutilizando a sessão aberta em background para máxima velocidade (~2-3s após inicialização).
   */
  async extractBookmarkTables({ forceRefresh = false } = {}) {
    if (!this.isSourceEnabled()) {
      await this.shutdown();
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

    const runPromise = (async () => {
      try {
        return await this._executeBookmarkExtraction();
      } catch (firstErr) {
        // Se a sessão persistente caiu/expirou, recria 1 vez automaticamente
        this._log('WARN', `[ProdutividadeM300] Recriando sessão Spotfire após falha: ${firstErr.message}`);
        await this.shutdown();
        return await this._executeBookmarkExtraction();
      }
    })();

    this._inflight = runPromise;
    try {
      const result = await runPromise;
      const totalRows = Number(result?.table1?.rowCount || 0) + Number(result?.table2?.rowCount || 0);
      if (totalRows > 0) {
        this._lastResult = result;
        this._lastFetchedAt = Date.now();
      }
      return result;
    } finally {
      if (this._inflight === runPromise) this._inflight = null;
    }
  }

  async _executeBookmarkExtraction() {
    const { page, downloadDir, reusedSession } = await this._ensureReadyPage();

    const discovered = await discoverSpotfireTables(page);
    const targetTables = discovered.slice(0, 2);

    if (targetTables.length === 0) {
      throw new Error('Nenhuma tabela visível encontrada no bookmark do Spotfire após carregamento.');
    }

    // Limpa qualquer marcação (marking) prévia no Spotfire para evitar que Deslocamentos venha filtrado por 1 equipe
    await page.keyboard.down('Control').catch(() => {});
    await page.keyboard.down('Shift').catch(() => {});
    await page.keyboard.press('KeyA').catch(() => {});
    await page.keyboard.up('Shift').catch(() => {});
    await page.keyboard.up('Control').catch(() => {});
    await sleep(300);

    // Exporta Deslocamentos (table2) ANTES de Painel Acompanhamento (table1),
    // pois o clique direito no Painel Acompanhamento pode marcar 1 linha e filtrar Deslocamentos!
    const exportOrder = targetTables.length >= 2
      ? [
          { slot: 1, meta: targetTables[1] },
          { slot: 0, meta: targetTables[0] }
        ]
      : [{ slot: 0, meta: targetTables[0] }];

    const exportedTables = new Array(targetTables.length);
    for (const step of exportOrder) {
      const tblResult = await exportSingleTable(page, step.meta, step.slot, downloadDir);
      exportedTables[step.slot] = tblResult;
      await sleep(250);
    }

    // Limpa novamente a marcação deixada pelo clique no Painel Acompanhamento para a próxima extração
    await page.keyboard.down('Control').catch(() => {});
    await page.keyboard.down('Shift').catch(() => {});
    await page.keyboard.press('KeyA').catch(() => {});
    await page.keyboard.up('Shift').catch(() => {});
    await page.keyboard.up('Control').catch(() => {});

    const t1 = exportedTables[0] || { index: 1, title: 'Tabela 1', headers: [], rowCount: 0, rows: [] };
    const t2 = exportedTables[1] || { index: 2, title: 'Tabela 2', headers: [], rowCount: 0, rows: [] };
    const totalRows = (Array.isArray(t1.rows) ? t1.rows.length : 0) + (Array.isArray(t2.rows) ? t2.rows.length : 0);
    if (totalRows === 0) {
      throw new Error('Spotfire retornou 0 linhas nas tabelas do bookmark (carregamento incompleto ou sessão expirada).');
    }

    return {
      fetchedAt: new Date().toISOString(),
      reusedSession,
      tablesCount: exportedTables.length,
      table1: t1,
      table2: t2,
      tables: exportedTables
    };
  }

  /**
   * Método principal do M300 para as regras de avisos:
   * Mescla Painel Acompanhamento (table1) com Deslocamentos (table2) pelo campo "Equipe",
   * adiciona `ordens: []` dentro de cada equipe e separa em 3 blocos:
   * `emTurno`, `turnoFuturo` e `turnoFinalizado`.
   */
  async getEquipesComOrdens({ forceRefresh = false } = {}) {
    const payload = await this.extractBookmarkTables({ forceRefresh });
    const painelRows = (payload.table1 && Array.isArray(payload.table1.rows)) ? payload.table1.rows : [];
    const deslRows = (payload.table2 && Array.isArray(payload.table2.rows)) ? payload.table2.rows : [];
    const equipes = mergePainelWithDeslocamentos(painelRows, deslRows);
    const grouped = groupEquipesByShiftStatus(equipes, new Date());
    const cfg = (this._store && typeof this._store.getConfig === 'function') ? this._store.getConfig() : {};
    const byBase = buildEmTurnoPorBase(grouped.emTurno, { keywords: cfg.keywords || {} });

    return {
      fetchedAt: payload.fetchedAt,
      reusedSession: Boolean(payload.reusedSession),
      resumo: grouped.resumo,
      table1Meta: {
        title: payload.table1?.title || 'Painel Acompanhamento',
        exportMethod: payload.table1?.exportMethod || null,
        rowCount: painelRows.length,
        toolResultUrl: payload.table1?.toolResultUrl || null
      },
      table2Meta: {
        title: payload.table2?.title || 'Deslocamentos',
        exportMethod: payload.table2?.exportMethod || null,
        rowCount: deslRows.length,
        toolResultUrl: payload.table2?.toolResultUrl || null
      },
      emTurnoPorBase: byBase.emTurnoPorBase,
      emTurno: byBase.emTurno,
      turnoFuturo: grouped.turnoFuturo,
      turnoFinalizado: grouped.turnoFinalizado
    };
  }

  /**
   * Retorna os artefatos prontos para um polo (equipes com ordens[], deslocamentos flat e teamsInfoMap)
   * reutilizando a extração única do ciclo.
   */
  async getM300PoloData(polo = '', { forceRefresh = false } = {}) {
    if (!this.isSourceEnabled() || !this.isConfigured()) {
      return { equipes: [], deslocamentos: [], teamsInfoMap: {} };
    }
    try {
      const merged = await this.getEquipesComOrdens({ forceRefresh });
      const allEquipes = [
        ...(merged.emTurno || []),
        ...(merged.turnoFuturo || []),
        ...(merged.turnoFinalizado || [])
      ];
      return buildM300ArtifactsFromEquipes(allEquipes, polo);
    } catch (err) {
      this._log('WARN', `[SpotfireScraper] Falha ao extrair equipes com ordens M300: ${err.message}`);
      return { equipes: [], deslocamentos: [], teamsInfoMap: {} };
    }
  }

  async getDeslocamentos(polo = '') {
    const data = await this.getM300PoloData(polo, { forceRefresh: false });
    return data.deslocamentos || [];
  }
}

module.exports = SpotfireScraper;
