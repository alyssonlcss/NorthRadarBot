/**
 * OpenbtRecursosClient
 *
 * Consulta global (1 requisição por ciclo, com cache) ao endpoint
 * GET {OPENBT_API_URL}/api/painel/recursos?departamentos=
 *
 * Qualquer equipe presente na resposta é considerada ativa em turno.
 * Como o endpoint retorna equipes de todo o estado sem identificar o polo,
 * a filtragem por polo é feita pelo LEAD (as 3 primeiras letras do código da equipe),
 * cruzado com os prefixos configurados no polos.json daquele polo.
 */

const http = require('http');
const https = require('https');

function extractTeamLead(rawName) {
  const clean = String(rawName || '').trim().toUpperCase();
  if (!clean) return '';
  const letters = clean.replace(/[^A-Z0-9]/g, '');
  return letters.slice(0, 3);
}

function getPoloLeadsSet(poloObj) {
  const leads = new Set();
  if (!poloObj || !Array.isArray(poloObj.bases)) return leads;
  for (const base of poloObj.bases) {
    const prefixes = [
      ...(Array.isArray(base.emergencyTeams) ? base.emergencyTeams : []),
      ...(Array.isArray(base.otherTeams) ? base.otherTeams : []),
      ...(Array.isArray(base.propria) ? base.propria : []),
      ...(Array.isArray(base.parceira) ? base.parceira : [])
    ];
    for (const p of prefixes) {
      const lead = extractTeamLead(p);
      if (lead.length === 3) leads.add(lead);
    }
  }
  return leads;
}

function normalizeRecurso(item) {
  if (!item || typeof item !== 'object') return null;
  const codigo = String(item.codigo || item.team || item.Team || '').trim().toUpperCase();
  if (!codigo) return null;
  return {
    id: item.id ?? null,
    team: codigo,
    lead: extractTeamLead(codigo),
    estado: String(item.estado || '').trim().toUpperCase(),
    tipo: String(item.tipo || '').trim().toUpperCase(),
    modo: String(item.modo || '').trim().toUpperCase(),
    dataPosicao: item.dataPosicao || null
  };
}

function filterRecursosByPolo(recursos = [], poloObj = null) {
  if (!Array.isArray(recursos) || recursos.length === 0) return [];
  if (!poloObj) return recursos;
  const leadsSet = getPoloLeadsSet(poloObj);
  if (leadsSet.size === 0) return [];
  return recursos.filter((r) => r && r.lead && leadsSet.has(r.lead));
}

function httpGetJson(urlStr, { cookieHeader, referer, timeoutMs = 20000 }) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const transport = parsed.protocol === 'http:' ? http : https;
    const req = transport.request(parsed, {
      method: 'GET',
      rejectUnauthorized: false,
      timeout: timeoutMs,
      headers: {
        Accept: 'application/json',
        'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.8',
        Cookie: cookieHeader,
        Referer: referer
      }
    }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        const status = res.statusCode || 0;
        const contentType = String(res.headers['content-type'] || '').toLowerCase();
        if (status === 401 || status === 403 || (status >= 300 && status < 400)) {
          const err = new Error(`Sessão Painel BT expirada ou redirecionada (HTTP ${status})`);
          err.statusCode = status;
          err.authExpired = true;
          return reject(err);
        }
        if (status < 200 || status >= 300) {
          const err = new Error(`HTTP ${status} ao consultar /api/painel/recursos`);
          err.statusCode = status;
          return reject(err);
        }
        if (!contentType.includes('application/json')) {
          const err = new Error('Resposta não-JSON de /api/painel/recursos (possível redirect SSO)');
          err.authExpired = true;
          return reject(err);
        }
        try {
          resolve(JSON.parse(body));
        } catch (parseErr) {
          reject(new Error(`Falha ao decodificar JSON de /api/painel/recursos: ${parseErr.message}`));
        }
      });
    });

    req.on('timeout', () => req.destroy(new Error(`Timeout (${Math.round(timeoutMs / 1000)}s) em /api/painel/recursos`)));
    req.on('error', reject);
    req.end();
  });
}

class OpenbtRecursosClient {
  constructor(authClient, configStore) {
    this._auth = authClient;
    this._store = configStore || null;
    const envTtl = parseInt(process.env.OPENBT_RECURSOS_CACHE_TTL_MS || '', 10);
    this._ttlMs = Number.isFinite(envTtl) && envTtl >= 15000 ? envTtl : 120000;
    this._cache = { ts: 0, items: [], rawCount: 0, lastSync: null };
    this._inflight = null;
  }

  isConfigured() {
    return Boolean(this._auth && this._auth.isConfigured());
  }

