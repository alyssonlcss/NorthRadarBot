const fs = require('fs');
const path = require('path');
const {
  cleanDigits,
  isOrderMatching,
  parseAnyTimestamp,
  isOrderSuperseded,
  findTeamsForOrder,
  applySpecificOrderStatus
} = require('./EquipesBrCeOrderLookup');
const {
  buildMergedEquipesIncidencias,
  buildPoloDataFromRaw
} = require('./EquipesBrCeMerge');

function resolveDefaultCatalogTtlMs() {
  const envTtl = parseInt(process.env.EQUIPESBRCE_GLOBAL_CACHE_TTL_MS || '', 10);
  if (Number.isFinite(envTtl) && envTtl >= 15000) return envTtl;
  const cycleMin = Number(process.env.CYCLE_MINUTES || 3);
  return Math.max(15000, cycleMin * 60 * 1000 - 10000);
}

class EquipesBrCeClient {
  constructor(authClient, polosFilePath) {
    this._auth = authClient;
    this._baseUrl = (process.env.EQUIPESBRCE_API || process.env.EQUIPESBRCE_API_URL || '').replace(/\/$/, '');
    this._polosPath = polosFilePath || path.resolve(__dirname, '../../../polos.json');
    this._polosConfig = null;
    this._teamInfoCache = new Map();
    this._teamInfoTtlMs = 90 * 1000;
    this._globalTeamsInfoMap = {};
    this._lastVehicles = [];
    this._lastIncidents = [];
    this._lastExtras = [];
    this._lastCatalogFetchAt = 0;
    this._rawCacheTtlMs = resolveDefaultCatalogTtlMs();
    this._rawCache = { ts: 0, vehicles: [], incidents: [], extras: [], extrasOk: false };
    this._rawInflight = null;
    this._loadPolosConfig();
  }

  getGlobalTeamsInfoMap() {
    return this._globalTeamsInfoMap || {};
  }

  _loadPolosConfig() {
    try {
      if (fs.existsSync(this._polosPath)) {
        this._polosConfig = JSON.parse(fs.readFileSync(this._polosPath, 'utf8'));
      }
    } catch (err) {
      console.warn('[EquipesBrCeClient] Erro ao carregar polos.json:', err.message);
    }
  }

  isSourceEnabled() {
    if (this._auth && typeof this._auth.isSourceEnabled === 'function') {
      return this._auth.isSourceEnabled();
    }
    return true;
  }

  isConfigured() {
    return Boolean(this._baseUrl);
  }

  invalidateRawCache() {
    this._rawCache.ts = 0;
  }

  async _getAuthToken(forceRefresh = false) {
    if (!this.isSourceEnabled()) return null;
    if (!this._auth) return null;
    if (forceRefresh && typeof this._auth.reAuthenticate === 'function') {
      return this._auth.reAuthenticate().catch(() => null);
    }
    if (typeof this._auth.ensureToken === 'function') {
      return this._auth.ensureToken().catch(() => null);
    }
    if (typeof this._auth.getToken === 'function') {
      return this._auth.getToken().catch(() => null);
    }
    return null;
  }

  _buildAuthHeaders(token) {
    const headers = { Accept: 'application/json' };
    if (token) {
      headers.Cookie = `mapa_session=${token}`;
      headers.Authorization = `Bearer ${token}`;
    }
    return headers;
  }

  async _fetchJsonEndpoint(endpointPath, label, tokenOverride = null) {
    if (!this._baseUrl || !this.isSourceEnabled()) return null;
    let token = tokenOverride || await this._getAuthToken(false);
    if (!token) return null;
    const url = `${this._baseUrl}${endpointPath}`;
    try {
      let res = await fetch(url, { method: 'GET', headers: this._buildAuthHeaders(token) });
      if (res.status === 401 && this._auth && typeof this._auth.reAuthenticate === 'function') {
        token = await this._getAuthToken(true);
        if (token) {
          res = await fetch(url, { method: 'GET', headers: this._buildAuthHeaders(token) });
        }
      }
      if (!res.ok) return null;
      return await res.json();
    } catch (err) {
      console.warn(`[EquipesBrCeClient] Erro ao buscar ${label}: ${err.message}`);
      return null;
    }
  }

