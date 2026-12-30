const fs = require('fs');
const path = require('path');
const { ruleUsesSource } = require('../config/DataSourcesConfig');
const { renderShiftReportPng } = require('./ShiftTableImageRenderer');
const { ShiftDynamicScheduler } = require('./ShiftDynamicScheduler');
const { isScheduleExpired } = require('./ShiftScheduleValidity');
const { mergeOpenbtIntoBases, pruneTeamsAbsentFromOpenbt } = require('../data/OpenbtRecursosClient');
const {
  applyNonEmergencyExclusion,
  collectTeamOrdersMap,
  buildShiftAuditEntry,
  extractM300DailyRows,
  buildM300TypeMap
} = require('./ShiftEmergencyFilter');
const {
  getTodayKey,
  formatDateTimeBr,
  parseTimeToMinutes,
  abbreviateTeamType,
  summarizeExtrasByType,
  buildForecastSummary,
  formatImageCaption,
  formatWhatsAppMessage
} = require('./ShiftReportFormatter');

class ShiftTeamsReporter {
  constructor(configStore, equipesBrCeClient, spotfireScraper, whatsappClient, openviewClient, polosFilePath) {
    if (typeof openviewClient === 'string') {
      polosFilePath = openviewClient;
      openviewClient = null;
    }
    this._store = configStore;
    this._equipesBrCe = equipesBrCeClient;
    this._spotfire = spotfireScraper;
    this._whatsapp = whatsappClient;
    this._openview = openviewClient || null;
    this._openbt = null;
    this._polosPath = polosFilePath || path.resolve(__dirname, '../../../polos.json');
    this._polosConfig = this._loadPolosConfig();
    this._lastM300ByPolo = new Map();
    this._lastIncidenciasByPolo = new Map();
    this._auditHistory = (configStore && typeof configStore.getShiftAuditHistory === 'function') ? configStore.getShiftAuditHistory() : [];
    this._ticking = false;
    this._dynamicScheduler = new ShiftDynamicScheduler(this, configStore, this._openview);
  }

  setOpenbtClient(client) { this._openbt = client || null; }

  async getDynamicStatus(polos, forceRefresh = false) {
    const cfg = this._store.getConfig();
    return this._dynamicScheduler.getStatusForUi(Array.isArray(polos) && polos.length > 0 ? polos : (cfg.polos || ['ATLANTICO']), cfg, forceRefresh);
  }

  async sendDynamicTest(polos, targetMode = 'test') {
    const cfg = this._store.getConfig();
    return this._dynamicScheduler.sendTestDispatch(Array.isArray(polos) && polos.length > 0 ? polos : (cfg.polos || ['ATLANTICO']), cfg, targetMode);
  }

  getAuditHistory() { return this._auditHistory; }

  _pushAuditEntry(entry) {
    if (!entry) return;
    this._auditHistory.unshift(entry);
    if (this._auditHistory.length > 20) this._auditHistory.length = 20;
    if (this._store && typeof this._store.saveShiftAuditHistory === 'function') this._store.saveShiftAuditHistory(this._auditHistory);
  }

  _loadPolosConfig() {
    try {
      if (fs.existsSync(this._polosPath)) return JSON.parse(fs.readFileSync(this._polosPath, 'utf8'));
    } catch (err) {
      console.warn('[ShiftTeamsReporter] Erro ao carregar polos.json:', err.message);
    }
    return { polos: [] };
  }

  _getPoloConfig(poloName) {
    const norm = String(poloName || '').trim().toUpperCase();
    const list = (this._polosConfig && Array.isArray(this._polosConfig.polos)) ? this._polosConfig.polos : [];
    return list.find((p) => String(p.name || '').trim().toUpperCase() === norm) || null;
  }

  _getAllExtraTags(poloObj) {
    const tags = new Set();
    const addTags = (obj) => {
      if (obj && obj.extraTeamTags && typeof obj.extraTeamTags === 'object') {
        Object.values(obj.extraTeamTags).forEach((t) => { if (t) tags.add(String(t).trim().toUpperCase()); });
      }
    };
    addTags(poloObj);
    if (tags.size === 0 && this._polosConfig && Array.isArray(this._polosConfig.polos)) {
      this._polosConfig.polos.forEach(addTags);
    }
    return [...tags];
  }

