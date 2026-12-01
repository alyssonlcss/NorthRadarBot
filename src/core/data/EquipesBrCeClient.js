const fs = require('fs');
const path = require('path');
const {
  cleanDigits,
  isOrderMatching,
  parseAnyTimestamp,
  isOrderSuperseded,
  findTeamsForOrder
} = require('./EquipesBrCeOrderLookup');

class EquipesBrCeClient {
  constructor(authClient, polosFilePath) {
    this._auth = authClient;
    this._baseUrl = (process.env.EQUIPESBRCE_API || process.env.EQUIPESBRCE_API_URL || '').replace(/\/$/, '');
    this._polosPath = polosFilePath || path.resolve(__dirname, '../../../polos.json');
    this._polosConfig = null;
    this._teamInfoCache = new Map();
    this._teamInfoTtlMs = 90 * 1000; // 90s cache por equipe
    this._globalTeamsInfoMap = {};
    this._lastVehicles = [];
    this._lastIncidents = [];
    this._lastCatalogFetchAt = 0;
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

  isConfigured() {
    return Boolean(this._baseUrl);
  }

  async _getAuthToken(forceRefresh = false) {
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

  async getVehiclesCached() {
    if (!this._baseUrl) return [];
    let token = await this._getAuthToken(false);
    const url = `${this._baseUrl}/api/teams/vehicles/cached`;
    try {
      const headers = { Accept: 'application/json' };
      if (token) headers['Authorization'] = `Bearer ${token}`;
      let res = await fetch(url, { method: 'GET', headers });
      if (res.status === 401 && this._auth && typeof this._auth.reAuthenticate === 'function') {
        token = await this._getAuthToken(true);
        if (token) {
          headers['Authorization'] = `Bearer ${token}`;
          res = await fetch(url, { method: 'GET', headers });
        }
      }
      if (!res.ok) return [];
      const json = await res.json();
      return Array.isArray(json) ? json : (Array.isArray(json.vehicles) ? json.vehicles : []);
    } catch (err) {
      console.warn(`[EquipesBrCeClient] Erro ao buscar vehicles/cached: ${err.message}`);
      return [];
    }
  }

  async getIncidents() {
    if (!this._baseUrl) return [];
    let token = await this._getAuthToken(false);
    const url = `${this._baseUrl}/api/incidents`;
    try {
      const headers = { Accept: 'application/json' };
      if (token) headers['Authorization'] = `Bearer ${token}`;
      let res = await fetch(url, { method: 'GET', headers });
      if (res.status === 401 && this._auth && typeof this._auth.reAuthenticate === 'function') {
        token = await this._getAuthToken(true);
        if (token) {
          headers['Authorization'] = `Bearer ${token}`;
          res = await fetch(url, { method: 'GET', headers });
        }
      }
      if (!res.ok) return [];
      const json = await res.json();
      return Array.isArray(json) ? json : (Array.isArray(json.incidents) ? json.incidents : []);
    } catch (err) {
      console.warn(`[EquipesBrCeClient] Erro ao buscar /incidents: ${err.message}`);
      return [];
    }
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

  /**
   * Obtém em paralelo os dados do EquipesBrCE (/cached + /incidents)
   * e monta mapas indexados para enriquecimento instantâneo do ciclo.
   */
  async getEquipesPoloData(poloName) {
    if (!this.isConfigured()) {
      return { poloVehicles: [], allVehicles: [], incidents: [], orderToVehicle: new Map(), teamsInfoMap: {} };
    }

    const [allVehicles, incidents] = await Promise.all([
      this.getVehiclesCached(),
      this.getIncidents()
    ]);

    if (allVehicles.length > 0) this._lastVehicles = allVehicles;
    if (incidents.length > 0) this._lastIncidents = incidents;
    this._lastCatalogFetchAt = Date.now();

    const teamSubstrings = this.getTeamSubstringsForPolo(poloName);
    const poloVehicles = allVehicles.filter((v) => {
      if (!v.Team) return false;
      if (teamSubstrings.length === 0) return true;
      return teamSubstrings.some((sub) => String(v.Team).includes(sub));
    });

    const orderToVehicle = new Map();
    const orderToTeams = new Map();
    const teamsInfoMap = { ...this._globalTeamsInfoMap };

    const addOrderTeam = (rawOrd, teamName) => {
      if (!rawOrd || !teamName) return;
      const t = String(teamName).trim().toUpperCase();
      const r = String(rawOrd).trim();
      const norm = r.replace(/^0+/, '');
      const digits = this._cleanDigits(r);
      for (const k of [r, norm, digits]) {
        if (!k) continue;
        if (!orderToTeams.has(k)) orderToTeams.set(k, new Set());
        orderToTeams.get(k).add(t);
      }
    };

    // Indexa CREWS vindas de /api/incidents do EquipesBrCE
    for (const ebInc of incidents) {
      const ord = ebInc && (ebInc.ORDEM || ebInc.ordem);
      if (ord && Array.isArray(ebInc.CREWS)) {
        for (const crew of ebInc.CREWS) {
          addOrderTeam(ord, crew);
        }
      }
    }

    for (const v of allVehicles) {
      const teamName = String(v.Team || '').trim();
      if (!teamName) continue;

      let tempoNoStatus = '-';
      if (v.EstadoAgendaDesde) {
        const dt = new Date(v.EstadoAgendaDesde);
        if (!isNaN(dt.getTime())) {
          const diffMin = Math.max(0, Math.round((Date.now() - dt.getTime()) / 60000));
          const h = Math.floor(diffMin / 60);
          const m = diffMin % 60;
          tempoNoStatus = h > 0 ? `${h}h ${m}m` : `${m}m`;
        }
      }

      teamsInfoMap[teamName] = {
        ...(teamsInfoMap[teamName] || {}),
        team: teamName,
        filial: v.Filial || teamsInfoMap[teamName]?.filial || 'N/D',
        status: v.EstadoAgenda || teamsInfoMap[teamName]?.status || 'Indefinido',
        statusDesde: v.EstadoAgendaDesde || null,
        tempoNoStatus,
        technician: v.Name || 'N/A',
        plate: v.Plate || 'N/A',
        shiftStart: v.ShiftStart || '-',
        shiftEnd: v.ShiftEnd || '-',
        scheduledStart: v.ScheduledStart || '-',
        breakStart: v.Breakstart || v.BreakStart || v.breakStart || teamsInfoMap[teamName]?.breakStart || null,
        breakEnd: v.Breakend || v.BreakEnd || v.breakEnd || teamsInfoMap[teamName]?.breakEnd || null,
        etaArrival: v.EtaArrival || '-',
        etaMin: v.EtaMin || null,
        lat: v.Latitude,
        lng: v.Longitude,
        vehicleType: v.VehicleType || v.VehicleTypeTurno || null
      };

      const orders = [];
      if (v.Incident) orders.push(v.Incident);
      if (Array.isArray(v.Incidents)) orders.push(...v.Incidents);

      for (const ord of orders) {
        const raw = String(typeof ord === 'object' ? ord.ORDEM || ord.ordem : ord).trim();
        if (raw) {
          addOrderTeam(raw, teamName);
          const norm = raw.replace(/^0+/, '');
          orderToVehicle.set(norm, v);
          orderToVehicle.set(raw, v);
          const digits = raw.replace(/\D/g, '').replace(/^0+/, '');
          if (digits && digits.length >= 5) {
            orderToVehicle.set(digits, v);
          }
        }
      }
    }

    return {
      poloVehicles,
      allVehicles,
      incidents,
      orderToVehicle,
      orderToTeams,
      teamsInfoMap
    };
  }

  /**
   * Unificado (padrão NorthRadar /equipesIncidencias):
   * Busca /api/teams/vehicles/cached e /api/incidents em paralelo, filtra viaturas dos polos
   * pelo polos.json e substitui cada ordem em v.Incidents pelo objeto completo de /api/incidents.
   */
  async getEquipesIncidencias(polosParam = 'ATLANTICO') {
    if (!this.isConfigured()) {
      return {
        success: false,
        error: 'EQUIPESBRCE_API não configurado no .env',
        items: [],
        incidents: [],
        timestamp: new Date().toISOString()
      };
    }

    const poloList = (Array.isArray(polosParam) ? polosParam : String(polosParam || 'ATLANTICO').split(','))
      .map((p) => String(p || '').trim().toUpperCase())
      .filter(Boolean);

    let teamSubstrings = [];
    if (this._polosConfig && Array.isArray(this._polosConfig.polos)) {
      poloList.forEach((p) => {
        const poloData = this._polosConfig.polos.find((x) => String(x.name).toUpperCase() === p);
        if (poloData && Array.isArray(poloData.bases)) {
          poloData.bases.forEach((base) => {
            if (Array.isArray(base.emergencyTeams)) teamSubstrings.push(...base.emergencyTeams);
            if (Array.isArray(base.otherTeams)) teamSubstrings.push(...base.otherTeams);
          });
        }
      });
    }
    teamSubstrings = [...new Set(teamSubstrings.map((s) => String(s).trim()))].filter(Boolean);

    const [vehicles, incidents] = await Promise.all([
      this.getVehiclesCached(),
      this.getIncidents()
    ]);

    if (vehicles.length > 0) this._lastVehicles = vehicles;
    if (incidents.length > 0) this._lastIncidents = incidents;
    this._lastCatalogFetchAt = Date.now();

    const equipesDoPolo = vehicles
      .filter((v) => {
        if (!v || !v.Team) return false;
        if (teamSubstrings.length === 0) return true;
        return teamSubstrings.some((sub) => String(v.Team).includes(sub));
      })
      .map((v) => ({ ...v }));

    const incidentMap = new Map();
    incidents.forEach((inc) => {
      if (inc && inc.ORDEM) {
        const norm = String(inc.ORDEM).replace(/^0+/, '');
        incidentMap.set(norm, inc);
        incidentMap.set(String(inc.ORDEM).trim(), inc);
      }
    });

    equipesDoPolo.forEach((v) => {
      const orderList = [];
      if (Array.isArray(v.Incidents)) {
        orderList.push(...v.Incidents);
      }
      if (
        v.Incident &&
        !orderList.some(
          (o) =>
            (typeof o === 'string' ? o.replace(/^0+/, '') : String(o?.ORDEM || '').replace(/^0+/, '')) ===
            String(v.Incident).replace(/^0+/, '')
        )
      ) {
        orderList.push(v.Incident);
      }

      v.Incidents = orderList.map((ord) => {
        if (typeof ord === 'object' && ord !== null) return ord;
        const norm = String(ord).replace(/^0+/, '');
        const found = incidentMap.get(norm) || incidentMap.get(String(ord).trim());
        if (found) {
          return { ...found };
        }
        return { ORDEM: String(ord), STATUS: 'Desconhecido' };
      });
    });

    return {
      success: true,
      items: equipesDoPolo,
      incidents,
      timestamp: new Date().toISOString()
    };
  }

  /**
   * Enriquece as incidências com os dados em tempo real do EquipesBrCE.
   * Utiliza tanto o cache em lote (/cached) quanto o endpoint detalhado (/api/teams/info/:equipe).
   */
  async enrichIncidencias(incidencias = [], poloData) {
    if (!Array.isArray(incidencias) || incidencias.length === 0 || !poloData) return 0;
    const { orderToVehicle, orderToTeams, teamsInfoMap, poloVehicles } = poloData;
    let count = 0;

    // 1. Identificar TODAS as equipes do polo + equipes vinculadas às ocorrências (Openview + /cached + /incidents CREWS)
    // Isso garante que mesmo equipes que JÁ CONCLUÍRAM/LIBERARAM as 4 etapas de uma incidência e assumiram outra ordem
    // tenham seu histórico completo (.incidents) carregado em teamsInfoMap!
    const relevantTeams = new Set();

    if (Array.isArray(poloVehicles)) {
      for (const pv of poloVehicles) {
        if (pv && pv.Team) {
          const vt = String(pv.Team).trim().toUpperCase();
          relevantTeams.add(vt);
          // Inclui turnos anteriores (A, B, C) da mesma viatura do polo para capturar 1ª equipe que já encerrou turno
          const sm = vt.match(/^([A-Z]{2,5}-[A-Z]{2,4}-\d{2,4})[A-Z]$/);
          if (sm) {
            for (const suffix of ['A', 'B', 'C']) {
              relevantTeams.add(`${sm[1]}${suffix}`);
            }
          }
        }
      }
    }

    for (const inc of incidencias) {
      for (const field of [inc.equipe, inc.equipeAtribuida, inc.equipeDeslocada, inc.openviewAtribuida, inc.openviewDeslocada, inc.recurso]) {
        const eq = String(field || '').trim();
        if (eq && eq !== '-' && eq !== '—') relevantTeams.add(eq);
      }

      const rawOrd = String(inc.ordem || '').trim();
      const normOrd = rawOrd.replace(/^0+/, '');
      const digOrd = this._cleanDigits(rawOrd);

      const veh = orderToVehicle && (
        orderToVehicle.get(normOrd) ||
        orderToVehicle.get(rawOrd) ||
        (digOrd && orderToVehicle.get(digOrd))
      );
      if (veh && veh.Team) relevantTeams.add(veh.Team.trim());

      if (orderToTeams) {
        for (const k of [rawOrd, normOrd, digOrd]) {
          const tSet = k && orderToTeams.get(k);
          if (tSet) {
            for (const tName of tSet) relevantTeams.add(tName);
          }
        }
      }
    }

    // 2. Buscar detalhes completos das equipes (/api/teams/info/:equipe) com cache TTL
    if (relevantTeams.size > 0) {
      const teamsToFetch = [...relevantTeams];
      const fetchedInfos = await this.getTeamsInfoBatch(teamsToFetch);
      for (const [teamName, tInfo] of Object.entries(fetchedInfos)) {
        if (tInfo) {
          const allOrderArrays = [];
          for (const prop of ['incidents', 'all_active_orders', 'incidencias_ativas', 'incidents_history', 'closed_incidents', 'incidencias']) {
            if (Array.isArray(tInfo[prop])) {
              allOrderArrays.push(...tInfo[prop]);
            }
          }
          // Deduplica ordens da equipe preservando a mais completa
          const seenOrders = new Map();
          for (const ordObj of allOrderArrays) {
            if (!ordObj) continue;
            const ok = String(ordObj.ordem || ordObj.ORDEM || ordObj.order_number || '').trim();
            if (!ok) continue;
            if (!seenOrders.has(ok) || (ordObj.released_raw || ordObj.arrival_raw || ordObj.dispatched_raw)) {
              seenOrders.set(ok, ordObj);
            }
          }
          const rawIncidents = seenOrders.size > 0 ? [...seenOrders.values()] : [];

          const mergedTeamObj = {
            ...(teamsInfoMap[teamName] || {}),
            ...tInfo,
            team: teamName,
            filial: tInfo.filial || teamsInfoMap[teamName]?.filial || 'N/D',
            breakStart: tInfo.Breakstart || tInfo.BreakStart || tInfo.breakStart || teamsInfoMap[teamName]?.breakStart || null,
            breakEnd: tInfo.Breakend || tInfo.BreakEnd || tInfo.breakEnd || teamsInfoMap[teamName]?.breakEnd || null,
            incidents: rawIncidents,
            breaks: Array.isArray(tInfo.breaks) ? tInfo.breaks : []
          };
          teamsInfoMap[teamName] = mergedTeamObj;
          teamsInfoMap[teamName.toUpperCase()] = mergedTeamObj;
          this._globalTeamsInfoMap[teamName] = mergedTeamObj;
          this._globalTeamsInfoMap[teamName.toUpperCase()] = mergedTeamObj;
        }
      }
    }

    for (const inc of incidencias) {
      const rawOrd = String(inc.ordem || '').trim();
      const normOrd = rawOrd.replace(/^0+/, '');
      const digOrd = this._cleanDigits(rawOrd);

      const veh = (orderToVehicle && (
        orderToVehicle.get(normOrd) || 
        orderToVehicle.get(rawOrd) || 
        (digOrd && orderToVehicle.get(digOrd))
      )) || null;

      if (veh) {
        count++;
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

      const eqName = String(inc.equipe || (veh && veh.Team) || '').trim();
      const tInfo = eqName ? (teamsInfoMap[eqName] || teamsInfoMap[eqName.toUpperCase()]) : null;

      if (tInfo) {
        inc.filial = tInfo.filial || inc.filial;
        inc.tecnico = tInfo.technician || inc.tecnico;
        inc.placa = tInfo.plate || inc.placa;

        // Procura a ordem específica desta incidência dentro dos incidentes da equipe
        const teamIncs = Array.isArray(tInfo.incidents) ? tInfo.incidents : [];
        const specificOrder = teamIncs.find(o => {
          return this._isOrderMatching(o.ordem || o.ORDEM || o.order_number, rawOrd);
        });

        if (specificOrder) {
          // Usa o status real DA ORDEM ESPECÍFICA (não do veículo geral)
          const st = String(specificOrder.status || '').toUpperCase().trim();
          const libTs = this._parseAnyTimestamp(specificOrder.released_raw || specificOrder.field_complete_raw);
          const arrTs = this._parseAnyTimestamp(specificOrder.arrival_raw);
          const dispTs = this._parseAnyTimestamp(specificOrder.dispatched_raw);
          const assTs = this._parseAnyTimestamp(specificOrder.assigned_raw);

          // REGRA: Se algum horário de etapa anterior for maior que liberada, a equipe NÃO foi concluída!
          const hasStageAfterLiberada = !isNaN(libTs) && (
            (!isNaN(arrTs) && arrTs > libTs) ||
            (!isNaN(dispTs) && dispTs > libTs) ||
            (!isNaN(assTs) && assTs > libTs)
          );

          const isConcluded = !hasStageAfterLiberada && (
            st.includes('CONCLU') || st.includes('FINALIZ') || !isNaN(libTs)
          );

          if (isConcluded) {
            inc.statusEquipe = '✅ Concluída';
            inc.tempoNoStatus = '-';
          } else if (!isNaN(arrTs) && (!hasStageAfterLiberada || arrTs > libTs)) {
            inc.statusEquipe = '🛠️ No Local';
          } else if (!isNaN(dispTs) && (!hasStageAfterLiberada || dispTs > libTs)) {
            inc.statusEquipe = '🚚 A Caminho';
          } else if (!isNaN(assTs) && (!hasStageAfterLiberada || assTs > libTs)) {
            inc.statusEquipe = '📲 Atribuída';
          } else if (st === 'NO LOCAL' || specificOrder.arrival_raw) {
            inc.statusEquipe = '🛠️ No Local';
          } else if (st === 'A CAMINHO' || specificOrder.dispatched_raw) {
            inc.statusEquipe = '🚚 A Caminho';
          } else if (st === 'DESPACHADA' || st === 'ATRIBUIDA' || specificOrder.assigned_raw) {
            inc.statusEquipe = '📲 Atribuída';
          } else {
            inc.statusEquipe = specificOrder.status || tInfo.status;
          }

          // Tempo na etapa da ordem específica (apenas se não estiver concluída)
          if (inc.statusEquipe !== '✅ Concluída') {
            let lastTs = null;
            if (inc.statusEquipe.includes('No Local')) lastTs = specificOrder.arrival_raw;
            else if (inc.statusEquipe.includes('A Caminho')) lastTs = specificOrder.dispatched_raw;
            else if (inc.statusEquipe.includes('Atribuída')) lastTs = specificOrder.assigned_raw;
            else lastTs = specificOrder.arrival_raw || specificOrder.dispatched_raw || specificOrder.assigned_raw;

            if (lastTs) {
              const parsedTs = this._parseAnyTimestamp(lastTs);
              if (!isNaN(parsedTs)) {
                const diffMin = Math.max(0, Math.round((Date.now() - parsedTs) / 60000));
                const h = Math.floor(diffMin / 60);
                const m = diffMin % 60;
                inc.tempoNoStatus = h > 0 ? `${h}h ${m}m` : `${m}m`;
              }
            }
          }
        } else {
          // Se não houver detalhes por ordem, usa o status geral da equipe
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
    if (!this._baseUrl || !teamName) return null;
    const cleanTeam = String(teamName).trim().toUpperCase();
    if (!cleanTeam || cleanTeam === '-' || cleanTeam === '—') return null;

    if (!forceRefresh && this._teamInfoCache.has(cleanTeam)) {
      const cached = this._teamInfoCache.get(cleanTeam);
      if (Date.now() - cached.fetchedAt < this._teamInfoTtlMs) {
        return cached.data;
      }
    }

    let token = await this._getAuthToken(false);
    const url = `${this._baseUrl}/api/teams/info/${encodeURIComponent(cleanTeam)}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);

    try {
      const headers = { Accept: 'application/json' };
      if (token) headers['Authorization'] = `Bearer ${token}`;

      let res = await fetch(url, { method: 'GET', headers, signal: controller.signal });
      if (res.status === 401 && this._auth && typeof this._auth.reAuthenticate === 'function') {
        token = await this._getAuthToken(true);
        if (token) {
          headers['Authorization'] = `Bearer ${token}`;
          res = await fetch(url, { method: 'GET', headers, signal: controller.signal });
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
    if (!this._baseUrl || !Array.isArray(teamNames) || teamNames.length === 0) return {};

    const uniqueTeams = [...new Set(teamNames.map((t) => String(t || '').trim().toUpperCase()).filter((t) => t && t !== '-' && t !== '—'))];
    const results = {};
    const concurrency = 10;
    let currentIndex = 0;

    const worker = async () => {
      while (currentIndex < uniqueTeams.length) {
        const team = uniqueTeams[currentIndex++];
        if (!team) continue;
        const info = await this.getTeamInfo(team, forceRefresh);
        if (info) {
          results[team] = info;
        }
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
    return findTeamsForOrder(this, inciRef, incObj, poloHint);
  }
}

module.exports = EquipesBrCeClient;