  async getVehiclesCached(tokenOverride = null) {
    const json = await this._fetchJsonEndpoint('/api/teams/vehicles/cached?outros=true', 'vehicles/cached', tokenOverride);
    if (!json) return [];
    return Array.isArray(json) ? json : (Array.isArray(json.vehicles) ? json.vehicles : []);
  }

  async getIncidents(tokenOverride = null) {
    const json = await this._fetchJsonEndpoint('/api/incidents', '/incidents', tokenOverride);
    if (!json) return [];
    return Array.isArray(json) ? json : (Array.isArray(json.incidents) ? json.incidents : []);
  }

  async getIncidentsExtras(tokenOverride = null) {
    const json = await this._fetchJsonEndpoint('/api/incidents/extras', '/incidents/extras', tokenOverride);
    if (!json) return { items: [], ok: false };
    const items = Array.isArray(json)
      ? json
      : (Array.isArray(json.incidents) ? json.incidents : (Array.isArray(json.items) ? json.items : []));
    return { items, ok: true };
  }

  /**
   * Busca os 3 endpoints globais do EquipesBrCE (/cached, /incidents, /incidents/extras)
   * com cache de ciclo e inflight coalescing: garante apenas 1 request por método no ciclo.
   */
  async fetchRawCatalog({ forceRefresh = false } = {}) {
    if (!this.isConfigured() || !this.isSourceEnabled()) {
      return { ts: 0, vehicles: [], incidents: [], extras: [], extrasOk: false };
    }

    if (!forceRefresh && this._rawCache.ts > 0 && (Date.now() - this._rawCache.ts) < this._rawCacheTtlMs) {
      return this._rawCache;
    }

    if (this._rawInflight) {
      return this._rawInflight;
    }

    const promise = (async () => {
      const token = await this._getAuthToken(false);
      if (!token) {
        return { ts: 0, vehicles: [], incidents: [], extras: [], extrasOk: false };
      }

      const [vehicles, incidents, extrasRes] = await Promise.all([
        this.getVehiclesCached(token),
        this.getIncidents(token),
        this.getIncidentsExtras(token)
      ]);

      const extras = Array.isArray(extrasRes && extrasRes.items) ? extrasRes.items : [];
      const extrasOk = Boolean(extrasRes && extrasRes.ok);

      if (vehicles.length > 0) this._lastVehicles = vehicles;
      if (incidents.length > 0) this._lastIncidents = incidents;
      if (extras.length > 0) this._lastExtras = extras;
      this._lastCatalogFetchAt = Date.now();

      this._rawCache = {
        ts: Date.now(),
        vehicles,
        incidents,
        extras,
        extrasOk
      };
      return this._rawCache;
    })();

    this._rawInflight = promise;
    promise.finally(() => {
      if (this._rawInflight === promise) this._rawInflight = null;
    }).catch(() => {});

    return promise;
  }

  getTeamSubstringsForPolo(poloName) {
    if (!this._polosConfig || !Array.isArray(this._polosConfig.polos)) return [];
    const norm = String(poloName || '').trim().toUpperCase();
    const substrings = [];

    const polo = this._polosConfig.polos.find((p) => String(p.name).toUpperCase() === norm);
    if (polo && Array.isArray(polo.bases)) {
      for (const b of polo.bases) {
        if (Array.isArray(b.emergencyTeams)) substrings.push(...b.emergencyTeams);
        if (Array.isArray(b.otherTeams)) substrings.push(...b.otherTeams);
        if (Array.isArray(b.propria)) substrings.push(...b.propria);
        if (Array.isArray(b.parceira)) substrings.push(...b.parceira);
      }
    }
    return [...new Set(substrings.map((s) => String(s).trim()))].filter(Boolean);
  }

  getTeamSubstringsForPolos(polosParam = 'ATLANTICO') {
    const poloList = (Array.isArray(polosParam) ? polosParam : String(polosParam || 'ATLANTICO').split(','))
      .map((p) => String(p || '').trim().toUpperCase())
      .filter(Boolean);

    const substrings = [];
    for (const p of poloList) {
      substrings.push(...this.getTeamSubstringsForPolo(p));
    }
    return [...new Set(substrings)].filter(Boolean);
  }

