const EventEmitter = require('events');
const SdeManobrasClient = require('./data/SdeManobrasClient');
const ShiftTeamsReporter = require('./shift/ShiftTeamsReporter');

class AlertDaemon extends EventEmitter {
  constructor(configStore, openviewClient, spotfireScraper, equipesBrCeClient, rulesEngine, routingResolver, whatsappClient, sdeClient) {
    super();
    this._store = configStore;
    this._openview = openviewClient;
    this._spotfire = spotfireScraper;
    this._equipesBrCe = equipesBrCeClient;
    this._engine = rulesEngine;
    this._router = routingResolver;
    this._whatsapp = whatsappClient;
    this._sdeClient = sdeClient || new SdeManobrasClient(configStore);
    this._shiftReporter = new ShiftTeamsReporter(configStore, equipesBrCeClient, spotfireScraper, whatsappClient);
    this._timer = null;
    this._shiftTimer = null;
    this._isRunning = false;
    this._criticalIncidences = [];
    this._lastIncidenciasByOrdem = new Map();
  }

  getShiftReporter() { return this._shiftReporter; }

  getCriticalIncidences() {
    return this._criticalIncidences || [];
  }

  start() {
    if (this._timer) return;
    const cfg = this._store.getConfig();
    const intervalMs = Math.max(1, Number(cfg.cycleMinutes || 3)) * 60 * 1000;

    this._store.addLog('INFO', `Iniciando RadarBot Daemon (ciclos a cada ${cfg.cycleMinutes || 3} min)...`);
    this.emit('log', `RadarBot Daemon iniciado.`);

    // Executa imediatamente o primeiro ciclo
    this.runCycle().catch((err) => {
      this._store.addLog('ERROR', `Erro no ciclo inicial: ${err.message}`);
    });

    this._timer = setInterval(() => {
      this.runCycle().catch((err) => {
        this._store.addLog('ERROR', `Erro no ciclo automático: ${err.message}`);
      });
    }, intervalMs);

    if (!this._shiftTimer) {
      this._shiftTimer = setInterval(() => this._shiftReporter.tick(), 30000);
    }
  }

