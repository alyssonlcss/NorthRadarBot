/**
 * ShiftEmergencyFilter
 *
 * Identifica equipes que NÃO estão sendo utilizadas na emergência real:
 * 1) Incidências do OpenView cujo `tipo` ou `causa` contenha variações de
 *    "programada", "manutenção" ou "obras" (singular/plural, masc./fem., com/sem acento).
 * 2) Incidências do OpenView cuja `observacao` contenha "#ID" (SDU).
 *
 * A equipe só é excluída da contagem de emergência se essa incidência não-emergencial
 * for a ÚNICA ordem/incidência dela (verificado cruzando as ordens do Produtividade M300
 * do Spotfire com as incidências do OpenView).
 */

function stripAccents(str) {
  return String(str || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function normalizeOrderKey(raw) {
  const s = String(raw || '').trim().toUpperCase();
  if (!s || s === '-' || s === '—' || s === '(EMPTY)') return '';
  return s.replace(/^0+/, '') || s;
}

const NON_EMERGENCY_TIPO_CAUSA_REGEX = /\b(programad[oa]s?|programac(?:ao|oes)|manutenc(?:ao|oes)|manut\.?|obras?|trabalho\s+em\s+tensao)\b/i;
const SDU_OBS_REGEX = /(?:#\s*ID|\bID\s*:\s*\d+|\bSDU\b)/i;

function isNonEmergencyIncidence(inc) {
  if (!inc || typeof inc !== 'object') {
    return { nonEmergency: false, reason: null };
  }

  const tipoCausaRaw = [
    inc.tipo,
    inc.tipoReclamacao,
    inc.tipoAgrupamento,
    inc.nivelTensaoComTipo,
    inc.causa,
    inc.causaInc,
    inc.descricaoCausa,
    inc.estado
  ].filter(Boolean).join(' ');

  const tipoCausaNorm = stripAccents(tipoCausaRaw);
  if (tipoCausaNorm && NON_EMERGENCY_TIPO_CAUSA_REGEX.test(tipoCausaNorm)) {
    return { nonEmergency: true, reason: 'Programada/Manutenção/Obras' };
  }

  const obsRaw = [inc.observacao, inc.observacoes].filter(Boolean).join(' ');
  if (obsRaw && SDU_OBS_REGEX.test(obsRaw)) {
    return { nonEmergency: true, reason: 'SDU (ID)' };
  }

  return { nonEmergency: false, reason: null };
}

/**
 * Retorna um Map<TEAM_UPPER, { ordem, reason }> com as equipes cuja ÚNICA incidência
 * registrada (cruzando OpenView + ordens do Produtividade M300) é não-emergencial.
 */
function findExcludedNonEmergencyTeams({ openviewIncidencias = [], m300Merged = null } = {}) {
  const incByOrder = new Map();
  const ordersByTeam = new Map();

  const addTeamOrder = (teamRaw, orderRaw) => {
    const team = String(teamRaw || '').trim().toUpperCase();
    const ordKey = normalizeOrderKey(orderRaw);
    if (!team || !ordKey) return;
    if (!ordersByTeam.has(team)) ordersByTeam.set(team, new Set());
    ordersByTeam.get(team).add(ordKey);
  };

  // 1. Indexa incidências do OpenView por número de ordem e associa à equipe atribuída/deslocada
  for (const inc of (Array.isArray(openviewIncidencias) ? openviewIncidencias : [])) {
    if (!inc) continue;
    const ordKey = normalizeOrderKey(inc.ordem || inc.numero);
    if (ordKey) {
      incByOrder.set(ordKey, inc);
      const eq = inc.equipe || inc.equipeAtribuida || inc.equipeDeslocada || '';
      if (eq) addTeamOrder(eq, ordKey);
    }
  }

  // 2. Agrega todas as ordens da equipe vindas do Produtividade M300 (emTurno + turnoFinalizado)
  if (m300Merged) {
    const entries = [
      ...(Array.isArray(m300Merged.emTurno) ? m300Merged.emTurno : []),
      ...(Array.isArray(m300Merged.turnoFinalizado) ? m300Merged.turnoFinalizado : [])
    ];
    for (const eq of entries) {
      const team = String((eq && (eq.Equipe || eq.equipe)) || '').trim().toUpperCase();
      if (!team) continue;
      if (eq['Incidência']) addTeamOrder(team, eq['Incidência']);
      for (const ord of (Array.isArray(eq.ordens) ? eq.ordens : [])) {
        if (ord && (ord.Ordem || ord.ordem)) {
          addTeamOrder(team, ord.Ordem || ord.ordem);
        }
      }
    }
  }

  // 3. Exclui equipes cuja única incidência (ou todas as incidências conhecidas) seja não-emergencial
  const excluded = new Map();
  for (const [team, ordersSet] of ordersByTeam.entries()) {
    if (ordersSet.size === 0) continue;
    let allNonEmergency = true;
    let lastReason = '';
    let lastOrder = '';
    for (const ordKey of ordersSet) {
      const inc = incByOrder.get(ordKey);
      if (!inc) {
        allNonEmergency = false;
        break;
      }
      const check = isNonEmergencyIncidence(inc);
      if (!check.nonEmergency) {
        allNonEmergency = false;
        break;
      }
      lastReason = check.reason;
      lastOrder = inc.ordem || ordKey;
    }
    if (allNonEmergency && lastReason) {
      excluded.set(team, { ordem: lastOrder, reason: lastReason });
    }
  }

  return excluded;
}

function applyNonEmergencyExclusion(basesMap, { openviewIncidencias = [], m300Merged = null, ordersByTeam = null } = {}) {
  const excluded = findExcludedNonEmergencyTeams({ openviewIncidencias, m300Merged });
  const removed = [];

  for (const bucket of basesMap.values()) {
    // 1. Remove de Emergência (Própria/Parceira) e de Extras equipes cuja única/todas ordens sejam não-emergenciais (Programada/Manut/Obras/SDU)
    for (const [team, info] of excluded.entries()) {
      const delEmerg = bucket.emergencyPropria.delete(team) || bucket.emergencyParceira.delete(team);
      const delExtra = bucket.extrasActive.delete(team);
      if (delEmerg || delExtra) {
        removed.push(`${team} (${info.ordem}: ${info.reason})`);
      }
    }

    // 2. Equipes Extras sem nenhuma incidência/ordem registrada não estão atuando na emergência
    if (ordersByTeam) {
      for (const extraTeam of [...bucket.extrasActive.keys()]) {
        const teamOrders = ordersByTeam.get(extraTeam) || [];
        if (teamOrders.length === 0) {
          bucket.extrasActive.delete(extraTeam);
          removed.push(`${extraTeam} (Extra sem incidência registrada)`);
        }
      }
    }
  }

  return removed;
}

function collectTeamOrdersMap({ openviewIncidencias = [], m300Merged = null, ebData = null } = {}) {
  const map = new Map();
  const add = (teamRaw, orderRaw) => {
    const team = String(teamRaw || '').trim().toUpperCase();
    const ord = String(orderRaw || '').trim();
    const key = normalizeOrderKey(ord);
    if (!team || !key) return;
    if (!map.has(team)) map.set(team, new Map());
    if (!map.get(team).has(key)) map.get(team).set(key, ord);
  };

  for (const inc of (Array.isArray(openviewIncidencias) ? openviewIncidencias : [])) {
    if (!inc) continue;
    const ord = inc.ordem || inc.numero || '';
    if (!ord) continue;
    const eq1 = inc.equipe || inc.equipeAtribuida || '';
    const eq2 = inc.equipeDeslocada || '';
    if (eq1 && eq1 !== '-') add(eq1, ord);
    if (eq2 && eq2 !== '-') add(eq2, ord);
  }

  if (m300Merged) {
    const entries = [
      ...(Array.isArray(m300Merged.emTurno) ? m300Merged.emTurno : []),
      ...(Array.isArray(m300Merged.turnoFinalizado) ? m300Merged.turnoFinalizado : [])
    ];
    for (const eq of entries) {
      const team = String((eq && (eq.Equipe || eq.equipe)) || '').trim().toUpperCase();
      if (!team) continue;
      if (eq['Incidência']) add(team, eq['Incidência']);
      for (const o of (Array.isArray(eq.ordens) ? eq.ordens : [])) {
        if (o && (o.Ordem || o.ordem)) add(team, o.Ordem || o.ordem);
      }
    }
  }

  const ebItems = (ebData && Array.isArray(ebData.items)) ? ebData.items : [];
  for (const v of ebItems) {
    if (!v || !v.Team) continue;
    if (v.Incident) add(v.Team, v.Incident);
    if (Array.isArray(v.Incidents)) {
      for (const o of v.Incidents) add(v.Team, typeof o === 'object' ? (o.ordem || o.INCIDENT || o.ID || '') : o);
    }
  }

  const result = new Map();
  for (const [team, ordMap] of map.entries()) {
    result.set(team, [...ordMap.values()]);
  }
  return result;
}

function buildShiftAuditEntry({
  polo,
  scheduleLabel,
  generatedAtLabel,
  mode = 'PRÉVIA',
  status = 'OK',
  basesMap,
  ordersByTeam,
  sourcesByTeam = null,
  removedNonEmerg = [],
  extraTeamTags = null,
  abbreviateTeamType = null
}) {
  const getOrders = (team) => (ordersByTeam && ordersByTeam.get(team)) || [];
  const getSources = (team) => (sourcesByTeam && sourcesByTeam.has(team)) ? [...sourcesByTeam.get(team)] : [];
  const bases = [];
  for (const bucket of (basesMap ? basesMap.values() : [])) {
    bases.push({
      baseName: bucket.baseName,
      emgPropria: [...bucket.emergencyPropria].sort().map((t) => ({ team: t, orders: getOrders(t), sources: getSources(t) })),
      emgParceira: [...bucket.emergencyParceira].sort().map((t) => ({ team: t, orders: getOrders(t), sources: getSources(t) })),
      extras: [...bucket.extrasActive.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([t, rawType]) => ({
          team: t,
          tipo: typeof abbreviateTeamType === 'function' ? abbreviateTeamType(rawType, t, extraTeamTags) : (rawType || 'Extra'),
          orders: getOrders(t),
          sources: getSources(t)
        }))
    });
  }
  return {
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    mode,
    status,
    polo,
    scheduleLabel: scheduleLabel || 'Tempo Real',
    generatedAtLabel: generatedAtLabel || '',
    excluded: [...removedNonEmerg],
    bases
  };
}

function extractM300DailyRows(m300Merged) {
  if (!m300Merged) return [];
  const allToday = [...(m300Merged.emTurno || []), ...(m300Merged.turnoFinalizado || [])];
  const rows = [];
  for (const eq of allToday) {
    const ordList = Array.isArray(eq.ordens) ? eq.ordens : [];
    if (ordList.length > 0) {
      for (const o of ordList) {
        rows.push({ equipe: eq.Equipe, ordem: o.Ordem, filial: eq.Base, emTrabalho: eq.statusTurno === 'EM_TURNO' });
      }
    } else if (eq.statusTurno === 'EM_TURNO') {
      rows.push({ equipe: eq.Equipe, ordem: '', filial: eq.Base, emTrabalho: true });
    }
  }
  return rows;
}

function buildM300TypeMap(m300Merged) {
  const map = new Map();
  if (!m300Merged) return map;
  const all = [
    ...(Array.isArray(m300Merged.emTurno) ? m300Merged.emTurno : []),
    ...(Array.isArray(m300Merged.turnoFuturo) ? m300Merged.turnoFuturo : []),
    ...(Array.isArray(m300Merged.turnoFinalizado) ? m300Merged.turnoFinalizado : [])
  ];
  for (const eq of all) {
    const key = String((eq && (eq.Equipe || eq.equipe)) || '').trim().toUpperCase();
    const rawType = String((eq && (eq['Tipo Equipe'] || eq.tipoEquipe || eq.TipoEquipe)) || '').trim();
    if (key && rawType) map.set(key, rawType);
  }
  return map;
}

module.exports = {
  normalizeOrderKey,
  isNonEmergencyIncidence,
  findExcludedNonEmergencyTeams,
  applyNonEmergencyExclusion,
  collectTeamOrdersMap,
  buildShiftAuditEntry,
  extractM300DailyRows,
  buildM300TypeMap
};
