/**
 * Helpers de busca sob demanda e matching de ordens para EquipesBrCeClient.
 */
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

function parseAnyTimestamp(val) {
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

function isOrderSuperseded(targetOrdem, tInfo) {
  if (!tInfo || !Array.isArray(tInfo.incidents) || tInfo.incidents.length === 0) return false;
  const targetInc = tInfo.incidents.find((i) => isOrderMatching(i.ordem || i.ORDEM || i.order_number, targetOrdem));
  if (!targetInc) return false;
  if (targetInc.released_raw || targetInc.field_complete_raw || String(targetInc.status || '').toUpperCase().includes('CONCLU')) {
    return false;
  }

  const targetTs = parseAnyTimestamp(
    targetInc.arrival_raw || targetInc.dispatched_raw || targetInc.assigned_raw || targetInc.created
  );
  if (isNaN(targetTs)) return false;

  for (const other of tInfo.incidents) {
    if (isOrderMatching(other.ordem || other.ORDEM || other.order_number, targetOrdem)) continue;
    const otherActivityTs = parseAnyTimestamp(
      other.arrival_raw || other.dispatched_raw || other.assigned_raw || other.field_complete_raw || other.released_raw
    );
    if (!isNaN(otherActivityTs) && otherActivityTs > targetTs) {
      return true;
    }
    const otherSt = String(other.status || '').toUpperCase();
    if (otherSt.includes('LOCAL') || otherSt.includes('CAMINHO')) {
      const otherDisp = parseAnyTimestamp(other.dispatched_raw || other.assigned_raw);
      if (!isNaN(otherDisp) && otherDisp >= targetTs) {
        return true;
      }
    }
  }
  return false;
}

async function findTeamsForOrder(client, inciRef, incObj = null, poloHint = null) {
  if (!client.isConfigured() || !inciRef) {
    return { teamsInfoMap: client._globalTeamsInfoMap || {}, matchedTeams: [] };
  }

  const rawOrd = String(inciRef).trim();
  if (Date.now() - client._lastCatalogFetchAt > 60000 || client._lastVehicles.length === 0) {
    await client.getEquipesPoloData(poloHint || (incObj && incObj.polo) || 'ATLANTICO');
  }

  const candidateTeams = new Set();

  if (incObj) {
    for (const f of [incObj.equipe, incObj.equipeAtribuida, incObj.equipeDeslocada, incObj.openviewAtribuida, incObj.openviewDeslocada, incObj.recurso]) {
      const eq = String(f || '').trim().toUpperCase();
      if (eq && eq !== '-' && eq !== '—') candidateTeams.add(eq);
    }
    const obsStr = String(incObj.observacao || incObj.observacoes || '');
    const obsTeams = obsStr.match(/\b[A-Z]{3}-[A-Z]{2,3}-\d{2,3}[A-Z]?\b/gi);
    if (obsTeams) {
      for (const ot of obsTeams) candidateTeams.add(ot.toUpperCase());
    }
  }

  for (const ebInc of (client._lastIncidents || [])) {
    const ord = ebInc && (ebInc.ORDEM || ebInc.ordem);
    if (isOrderMatching(ord, rawOrd) && Array.isArray(ebInc.CREWS)) {
      for (const c of ebInc.CREWS) {
        if (c) candidateTeams.add(String(c).trim().toUpperCase());
      }
    }
  }

  for (const v of (client._lastVehicles || [])) {
    if (!v || !v.Team) continue;
    const vOrders = [];
    if (v.Incident) vOrders.push(v.Incident);
    if (Array.isArray(v.Incidents)) vOrders.push(...v.Incidents);
    for (const vo of vOrders) {
      const voStr = typeof vo === 'object' ? (vo.ORDEM || vo.ordem) : vo;
      if (isOrderMatching(voStr, rawOrd)) {
        candidateTeams.add(String(v.Team).trim().toUpperCase());
      }
    }
  }

  for (const [tName, tInfo] of Object.entries(client._globalTeamsInfoMap || {})) {
    const orders = (tInfo && Array.isArray(tInfo.incidents)) ? tInfo.incidents : [];
    if (orders.some((o) => isOrderMatching(o.ordem || o.ORDEM || o.order_number, rawOrd))) {
      candidateTeams.add(tName.toUpperCase());
    }
  }

  if (candidateTeams.size > 0) {
    const currentCandidates = [...candidateTeams];
    for (const t of currentCandidates) {
      const shiftMatch = t.match(/^([A-Z]{2,5}-[A-Z]{2,4}-\d{2,4})[A-Z]$/);
      if (shiftMatch) {
        const baseTruck = shiftMatch[1];
        for (const suffix of ['A', 'B', 'C', 'D']) {
          candidateTeams.add(`${baseTruck}${suffix}`);
        }
      }
    }

    const prefixes = [...new Set(currentCandidates.map((t) => t.split(/[-_]/)[0]).filter((p) => p && p.length >= 2))];
    for (const v of (client._lastVehicles || [])) {
      if (!v || !v.Team) continue;
      const vt = String(v.Team).trim().toUpperCase();
      if (prefixes.some((pref) => vt.startsWith(pref + '-') || vt.startsWith(pref + '_'))) {
        candidateTeams.add(vt);
        const sm = vt.match(/^([A-Z]{2,5}-[A-Z]{2,4}-\d{2,4})[A-Z]$/);
        if (sm) {
          for (const suffix of ['A', 'B', 'C']) {
            candidateTeams.add(`${sm[1]}${suffix}`);
          }
        }
      }
    }
  }

  if (candidateTeams.size === 0) {
    const targetPolo = poloHint || (incObj && incObj.polo) || null;
    const subList = targetPolo ? client.getTeamSubstringsForPolo(targetPolo) : [];
    const vehiclesToScan = (client._lastVehicles || []).filter((v) => {
      if (!v || !v.Team) return false;
      if (subList.length === 0) return true;
      return subList.some((s) => String(v.Team).includes(s));
    });
    for (const v of vehiclesToScan) {
      candidateTeams.add(String(v.Team).trim().toUpperCase());
    }
  }

  if (candidateTeams.size > 0) {
    const fetched = await client.getTeamsInfoBatch([...candidateTeams]);
    for (const [teamName, tInfo] of Object.entries(fetched)) {
      if (!tInfo) continue;
      const allOrderArrays = [];
      for (const prop of ['incidents', 'all_active_orders', 'incidencias_ativas', 'incidents_history', 'closed_incidents', 'incidencias']) {
        if (Array.isArray(tInfo[prop])) allOrderArrays.push(...tInfo[prop]);
      }
      client._globalTeamsInfoMap[teamName] = {
        ...(client._globalTeamsInfoMap[teamName] || {}),
        ...tInfo,
        team: teamName,
        incidents: allOrderArrays
      };
    }
  }

  const matchedTeams = [];
  for (const [tName, tInfo] of Object.entries(client._globalTeamsInfoMap || {})) {
    const orders = (tInfo && Array.isArray(tInfo.incidents)) ? tInfo.incidents : [];
    if (orders.some((o) => isOrderMatching(o.ordem || o.ORDEM || o.order_number, rawOrd))) {
      matchedTeams.push(tName);
    }
  }

  return {
    teamsInfoMap: client._globalTeamsInfoMap,
    matchedTeams: [...new Set(matchedTeams)]
  };
}

function applySpecificOrderStatus(inc, specificOrder, tInfo) {
  const st = String(specificOrder.status || '').toUpperCase().trim();
  const libTs = parseAnyTimestamp(specificOrder.released_raw || specificOrder.field_complete_raw);
  const arrTs = parseAnyTimestamp(specificOrder.arrival_raw);
  const dispTs = parseAnyTimestamp(specificOrder.dispatched_raw);
  const assTs = parseAnyTimestamp(specificOrder.assigned_raw);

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
    return;
  }

  if (!isNaN(arrTs) && (!hasStageAfterLiberada || arrTs > libTs)) {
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

  let lastTs = null;
  if (inc.statusEquipe.includes('No Local')) lastTs = specificOrder.arrival_raw;
  else if (inc.statusEquipe.includes('A Caminho')) lastTs = specificOrder.dispatched_raw;
  else if (inc.statusEquipe.includes('Atribuída')) lastTs = specificOrder.assigned_raw;
  else lastTs = specificOrder.arrival_raw || specificOrder.dispatched_raw || specificOrder.assigned_raw;

  if (lastTs) {
    const parsedTs = parseAnyTimestamp(lastTs);
    if (!isNaN(parsedTs)) {
      const diffMin = Math.max(0, Math.round((Date.now() - parsedTs) / 60000));
      const h = Math.floor(diffMin / 60);
      const m = diffMin % 60;
      inc.tempoNoStatus = h > 0 ? `${h}h ${m}m` : `${m}m`;
    }
  }
}

module.exports = {
  cleanDigits,
  isOrderMatching,
  parseAnyTimestamp,
  isOrderSuperseded,
  findTeamsForOrder,
  applySpecificOrderStatus
};