  _classifyTeam(teamNameRaw, filialRaw, poloObj, extraTags, keywords) {
    const teamName = String(teamNameRaw || '').trim().toUpperCase();
    const filial = String(filialRaw || '').trim().toUpperCase();
    if (!teamName || !poloObj) return null;

    const bases = Array.isArray(poloObj.bases) ? poloObj.bases : [];
    let matchedBase = null;
    let matchedByOther = false;

    for (const base of bases) {
      const otherList = Array.isArray(base.otherTeams) ? base.otherTeams : [];
      if (otherList.some((p) => teamName.includes(String(p).trim().toUpperCase()))) {
        matchedBase = base;
        matchedByOther = true;
        break;
      }
      const emergList = Array.isArray(base.emergencyTeams) ? base.emergencyTeams : [];
      if (emergList.some((p) => teamName.includes(String(p).trim().toUpperCase()))) {
        matchedBase = base;
        break;
      }
    }

    if (!matchedBase) return null;

    const hasExtraTag = extraTags.some((tag) => teamName.includes(tag));
    const isExtra = matchedByOther || hasExtraTag;

    let ownership = 'parceira';
    const propPatterns = Array.isArray(matchedBase.propria) ? matchedBase.propria : [];
    const parcPatterns = Array.isArray(matchedBase.parceira) ? matchedBase.parceira : [];

    if (propPatterns.some((p) => teamName.includes(String(p).trim().toUpperCase()))) {
      ownership = 'propria';
    } else if (parcPatterns.some((p) => teamName.includes(String(p).trim().toUpperCase()))) {
      ownership = 'parceira';
    } else if (filial && keywords) {
      const propKw = Array.isArray(keywords.propria) ? keywords.propria : [];
      const parcKw = Array.isArray(keywords.parceiras) ? keywords.parceiras : [];
      if (propKw.some((k) => filial.includes(String(k).trim().toUpperCase()))) {
        ownership = 'propria';
      } else if (parcKw.some((k) => filial.includes(String(k).trim().toUpperCase()))) {
        ownership = 'parceira';
      }
    }

    return {
      team: teamName,
      baseName: matchedBase.name,
      category: isExtra ? 'extra' : 'emergency',
      ownership
    };
  }

  /**
   * Registra no cache diário (YYYY-MM-DD) toda equipe que teve pelo menos 1 incidência/ordem
   * via /equipesIncidencias (fonte principal) ou M300 Spotfire (complementar).
   */
  recordDailyOrders(poloName, ebData = null, deslocamentosM300 = [], openviewIncidencias = null) {
    const polo = String(poloName || '').trim().toUpperCase();
    if (!polo) return;

    if (Array.isArray(deslocamentosM300) && deslocamentosM300.length > 0) {
      this._lastM300ByPolo.set(polo, { fetchedAt: Date.now(), rows: deslocamentosM300 });
    }
    if (Array.isArray(openviewIncidencias) && openviewIncidencias.length > 0) {
      this._lastIncidenciasByPolo.set(polo, { fetchedAt: Date.now(), items: openviewIncidencias });
    }

    const today = getTodayKey();
    const teamsWithOrders = new Set();

    const items = (ebData && (ebData.items || ebData.poloVehicles || ebData.allVehicles)) || [];
    for (const v of items) {
      if (!v || !v.Team) continue;
      const hasInc = Boolean(v.Incident) || (Array.isArray(v.Incidents) && v.Incidents.length > 0);
      if (hasInc) {
        teamsWithOrders.add(String(v.Team).trim().toUpperCase());
      }
    }

    const incidents = (ebData && Array.isArray(ebData.incidents)) ? ebData.incidents : [];
    for (const inc of incidents) {
      if (inc && Array.isArray(inc.CREWS)) {
        for (const crew of inc.CREWS) {
          if (crew) teamsWithOrders.add(String(crew).trim().toUpperCase());
        }
      }
    }

    const tMap = (ebData && ebData.teamsInfoMap) || {};
    for (const [tName, tInfo] of Object.entries(tMap)) {
      if (tInfo && Array.isArray(tInfo.incidents) && tInfo.incidents.length > 0) {
        teamsWithOrders.add(String(tName).trim().toUpperCase());
      }
    }

    for (const row of (deslocamentosM300 || [])) {
      const eq = String((row && (row.equipe || row.team || row.Equipe)) || '').trim().toUpperCase();
      if (!eq || eq === '-' || eq === '—') continue;
      const hasActivity = Boolean(
        row.acionada || row.emDeslocamento || row.noLocal || row.liberada || row.eqStatus || row.ordem
      );
      if (hasActivity) {
        teamsWithOrders.add(eq);
      }
    }

    if (teamsWithOrders.size > 0 && this._store && typeof this._store.recordShiftDailyTeamsWithOrders === 'function') {
      this._store.recordShiftDailyTeamsWithOrders(today, polo, [...teamsWithOrders]);
    }
  }

