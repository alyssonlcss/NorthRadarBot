/**
 * CycleDataCollector
 *
 * Orquestra a coleta de dados de um ciclo de varredura garantindo:
 * 1. Se uma fonte estiver desativada nas configurações gerais, NENHUM login ou request é feito.
 * 2. Se nenhuma regra ativa usar uma fonte, ela também não é consultada no ciclo.
 * 3. Deduplicação por ciclo: apenas UMA requisição por método da fonte por ciclo,
 *    mesmo que múltiplas regras (ou múltiplos polos no caso de endpoints globais) utilizem a mesma fonte.
 */
const {
  RULE_KEYS_FOR_CYCLE,
  getRequiredSourcesForRules,
  isSourceGloballyEnabled
} = require('../config/DataSourcesConfig');
const { isOrderMatching } = require('../diagnosis/DeslocamentosConsolidator');

class CycleDataCollector {
  constructor({ configStore, openviewClient, equipesBrCeClient, spotfireScraper, sdeClient }) {
    this._store = configStore;
    this._openview = openviewClient;
    this._equipesBrCe = equipesBrCeClient;
    this._spotfire = spotfireScraper;
    this._sde = sdeClient;
  }

  /**
   * Cria um contexto isolado de cache para um único ciclo cronológico.
   */
  beginCycle(cfg) {
    const activeRuleKeys = [...RULE_KEYS_FOR_CYCLE, 'criticalInquiry'];
    if (cfg && cfg.shiftReport && cfg.shiftReport.enabled) {
      activeRuleKeys.push('shiftReport');
    }

    const requiredSources = getRequiredSourcesForRules(cfg, activeRuleKeys);

    // Força 1 renovação limpa do catálogo global do EquipesBrCE e das tabelas M300 no início do ciclo
    // (os demais polos e regras dentro deste mesmo ciclo reutilizam o cache sem nova request HTTP)
    if (requiredSources.has('equipesBrCe') && this._equipesBrCe && typeof this._equipesBrCe.invalidateRawCache === 'function') {
      this._equipesBrCe.invalidateRawCache();
    }
    if (requiredSources.has('m300') && this._spotfire && typeof this._spotfire.invalidateCache === 'function') {
      this._spotfire.invalidateCache();
    }

    return {
      cfg,
      requiredSources,
      openviewByPolo: new Map(),
      ebByPolo: new Map(),
      m300ByPolo: new Map(),
      sdeByOrdem: new Map(),
      ebCatalogLogged: false
    };
  }

  async getOpenviewForPolo(cycleCtx, polo) {
    const pKey = String(polo || '').trim().toUpperCase();
    if (cycleCtx.openviewByPolo.has(pKey)) {
      return cycleCtx.openviewByPolo.get(pKey);
    }

    if (!cycleCtx.requiredSources.has('openview') || !this._openview) {
      cycleCtx.openviewByPolo.set(pKey, []);
      return [];
    }

    const t0 = Date.now();
    try {
      const incidencias = await this._openview.getIncidencias(pKey);
      const elapsed = Date.now() - t0;
      const list = Array.isArray(incidencias) ? incidencias : [];
      this._store.addLog(
        'INFO',
        `[Openview DAPI] Polo ${pKey}: ${list.length} ocorrência(s) recebida(s) (${elapsed}ms).`
      );
      cycleCtx.openviewByPolo.set(pKey, list);
      return list;
    } catch (err) {
      this._store.addLog('WARN', `[Openview DAPI] Erro ao consultar polo ${pKey}: ${err.message}`);
      cycleCtx.openviewByPolo.set(pKey, []);
      return [];
    }
  }

  async getEquipesBrCeForPolo(cycleCtx, polo) {
    const pKey = String(polo || '').trim().toUpperCase();
    if (cycleCtx.ebByPolo.has(pKey)) {
      return cycleCtx.ebByPolo.get(pKey);
    }

    if (
      !cycleCtx.requiredSources.has('equipesBrCe') ||
      !this._equipesBrCe ||
      !this._equipesBrCe.isConfigured() ||
      !isSourceGloballyEnabled(cycleCtx.cfg, 'equipesBrCe')
    ) {
      cycleCtx.ebByPolo.set(pKey, null);
      return null;
    }

    const t0 = Date.now();
    try {
      const ebData = await this._equipesBrCe.getEquipesPoloData(pKey);
      const elapsed = Date.now() - t0;
      if (!cycleCtx.ebCatalogLogged) {
        cycleCtx.ebCatalogLogged = true;
        this._store.addLog(
          'INFO',
          `[EquipesBrCE] Catálogo único do ciclo (/cached + /incidents + /extras): ${ebData.allVehicles?.length || 0} viaturas | ${ebData.incidents?.length || 0} incidentes | ${ebData.extras?.length || 0} extras (${elapsed}ms).`
        );
      }
      cycleCtx.ebByPolo.set(pKey, ebData);
      return ebData;
    } catch (err) {
      this._store.addLog('WARN', `[EquipesBrCE] Falha ao consultar catálogo: ${err.message}`);
      cycleCtx.ebByPolo.set(pKey, null);
      return null;
    }
  }