  invalidateCache() {
    this._cache.ts = 0;
  }

  async fetchRecursos({ forceRefresh = false } = {}) {
    const baseUrl = this._auth ? this._auth.getBaseUrl() : '';
    if (!baseUrl) {
      throw new Error('Variável obrigatória ausente no .env: OPENBT_API_URL.');
    }

    if (!forceRefresh && this._cache.ts > 0 && (Date.now() - this._cache.ts) < this._ttlMs && this._cache.items.length > 0) {
      return this._cache;
    }
    if (this._inflight) return this._inflight;

    const promise = (async () => {
      const url = `${baseUrl}/api/painel/recursos?departamentos=`;
      const referer = `${baseUrl}/`;
      let cookieHeader = await this._auth.ensureCookie();
      let rawData;
      try {
        rawData = await httpGetJson(url, { cookieHeader, referer });
      } catch (err) {
        if (err && err.authExpired) {
          if (this._store) this._store.addLog('WARN', `[Painel BT] ${err.message} — renovando sessão SSO...`);
          cookieHeader = await this._auth.reAuthenticate();
          rawData = await httpGetJson(url, { cookieHeader, referer });
        } else {
          throw err;
        }
      }

      const list = Array.isArray(rawData)
        ? rawData
        : (Array.isArray(rawData && rawData.items) ? rawData.items : (Array.isArray(rawData && rawData.recursos) ? rawData.recursos : []));

      const items = list.map(normalizeRecurso).filter(Boolean);
      this._cache = {
        ts: Date.now(),
        items,
        rawCount: list.length,
        lastSync: new Date().toISOString()
      };
      return this._cache;
    })();

    this._inflight = promise;
    promise.finally(() => { this._inflight = null; }).catch(() => {});
    return promise;
  }

  async getRecursosForPolo(poloObj, options = {}) {
    const data = await this.fetchRecursos(options);
    const filtered = filterRecursosByPolo(data.items, poloObj);
    return {
      totalState: data.items.length,
      items: filtered,
      lastSync: data.lastSync
    };
  }
}

function mergeOpenbtIntoBases(items, { basesMap, seenTeams, m300TypeByTeam, classifyTeam, addTeamSource } = {}) {
  if (!Array.isArray(items) || !basesMap || !seenTeams || typeof classifyTeam !== 'function') return 0;
  let added = 0;
  for (const item of items) {
    const eqName = String((item && item.team) || '').trim();
    if (!eqName) continue;
    const cls = classifyTeam(eqName, '');
    if (!cls) continue;
    const bucket = basesMap.get(cls.baseName);
    if (!bucket) continue;
    if (typeof addTeamSource === 'function') addTeamSource(cls.team, 'Painel BT');
    if (seenTeams.has(cls.team)) continue;
    seenTeams.add(cls.team);
    if (cls.category === 'emergency') {
      if (cls.ownership === 'propria') bucket.emergencyPropria.add(cls.team);
      else bucket.emergencyParceira.add(cls.team);
    } else {
      const rawType = (m300TypeByTeam && m300TypeByTeam.get(cls.team)) || item.tipo || '';
      bucket.extrasActive.set(cls.team, rawType);
    }
    added++;
  }
  return added;
}

function pruneTeamsAbsentFromOpenbt(basesMap, openbtItems) {
  if (!basesMap || !Array.isArray(openbtItems) || openbtItems.length === 0) return [];
  const activeSet = new Set(openbtItems.map((i) => String((i && i.team) || '').trim().toUpperCase()).filter(Boolean));
  if (activeSet.size === 0) return [];
  const removed = [];
  for (const bucket of basesMap.values()) {
    for (const t of [...bucket.emergencyPropria]) {
      if (!activeSet.has(t)) { bucket.emergencyPropria.delete(t); removed.push(`${t} (Fora de turno no Painel BT)`); }
    }
    for (const t of [...bucket.emergencyParceira]) {
      if (!activeSet.has(t)) { bucket.emergencyParceira.delete(t); removed.push(`${t} (Fora de turno no Painel BT)`); }
    }
    for (const t of [...bucket.extrasActive.keys()]) {
      if (!activeSet.has(t)) { bucket.extrasActive.delete(t); removed.push(`${t} (Fora de turno no Painel BT)`); }
    }
  }
  return removed;
}

module.exports = {
  OpenbtRecursosClient,
  extractTeamLead,
  getPoloLeadsSet,
  normalizeRecurso,
  filterRecursosByPolo,
  mergeOpenbtIntoBases,
  pruneTeamsAbsentFromOpenbt
};
