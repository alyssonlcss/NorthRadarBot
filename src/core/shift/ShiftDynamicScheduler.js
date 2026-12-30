/**
 * ShiftDynamicScheduler
 *
 * Avalia o índice global (somando todos os polos monitorados):
 *   índice = incidências ativas e sem data fim ÷ total de equipes em turno (Emergenciais + Extras)
 *
 * Regras de disparo dinâmico da Regra 9:
 * - Normal (índice <= threshold3h, padrão 4,0): apenas horários programados fixos.
 * - Contingência 3h (índice > threshold3h e < threshold1h): disparos a cada 3h a partir do último envio.
 * - Contingência 1h (índice >= threshold1h, padrão 5,0): disparos a cada 1h a partir do último envio.
 *
 * Durante a contingência (3h ou 1h), os horários fixos programados são pausados automaticamente
 * e retomam a programação normal assim que o índice retorna ao modo normal.
 */

const { isSourceGloballyEnabled } = require('../config/DataSourcesConfig');
const { formatDateTimeBr } = require('./ShiftReportFormatter');

const DEFAULT_DYNAMIC_CONFIG = {
  enabled: true,
  threshold3h: 4.0,
  threshold1h: 5.0
};

const INACTIVE_STATUS_SET = new Set([
  'PROGRAMADO',
  'PROGRAMADA',
  'COMPLEMENTADO',
  'COMPLEMENTADA',
  'FINALIZADO',
  'FINALIZADA',
  'ENCERRADO',
  'ENCERRADA',
  'CONCLUIDO',
  'CONCLUIDA',
  'FECHADO',
  'FECHADA',
  'CANCELADO',
  'CANCELADA',
  'ANULADO',
  'ANULADA'
]);

const END_DATE_FIELDS = [
  'dataFim',
  'dataFinal',
  'data_fim',
  'dataEncerramento',
  'dataConclusao',
  'dataHoraFim',
  'dtFim',
  'fim'
];

function normalizeDynamicConfig(raw) {
  const src = (raw && typeof raw === 'object') ? raw : {};
  const t3 = Number(src.threshold3h);
  const t1 = Number(src.threshold1h);
  return {
    enabled: src.enabled !== false,
    threshold3h: Number.isFinite(t3) && t3 > 0 ? t3 : DEFAULT_DYNAMIC_CONFIG.threshold3h,
    threshold1h: Number.isFinite(t1) && t1 > 0 ? t1 : DEFAULT_DYNAMIC_CONFIG.threshold1h
  };
}

function hasValidEndDate(inc) {
  if (!inc || typeof inc !== 'object') return false;
  for (const field of END_DATE_FIELDS) {
    const val = inc[field];
    if (val === null || val === undefined) continue;
    const str = String(val).trim();
    if (!str || str === '-' || str === '—' || str.toLowerCase() === 'null' || str.toLowerCase() === 'undefined') {
      continue;
    }
    // Ignora datas sentinela vazias de APIs .NET/SQL (ex.: 0001-01-01, 1900-01-01)
    if (/^(0001|1900)-01-01/.test(str)) continue;
    return true;
  }
  return false;
}

function isActiveWithoutEndDate(inc) {
  if (!inc || typeof inc !== 'object') return false;
  if (hasValidEndDate(inc)) return false;

  const estado = String(inc.estado || inc.status || '').trim().toUpperCase();
  if (estado) {
    if (INACTIVE_STATUS_SET.has(estado)) return false;
    if (estado !== 'ACTIVO' && estado !== 'ATIVO') return false;
  } else if (inc.isProgramada) {
    return false;
  }

  return true;
}