  async collectPoloReport(poloName, scheduleItem = null, options = {}) {
    const polo = String(poloName || '').trim().toUpperCase();
    const cfg = this._store.getConfig();
    const poloObj = this._getPoloConfig(polo);
    if (!poloObj) {
      throw new Error(`Polo "${polo}" não encontrado no polos.json.`);
    }

    const useOpenview = ruleUsesSource(cfg, 'shiftReport', 'openview');
    const useEb = ruleUsesSource(cfg, 'shiftReport', 'equipesBrCe');
    const useM300 = ruleUsesSource(cfg, 'shiftReport', 'm300');
    const useOpenbt = ruleUsesSource(cfg, 'shiftReport', 'openbt');

    let openviewJornadas = options.openviewJornadas || null;
    if (!openviewJornadas && useOpenview && this._openview && typeof this._openview.getJornadasAbertas === 'function') {
      openviewJornadas = await this._openview.getJornadasAbertas(polo).catch((err) => {
        this._store.addLog('WARN', `[Equipes em Turno] Falha ao consultar Openview jornadas-abertas (${polo}): ${err.message}`);
        return null;
      });
    }

    let merged = options.mergedData || null;
    if (!merged && useEb && this._equipesBrCe && this._equipesBrCe.isConfigured()) {
      merged = await this._equipesBrCe.getEquipesIncidencias(polo);
    }

    let m300Merged = options.m300Merged || null;
    if (!m300Merged && useM300 && this._spotfire && this._spotfire.isConfigured() && typeof this._spotfire.getEquipesComOrdens === 'function') {
      m300Merged = await this._spotfire.getEquipesComOrdens({ forceRefresh: false }).catch(() => null);
    }

    let m300Rows = options.deslocamentosM300 || null;
    if (!m300Rows) {
      if (useM300) {
        if (m300Merged) {
          m300Rows = extractM300DailyRows(m300Merged);
        } else {
          const cachedM300 = this._lastM300ByPolo.get(polo);
          if (cachedM300 && (Date.now() - cachedM300.fetchedAt < 10 * 60 * 1000)) {
            m300Rows = cachedM300.rows;
          } else if ((options.fetchM300IfStale || !useEb) && this._spotfire && this._spotfire.isConfigured()) {
            m300Rows = await this._spotfire.getDeslocamentos(polo).catch(() => []);
          } else {
            m300Rows = cachedM300 ? cachedM300.rows : [];
          }
        }
      } else {
        m300Rows = [];
      }
    }

    const ebData = {
      items: (useEb && merged && Array.isArray(merged.items)) ? merged.items : [],
      incidents: (useEb && merged && Array.isArray(merged.incidents)) ? merged.incidents : [],
      teamsInfoMap: (useEb && this._equipesBrCe && typeof this._equipesBrCe.getGlobalTeamsInfoMap === 'function')
        ? this._equipesBrCe.getGlobalTeamsInfoMap()
        : {}
    };

    this.recordDailyOrders(polo, useEb ? ebData : null, useM300 ? m300Rows : []);

    const today = getTodayKey();
    const dailyOrderedSet = new Set(
      (this._store && typeof this._store.getShiftDailyTeamsWithOrders === 'function')
        ? this._store.getShiftDailyTeamsWithOrders(today, polo)
        : []
    );

    const extraTags = this._getAllExtraTags(poloObj);
    const keywords = cfg.keywords || { propria: [], parceiras: [] };

    // Mapa de {Tipo Equipe} vindo do Spotfire Produtividade M300 (usado para detalhar Equipes Extras)
    const m300TypeByTeam = buildM300TypeMap(m300Merged);

    const basesMap = new Map();
    for (const base of (poloObj.bases || [])) {
      basesMap.set(base.name, {
        baseName: base.name,
        emergencyPropria: new Set(),
        emergencyParceira: new Set(),
        extrasActive: new Map()
      });
    }

    const seenTeams = new Set();
    const sourcesByTeam = new Map();
    const addTeamSource = (t, src) => { if (!sourcesByTeam.has(t)) sourcesByTeam.set(t, new Set()); sourcesByTeam.get(t).add(src); };

    if (useEb && merged && Array.isArray(merged.items)) {
      for (const v of merged.items) {
        if (!v || !v.Team) continue;
        const hasActiveInc = Boolean(v.HasIncident || v.Incident || (Array.isArray(v.Incidents) && v.Incidents.length > 0));
        if (v.OutOfShift === true && !hasActiveInc) continue;
        const cls = this._classifyTeam(v.Team, v.Filial, poloObj, extraTags, keywords);
        const bucket = cls && basesMap.get(cls.baseName);
        if (!bucket) continue;
        const qualifies = cls.category === 'emergency' || dailyOrderedSet.has(cls.team) || v._hasExtraOrder || hasActiveInc;
        if (!qualifies) continue;
        addTeamSource(cls.team, 'EquipesBrCE');
        if (seenTeams.has(cls.team)) continue;
        seenTeams.add(cls.team);
        if (cls.category === 'emergency') (cls.ownership === 'propria' ? bucket.emergencyPropria : bucket.emergencyParceira).add(cls.team);
        else bucket.extrasActive.set(cls.team, m300TypeByTeam.get(cls.team) || '');
      }
    }

    const finishedM300Set = new Set(
      (m300Merged && Array.isArray(m300Merged.turnoFinalizado) ? m300Merged.turnoFinalizado : [])
        .map((e) => String((e && (e.Equipe || e.equipe)) || '').trim().toUpperCase()).filter(Boolean)
    );

    if (useM300 && m300Merged && Array.isArray(m300Merged.emTurno)) {
      for (const eq of m300Merged.emTurno) {
        const eqName = String((eq && (eq.Equipe || eq.equipe)) || '').trim();
        if (!eqName || eqName === '-' || eqName === '—') continue;
        const cls = this._classifyTeam(eqName, (eq && eq.Base) || '', poloObj, extraTags, keywords);
        const bucket = cls && basesMap.get(cls.baseName);
        if (!bucket) continue;
        addTeamSource(cls.team, 'Produtividade M300');
        if (seenTeams.has(cls.team)) continue;
        seenTeams.add(cls.team);
        if (cls.category === 'emergency') (cls.ownership === 'propria' ? bucket.emergencyPropria : bucket.emergencyParceira).add(cls.team);
        else bucket.extrasActive.set(cls.team, String((eq && (eq['Tipo Equipe'] || eq.tipoEquipe || eq.TipoEquipe)) || '').trim() || m300TypeByTeam.get(cls.team) || '');
      }
    } else if (useM300 && Array.isArray(m300Rows)) {
      for (const row of m300Rows) {
        const eqName = String((row && (row.equipe || row.team || row.Equipe)) || '').trim();
        if (!eqName || eqName === '-' || eqName === '—' || (row && row.emTrabalho === false)) continue;
        const cls = this._classifyTeam(eqName, (row && row.filial) || '', poloObj, extraTags, keywords);
        const bucket = cls && basesMap.get(cls.baseName);
        if (!bucket || (cls.category !== 'emergency' && !dailyOrderedSet.has(cls.team) && !(row && row.ordem))) continue;
        addTeamSource(cls.team, 'Produtividade M300');
        if (seenTeams.has(cls.team)) continue;
        seenTeams.add(cls.team);
        if (cls.category === 'emergency') (cls.ownership === 'propria' ? bucket.emergencyPropria : bucket.emergencyParceira).add(cls.team);
        else bucket.extrasActive.set(cls.team, m300TypeByTeam.get(cls.team) || '');
      }
    }

    // 2. Complementa / faz merge com Openview jornadas-abertas (quando ativo na Regra 9)
    const openviewItens = (useOpenview && openviewJornadas && Array.isArray(openviewJornadas.itens)) ? openviewJornadas.itens : [];
    for (const item of openviewItens) {
      const eqName = String((item && item.nome) || '').trim();
      if (!eqName || eqName === '-' || eqName === '—') continue;
      const estado = String((item && item.estado) || '').trim().toUpperCase();
      if (estado && estado !== 'ABERTO') continue;
      const cls = this._classifyTeam(eqName, (item && (item.terceirizada || item.sucursal)) || '', poloObj, extraTags, keywords);
      const bucket = cls && basesMap.get(cls.baseName);
      if (!bucket) continue;
      addTeamSource(cls.team, 'Openview');
      if (seenTeams.has(cls.team)) continue;
      seenTeams.add(cls.team);
      if (cls.category === 'emergency') (cls.ownership === 'propria' ? bucket.emergencyPropria : bucket.emergencyParceira).add(cls.team);
      else bucket.extrasActive.set(cls.team, m300TypeByTeam.get(cls.team) || String((item && (item.veiculo || item.setor)) || '').trim());
    }

    // 3. Complementa com Painel BT (filtrado pelo lead de 3 letras do polo; presença = em turno)
    let openbtItems = options.openbtItems || null;
    if (!openbtItems && useOpenbt && this._openbt && this._openbt.isConfigured()) {
      const btRes = await this._openbt.getRecursosForPolo(poloObj, { forceRefresh: false }).catch((err) => {
        this._store.addLog('WARN', `[Equipes em Turno] Falha ao consultar Painel BT (${polo}): ${err.message}`);
        return null;
      });
      openbtItems = btRes && Array.isArray(btRes.items) ? btRes.items : [];
    }
    if (useOpenbt && Array.isArray(openbtItems) && openbtItems.length > 0) {
      mergeOpenbtIntoBases(openbtItems, { basesMap, seenTeams, m300TypeByTeam, addTeamSource, classifyTeam: (n, f) => this._classifyTeam(n, f, poloObj, extraTags, keywords) });
    }

    // Só complementa com dailyOrderedSet quando NÃO estamos usando exclusivamente o M300 em tempo real
    // (e nunca reintroduz equipes que o M300 confirmou como turnoFinalizado/LogOff)
    if (useEb) {
      for (const teamName of dailyOrderedSet) {
        if (seenTeams.has(teamName) || finishedM300Set.has(teamName)) continue;
        const cls = this._classifyTeam(teamName, '', poloObj, extraTags, keywords);
        if (!cls || cls.category !== 'extra') continue;
        const bucket = basesMap.get(cls.baseName);
        if (bucket) {
          bucket.extrasActive.set(cls.team, m300TypeByTeam.get(cls.team) || '');
          addTeamSource(cls.team, 'EquipesBrCE (Diário)');
          seenTeams.add(cls.team);
        }
      }
    }

    let openviewIncidencias = options.openviewIncidencias || null;
    if (!openviewIncidencias && useOpenview) {
      const cachedInc = this._lastIncidenciasByPolo.get(polo);
      if (cachedInc && (Date.now() - cachedInc.fetchedAt < 10 * 60 * 1000)) openviewIncidencias = cachedInc.items;
      else if (this._openview && typeof this._openview.getIncidencias === 'function') {
        openviewIncidencias = await this._openview.getIncidencias(polo).catch(() => []);
        if (openviewIncidencias.length > 0) this._lastIncidenciasByPolo.set(polo, { fetchedAt: Date.now(), items: openviewIncidencias });
      }
    }
    const ordersByTeam = collectTeamOrdersMap({ openviewIncidencias: openviewIncidencias || [], m300Merged, ebData });
    const removedNonEmerg = applyNonEmergencyExclusion(basesMap, { openviewIncidencias: openviewIncidencias || [], m300Merged, ordersByTeam });
    if (useOpenbt && Array.isArray(openbtItems) && openbtItems.length > 0) {
      removedNonEmerg.push(...pruneTeamsAbsentFromOpenbt(basesMap, openbtItems));
    }
    if (removedNonEmerg.length > 0) this._store.addLog('INFO', `🔎 [Equipes em Turno] Desconsideradas (${polo}): ${removedNonEmerg.join(', ')}`);

    const basesSummary = [];
    let totalEmergPropria = 0;
    let totalEmergParceira = 0;
    let totalExtras = 0;

    for (const bucket of basesMap.values()) {
      const ep = bucket.emergencyPropria.size;
      const et = bucket.emergencyParceira.size;
      const ex = bucket.extrasActive.size;
      totalEmergPropria += ep;
      totalEmergParceira += et;
      totalExtras += ex;

      basesSummary.push({
        baseName: bucket.baseName,
        emergencyTotal: ep + et,
        emergencyPropria: ep,
        emergencyParceira: et,
        extrasTotal: ex,
        extrasTeams: [...bucket.extrasActive.keys()],
        extrasByType: summarizeExtrasByType(bucket.extrasActive, poloObj && poloObj.extraTeamTags)
      });
    }

    const forecast = buildForecastSummary(scheduleItem, poloObj, cfg);

    const report = {
      polo,
      generatedAt: new Date().toISOString(),
      generatedAtLabel: formatDateTimeBr(new Date()),
      schedule: scheduleItem || { id: 'manual', label: 'Tempo Real', time: '' },
      realtime: {
        emergencyTotal: totalEmergPropria + totalEmergParceira,
        emergencyPropria: totalEmergPropria,
        emergencyParceira: totalEmergParceira,
        extrasTotal: totalExtras,
        bases: basesSummary
      },
      forecast
    };

    report.audit = buildShiftAuditEntry({
      polo,
      scheduleLabel: report.schedule && report.schedule.label,
      generatedAtLabel: report.generatedAtLabel,
      mode: options.auditMode || 'PRÉVIA',
      basesMap,
      ordersByTeam,
      sourcesByTeam,
      removedNonEmerg,
      extraTeamTags: poloObj && poloObj.extraTeamTags,
      abbreviateTeamType
    });
    if (options.recordAudit !== false) this._pushAuditEntry(report.audit);
    report.messageText = this.formatWhatsAppMessage(report);
    report.captionText = this.formatImageCaption(report);
    if (options.includeImage !== false) {
      try {
        const rendered = await renderShiftReportPng(report);
        report.imageDataUrl = rendered && rendered.dataUrl ? rendered.dataUrl : null;
      } catch (err) {
        this._store.addLog('WARN', `[Equipes em Turno] Falha ao gerar imagem PNG da tabela (fallback texto): ${err.message}`);
        report.imageDataUrl = null;
      }
    }
    return report;
  }