  /**
   * Obtém os dados do polo usando apenas /cached + /incidents + /incidents/extras
   * (compartilhando o catálogo único do ciclo, sem batch-info-teams).
   */
  async getEquipesPoloData(poloName, options = {}) {
    if (!this.isConfigured() || !this.isSourceEnabled()) {
      return {
        items: [],
        poloVehicles: [],
        allVehicles: [],
        incidents: [],
        extras: [],
        extrasOk: false,
        orderToVehicle: new Map(),
        orderToTeams: new Map(),
        orderQuantities: {},
        teamsInfoMap: {}
      };
    }

    const raw = await this.fetchRawCatalog({ forceRefresh: Boolean(options.forceRefresh) });
    const teamSubstrings = this.getTeamSubstringsForPolo(poloName);
    const poloData = buildPoloDataFromRaw(raw, teamSubstrings, this._globalTeamsInfoMap);

    // Atualiza mapa global em memória com os dados frescos do catálogo
    Object.assign(this._globalTeamsInfoMap, poloData.teamsInfoMap);
    return poloData;
  }

  /**
   * Unificado (padrão NorthRadar /equipesIncidencias):
   * Busca /cached + /incidents + /incidents/extras em paralelo (1x por ciclo),
   * filtra viaturas dos polos pelo polos.json e mescla v.Incidents + CREWS de extras.
   */
  async getEquipesIncidencias(polosParam = 'ATLANTICO', options = {}) {
    if (!this.isConfigured()) {
      return {
        success: false,
        error: 'EQUIPESBRCE_API não configurado no .env',
        items: [],
        incidents: [],
        extras: [],
        extrasOk: false,
        timestamp: new Date().toISOString()
      };
    }
    if (!this.isSourceEnabled()) {
      return {
        success: false,
        error: 'Fonte EquipesBrCE desativada nas configurações gerais.',
        items: [],
        incidents: [],
        extras: [],
        extrasOk: false,
        timestamp: new Date().toISOString()
      };
    }

    const teamSubstrings = this.getTeamSubstringsForPolos(polosParam);
    const raw = await this.fetchRawCatalog({ forceRefresh: Boolean(options.forceRefresh) });
    const merged = buildMergedEquipesIncidencias(raw, teamSubstrings);

    return {
      success: true,
      items: merged.items,
      incidents: merged.incidents,
      extras: merged.extras,
      extrasOk: merged.extrasOk,
      timestamp: new Date().toISOString()
    };
  }

  /**
   * Enriquece as incidências em memória usando apenas os 3 endpoints (/cached, /incidents, /extras),
   * sem disparar chamadas em lote a /api/teams/info/:equipe.
   */
  async enrichIncidencias(incidencias = [], poloData) {
    if (!Array.isArray(incidencias) || incidencias.length === 0 || !poloData) return 0;
    const { orderToVehicle, orderToTeams, teamsInfoMap } = poloData;
    let count = 0;

    for (const inc of incidencias) {
      const rawOrd = String(inc.ordem || '').trim();
      const normOrd = rawOrd.replace(/^0+/, '');
      const digOrd = this._cleanDigits(rawOrd);

      // Coleta todas as equipes envolvidas na incidência via /incidents, /extras e /cached
      const involvedSet = new Set(Array.isArray(inc.equipesEnvolvidas) ? inc.equipesEnvolvidas : []);
      if (orderToTeams) {
        for (const k of [rawOrd, normOrd, digOrd]) {
          const tSet = k && orderToTeams.get(k);
          if (tSet) {
            for (const tName of tSet) involvedSet.add(tName);
          }
        }
      }

      const veh = (orderToVehicle && (
        orderToVehicle.get(normOrd) ||
        orderToVehicle.get(rawOrd) ||
        (digOrd && orderToVehicle.get(digOrd))
      )) || null;

      if (veh) {
        count++;
        if (veh.Team) involvedSet.add(String(veh.Team).trim().toUpperCase());
        if (!inc.equipe || inc.equipe === '-' || inc.equipe === '—') {
          inc.equipe = veh.Team;
        }
        inc.filial = veh.Filial || inc.filial;
        inc.tecnico = veh.Name || inc.tecnico;
        inc.placa = veh.Plate || inc.placa;
        inc.shiftStart = veh.ShiftStart || inc.shiftStart;
        inc.shiftEnd = veh.ShiftEnd || inc.shiftEnd;
        inc.eta = veh.EtaArrival || inc.eta;
      }

      if (involvedSet.size > 0) {
        inc.equipesEnvolvidas = [...involvedSet];
        inc.equipesNaIncidencia = involvedSet.size;
      }

      const eqName = String(inc.equipe || (veh && veh.Team) || '').trim();
      const tInfo = eqName ? (teamsInfoMap[eqName] || teamsInfoMap[eqName.toUpperCase()]) : null;

      if (tInfo) {
        inc.filial = tInfo.filial || inc.filial;
        inc.tecnico = tInfo.technician || inc.tecnico;
        inc.placa = tInfo.plate || inc.placa;

        const teamIncs = Array.isArray(tInfo.incidents) ? tInfo.incidents : [];
        const specificOrder = teamIncs.find((o) =>
          this._isOrderMatching(o.ordem || o.ORDEM || o.order_number, rawOrd)
        );

        if (specificOrder) {
          applySpecificOrderStatus(inc, specificOrder, tInfo);
        } else {
          inc.statusEquipe = tInfo.status || inc.statusEquipe;
          inc.tempoNoStatus = tInfo.tempoNoStatus || inc.tempoNoStatus;
        }
      }
    }
    return count;
  }