  async getM300ForPolo(cycleCtx, polo) {
    const pKey = String(polo || '').trim().toUpperCase();
    if (cycleCtx.m300ByPolo.has(pKey)) {
      return cycleCtx.m300ByPolo.get(pKey);
    }

    const emptyData = { equipes: [], deslocamentos: [], teamsInfoMap: {} };
    if (
      !cycleCtx.requiredSources.has('m300') ||
      !this._spotfire ||
      !this._spotfire.isConfigured() ||
      !isSourceGloballyEnabled(cycleCtx.cfg, 'm300')
    ) {
      cycleCtx.m300ByPolo.set(pKey, emptyData);
      return emptyData;
    }

    const t0 = Date.now();
    try {
      const m300Data = typeof this._spotfire.getM300PoloData === 'function'
        ? await this._spotfire.getM300PoloData(pKey)
        : { equipes: [], deslocamentos: await this._spotfire.getDeslocamentos(pKey), teamsInfoMap: {} };
      const elapsed = Date.now() - t0;
      const normalized = {
        equipes: Array.isArray(m300Data && m300Data.equipes) ? m300Data.equipes : [],
        deslocamentos: Array.isArray(m300Data && m300Data.deslocamentos) ? m300Data.deslocamentos : [],
        teamsInfoMap: (m300Data && m300Data.teamsInfoMap) || {}
      };
      this._store.addLog(
        'INFO',
        `[ProdutividadeM300] Polo ${pKey}: ${normalized.equipes.length} equipe(s) e ${normalized.deslocamentos.length} deslocamento(s) consolidados (${elapsed}ms).`
      );
      cycleCtx.m300ByPolo.set(pKey, normalized);
      return normalized;
    } catch (err) {
      this._store.addLog('WARN', `[ProdutividadeM300] Falha ao consultar Spotfire M300: ${err.message}`);
      cycleCtx.m300ByPolo.set(pKey, emptyData);
      return emptyData;
    }
  }

  async getSdeForOrdem(cycleCtx, ordem) {
    const key = String(ordem || '').trim();
    if (!key) return null;
    if (cycleCtx.sdeByOrdem.has(key)) {
      return cycleCtx.sdeByOrdem.get(key);
    }

    if (
      !cycleCtx.requiredSources.has('sde') ||
      !this._sde ||
      !isSourceGloballyEnabled(cycleCtx.cfg, 'sde')
    ) {
      cycleCtx.sdeByOrdem.set(key, null);
      return null;
    }

    try {
      const details = await this._sde.getIncidenceDetails(key);
      cycleCtx.sdeByOrdem.set(key, details || null);
      return details || null;
    } catch (err) {
      this._store.addLog('WARN', `[SDE] Falha ao consultar detalhes de ${key}: ${err.message}`);
      cycleCtx.sdeByOrdem.set(key, null);
      return null;
    }
  }

  /**
   * Coleta todos os dados necessários de um polo no ciclo (1 request por método da fonte)
   * e aplica o enriquecimento sem batch-info-teams.
   */
  async collectPolo(cycleCtx, polo) {
    const incidencias = await this.getOpenviewForPolo(cycleCtx, polo);
    const ebData = await this.getEquipesBrCeForPolo(cycleCtx, polo);
    const m300Data = await this.getM300ForPolo(cycleCtx, polo);
    const deslocamentosM300 = Array.isArray(m300Data) ? m300Data : (m300Data.deslocamentos || []);

    let teamsInfoMap = {};
    // Base do M300 (equipes com ordens[]) garante funcionamento completo mesmo quando EquipesBrCE estiver desativada
    if (m300Data && m300Data.teamsInfoMap) {
      Object.assign(teamsInfoMap, m300Data.teamsInfoMap);
    }
    if (ebData) {
      Object.assign(teamsInfoMap, ebData.teamsInfoMap || {});
      if (incidencias.length > 0 && this._equipesBrCe) {
        const enrichedCount = await this._equipesBrCe.enrichIncidencias(incidencias, ebData);
        this._store.addLog(
          'INFO',
          `[EquipesBrCE] Polo ${polo}: ${ebData.poloVehicles?.length || 0} viaturas no polo | ${enrichedCount} ocorrências vinculadas.`
        );
      }
    }

    // Enriquece contagem de equipes envolvidas via M300 (essencial quando EquipesBrCE estiver desativada)
    if (incidencias.length > 0 && deslocamentosM300.length > 0) {
      for (const inc of incidencias) {
        const rawOrd = String(inc.ordem || '').trim();
        if (!rawOrd) continue;
        const involved = new Set(Array.isArray(inc.equipesEnvolvidas) ? inc.equipesEnvolvidas : []);
        for (const row of deslocamentosM300) {
          const rOrd = row && (row.ordem || row.incidencia || row.ORDEM || '');
          const rEq = row && String(row.equipe || row.EQUIPE || '').trim().toUpperCase();
          if (rEq && rOrd && isOrderMatching(rOrd, rawOrd)) {
            involved.add(rEq);
          }
        }
        if (involved.size > 0) {
          inc.equipesEnvolvidas = [...involved];
          inc.equipesNaIncidencia = involved.size;
        }
      }
    }

    return {
      incidencias,
      ebData,
      teamsInfoMap,
      deslocamentosM300
    };
  }
}

module.exports = CycleDataCollector;