  formatWhatsAppMessage(report) { return formatWhatsAppMessage(report); }
  formatImageCaption(report) { return formatImageCaption(report); }

  async dispatchScheduleForPolo(poloName, scheduleItem, options = {}) {
    const cfg = this._store.getConfig();
    const sr = cfg.shiftReport || {};
    const groupName = String(options.groupNameOverride || sr.groupName || (cfg.whatsapp && cfg.whatsapp.groupName) || 'Alertas Operacionais COI').trim();
    const mentions = String(sr.mentions || '').split(/[,;\n]+/).map((m) => m.trim().replace(/^@+/, '')).filter(Boolean);
    const isDynamic = Boolean(scheduleItem && String(scheduleItem.id || '').startsWith('dynamic_'));
    const auditMode = options.auditMode || (isDynamic ? 'CONTINGÊNCIA' : 'ENVIO');

    const report = await this.collectPoloReport(poloName, scheduleItem, { fetchM300IfStale: true, auditMode, recordAudit: false });

    const waStatus = this._whatsapp ? this._whatsapp.getStatus() : 'DISCONNECTED';
    if (waStatus !== 'READY') {
      const msg = `WhatsApp desconectado (Status: ${waStatus}).`;
      if (report.audit) {
        report.audit.status = `CANCELADO (${msg})`;
        this._pushAuditEntry(report.audit);
      }
      this._store.addLog('WARN', `⚠️ [Equipes em Turno] Envio cancelado para Polo ${report.polo}: ${msg}`);
      return { ok: false, error: msg, report };
    }

    const caption = report.captionText !== undefined ? report.captionText : this.formatImageCaption(report);
    const poloSlug = String(report.polo || 'polo').toLowerCase();
    this._store.addLog('INFO', `📤 [Equipes em Turno] Polo ${report.polo} | imagem=${Boolean(report.imageDataUrl)} | previsão=${report.forecast ? `Turno ${report.forecast.shift}` : 'nenhuma'} | legenda=${caption.length} chars`);

    let res = null;
    if (report.imageDataUrl && typeof this._whatsapp.sendImageMessage === 'function') {
      try {
        res = await this._whatsapp.sendImageMessage(groupName, report.imageDataUrl, caption, mentions, `equipes-turno-${poloSlug}.png`);
      } catch (imgErr) {
        this._store.addLog('WARN', `[Equipes em Turno] Falha ao enviar imagem PNG, tentando envio em texto: ${imgErr.message}`);
        res = await this._whatsapp.sendMessage(groupName, report.messageText, mentions);
      }
    } else {
      res = await this._whatsapp.sendMessage(groupName, report.messageText, mentions);
    }
    if (res && res.success) {
      if (options.isAutomatic === true && typeof this._store.setShiftLastDispatchAt === 'function') {
        this._store.setShiftLastDispatchAt(Date.now());
      }
      if (report.audit) {
        report.audit.status = `ENVIADO (${groupName})`;
        this._pushAuditEntry(report.audit);
      }
      const label = scheduleItem ? `${scheduleItem.label || scheduleItem.id} (${scheduleItem.time || 'manual'})` : 'Manual';
      const dbg = res.mediaDebug
        ? ` [modal=${res.mediaDebug.modalEditorFound}, lenBefore=${res.mediaDebug.captionLenBeforeSend}, lenAfter=${res.mediaDebug.captionLenAfterMentions}, head="${res.mediaDebug.captionHead || ''}", via=${res.mediaDebug.insertMethod}/${res.mediaDebug.submitMethod}]`
        : '';
      this._store.addLog('SUCCESS', `✅ [Equipes em Turno] Polo ${report.polo} (${label}) enviado para [${groupName}].${dbg}`);
      this._store.recordSentAlert({
        tipo: 'shiftReport',
        incidencia: `TURNO-${report.polo}-${scheduleItem ? (scheduleItem.time || 'MANUAL') : 'MANUAL'}`,
        equipe: label,
        base: `Polo ${report.polo}`,
        group: groupName,
        mentions: mentions.join(', '),
        preview: report.messageText.substring(0, 180)
      });
      return { ok: true, groupName, report };
    }

    const errMsg = (res && res.error) || 'Falha desconhecida ao enviar mensagem.';
    if (report.audit) {
      report.audit.status = `FALHA (${errMsg})`;
      this._pushAuditEntry(report.audit);
    }
    this._store.addLog('ERROR', `❌ [Equipes em Turno] Erro ao enviar Polo ${report.polo} para [${groupName}]: ${errMsg}`);
    return { ok: false, error: errMsg, report };
  }

