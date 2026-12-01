/**
 * Consolidador de deslocamentos (EquipesBrCE + ProdutividadeM300 + Openview)
 * com proteção isMultiOrder (padrão NorthRadar) e helpers de timestamp/matching.
 */
function hasValidStageValue(val) {
  if (!val) return false;
  const s = String(val).trim();
  return s !== '' && s !== '-' && s !== '—' && s !== 'N/D';
}

function cleanDigits(s) {
  return String(s || '').replace(/\D/g, '').replace(/^0+/, '');
}

function isOrderMatching(a, b) {
  if (!a || !b) return false;
  const sa = String(a).trim();
  const sb = String(b).trim();
  if (sa === sb) return true;
  if (sa.replace(/^0+/, '') === sb.replace(/^0+/, '')) return true;
  const da = cleanDigits(sa);
  const db = cleanDigits(sb);
  return Boolean(da && db && da.length >= 5 && da === db);
}

function parseTimestamp(val) {
  if (!val || val === '-' || val === '—' || val === 'N/D') return NaN;
  if (typeof val === 'number') return val;
  const str = String(val).trim();
  const iso = new Date(str);
  if (!isNaN(iso.getTime()) && str.includes('-')) return iso.getTime();

  const match = str.match(/(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (match) {
    const day = parseInt(match[1], 10);
    const month = parseInt(match[2], 10) - 1;
    let year = match[3] ? parseInt(match[3], 10) : new Date().getFullYear();
    if (year < 100) year += 2000;
    const hour = parseInt(match[4], 10);
    const min = parseInt(match[5], 10);
    const sec = match[6] ? parseInt(match[6], 10) : 0;
    return new Date(year, month, day, hour, min, sec).getTime();
  }

  const timeOnly = str.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (timeOnly) {
    const now = new Date();
    now.setHours(parseInt(timeOnly[1], 10), parseInt(timeOnly[2], 10), timeOnly[3] ? parseInt(timeOnly[3], 10) : 0, 0);
    return now.getTime();
  }

  return NaN;
}

function isOrderConcluded(ord) {
  if (!ord) return false;
  const libTs = parseTimestamp(ord.released_raw || ord.released || ord.field_complete_raw);
  const arrTs = parseTimestamp(ord.arrival_raw || ord.arrival || ord.on_site_raw);
  const dispTs = parseTimestamp(ord.dispatched_raw || ord.dispatched || ord.en_route_raw);
  const assTs = parseTimestamp(ord.assigned_raw || ord.assigned);

  if (!isNaN(libTs)) {
    if ((!isNaN(arrTs) && arrTs > libTs) ||
        (!isNaN(dispTs) && dispTs > libTs) ||
        (!isNaN(assTs) && assTs > libTs)) {
      return false;
    }
    return true;
  }

  const st = String(ord.status || '').toUpperCase();
  if (st.includes('CONCLU') || st.includes('FINALIZ')) return true;
  return false;
}

function isOrderSuperseded(targetOrdem, tInfo) {
  if (!tInfo || !Array.isArray(tInfo.incidents) || tInfo.incidents.length === 0) return false;
  const targetInc = tInfo.incidents.find((i) => isOrderMatching(i.ordem || i.ORDEM || i.order_number, targetOrdem));
  if (!targetInc || isOrderConcluded(targetInc)) return false;

  const targetTs = parseTimestamp(
    targetInc.arrival_raw || targetInc.dispatched_raw || targetInc.assigned_raw || targetInc.created
  );
  if (isNaN(targetTs)) return false;

  for (const other of tInfo.incidents) {
    if (isOrderMatching(other.ordem || other.ORDEM || other.order_number, targetOrdem)) continue;
    const otherActivityTs = parseTimestamp(
      other.arrival_raw || other.dispatched_raw || other.assigned_raw || other.field_complete_raw || other.released_raw
    );
    if (!isNaN(otherActivityTs) && otherActivityTs > targetTs) return true;
    const otherSt = String(other.status || '').toUpperCase();
    if (otherSt.includes('LOCAL') || otherSt.includes('CAMINHO')) {
      const otherDisp = parseTimestamp(other.dispatched_raw || other.assigned_raw);
      if (!isNaN(otherDisp) && otherDisp >= targetTs) return true;
    }
  }
  return false;
}

function getTeamLatestActivityTimestamp(tInfo) {
  if (!tInfo) return NaN;
  let maxTs = NaN;
  const updateMax = (val) => {
    const ts = parseTimestamp(val);
    if (!isNaN(ts) && (isNaN(maxTs) || ts > maxTs)) maxTs = ts;
  };

  if (Array.isArray(tInfo.incidents)) {
    for (const inc of tInfo.incidents) {
      updateMax(inc.arrival_raw);
      updateMax(inc.dispatched_raw);
      updateMax(inc.field_complete_raw);
      updateMax(inc.released_raw);
      updateMax(inc.assigned_raw);
    }
  }
  if (Array.isArray(tInfo.breaks)) {
    for (const b of tInfo.breaks) {
      updateMax(b.end_raw || b.end || b.inicio || b.fim);
      updateMax(b.start_raw || b.start);
    }
  }
  return maxTs;
}

const DEFAULT_BREAK_DURATION_MS = 60 * 60 * 1000; // 1 hora

/**
 * Calcula quantos milissegundos de intervalo (Breakstart de 1h e/ou tInfo.breaks[])
 * se sobrepõem ao período [windowStartTs, windowEndTs], sem contar intervalos duplicados em dobro.
 */
function calculateBreakOverlapMs(windowStartTs, windowEndTs, tInfo) {
  if (!tInfo || isNaN(windowStartTs) || isNaN(windowEndTs) || windowEndTs <= windowStartTs) {
    return 0;
  }

  const intervals = [];
  const pushInterval = (startRaw, endRaw) => {
    const startTs = parseTimestamp(startRaw);
    if (isNaN(startTs)) return;
    let endTs = parseTimestamp(endRaw);
    if (isNaN(endTs) || endTs <= startTs) {
      endTs = startTs + DEFAULT_BREAK_DURATION_MS;
    }
    const ovStart = Math.max(windowStartTs, startTs);
    const ovEnd = Math.min(windowEndTs, endTs);
    if (ovEnd > ovStart) {
      intervals.push([ovStart, ovEnd]);
    }
  };

  // 1. Parâmetro Breakstart vindo de /cached ou equipesIncidencias (ex: "2026-12-01T14:01:10")
  const rawBreakStart = tInfo.Breakstart || tInfo.BreakStart || tInfo.breakStart || null;
  const rawBreakEnd = tInfo.Breakend || tInfo.BreakEnd || tInfo.breakEnd || null;
  if (rawBreakStart) {
    pushInterval(rawBreakStart, rawBreakEnd);
  }

  // 2. Lista breaks[] vinda de /api/teams/info/:equipe
  if (Array.isArray(tInfo.breaks)) {
    for (const b of tInfo.breaks) {
      if (!b) continue;
      pushInterval(b.start_raw || b.start || b.inicio || b.Breakstart, b.end_raw || b.end || b.fim || b.Breakend);
    }
  }

  if (intervals.length === 0) return 0;

  // Une intervalos sobrepostos para nunca descontar o mesmo intervalo em dobro
  intervals.sort((a, b) => a[0] - b[0]);
  const merged = [intervals[0]];
  for (let i = 1; i < intervals.length; i++) {
    const prev = merged[merged.length - 1];
    const curr = intervals[i];
    if (curr[0] <= prev[1]) {
      prev[1] = Math.max(prev[1], curr[1]);
    } else {
      merged.push(curr);
    }
  }

  return merged.reduce((sum, [s, e]) => sum + (e - s), 0);
}

function buildConsolidatedDeslocamentos(inc, deslocamentosM300 = [], teamsInfoMap = {}, extraContext = {}) {
  let m300List = [];
  if (Array.isArray(deslocamentosM300)) {
    m300List = deslocamentosM300;
  } else if (deslocamentosM300 && typeof deslocamentosM300 === 'object') {
    teamsInfoMap = deslocamentosM300;
    m300List = [];
  }

  const normInc = String(inc.ordem || inc.numero || '').replace(/^0+/, '');
  const teams = new Set();

  const candidateFields = [
    inc.equipe,
    inc.equipeAtribuida,
    inc.equipeDeslocada,
    inc.openviewAtribuida,
    inc.openviewDeslocada,
    inc.recurso,
    ...(Array.isArray(inc.CREWS) ? inc.CREWS : []),
    ...(Array.isArray(inc.equipesEnvolvidas) ? inc.equipesEnvolvidas : [])
  ];
  for (const f of candidateFields) {
    if (f && f !== '-' && f !== '—') teams.add(String(f).trim().toUpperCase());
  }

  const getTeamOrders = (info) => {
    if (!info) return [];
    const arr = [];
    for (const prop of ['incidents', 'all_active_orders', 'incidencias_ativas', 'incidents_history', 'closed_incidents', 'incidencias']) {
      if (Array.isArray(info[prop])) arr.push(...info[prop]);
    }
    return arr;
  };

  let ebTeamsCount = 0;
  for (const [tName, info] of Object.entries(teamsInfoMap || {})) {
    if (!info) continue;
    for (const ord of getTeamOrders(info)) {
      const ordVal = typeof ord === 'object' ? ord.ordem || ord.ORDEM || ord.order_number : ord;
      if (isOrderMatching(ordVal, normInc)) {
        teams.add(tName.trim().toUpperCase());
        ebTeamsCount++;
        break;
      }
    }
  }

  const m300ByTeam = new Map();
  for (const d of m300List) {
    if (!d) continue;
    const dOrd = d.ordem || d.incidencia || d.ORDEM || d.numero || '';
    if (!isOrderMatching(dOrd, normInc)) continue;
    const dEq = String(d.equipe || d.EQUIPE || '').trim().toUpperCase();
    if (!dEq || dEq === '-' || dEq === '—') continue;
    teams.add(dEq);
    if (!m300ByTeam.has(dEq)) {
      m300ByTeam.set(dEq, d);
    } else {
      const prev = m300ByTeam.get(dEq);
      m300ByTeam.set(dEq, {
        ...prev,
        ...d,
        despachado: prev.despachado || prev.acionada || d.despachado || d.acionada || d.dataAtribuicao,
        aCaminho: prev.aCaminho || prev.emDeslocamento || d.aCaminho || d.emDeslocamento || d.dataInicioDeslocamento,
        noLocal: prev.noLocal || d.noLocal || d.dataChegada,
        liberada: d.liberada || d.dataFim || prev.liberada || prev.dataFim
      });
    }
  }

  const ebQty = (extraContext && extraContext.equipesBrCeOrderQuantities && extraContext.equipesBrCeOrderQuantities[normInc]) || 0;
  const baseIsMultiOrder =
    (m300ByTeam.size > 1) ||
    (ebQty > 1) ||
    (ebTeamsCount > 1) ||
    (teams.size > 1) ||
    (Array.isArray(inc.equipesEnvolvidas) && inc.equipesEnvolvidas.length > 1);

  const opvEqDeslNorm = String(inc.equipeDeslocada || inc.openviewDeslocada || '').trim().toUpperCase();
  const opvEqAtrNorm = String(inc.equipeAtribuida || inc.openviewAtribuida || '').trim().toUpperCase();

  const pad2 = (n) => String(n).padStart(2, '0');
  const fmtDateTime = (raw) => {
    if (!raw || raw === '-' || raw === '—' || raw === 'N/D') return '-';
    const str = String(raw).trim();
    const brMatch = str.match(/(\d{1,2})\/(\d{1,2})(?:\/\d{2,4})?\s+(\d{1,2}):(\d{2})(?::\d{2})?/);
    if (brMatch) return `${pad2(brMatch[1])}/${pad2(brMatch[2])} ${pad2(brMatch[3])}:${brMatch[4]}`;
    const isoMatch = str.match(/^(\d{4})-(\d{2})-(\d{2})[T\s](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/i);
    if (isoMatch) {
      if (isoMatch[6]) {
        const dt = new Date(str);
        if (!isNaN(dt.getTime())) {
          return `${pad2(dt.getDate())}/${pad2(dt.getMonth() + 1)} ${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`;
        }
      }
      return `${isoMatch[3]}/${isoMatch[2]} ${isoMatch[4]}:${isoMatch[5]}`;
    }
    const timeMatch = str.match(/\b(\d{1,2}):(\d{2})(?::\d{2})?\b/);
    return timeMatch ? `${pad2(timeMatch[1])}:${timeMatch[2]}` : str;
  };

  const pickValid = (...vals) => {
    for (const v of vals) {
      if (hasValidStageValue(v)) return v;
    }
    return null;
  };

  const pickLatestValid = (...vals) => {
    let bestRaw = null;
    let bestTs = -Infinity;
    for (const v of vals) {
      if (!hasValidStageValue(v)) continue;
      const ts = parseTimestamp(v);
      if (!isNaN(ts)) {
        if (ts > bestTs) {
          bestTs = ts;
          bestRaw = v;
        }
      } else if (!bestRaw) {
        bestRaw = v;
      }
    }
    return bestRaw;
  };

  const rows = [];
  for (const teamId of teams) {
    const tInfo = (teamsInfoMap && (teamsInfoMap[teamId] || teamsInfoMap[teamId.toUpperCase()])) || {};
    const orders = getTeamOrders(tInfo);
    const bOrder = orders.find((ord) => {
      const ordVal = typeof ord === 'object' ? ord.ordem || ord.ORDEM || ord.order_number : ord;
      return isOrderMatching(ordVal, normInc);
    }) || {};

    const m300Row = m300ByTeam.get(teamId) || null;
    const isSameTeamAsOpvDesl = Boolean(opvEqDeslNorm && opvEqDeslNorm === teamId);
    const isSameTeamAsOpvAtr = Boolean(opvEqAtrNorm && opvEqAtrNorm === teamId);
    const isSameTeamAsOpv = isSameTeamAsOpvDesl || isSameTeamAsOpvAtr;
    const opvHasDifferentTeam = !isSameTeamAsOpv && Boolean(opvEqDeslNorm || opvEqAtrNorm);

    const isMultiOrder = baseIsMultiOrder ||
      opvHasDifferentTeam ||
      Boolean(opvEqDeslNorm && opvEqAtrNorm && opvEqDeslNorm !== opvEqAtrNorm);

    const canUseOpvDesl = isSameTeamAsOpvDesl || (!isMultiOrder && !opvEqDeslNorm && (isSameTeamAsOpvAtr || !opvEqAtrNorm));
    const canUseOpvAtr = isSameTeamAsOpvAtr || (!isMultiOrder && !opvEqAtrNorm && (isSameTeamAsOpvDesl || !opvEqDeslNorm));
    const canUseOpvFim = isSameTeamAsOpv || (!isMultiOrder && !opvEqDeslNorm && !opvEqAtrNorm);

    const ebAcionada = pickValid(bOrder.assigned_raw, bOrder.assigned);
    const ebDesl = pickValid(bOrder.dispatched_raw, bOrder.dispatched, bOrder.en_route_raw);
    const ebNoLocal = pickValid(bOrder.arrival_raw, bOrder.arrival, bOrder.on_site_raw);
    const ebLiberada = pickValid(bOrder.released_raw, bOrder.released, bOrder.field_complete_raw);

    const m300Acionada = m300Row ? pickValid(m300Row.despachado, m300Row.acionada, m300Row.dataAtribuicao) : null;
    const m300Desl = m300Row ? pickValid(m300Row.aCaminho, m300Row.emDeslocamento, m300Row.dataInicioDeslocamento) : null;
    const m300NoLocal = m300Row ? pickValid(m300Row.noLocal, m300Row.dataChegada) : null;
    const m300Liberada = m300Row ? pickValid(m300Row.liberada, m300Row.dataFim) : null;

    let acionadaRaw = pickValid(ebAcionada, m300Acionada);
    let emDeslocamentoRaw = pickValid(ebDesl, m300Desl);
    let noLocalRaw = pickValid(ebNoLocal, m300NoLocal);
    let liberadaRaw = pickLatestValid(ebLiberada, m300Liberada);

    let opvAtr = canUseOpvAtr ? pickValid(inc.dataAtribuicao, inc.dataDesignacao) : null;
    let opvDesl = canUseOpvDesl ? pickValid(inc.dataInicioDeslocamento) : null;
    let opvCheg = canUseOpvDesl ? pickValid(inc.dataChegada) : null;
    let opvFim = canUseOpvFim ? pickValid(inc.dataFim) : null;

    const startTs = Math.max(parseTimestamp(emDeslocamentoRaw) || 0, parseTimestamp(acionadaRaw) || 0);
    if (startTs > 0) {
      if (opvFim && (parseTimestamp(opvFim) || 0) < startTs) opvFim = null;
      if (opvCheg && (parseTimestamp(opvCheg) || 0) < startTs) opvCheg = null;
      if (opvDesl && (parseTimestamp(opvDesl) || 0) < startTs) opvDesl = null;
      if (opvAtr && (parseTimestamp(opvAtr) || 0) < startTs) opvAtr = null;
    }

    if (!acionadaRaw && opvAtr) acionadaRaw = opvAtr;
    if (!emDeslocamentoRaw && opvDesl) emDeslocamentoRaw = opvDesl;
    if (!noLocalRaw && opvCheg) noLocalRaw = opvCheg;
    if (!liberadaRaw && opvFim) liberadaRaw = opvFim;

    const acionada = fmtDateTime(acionadaRaw);
    const emDeslocamento = fmtDateTime(emDeslocamentoRaw);
    const noLocal = fmtDateTime(noLocalRaw);
    const liberada = fmtDateTime(liberadaRaw);

    const acionadaTs = parseTimestamp(acionadaRaw);
    const emDeslocamentoTs = parseTimestamp(emDeslocamentoRaw);
    const noLocalTs = parseTimestamp(noLocalRaw);
    const liberadaTs = parseTimestamp(liberadaRaw);

    const bs = String(bOrder.status || '').toUpperCase();
    const isExplicitlyConcludedInEb = bs.includes('CONCLU') || bs.includes('FINALIZ') || bs.includes('LIBERAD');
    const hasStageAfterLiberada = !isExplicitlyConcludedInEb && !isNaN(liberadaTs) && (
      (!isNaN(noLocalTs) && noLocalTs > liberadaTs) ||
      (!isNaN(emDeslocamentoTs) && emDeslocamentoTs > liberadaTs) ||
      (!isNaN(acionadaTs) && acionadaTs > liberadaTs)
    );

    const isSuperseded = isOrderSuperseded(normInc, tInfo);
    const isConcluded = !hasStageAfterLiberada && (isExplicitlyConcludedInEb || (liberada !== '-' && liberada !== '—'));

    let eqStatus = 'Sem Despacho';
    let activeStageLiberada = liberada;
    let activeStageLiberadaTs = isConcluded ? liberadaTs : NaN;

    if (isConcluded) {
      eqStatus = '✅ Concluída';
    } else {
      if (hasStageAfterLiberada) activeStageLiberada = '-';
      if (noLocal !== '-' && (!hasStageAfterLiberada || noLocalTs > liberadaTs)) eqStatus = '🛠️ No Local';
      else if (emDeslocamento !== '-' && (!hasStageAfterLiberada || emDeslocamentoTs > liberadaTs)) eqStatus = '🚚 A Caminho';
      else if (acionada !== '-' && (!hasStageAfterLiberada || acionadaTs > liberadaTs)) eqStatus = '📲 Atribuída';
      else if (bOrder.status) {
        if (bs.includes('LOCAL')) eqStatus = '🛠️ No Local';
        else if (bs.includes('CAMINHO')) eqStatus = '🚚 A Caminho';
        else if (bs.includes('DESPACHADA') || bs.includes('ATRIBU')) eqStatus = '📲 Atribuída';
        else eqStatus = bOrder.status;
      } else if (tInfo.status && tInfo.status !== 'Indefinido') {
        eqStatus = tInfo.status;
      }
    }

    let lastStageTimestamp = NaN;
    if (!isSuperseded && !isConcluded) {
      if (noLocal !== '-' && (!hasStageAfterLiberada || noLocalTs > liberadaTs)) lastStageTimestamp = noLocalTs;
      else if (emDeslocamento !== '-' && (!hasStageAfterLiberada || emDeslocamentoTs > liberadaTs)) lastStageTimestamp = emDeslocamentoTs;
      else if (acionada !== '-' && (!hasStageAfterLiberada || acionadaTs > liberadaTs)) lastStageTimestamp = acionadaTs;
    }

    const hasAll4Stages = Boolean(
      acionada !== '-' && emDeslocamento !== '-' && noLocal !== '-' &&
      activeStageLiberada !== '-' && !isNaN(activeStageLiberadaTs) && activeStageLiberadaTs > 0
    );

    rows.push({
      equipe: teamId,
      filial: tInfo.filial || inc.filial || null,
      acionada,
      emDeslocamento,
      noLocal,
      liberada: activeStageLiberada,
      eqStatus,
      isMultiOrder,
      hasM300Data: Boolean(m300Row),
      lastStageTimestamp,
      acionadaTimestamp: acionadaTs,
      emDeslocamentoTimestamp: emDeslocamentoTs,
      noLocalTimestamp: noLocalTs,
      liberadaTimestamp: activeStageLiberadaTs,
      waitTimeStr: bOrder.wait_time || null,
      travelTimeStr: bOrder.travel_time || null,
      workTimeStr: bOrder.work_time || null,
      totalTimeStr: bOrder.total_time || null,
      hasAll4Stages
    });
  }

  return rows;
}

module.exports = {
  hasValidStageValue,
  cleanDigits,
  isOrderMatching,
  parseTimestamp,
  isOrderConcluded,
  isOrderSuperseded,
  getTeamLatestActivityTimestamp,
  calculateBreakOverlapMs,
  buildConsolidatedDeslocamentos
};