function countUniqueActiveIncidences(incidenciasByPolo = []) {
  const seenKeys = new Set();
  let count = 0;

  for (const { polo, items } of incidenciasByPolo) {
    if (!Array.isArray(items)) continue;
    for (let i = 0; i < items.length; i++) {
      const inc = items[i];
      if (!isActiveWithoutEndDate(inc)) continue;
      const rawOrdem = String(inc.ordem || inc.numero || inc.id || '').trim().toUpperCase();
      const key = rawOrdem ? (rawOrdem.replace(/^0+/, '') || rawOrdem) : `${polo}#${i}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      count++;
    }
  }

  return count;
}

function resolveDynamicMode(ratio, rawConfig) {
  const cfg = normalizeDynamicConfig(rawConfig);
  if (!cfg.enabled) {
    return {
      mode: 'disabled',
      label: 'Desativado (somente horários fixos)',
      intervalMinutes: null,
      threshold3h: cfg.threshold3h,
      threshold1h: cfg.threshold1h
    };
  }

  if (ratio >= cfg.threshold1h) {
    return {
      mode: 'every_1h',
      label: 'Contingência 1h/1h',
      intervalMinutes: 60,
      threshold3h: cfg.threshold3h,
      threshold1h: cfg.threshold1h
    };
  }

  if (ratio > cfg.threshold3h) {
    return {
      mode: 'every_3h',
      label: 'Contingência 3h/3h',
      intervalMinutes: 180,
      threshold3h: cfg.threshold3h,
      threshold1h: cfg.threshold1h
    };
  }

  return {
    mode: 'normal',
    label: 'Normal (horários programados)',
    intervalMinutes: null,
    threshold3h: cfg.threshold3h,
    threshold1h: cfg.threshold1h
  };
}

function resolveDynamicForecastShift(now = new Date()) {
  const hour = now.getHours();
  return (hour >= 15 && hour < 22) ? 'D' : 'C';
}

class ShiftDynamicScheduler {
  constructor(reporter, configStore, openviewClient) {
    this._reporter = reporter;
    this._store = configStore;
    this._openview = openviewClient || null;
    this._lastEvalAt = 0;
    this._lastStatus = null;
    this._lastLoggedMode = null;
  }

  getLastStatus() {
    return this._lastStatus;
  }

  isInContingency(cfg) {
    const sr = (cfg && cfg.shiftReport) || {};
    const dynCfg = normalizeDynamicConfig(sr.dynamicMode);
    if (!dynCfg.enabled) return false;
    const st = this._lastStatus;
    return Boolean(st && (st.mode === 'every_3h' || st.mode === 'every_1h'));
  }

  _isStatusFreshForConfig(targetPolos, dynCfg, maxAgeMs) {
    const st = this._lastStatus;
    if (!st) return false;
    const sameConfig = (
      st.enabled === dynCfg.enabled &&
      st.threshold3h === dynCfg.threshold3h &&
      st.threshold1h === dynCfg.threshold1h &&
      Array.isArray(st.polos) &&
      st.polos.length === targetPolos.length &&
      st.polos.every((p, i) => p === targetPolos[i])
    );
    return sameConfig && (Date.now() - this._lastEvalAt < maxAgeMs);
  }

  async getStatusForUi(polos, cfg, forceRefresh = false) {
    const targetPolos = (Array.isArray(polos) && polos.length > 0)
      ? polos.map((p) => String(p).trim().toUpperCase()).filter(Boolean)
      : ['ATLANTICO'];
    const sr = (cfg && cfg.shiftReport) || {};
    const dynCfg = normalizeDynamicConfig(sr.dynamicMode);
    if (!forceRefresh && this._isStatusFreshForConfig(targetPolos, dynCfg, 2 * 60 * 1000)) {
      return this._lastStatus;
    }
    return this.evaluateGlobal(targetPolos, cfg, { forceRefresh });
  }

  async _getIncidenciasForPolo(polo, cfg, forceRefresh = false) {
    const pKey = String(polo || '').trim().toUpperCase();
    const cached = this._reporter && this._reporter._lastIncidenciasByPolo
      ? this._reporter._lastIncidenciasByPolo.get(pKey)
      : null;

    if (!forceRefresh && cached && (Date.now() - cached.fetchedAt < 10 * 60 * 1000)) {
      return cached.items;
    }

    if (this._openview && isSourceGloballyEnabled(cfg, 'openview') && typeof this._openview.getIncidencias === 'function') {
      try {
        const items = await this._openview.getIncidencias(pKey);
        if (Array.isArray(items) && this._reporter && this._reporter._lastIncidenciasByPolo) {
          this._reporter._lastIncidenciasByPolo.set(pKey, { fetchedAt: Date.now(), items });
        }
        return Array.isArray(items) ? items : [];
      } catch (err) {
        this._store.addLog('WARN', `[Equipes em Turno • Dinâmico] Falha ao consultar incidências Openview (${pKey}): ${err.message}`);
      }
    }

    return cached ? cached.items : [];
  }

  async evaluateGlobal(polos, cfg, options = {}) {
    const targetPolos = (Array.isArray(polos) && polos.length > 0)
      ? polos.map((p) => String(p).trim().toUpperCase()).filter(Boolean)
      : ['ATLANTICO'];

    const sr = (cfg && cfg.shiftReport) || {};
    const dynCfg = normalizeDynamicConfig(sr.dynamicMode);
    const incidenciasByPolo = [];
    const byPolo = [];
    let totalTeamsOnShift = 0;

    for (const polo of targetPolos) {
      const incItems = await this._getIncidenciasForPolo(polo, cfg, Boolean(options.forceRefresh));
      incidenciasByPolo.push({ polo, items: incItems });

      let teamsTotal = 0;
      let emergencyTotal = 0;
      let extrasTotal = 0;
      try {
        const report = await this._reporter.collectPoloReport(polo, null, {
          includeImage: false,
          recordAudit: false,
          openviewIncidencias: incItems
        });
        emergencyTotal = Number((report && report.realtime && report.realtime.emergencyTotal) || 0);
        extrasTotal = Number((report && report.realtime && report.realtime.extrasTotal) || 0);
        teamsTotal = emergencyTotal + extrasTotal;
      } catch (err) {
        this._store.addLog('WARN', `[Equipes em Turno • Dinâmico] Falha ao contar equipes do polo ${polo}: ${err.message}`);
      }

      totalTeamsOnShift += teamsTotal;
      const poloActiveInc = countUniqueActiveIncidences([{ polo, items: incItems }]);
      byPolo.push({
        polo,
        activeIncidences: poloActiveInc,
        emergencyTotal,
        extrasTotal,
        teamsTotal
      });
    }

    const totalActiveIncidences = countUniqueActiveIncidences(incidenciasByPolo);
    const ratio = totalTeamsOnShift > 0 ? Number((totalActiveIncidences / totalTeamsOnShift).toFixed(2)) : 0;
    const modeInfo = resolveDynamicMode(ratio, dynCfg);
    const lastDispatchAt = (this._store && typeof this._store.getShiftLastDispatchAt === 'function')
      ? this._store.getShiftLastDispatchAt()
      : 0;

    const nextDispatchAt = (modeInfo.intervalMinutes && lastDispatchAt > 0)
      ? lastDispatchAt + (modeInfo.intervalMinutes * 60 * 1000)
      : null;

    const isContingency = modeInfo.mode === 'every_3h' || modeInfo.mode === 'every_1h';
    const now = Date.now();
    this._lastEvalAt = now;
    this._lastStatus = {
      evaluatedAt: new Date(now).toISOString(),
      evaluatedAtLabel: formatDateTimeBr(new Date(now)),
      polos: targetPolos,
      byPolo,
      totalActiveIncidences,
      totalTeamsOnShift,
      ratio,
      enabled: dynCfg.enabled,
      threshold3h: dynCfg.threshold3h,
      threshold1h: dynCfg.threshold1h,
      mode: modeInfo.mode,
      modeLabel: modeInfo.label,
      isContingency,
      fixedSchedulesPaused: isContingency,
      intervalMinutes: modeInfo.intervalMinutes,
      lastDispatchAt: lastDispatchAt || null,
      lastDispatchAtLabel: lastDispatchAt ? formatDateTimeBr(new Date(lastDispatchAt)) : null,
      nextDispatchAt,
      nextDispatchAtLabel: nextDispatchAt ? formatDateTimeBr(new Date(nextDispatchAt)) : null
    };

    return this._lastStatus;
  }

  async tickDynamic(polos, cfg) {
    const sr = (cfg && cfg.shiftReport) || {};
    const dynCfg = normalizeDynamicConfig(sr.dynamicMode);
    if (!dynCfg.enabled) {
      if (this._lastLoggedMode && this._lastLoggedMode !== 'disabled') {
        this._lastLoggedMode = 'disabled';
        this._store.addLog('INFO', '📊 [Equipes em Turno • Dinâmico] Envio dinâmico desativado — horários programados fixos ativos.');
      }
      return { inContingency: false, status: this._lastStatus };
    }

    // Evita consultar fontes a cada 30s; reavalia no máximo a cada ciclo (mín. 2 min) ou se config/polos mudaram
    const targetPolos = (Array.isArray(polos) && polos.length > 0)
      ? polos.map((p) => String(p).trim().toUpperCase()).filter(Boolean)
      : ['ATLANTICO'];
    const minEvalIntervalMs = Math.max(2, Number(cfg.cycleMinutes || 3)) * 60 * 1000;
    const prevMode = this._lastLoggedMode;
    let status = this._lastStatus;
    const needsEval = !this._isStatusFreshForConfig(targetPolos, dynCfg, minEvalIntervalMs);

    if (needsEval) {
      status = await this.evaluateGlobal(polos, cfg, { forceRefresh: false });

      if (this._lastLoggedMode !== status.mode) {
        this._lastLoggedMode = status.mode;
        const ratioStr = status.ratio.toFixed(2).replace('.', ',');
        const schedNote = status.fixedSchedulesPaused
          ? ' Horários programados fixos pausados automaticamente durante a contingência.'
          : (prevMode === 'every_3h' || prevMode === 'every_1h')
            ? ' Contingência encerrada; programação normal dos horários fixos retomada.'
            : '';
        this._store.addLog(
          'INFO',
          `📊 [Equipes em Turno • Dinâmico] Modo: ${status.modeLabel} | Índice Global: ${ratioStr} (${status.totalActiveIncidences} incidências ativas sem data fim ÷ ${status.totalTeamsOnShift} equipes em turno).${schedNote}`
        );
      }
    }

    if (!status || !status.intervalMinutes) {
      return { inContingency: false, status };
    }

    const now = Date.now();
    const intervalMs = status.intervalMinutes * 60 * 1000;
    const lastDispatchAt = status.lastDispatchAt || 0;
    if (lastDispatchAt > 0 && (now - lastDispatchAt) < intervalMs) {
      return { inContingency: true, status };
    }

    const ratioStr = status.ratio.toFixed(2).replace('.', ',');
    const freqLabel = status.intervalMinutes === 60 ? '1h/1h' : '3h/3h';
    const forecastShift = resolveDynamicForecastShift(new Date(now));
    const dynamicSchedule = {
      id: `dynamic_${status.mode}`,
      label: `Contingência ${freqLabel} (Índice ${ratioStr})`,
      time: '',
      includeForecast: true,
      forecastShift
    };

    this._store.addLog(
      'ALERT',
      `⚡ [Equipes em Turno • Dinâmico] Disparando envio automático (${freqLabel}) | Índice Global: ${ratioStr} (${status.totalActiveIncidences} inc. ÷ ${status.totalTeamsOnShift} eq.).`
    );

    let anySuccess = false;
    for (const polo of status.polos) {
      const result = await this._reporter.dispatchScheduleForPolo(polo, dynamicSchedule, { auditMode: 'CONTINGÊNCIA', isAutomatic: true });
      if (result && result.ok) {
        anySuccess = true;
      } else {
        this._store.addLog('WARN', `[Equipes em Turno • Dinâmico] Falha ao enviar Polo ${polo}: ${(result && result.error) || 'erro desconhecido'}`);
      }
    }

    if (anySuccess) {
      const doneTs = Date.now();
      if (this._store && typeof this._store.setShiftLastDispatchAt === 'function') {
        this._store.setShiftLastDispatchAt(doneTs);
      }
      if (this._lastStatus) {
        this._lastStatus.lastDispatchAt = doneTs;
        this._lastStatus.lastDispatchAtLabel = formatDateTimeBr(new Date(doneTs));
        this._lastStatus.nextDispatchAt = doneTs + intervalMs;
        this._lastStatus.nextDispatchAtLabel = formatDateTimeBr(new Date(doneTs + intervalMs));
      }
    }

    return { inContingency: true, status: this._lastStatus || status };
  }

  async sendTestDispatch(polos, cfg, targetMode = 'test') {
    const useTestGroup = targetMode !== 'main';
    const sr = (cfg && cfg.shiftReport) || {};
    const testGroupName = String(sr.testGroupName || '').trim();

    if (useTestGroup && !testGroupName) {
      return {
        ok: false,
        error: 'Preencha o campo "Grupo de Teste (WhatsApp)" no topo da Regra 9 ou selecione "Principal" ao lado do botão.',
        status: this._lastStatus,
        results: []
      };
    }

    const status = await this.evaluateGlobal(polos, cfg, { forceRefresh: true });
    const ratioStr = Number(status.ratio || 0).toFixed(2).replace('.', ',');
    const forecastShift = resolveDynamicForecastShift(new Date());
    const testSchedule = {
      id: 'dynamic_test',
      label: `Contingência • Teste (Índice ${ratioStr})`,
      time: '',
      includeForecast: true,
      forecastShift
    };
    const targetGroup = useTestGroup
      ? testGroupName
      : String(sr.groupName || (cfg && cfg.whatsapp && cfg.whatsapp.groupName) || 'Alertas Operacionais COI').trim();

    this._store.addLog(
      'INFO',
      `🧪 [Equipes em Turno • Dinâmico] Teste manual disparado para [${targetGroup}] (${useTestGroup ? 'Grupo de Teste' : 'Grupo Principal'}) | Índice Global: ${ratioStr} (${status.totalActiveIncidences} inc. ÷ ${status.totalTeamsOnShift} eq.).`
    );

    const dispatchOpts = {
      auditMode: 'TESTE CONTINGÊNCIA',
      isAutomatic: false,
      ...(useTestGroup ? { groupNameOverride: testGroupName } : {})
    };

    const results = [];
    for (const polo of status.polos) {
      results.push(await this._reporter.dispatchScheduleForPolo(polo, testSchedule, dispatchOpts));
    }

    const ok = results.length > 0 && results.every((r) => r && r.ok);
    const error = ok ? null : ((results.find((r) => r && !r.ok)?.error) || 'Falha ao enviar teste dinâmico.');
    return { ok, error, targetGroup, targetMode: useTestGroup ? 'test' : 'main', status, results };
  }
}

module.exports = {
  DEFAULT_DYNAMIC_CONFIG,
  normalizeDynamicConfig,
  hasValidEndDate,
  isActiveWithoutEndDate,
  countUniqueActiveIncidences,
  resolveDynamicMode,
  resolveDynamicForecastShift,
  ShiftDynamicScheduler
};