  async tick() {
    if (this._ticking) return;
    this._ticking = true;
    try {
      const cfg = this._store.getConfig();
      if (!cfg.robotActive) return;
      const sr = cfg.shiftReport || {};
      if (!sr.enabled) return;

      const schedules = Array.isArray(sr.schedules) ? sr.schedules : [];
      const now = new Date();
      const todayKey = getTodayKey(now);
      const nowMin = now.getHours() * 60 + now.getMinutes();
      const polos = (Array.isArray(cfg.polos) && cfg.polos.length > 0) ? cfg.polos : ['ATLANTICO'];

      // Avalia/executa primeiro o modo dinâmico: em contingência, horários fixos ficam pausados automaticamente
      const dynResult = await this._dynamicScheduler.tickDynamic(polos, cfg);
      if (dynResult && dynResult.inContingency) return;

      for (const sched of schedules) {
        if (!sched || !sched.time) continue;
        if (isScheduleExpired(sched, now)) continue;
        const targetMin = parseTimeToMinutes(sched.time);
        if (targetMin === null) continue;
        // Janela de disparo: minuto exato até +2 min (evita perder por pequeno atraso de timer)
        if (nowMin < targetMin || nowMin > targetMin + 2) continue;

        for (const polo of polos) {
          const dispatchKey = `${todayKey}|${sched.id || sched.label || 'slot'}|${sched.time}|${polo}`;
          if (this._store.hasShiftReportDispatched(dispatchKey)) continue;

          // Marca antes do envio para evitar duplicidade em concorrência
          this._store.markShiftReportDispatched(dispatchKey);
          const result = await this.dispatchScheduleForPolo(polo, sched, { isAutomatic: true });
          if (!result.ok) {
            this._store.addLog('WARN', `[Equipes em Turno] Disparo agendado (${sched.time}) Polo ${polo} falhou: ${result.error}`);
          }
        }
      }
    } catch (err) {
      this._store.addLog('ERROR', `[Equipes em Turno] Erro no agendador: ${err.message}`);
    } finally {
      this._ticking = false;
    }
  }
}

module.exports = ShiftTeamsReporter;
