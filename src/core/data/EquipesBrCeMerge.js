/**
 * EquipesBrCeMerge
 *
 * Lógica pura de consolidação dos 3 endpoints do EquipesBrCE:
 *   1. /api/teams/vehicles/cached?outros=true
 *   2. /api/incidents
 *   3. /api/incidents/extras
 *
 * Segue o padrão do NorthRadar (PoloDataFetcher): resolve equipes por incidência,
 * equipes em turno, incidências extras (DTs/Anomalias/Programadas) e status por ordem
 * SEM depender de chamadas em lote a /api/teams/info/:equipe.
 */
const { cleanDigits } = require('./EquipesBrCeOrderLookup');

function isPlannedOrder(inc) {
  if (!inc) return false;
  if (Number(inc.PLANNED) === 1 || inc.PLANNED === true || inc.isTrabalhoProgramado === true) return true;
  const norm = (v) => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toUpperCase();
  const tipoText = norm([inc.TIPO, inc.tipo, inc.tipoReclamacao, inc.nivelTensaoComTipo, inc.tipoAgrupamento, inc.subtipo].filter(Boolean).join(' '));
  const causaText = norm([inc.causa, inc.CAUSA, inc.observacao, inc.observacoes, inc.STATUS, inc.status, inc.estado].filter(Boolean).join(' '));
  const allText = `${tipoText} ${causaText}`;
  return (
    allText.includes('PROGRAMAD') ||
    allText.includes('TRABALHO EM TENS') ||
    tipoText.includes('MANUTEN') ||
    causaText.startsWith('MANUTEN')
  );
}

function isClosedExtraStatus(statusRaw) {
  const stUpper = String(statusRaw || '').trim().toUpperCase();
  return (
    stUpper === 'CONCLUIDA' ||
    stUpper === 'CONCLUÍDA' ||
    stUpper === 'LIBERADA' ||
    stUpper === 'RESOLVIDO' ||
    stUpper === 'DISPONIVEL' ||
    stUpper === 'DISPONÍVEL'
  );
}

/**
 * Mescla vehicles (/cached) + incidents (/incidents) + extras (/incidents/extras)
 * no formato unificado de /equipesIncidencias (padrão NorthRadar).
 */