  _cleanDigits(s) {
    return cleanDigits(s);
  }

  _isOrderMatching(a, b) {
    return isOrderMatching(a, b);
  }

  _isOrderSuperseded(targetOrdem, tInfo) {
    return isOrderSuperseded(targetOrdem, tInfo);
  }

  _parseAnyTimestamp(val) {
    return parseAnyTimestamp(val);
  }

  async getTeamInfo(teamName, forceRefresh = false) {
    if (!this._baseUrl || !teamName || !this.isSourceEnabled()) return null;
    const cleanTeam = String(teamName).trim().toUpperCase();
    if (!cleanTeam || cleanTeam === '-' || cleanTeam === '—') return null;

    if (!forceRefresh && this._teamInfoCache.has(cleanTeam)) {
      const cached = this._teamInfoCache.get(cleanTeam);
      if (Date.now() - cached.fetchedAt < this._teamInfoTtlMs) {
        return cached.data;
      }
    }

    let token = await this._getAuthToken(false);
    if (!token) return null;
    const url = `${this._baseUrl}/api/teams/info/${encodeURIComponent(cleanTeam)}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);

    try {
      let res = await fetch(url, { method: 'GET', headers: this._buildAuthHeaders(token), signal: controller.signal });
      if (res.status === 401 && this._auth && typeof this._auth.reAuthenticate === 'function') {
        token = await this._getAuthToken(true);
        if (token) {
          res = await fetch(url, { method: 'GET', headers: this._buildAuthHeaders(token), signal: controller.signal });
        }
      }
      if (!res.ok) return null;
      const json = await res.json();
      const data = (json && json.data && json.data[cleanTeam]) ? json.data[cleanTeam] : (json.data || json);
      if (data) {
        this._teamInfoCache.set(cleanTeam, { fetchedAt: Date.now(), data });
      }
      return data;
    } catch (err) {
      console.warn(`[EquipesBrCeClient] Erro ao buscar dados da equipe ${cleanTeam}: ${err.message}`);
      return null;
    } finally {
      clearTimeout(timeout);
    }
  }

  async getTeamsInfoBatch(teamNames = [], forceRefresh = false) {
    if (!this._baseUrl || !this.isSourceEnabled() || !Array.isArray(teamNames) || teamNames.length === 0) return {};
    const initialToken = await this._getAuthToken(false);
    if (!initialToken) return {};

    const uniqueTeams = [...new Set(teamNames.map((t) => String(t || '').trim().toUpperCase()).filter((t) => t && t !== '-' && t !== '—'))];
    const results = {};
    const concurrency = 10;
    let currentIndex = 0;

    const worker = async () => {
      while (currentIndex < uniqueTeams.length) {
        const team = uniqueTeams[currentIndex++];
        if (!team) continue;
        const info = await this.getTeamInfo(team, forceRefresh);
        if (info) results[team] = info;
      }
    };

    const workers = [];
    for (let i = 0; i < Math.min(concurrency, uniqueTeams.length); i++) {
      workers.push(worker());
    }
    await Promise.all(workers);

    return results;
  }

  async findTeamsForOrder(inciRef, incObj = null, poloHint = null) {
    if (!this.isSourceEnabled()) {
      return { teamsInfoMap: {}, matchedTeams: [] };
    }
    return findTeamsForOrder(this, inciRef, incObj, poloHint);
  }
}

module.exports = EquipesBrCeClient;