  stop() {
    if (this._shiftTimer) { clearInterval(this._shiftTimer); this._shiftTimer = null; }
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
      this._store.addLog('INFO', 'RadarBot Daemon pausado.');
      this.emit('log', 'RadarBot Daemon pausado.');
    }
  }

  async runCycle() {
    if (this._isRunning) return;
    this._isRunning = true;
    const cfg = this._store.getConfig();

    if (!cfg.robotActive) {
      this._isRunning = false;
      return;
    }

    const cycleStartTime = Date.now();
    this._cycleCount = (this._cycleCount || 0) + 1;

    try {
      this.emit('cycle:start');
      const polos = (Array.isArray(cfg.polos) && cfg.polos.length > 0) ? cfg.polos : ['ATLANTICO', 'DECEN', 'DNORT'];

      this._store.addLog('INFO', `▶ [Ciclo #${this._cycleCount}] Iniciando varredura | Polos: [${polos.join(', ')}]`);

      let totalIncidenciasGeral = 0;
      let totalAlertasDisparados = 0;
      const cycleCriticalIncidences = [];

      for (const polo of polos) {
        // ── 1. FONTE: Openview DAPI ──
        let incidencias = [];
        try {
          const t0Openview = Date.now();
          incidencias = await this._openview.getIncidencias(polo);
          const elapsedOpenview = Date.now() - t0Openview;

          if (incidencias.length > 0) {
            this._store.addLog('INFO', `[Openview DAPI] Polo ${polo}: ${incidencias.length} ocorrências recebidas (${elapsedOpenview}ms).`);
          } else {
            this._store.addLog('INFO', `[Openview DAPI] Polo ${polo}: 0 ocorrências ativas encontradas (${elapsedOpenview}ms).`);
          }
        } catch (err) {
          this._store.addLog('WARN', `[Openview DAPI] Erro ao consultar polo ${polo}: ${err.message}`);
          continue;
        }

        totalIncidenciasGeral += incidencias.length;
        if (!Array.isArray(incidencias) || incidencias.length === 0) continue;

        // ── 2. FONTE: EquipesBrCE (Viaturas /cached + Detalhes de Ordens) + Produtividade M300 (Spotfire) ──
        let teamsInfoMap = {};
        let ebData = null;
        if (this._equipesBrCe && this._equipesBrCe.isConfigured()) {
          try {
            const t0Eb = Date.now();
            ebData = await this._equipesBrCe.getEquipesPoloData(polo);
            const elapsedEb = Date.now() - t0Eb;

            // Enriquecer ocorrências com equipes, filiais, status do despacho e tempos
            const enrichedCount = await this._equipesBrCe.enrichIncidencias(incidencias, ebData);
            teamsInfoMap = ebData.teamsInfoMap || {};

            this._store.addLog(
              'INFO',
              `[EquipesBrCE] Polo ${polo}: ${ebData.poloVehicles?.length || 0} viaturas ativas no polo | ${enrichedCount} ocorrências vinculadas a equipes (${elapsedEb}ms).`
            );
          } catch (ebErr) {
            this._store.addLog('WARN', `[EquipesBrCE] Falha ao enriquecer equipes: ${ebErr.message}`);
          }
        }

        let deslocamentosM300 = [];
        if (this._spotfire && this._spotfire.isConfigured()) {
          try {
            const t0M300 = Date.now();
            deslocamentosM300 = await this._spotfire.getDeslocamentos(polo);
            const elapsedM300 = Date.now() - t0M300;
            this._store.addLog(
              'INFO',
              `[ProdutividadeM300] Polo ${polo}: ${deslocamentosM300.length} registro(s) de deslocamento extraídos (${elapsedM300}ms).`
            );
          } catch (m300Err) {
            this._store.addLog('WARN', `[ProdutividadeM300] Falha ao consultar Spotfire M300: ${m300Err.message}`);
          }
        }

        if (this._shiftReporter) this._shiftReporter.recordDailyOrders(polo, ebData, deslocamentosM300);

        // ── 3. PROCESSAMENTO: Motor de Regras e Roteamento ──
        let criticalFoundPolo = 0;

        for (const inc of incidencias) {
          if (inc && inc.ordem) {
            const rawOrd = String(inc.ordem).trim();
            this._lastIncidenciasByOrdem.set(rawOrd, inc);
            this._lastIncidenciasByOrdem.set(rawOrd.replace(/^0+/, ''), inc);
          }

          // ── 3.A. AVALIAÇÃO DE INCIDÊNCIAS CRÍTICAS (APURAÇÃO OPERACIONAL / COLETA DE INFORMAÇÕES) ──
          try {
            const critEval = this._engine.evaluateCriticalInquiry(inc, teamsInfoMap);
            if (critEval && critEval.isCritical) {
              const sdeDetails = await this._sdeClient.getIncidenceDetails(inc.ordem);
              const sdeAnalysis = this._sdeClient.analyzeManeuvers(sdeDetails, true, inc.clientes);
              const firstTeamName = (critEval.firstCompletedTeam && critEval.firstCompletedTeam.equipe) || inc.equipe || '';
              const critTarget = this._router.resolveCriticalInquiryTarget(inc, firstTeamName, teamsInfoMap);
              const dossier = this._engine.buildCriticalInquiryDossier(inc, teamsInfoMap, sdeDetails, sdeAnalysis);
              const messageText = this._engine.formatCriticalInquiryMessage(inc, dossier, critTarget, teamsInfoMap);
              const inCooldown = this._store.isAlertInCooldown(inc.ordem, 'criticalInquiry', 180);

              const critEntry = {
                ordem: inc.ordem,
                polo: inc.polo || polo,
                base: dossier.baseName,
                conjunto: dossier.conjuntoName,
                tensao: inc.tensao || inc.nivelTensao || 'MT',
                estado: inc.estado || 'ACTIVO',
                clientes: dossier.clientes,
                fecClients: dossier.fecClients,
                chi: dossier.chi,
                duracao: dossier.duracao,
                dataInicio: dossier.dataInicio,
                virouDia: dossier.virouDia,
                causa: dossier.causaSde,
                observacao: dossier.observacao,
                teamAudits: dossier.teamAudits,
                postReleaseNowFormatted: dossier.postReleaseNowFormatted,
                hasSecondTeam: dossier.hasSecondTeam,
                sdeAnalysis,
                questions: dossier.questions,
                target: critTarget,
                messageText,
                sentInCooldown: inCooldown,
                updatedAt: new Date().toISOString()
              };

              cycleCriticalIncidences.push(critEntry);

              // Se o toggle de envio automático da aba Crítica estiver ativo e não estiver em cooldown
              const autoSendCrit = Boolean(cfg.whatsapp && cfg.whatsapp.criticalInquiry && cfg.whatsapp.criticalInquiry.autoSend);
              const waStatus = this._whatsapp ? this._whatsapp.getStatus() : 'DISCONNECTED';

              if (autoSendCrit && !inCooldown) {
                if (waStatus === 'READY') {
                  await this.dispatchCriticalInquiryEntry(critEntry, { isAuto: true });
                  critEntry.sentInCooldown = true;
                  totalAlertasDisparados++;
                } else {
                  this._store.addLog('WARN', `⚠️ [Apuração Crítica] Auto-envio pendente para Inc. ${inc.ordem}: WhatsApp desconectado (${waStatus}).`);
                }
              }
            }
          } catch (critErr) {
            this._store.addLog('WARN', `[Apuração Crítica] Erro ao processar dossiê da Inc. ${inc.ordem}: ${critErr.message}`);
          }

          const matchedRules = this._engine.evaluateIncidence(inc, teamsInfoMap, deslocamentosM300);
          if (!matchedRules || matchedRules.length === 0) continue;

          // 1. Filtra regras que não estejam em cooldown
          const activeRules = [];
          for (const rule of matchedRules) {
            if (this._store.isAlertInCooldown(inc.ordem, rule.key, 120)) {
              this._store.addLog('INFO', `⏳ [Anti-Flood] Alerta suprimido para Inc. ${inc.ordem} (${rule.label}) — já disparado nas últimas 2h.`);
            } else {
              activeRules.push(rule);
            }
          }
          if (activeRules.length === 0) continue;

          criticalFoundPolo += activeRules.length;

          // 2. Resolve os destinos e contatos de todas as regras presentes no alerta
          const resolvedList = [];
          for (const rule of matchedRules) {
            const target = this._router.resolveTarget(rule.key, inc, rule.teamName || inc.equipe, teamsInfoMap);
            const groups = (target && Array.isArray(target.groupNames) && target.groupNames.length > 0)
              ? target.groupNames
              : [(target && target.groupName) || (cfg.whatsapp.groupName || 'Alertas Operacionais COI')];

            for (const grp of groups) {
              resolvedList.push({
                rule,
                target: {
                  ...target,
                  groupName: grp
                }
              });
            }
          }

          // 3. REGRA OPERACIONAL DE DESTINO EXCLUSIVO:
          // Quando adicionado um grupo ou contato específico para qualquer regra ativada,
          // as mensagens só devem ser enviadas para os destinos específicos, NÃO MAIS para o grupo padrão!
          const specificTargets = resolvedList.filter((item) => item.target && item.target.isSpecific);
          const specificGroupKeys = new Set(specificTargets.map((t) => String(t.target.groupName || '').trim().toUpperCase()).filter(Boolean));

          const targetsToDispatch = specificTargets.length > 0
            ? resolvedList.filter((item) => {
                if (!item.target || !item.target.groupName) return false;
                const k = String(item.target.groupName).trim().toUpperCase();
                return item.target.isSpecific || specificGroupKeys.has(k);
              })
            : resolvedList;

          // 4. Agrupa e deduplica por grupo/contato de destino para evitar mensagens duplicadas
          const targetsMap = new Map();
          for (const item of targetsToDispatch) {
            const grp = String(item.target.groupName || '').trim();
            if (!grp) continue;
            const grpKey = grp.toUpperCase();
            const rawMentions = (item.target.mentions || '')
              .split(/[,;\n]+/)
              .map((m) => m.trim().replace(/^@+/, ''))
              .filter(Boolean);

            if (!targetsMap.has(grpKey)) {
              const uniqueMentions = [];
              for (const m of rawMentions) {
                if (!uniqueMentions.some((existing) => existing.toLowerCase() === m.toLowerCase())) {
                  uniqueMentions.push(m);
                }
              }
              targetsMap.set(grpKey, {
                groupName: grp,
                mentionsList: uniqueMentions,
                rules: [item.rule],
                resolvedBase: item.target.resolvedBase || ''
              });
            } else {
              const entry = targetsMap.get(grpKey);
              if (!entry.rules.includes(item.rule)) entry.rules.push(item.rule);
              if (!entry.resolvedBase && item.target.resolvedBase) {
                entry.resolvedBase = item.target.resolvedBase;
              }
              for (const m of rawMentions) {
                if (!entry.mentionsList.some((existing) => existing.toLowerCase() === m.toLowerCase())) {
                  entry.mentionsList.push(m);
                }
              }
            }
          }

          // 5. Disparo do WhatsApp para cada destino exclusivo/deduplicado
          for (const dest of targetsMap.values()) {
            const mentionsStr = dest.mentionsList.join(', ');
            const targetObj = { groupName: dest.groupName, mentions: mentionsStr };
            const msgText = this._engine.formatWhatsAppMessage(inc, matchedRules, targetObj, deslocamentosM300, teamsInfoMap);
            const displayBase = (dest.resolvedBase || (inc.base && inc.base !== 'N/D' ? inc.base : '') || 'N/D');

            const rulesLabels = dest.rules.map((r) => `"${r.label}"`).join(' + ');
            this._store.addLog('ALERT', `🚨 [Diagnóstico] Gatilho(s) ${rulesLabels} | Inc. ${inc.ordem} (Base: ${displayBase}) -> Destino: [${dest.groupName}]${mentionsStr ? ` | Menções: ${mentionsStr}` : ''}`);

            const waStatus = this._whatsapp ? this._whatsapp.getStatus() : 'DISCONNECTED';

            if (cfg.whatsapp.autoSend && waStatus === 'READY') {
              try {
                this._store.addLog('INFO', `[WhatsApp Web] Despachando mensagem para [${dest.groupName}]...`);
                await this._whatsapp.sendMessage(dest.groupName, msgText, mentionsStr);
                this._store.addLog('SUCCESS', `✅ [WhatsApp Web] Mensagem entregue com sucesso em [${dest.groupName}] (Inc. ${inc.ordem})`);
                totalAlertasDisparados++;

                // Registra histórico e cooldown de 2h para todas as regras presentes no alerta
                for (const r of matchedRules) {
                  this._store.recordSentAlert({
                    tipo: r.key,
                    incidencia: inc.ordem,
                    equipe: r.teamName || inc.equipe || 'N/D',
                    base: displayBase,
                    group: dest.groupName,
                    mentions: mentionsStr,
                    preview: `${r.label} - ${inc.ordem}`
                  });
                }

                this.emit('alert', { inc, rule: dest.rules[0], target: targetObj });
              } catch (sendErr) {
                this._store.addLog('ERROR', `❌ [WhatsApp Web] Falha no envio para [${dest.groupName}]: ${sendErr.message}`);
              }
            } else if (!cfg.whatsapp.autoSend) {
              this._store.addLog('INFO', `ℹ️ [WhatsApp Web] Disparo pausado (Auto-envio desativado no painel).`);
            } else {
              this._store.addLog('WARN', `⚠️ [WhatsApp Web] Não enviado: sessão desconectada (Status: ${waStatus}).`);
            }
          }
        }

        if (incidencias.length > 0) {
          this._store.addLog('INFO', `[Diagnóstico] Polo ${polo}: ${incidencias.length} ocorrências avaliadas nas 8 regras (${criticalFoundPolo} críticas detectadas).`);
        }
      }

      this._criticalIncidences = cycleCriticalIncidences;
      this.emit('critical:updated', this._criticalIncidences);

      const cycleElapsedSec = ((Date.now() - cycleStartTime) / 1000).toFixed(1);
      this._store.addLog('INFO', `✔ [Ciclo #${this._cycleCount}] Varredura concluída em ${cycleElapsedSec}s (Total Ocorrências: ${totalIncidenciasGeral} | Críticas Apuração: ${cycleCriticalIncidences.length} | Alertas: ${totalAlertasDisparados}). Próximo ciclo em ${cfg.cycleMinutes || 3} min.`);
      this.emit('cycle:end');
    } finally {
      this._isRunning = false;
    }
  }

  async dispatchCriticalInquiryEntry(critEntry, options = {}) {
    if (!critEntry) throw new Error('Incidência crítica inválida para envio.');
    const waStatus = this._whatsapp ? this._whatsapp.getStatus() : 'DISCONNECTED';
    if (waStatus !== 'READY') {
      throw new Error(`WhatsApp não está conectado (Status atual: ${waStatus}).`);
    }

    const cfg = this._store.getConfig();
    const critCfg = (cfg.whatsapp && cfg.whatsapp.criticalInquiry) || {};

    const rawGroups = options.groupName !== undefined
      ? options.groupName
      : (critCfg.groupName || (critEntry.target && critEntry.target.groupNames ? critEntry.target.groupNames.join(', ') : '') || (cfg.whatsapp && cfg.whatsapp.groupName) || 'Alertas Operacionais COI');

    const groupList = String(rawGroups)
      .split(/[,;\n]+/)
      .map((g) => g.trim())
      .filter(Boolean);

    if (groupList.length === 0) {
      groupList.push((cfg.whatsapp && cfg.whatsapp.groupName) || 'Alertas Operacionais COI');
    }

    const rawMentions = options.mentions !== undefined
      ? options.mentions
      : (critCfg.mentions || (critEntry.target && critEntry.target.mentions) || '');

    // Deduplica menções
    const uniqueMentions = [];
    for (const part of String(rawMentions).split(/[,;\n]+/)) {
      const clean = part.trim().replace(/^@+/, '').trim();
      if (clean && !uniqueMentions.some((m) => m.toLowerCase() === clean.toLowerCase())) {
        uniqueMentions.push(clean);
      }
    }
    const mentionsStr = uniqueMentions.join(', ');

    let msgText = options.customMessage ? String(options.customMessage).trim() : critEntry.messageText;
    // Se houver menções configuradas e o texto ainda não tiver a linha *Cc:*, adiciona ao rodapé
    if (uniqueMentions.length > 0 && !/\*Cc:\*/i.test(msgText)) {
      msgText += `\n\n*Cc:* ${uniqueMentions.map((m) => '@' + m).join(' ')}`;
    }

    const sentGroups = [];
    for (const grp of groupList) {
      this._store.addLog('INFO', `[Apuração Crítica] Enviando coleta de informações da Inc. ${critEntry.ordem} para [${grp}]...`);
      await this._whatsapp.sendMessage(grp, msgText, mentionsStr);
      sentGroups.push(grp);

      this._store.recordSentAlert({
        tipo: 'criticalInquiry',
        incidencia: critEntry.ordem,
        equipe: (critEntry.teamAudits && critEntry.teamAudits[0] && critEntry.teamAudits[0].equipe) || 'N/D',
        base: critEntry.base || 'N/D',
        group: grp,
        mentions: mentionsStr,
        preview: `Apuração Crítica - ${critEntry.ordem} (CHI: ${critEntry.chi})`
      });
    }

    critEntry.sentInCooldown = true;
    critEntry.lastSentAt = new Date().toISOString();
    this._store.addLog('SUCCESS', `✅ [Apuração Crítica] Coleta de informações enviada para [${sentGroups.join(', ')}] (Inc. ${critEntry.ordem})`);
    this.emit('critical:updated', this._criticalIncidences);

    return {
      success: true,
      ordem: critEntry.ordem,
      sentGroups,
      mentions: mentionsStr
    };
  }

  async sendCriticalInquiryManual(payload = {}) {
    const { ordem, customMessage, groupName, mentions } = payload;
    let entry = (this._criticalIncidences || []).find((item) => String(item.ordem) === String(ordem));

    // Permite envio manual mesmo para uma incidência consultada sob demanda via SDE
    if (!entry && payload.entrySnapshot) {
      entry = payload.entrySnapshot;
    }
    if (!entry) {
      throw new Error(`Incidência ${ordem} não encontrada na lista ativa.`);
    }

    return this.dispatchCriticalInquiryEntry(entry, {
      isAuto: false,
      customMessage,
      groupName,
      mentions
    });
  }

  async inspectIncidenceOnDemand(inciRef) {
    const cleanRef = String(inciRef || '').trim();
    if (!cleanRef) throw new Error('Informe o número ou referência da incidência.');
    const normRef = cleanRef.replace(/^0+/, '');

    // Verifica se já está na lista de críticas ativas
    const existing = (this._criticalIncidences || []).find(
      (item) => String(item.ordem) === cleanRef || String(item.ordem).replace(/^0+/, '') === normRef
    );
    if (existing) return existing;

    // 1. Consulta detalhes e manobras no SDE (SAC_Detalhe_Inci.asp)
    const sdeDetails = await this._sdeClient.getIncidenceDetails(cleanRef, true);

    // 2. Procura a incidência no cache recente do Openview (ou consulta Openview se necessário)
    let opvInc = this._lastIncidenciasByOrdem.get(cleanRef) || this._lastIncidenciasByOrdem.get(normRef) || null;
    if (!opvInc && this._openview) {
      const cfg = this._store.getConfig();
      const configuredPolos = (Array.isArray(cfg.polos) && cfg.polos.length > 0) ? cfg.polos : ['ATLANTICO', 'DECEN', 'DNORT'];
      const polosToTry = [...new Set([
        ...(sdeDetails && sdeDetails.dep ? [sdeDetails.dep.toUpperCase()] : []),
        ...configuredPolos,
        'ATLANTICO',
        'DECEN',
        'DNORT'
      ])];
      for (const p of polosToTry) {
        try {
          const list = await this._openview.getIncidencias(p);
          for (const item of list) {
            if (item && item.ordem) {
              const r = String(item.ordem).trim();
              this._lastIncidenciasByOrdem.set(r, item);
              this._lastIncidenciasByOrdem.set(r.replace(/^0+/, ''), item);
            }
          }
          opvInc = this._lastIncidenciasByOrdem.get(cleanRef) || this._lastIncidenciasByOrdem.get(normRef) || null;
          if (opvInc) break;
        } catch (_) {}
      }
    }

    if (!sdeDetails && !opvInc) {
      throw new Error(`Não foram encontrados dados no SDE nem no Openview para a referência "${cleanRef}".`);
    }

    const isStillActive = opvInc
      ? String(opvInc.estado || 'ACTIVO').toUpperCase() === 'ACTIVO'
      : (!sdeDetails || !sdeDetails.datas || !sdeDetails.datas.fim);

    const sdeAnalysis = this._sdeClient.analyzeManeuvers(
      sdeDetails,
      isStillActive,
      opvInc ? opvInc.clientes : 0
    );

    const firstAlim = (opvInc && opvInc.alimentador) ||
      (sdeAnalysis.alimentadoresEnvolvidos[0] ? sdeAnalysis.alimentadoresEnvolvidos[0].replace(/\s+/g, '') : '');
    const resolvedBase = this._router.resolveBaseByAlimentador(firstAlim);
    const targetPolo = (opvInc && opvInc.polo) || (sdeDetails && sdeDetails.dep) || (resolvedBase && resolvedBase.polo) || 'ATLANTICO';

    // 3. Busca TODAS as equipes vinculadas à incidência no EquipesBrCE
    let teamsInfoMap = {};
    if (this._equipesBrCe && this._equipesBrCe.isConfigured()) {
      try {
        const incHint = opvInc || {
          observacao: (sdeDetails && sdeDetails.observacao) || '',
          polo: targetPolo
        };
        const ebSearch = await this._equipesBrCe.findTeamsForOrder(
          (opvInc && opvInc.ordem) || (sdeDetails && sdeDetails.referencia) || cleanRef,
          incHint,
          targetPolo
        );
        teamsInfoMap = ebSearch.teamsInfoMap || {};
      } catch (ebErr) {
        this._store.addLog('WARN', `[EquipesBrCE] Aviso ao buscar equipes para ${cleanRef}: ${ebErr.message}`);
      }
    }

    // 4. Monta objeto de incidência consolidado (Openview + SDE + EquipesBrCE)
    let durStr = opvInc && opvInc.duracao ? opvInc.duracao : '-';
    if ((!durStr || durStr === '-') && sdeDetails && sdeDetails.datas && sdeDetails.datas.inicio) {
      const startTs = this._sdeClient._parseSdeTimestamp(sdeDetails.datas.inicio);
      const endTs = (!isStillActive && sdeDetails.datas.fim)
        ? this._sdeClient._parseSdeTimestamp(sdeDetails.datas.fim)
        : Date.now();
      const durMs = (!isNaN(startTs) && !isNaN(endTs)) ? Math.max(0, endTs - startTs) : 0;
      const durH = Math.floor(durMs / 3600000);
      const durM = Math.floor((durMs % 3600000) / 60000);
      durStr = `${String(durH).padStart(2, '0')}:${String(durM).padStart(2, '0')}`;
    }

    const consolidatedInc = {
      ...(opvInc || {}),
      ordem: (opvInc && opvInc.ordem) || (sdeDetails && sdeDetails.referencia) || cleanRef,
      polo: targetPolo,
      base: (opvInc && opvInc.base && opvInc.base !== 'N/D' ? opvInc.base : null) || (resolvedBase && resolvedBase.base) || (sdeDetails && sdeDetails.dep) || 'BASE SDE',
      conjunto: (opvInc && opvInc.conjunto) || (resolvedBase && resolvedBase.base) || (sdeDetails && sdeDetails.dep) || 'CONJUNTO SDE',
      tensao: (opvInc && opvInc.tensao) || (sdeDetails && sdeDetails.nivelTensao) || 'MT',
      estado: (opvInc && opvInc.estado) || (sdeDetails && sdeDetails.estado) || (isStillActive ? 'ACTIVO' : 'COMPLEMENTADO'),
      clientes: (opvInc && opvInc.clientes != null) ? opvInc.clientes : (sdeAnalysis.currentRealClients || sdeAnalysis.fecClients || 0),
      chi: (opvInc && opvInc.chi > 0) ? Math.round(opvInc.chi) : Math.round(sdeAnalysis.officialAneelChi || sdeAnalysis.totalChiFromManeuvers || 0),
      duracao: durStr,
      dataInicio: (opvInc && (opvInc.dataInicio || opvInc.inicio)) || (sdeDetails && sdeDetails.datas && sdeDetails.datas.inicio) || '-',
      causa: (sdeDetails && sdeDetails.causa) || (opvInc && opvInc.causa) || '-',
      observacao: (sdeDetails && sdeDetails.observacao) || (opvInc && opvInc.observacao) || '-',
      alimentador: firstAlim
    };

    const critTarget = this._router.resolveCriticalInquiryTarget(consolidatedInc, consolidatedInc.equipe || '', teamsInfoMap);
    const dossier = this._engine.buildCriticalInquiryDossier(consolidatedInc, teamsInfoMap, sdeDetails, sdeAnalysis);
    const messageText = this._engine.formatCriticalInquiryMessage(consolidatedInc, dossier, critTarget, teamsInfoMap);

    return {
      ordem: consolidatedInc.ordem,
      polo: consolidatedInc.polo,
      base: dossier.baseName,
      conjunto: dossier.conjuntoName,
      tensao: consolidatedInc.tensao,
      estado: consolidatedInc.estado,
      clientes: dossier.clientes,
      fecClients: dossier.fecClients,
      chi: dossier.chi,
      duracao: dossier.duracao,
      dataInicio: dossier.dataInicio,
      virouDia: dossier.virouDia,
      causa: dossier.causaSde,
      observacao: dossier.observacao,
      teamAudits: dossier.teamAudits,
      postReleaseNowFormatted: dossier.postReleaseNowFormatted,
      hasSecondTeam: dossier.hasSecondTeam,
      sdeAnalysis,
      questions: dossier.questions,
      target: critTarget,
      messageText,
      sentInCooldown: false,
      isOnDemandSde: true,
      updatedAt: new Date().toISOString()
    };
  }
}

module.exports = AlertDaemon;