function buildMergedEquipesIncidencias(raw, teamSubstrings = []) {
  const vehicles = Array.isArray(raw && raw.vehicles) ? raw.vehicles : [];
  const incidents = Array.isArray(raw && raw.incidents) ? raw.incidents : [];
  const extras = Array.isArray(raw && raw.extras) ? raw.extras : [];
  const extrasOk = Boolean(raw && raw.extrasOk);

  const incidentMap = new Map();
  const mergedIncidents = [];
  const seenOrders = new Set();

  const addIncidentToMap = (inc) => {
    if (!inc) return;
    const rawOrd = inc.ORDEM || inc.ordem;
    if (!rawOrd) return;
    const norm = String(rawOrd).replace(/^0+/, '');
    const rawKey = String(rawOrd).trim();
    if (!incidentMap.has(norm)) incidentMap.set(norm, inc);
    if (!incidentMap.has(rawKey)) incidentMap.set(rawKey, inc);
    if (!seenOrders.has(norm)) {
      seenOrders.add(norm);
      mergedIncidents.push(inc);
    }
  };

  incidents.forEach(addIncidentToMap);

  // Mapeia incidências extras (DTs, Anomalias, Trabalhos Programados, etc.) por equipe em CREWS
  const crewExtrasMap = new Map();
  const crewHasExtraOrderSet = new Set();
  const crewInPlannedSet = new Set();

  for (const extra of extras) {
    if (!extra || !(extra.ORDEM || extra.ordem)) continue;
    const taggedExtra = { ...extra, ORDEM: extra.ORDEM || extra.ordem, _isExtra: true };
    addIncidentToMap(taggedExtra);

    const crews = Array.isArray(extra.CREWS) ? extra.CREWS : [];
    const closedOrFree = isClosedExtraStatus(extra.STATUS || extra.status);
    const planned = isPlannedOrder(extra);

    for (const crewName of crews) {
      const key = String(crewName || '').trim().toUpperCase();
      if (!key) continue;
      crewHasExtraOrderSet.add(key);
      if (planned && !closedOrFree) {
        crewInPlannedSet.add(key);
      }
    }

    if (closedOrFree) continue;

    for (const crewName of crews) {
      const key = String(crewName || '').trim().toUpperCase();
      if (!key) continue;
      if (!crewExtrasMap.has(key)) crewExtrasMap.set(key, []);
      crewExtrasMap.get(key).push(taggedExtra);
    }
  }

  const equipesDoPolo = vehicles
    .filter((v) => {
      if (!v || !v.Team) return false;
      if (!Array.isArray(teamSubstrings) || teamSubstrings.length === 0) return true;
      return teamSubstrings.some((sub) => String(v.Team).includes(sub));
    })
    .map((v) => {
      const teamKey = String(v.Team).trim().toUpperCase();
      const clone = {
        ...v,
        _rawIncident: v.Incident === undefined ? null : v.Incident,
        _rawIncidentsCount: Array.isArray(v.Incidents) ? v.Incidents.length : 0,
        _rawHasIncident: v.HasIncident,
        _hasExtraOrder: crewHasExtraOrderSet.has(teamKey),
        _extrasVerified: extrasOk
      };

      const orderList = Array.isArray(v.Incidents) ? [...v.Incidents] : [];
      if (
        v.Incident &&
        !orderList.some(
          (o) =>
            (typeof o === 'string'
              ? o.replace(/^0+/, '')
              : String((o && (o.ORDEM || o.ordem)) || '').replace(/^0+/, '')) ===
            String(v.Incident).replace(/^0+/, '')
        )
      ) {
        orderList.push(v.Incident);
      }

      const resolvedIncidents = orderList.map((ord) => {
        if (typeof ord === 'object' && ord !== null) return { ...ord };
        const norm = String(ord).replace(/^0+/, '');
        const found = incidentMap.get(norm) || incidentMap.get(String(ord).trim());
        return found ? { ...found } : { ORDEM: String(ord), STATUS: 'Desconhecido' };
      });

      const extraIncs = crewExtrasMap.get(teamKey) || [];
      if (extraIncs.length > 0) {
        const existingNorms = new Set(
          resolvedIncidents.map((o) => String((o && (o.ORDEM || o.ordem)) || '').replace(/^0+/, ''))
        );
        for (const ex of extraIncs) {
          const exNorm = String(ex.ORDEM || '').replace(/^0+/, '');
          if (exNorm && !existingNorms.has(exNorm)) {
            resolvedIncidents.push({ ...ex });
            existingNorms.add(exNorm);
          }
        }
        clone.HasIncident = true;
      }

      clone.Incidents = resolvedIncidents;
      clone._inProgramada = crewInPlannedSet.has(teamKey) || resolvedIncidents.some((inc) => isPlannedOrder(inc));
      return clone;
    });

  return {
    items: equipesDoPolo,
    incidents: mergedIncidents,
    extras,
    extrasOk,
    incidentMap,
    crewExtrasMap,
    crewHasExtraOrderSet,
    crewInPlannedSet
  };
}

/**
 * Converte o catálogo bruto (/cached + /incidents + /extras) nos mapas indexados
 * consumidos pelo motor de regras e consolidador de deslocamentos, sem usar batch-info.
 */
function buildPoloDataFromRaw(raw, teamSubstrings = [], existingGlobalMap = {}) {
  const allVehicles = Array.isArray(raw && raw.vehicles) ? raw.vehicles : [];
  const merged = buildMergedEquipesIncidencias(raw, teamSubstrings);
  const allMerged = buildMergedEquipesIncidencias(raw, []);

  const orderToVehicle = new Map();
  const orderToTeams = new Map();
  const orderQuantities = {};
  const teamsInfoMap = { ...(existingGlobalMap || {}) };

  const addOrderTeam = (rawOrd, teamName) => {
    if (!rawOrd || !teamName) return;
    const t = String(teamName).trim().toUpperCase();
    const r = String(rawOrd).trim();
    const norm = r.replace(/^0+/, '');
    const digits = cleanDigits(r);
    for (const k of [r, norm, digits]) {
      if (!k) continue;
      if (!orderToTeams.has(k)) orderToTeams.set(k, new Set());
      orderToTeams.get(k).add(t);
    }
  };

  // Indexa CREWS de /incidents e /incidents/extras
  for (const ebInc of merged.incidents) {
    const ord = ebInc && (ebInc.ORDEM || ebInc.ordem);
    if (!ord) continue;
    const norm = String(ord).replace(/^0+/, '');
    if (Array.isArray(ebInc.CREWS)) {
      for (const crew of ebInc.CREWS) {
        addOrderTeam(ord, crew);
      }
    }
    const teamsSet = orderToTeams.get(norm);
    orderQuantities[norm] = Math.max(orderQuantities[norm] || 0, teamsSet ? teamsSet.size : 0);
  }

  for (const v of allMerged.items) {
    const teamName = String(v.Team || '').trim();
    if (!teamName) continue;
    const teamUpper = teamName.toUpperCase();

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

    // Constrói lista de incidentes da equipe a partir do merge (/cached + /incidents + /extras)
    const normalizedOrders = (Array.isArray(v.Incidents) ? v.Incidents : []).map((ordObj) => {
      const ordStr = typeof ordObj === 'object' && ordObj !== null
        ? String(ordObj.ORDEM || ordObj.ordem || '').trim()
        : String(ordObj || '').trim();
      const baseObj = (typeof ordObj === 'object' && ordObj !== null) ? ordObj : {};
      return {
        ...baseObj,
        ordem: ordStr,
        ORDEM: ordStr,
        status: baseObj.STATUS || baseObj.status || v.EstadoAgenda || 'Despachada'
      };
    }).filter((o) => Boolean(o.ordem));

    const prev = teamsInfoMap[teamName] || teamsInfoMap[teamUpper] || {};
    const teamObj = {
      ...prev,
      team: teamName,
      filial: v.Filial || prev.filial || 'N/D',
      status: v.EstadoAgenda || prev.status || 'Indefinido',
      statusDesde: v.EstadoAgendaDesde || null,
      tempoNoStatus,
      technician: v.Name || prev.technician || 'N/A',
      plate: v.Plate || prev.plate || 'N/A',
      shiftStart: v.ShiftStart || '-',
      shiftEnd: v.ShiftEnd || '-',
      scheduledStart: v.ScheduledStart || '-',
      outOfShift: Boolean(v.OutOfShift),
      onBreak: Boolean(v.OnBreak),
      breakStart: v.Breakstart || v.BreakStart || v.breakStart || prev.breakStart || null,
      breakEnd: v.Breakend || v.BreakEnd || v.breakEnd || prev.breakEnd || null,
      etaArrival: v.EtaArrival || '-',
      etaMin: v.EtaMin || null,
      lat: v.Latitude,
      lng: v.Longitude,
      vehicleType: v.VehicleType || v.VehicleTypeTurno || null,
      hasExtraOrder: Boolean(v._hasExtraOrder),
      inProgramada: Boolean(v._inProgramada),
      incidents: normalizedOrders
    };

    teamsInfoMap[teamName] = teamObj;
    teamsInfoMap[teamUpper] = teamObj;

    for (const ordObj of normalizedOrders) {
      const rawOrd = ordObj.ordem;
      addOrderTeam(rawOrd, teamName);
      const norm = rawOrd.replace(/^0+/, '');
      orderToVehicle.set(norm, v);
      orderToVehicle.set(rawOrd, v);
      const digits = cleanDigits(rawOrd);
      if (digits && digits.length >= 5) {
        orderToVehicle.set(digits, v);
      }
      const teamsSet = orderToTeams.get(norm);
      if (teamsSet) {
        orderQuantities[norm] = Math.max(orderQuantities[norm] || 0, teamsSet.size);
      }
    }
  }

  return {
    items: merged.items,
    poloVehicles: merged.items,
    allVehicles,
    incidents: merged.incidents,
    extras: merged.extras,
    extrasOk: merged.extrasOk,
    orderToVehicle,
    orderToTeams,
    orderQuantities,
    teamsInfoMap
  };
}

module.exports = {
  isPlannedOrder,
  buildMergedEquipesIncidencias,
  buildPoloDataFromRaw
};
