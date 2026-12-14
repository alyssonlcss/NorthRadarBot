const {
  hasValidStageValue,
  cleanDigits,
  isOrderMatching,
  parseTimestamp,
  isOrderConcluded,
  isOrderSuperseded,
  getTeamLatestActivityTimestamp,
  calculateBreakOverlapMs,
  buildConsolidatedDeslocamentos
} = require('./DeslocamentosConsolidator');
const {
  evaluateCriticalInquiry,
  buildCriticalInquiryDossier,
  formatCriticalInquiryMessage
} = require('./CriticalInquiryEvaluator');
const {
  getEffectiveSourcesForRule,
  ruleUsesSource
} = require('../config/DataSourcesConfig');

class RulesEngine {
  constructor(routingResolver, configStore) {
    this._router = routingResolver;
    this._store = configStore;
  }

  evaluateIncidence(inc, teamsInfoMap = {}, deslocamentosM300 = [], baseMetrics = {}, configOverride = null) {
    const m300 = Array.isArray(deslocamentosM300) ? deslocamentosM300 : [];
    const bMetrics = (!Array.isArray(deslocamentosM300) && typeof deslocamentosM300 === 'object') ? deslocamentosM300 : baseMetrics;
    const cfg = configOverride || (this._store && typeof this._store.getConfig === 'function' ? this._store.getConfig() : {});

    const canUse = (ruleKey, sourceKey) => ruleUsesSource(cfg, ruleKey, sourceKey);
    const hasSources = (ruleKey) => getEffectiveSourcesForRule(cfg, ruleKey).length > 0;

    // Cache local de deslocamentos consolidados por combinação de fontes (equipesBrCe / m300)
    const deslCache = new Map();
    const getDeslForRule = (ruleKey) => {
      const useEb = canUse(ruleKey, 'equipesBrCe');
      const useM300 = canUse(ruleKey, 'm300');
      const cacheKey = `${useEb ? 1 : 0}_${useM300 ? 1 : 0}`;
      if (!deslCache.has(cacheKey)) {
        deslCache.set(
          cacheKey,
          this.buildConsolidatedDeslocamentos(inc, useM300 ? m300 : [], useEb ? teamsInfoMap : {})
        );
      }
      return {
        deslRows: deslCache.get(cacheKey),
        ruleTeamsMap: useEb ? teamsInfoMap : {}
      };
    };

    const matchedRules = [];
    const isProg = this._isProgramada(inc);

    if (isProg) {
      if (canUse('previsaoExpirada', 'openview') && this._isPrevisaoExpirada(inc)) {
        matchedRules.push({
          key: 'previsaoExpirada',
          label: 'Regra 4: Previsão de Atendimento Expirada',
          detail: `Previsão era para ${inc.previsao || inc.dataPrevisaoAtendimento || 'horário anterior'}`
        });
      }
      return matchedRules;
    }

    const isDT = String(inc.ordem || '').toUpperCase().startsWith('DT');
    const duracaoH = this._parseHours(inc.duracao);
    const clientes = Number(inc.clientes || 0);
    const chi = Number(inc.chi) > 0 ? Math.round(Number(inc.chi)) : Math.round(clientes * duracaoH);

    const isReincidente = inc.reincidente === true || String(inc.reincidente).toLowerCase() === 'true';
    const validPe = this.extractValidPontoEletrico(inc);
    if (canUse('reincidente', 'openview') && !isDT && isReincidente && validPe) {
      const al = inc.alimentador || '-';
      matchedRules.push({
        key: 'reincidente',
        label: 'Regra 8: Ponto Elétrico Reincidente',
        detail: `Ponto Elétrico Reincidente: ${validPe} | AL: ${al}`
      });
    }

    if (canUse('duracao18h', 'openview') && !isDT && duracaoH >= 18) {
      matchedRules.push({
        key: 'duracao18h',
        label: 'Regra 7: Duração >= 18h',
        detail: `Duração acumulada de ${inc.duracao || duracaoH.toFixed(1) + 'h'} (limite: 18h)`
      });
    }

    if (canUse('chi1000', 'openview') && !isDT && chi >= 1000) {
      matchedRules.push({
        key: 'chi1000',
        label: 'Regra 6: Impacto CHI >= 1.000',
        detail: `CHI acumulado: ${chi.toLocaleString('pt-BR')} (limite: 1.000)`
      });
    }

    if (canUse('clientes100', 'openview') && !isDT && clientes >= 100) {
      matchedRules.push({
        key: 'clientes100',
        label: 'Regra 5: Clientes Afetados >= 100',
        detail: `${clientes} clientes sem energia (limite: 100)`
      });
    }

    if (hasSources('sla2Recurso')) {
      const { deslRows: slaDesl } = getDeslForRule('sla2Recurso');
      const slaStatus = this._checkSla2Recurso(inc, slaDesl);
      if (slaStatus) {
        matchedRules.push({ key: 'sla2Recurso', label: slaStatus.label, detail: slaStatus.detail });
      }
    }

    if (hasSources('faltaDespacho')) {
      const { deslRows: faltaDesl } = getDeslForRule('faltaDespacho');
      if (this._checkFaltaDespacho(inc, bMetrics, faltaDesl)) {
        matchedRules.push({
          key: 'faltaDespacho',
          label: 'Regra 2: Inércia de Despacho (> 2h sem equipe)',
          detail: 'Mais de 2 horas sem equipe atribuída com alto impacto'
        });
      }
    }

    if (hasSources('estagnacaoEquipe')) {
      const { deslRows: estDesl, ruleTeamsMap: estTeamsMap } = getDeslForRule('estagnacaoEquipe');
      const teamStagnation = this._checkTeamStagnation(inc, estTeamsMap, estDesl);
      if (teamStagnation) {
        const filialSuffix = teamStagnation.filial && teamStagnation.filial !== 'N/D'
          ? ` | ${teamStagnation.filial}`
          : '';
        matchedRules.push({
          key: 'estagnacaoEquipe',
          label: 'Regra 1: Estagnação de Status da Equipe (> 2h)',
          teamName: teamStagnation.team,
          filial: teamStagnation.filial || '',
          detail: `Equipe ${teamStagnation.team} parada em [${teamStagnation.status}] há ${teamStagnation.tempo}${filialSuffix}`
        });
      }
    }

    const RULE_PRIORITY = {
      reincidente: 8,
      duracao18h: 7,
      chi1000: 6,
      clientes100: 5,
      previsaoExpirada: 4,
      sla2Recurso: 3,
      faltaDespacho: 2,
      estagnacaoEquipe: 1
    };
    matchedRules.sort((a, b) => (RULE_PRIORITY[b.key] || 0) - (RULE_PRIORITY[a.key] || 0));

    return matchedRules;
  }

  extractValidPontoEletrico(inc) {
    if (!inc) return null;
    let pe = '';
    if (inc.pontoEletrico) {
      const raw = String(inc.pontoEletrico).trim();
      pe = raw.includes('-') ? raw.split('-')[0].trim() : raw;
    } else if (inc.cd) {
      pe = String(inc.cd).trim();
    }
    pe = pe.trim();
    if (pe.length > 4 && !/^(n[\/\\]?d|null|undefined|sem\s*ponto|indefinido|-+)$/i.test(pe)) {
      return pe;
    }
    return null;
  }

  buildConsolidatedDeslocamentos(inc, deslocamentosM300 = [], teamsInfoMap = {}, extraContext = {}) {
    return buildConsolidatedDeslocamentos(inc, deslocamentosM300, teamsInfoMap, extraContext);
  }

  formatWhatsAppMessage(inc, matchedRules = [], routeTarget = {}, deslocamentosM300 = [], teamsInfoMap = {}, clientesCriticos = []) {
    if (!Array.isArray(deslocamentosM300) && typeof deslocamentosM300 === 'object') {
      teamsInfoMap = deslocamentosM300;
      deslocamentosM300 = [];
    }
    const RULE_HEADER_MAP = {
      estagnacaoEquipe: '*🚧 ESTAGNAÇÃO DE STATUS DA EQUIPE (> 2H) ⚠️*',
      faltaDespacho: '*🚫 INÉRCIA DE DESPACHO (> 2H SEM EQUIPE) 🚨*',
      sla2Recurso: '*🚚 PRAZO DE 2º RECURSO EXCEDIDO (> 5H) 🚨*',
      previsaoExpirada: '*⏰ PREVISÃO DE ATENDIMENTO EXPIRADA (PROGRAMADA) 🚨*',
      clientes100: '*👥 AFETAÇÃO ELEVADA >= 100 🚨*',
      chi1000: '*⚡ IMPACTO CHI ELEVADO >= 1.000 🚨*',
      duracao18h: '*⏳ DURAÇÃO CRÍTICA >= 18H 🚨*',
      reincidente: '*🔁 PONTO ELÉTRICO REINCIDENTE 🚨*'
    };

    const validPe = this.extractValidPontoEletrico(inc);
    let peVal = validPe;
    if (!peVal) {
      if (inc.pontoEletrico) {
        const raw = String(inc.pontoEletrico).trim();
        peVal = raw.includes('-') ? raw.split('-')[0].trim() : raw;
      } else if (inc.cd) {
        peVal = String(inc.cd).trim();
      } else {
        peVal = '-';
      }
    }
    const alVal = inc.alimentador || '-';
    const isReincidente = inc.reincidente === true || String(inc.reincidente).toLowerCase() === 'true';

    const titleLines = [];
    const detailLines = [];
    const seenTitles = new Set();

    if (matchedRules.length > 0) {
      for (const r of matchedRules) {
        let title = '';
        if (r.key === 'sla2Recurso') {
          title = r.label && (r.label.includes('Excedido') || r.label.includes('Expirado'))
            ? '*🚚 PRAZO DE 2º RECURSO EXCEDIDO (> 5H) 🚨*'
            : '*🚚 ALERTA DE PRAZO DE 2º RECURSO (>= 4H) ⚠️*';
        } else {
          const rawLabel = String(r.label || 'ALERTA OPERACIONAL').replace(/^REGRA\s+\d+:\s*/i, '').trim();
          title = RULE_HEADER_MAP[r.key] || `*🚨 ${rawLabel.toUpperCase()} 🚨*`;
        }
        if (title && !seenTitles.has(title)) {
          seenTitles.add(title);
          titleLines.push(title);
        }
        if (r.key === 'reincidente' && !detailLines.some((d) => d.startsWith('Ponto Eletrico Reincidente:'))) {
          detailLines.push(`Ponto Eletrico Reincidente: ${peVal} | AL: ${alVal}`);
        }
      }
      const estRule = matchedRules.find((r) => r.key === 'estagnacaoEquipe');
      if (estRule && estRule.detail) {
        const cleanDesc = String(estRule.detail).replace(/^Equipe sem evolução de etapa há mais de 2h:\s*/i, '').replace(/\.$/, '');
        detailLines.push(`Equipe sem evolução: ${cleanDesc}`);
      }
    } else {
      titleLines.push('*📋 DIAGNÓSTICO OPERACIONAL 📋*');
    }

    const headerLines = [...titleLines, ...detailLines];
    const desl = this.buildConsolidatedDeslocamentos(inc, deslocamentosM300, teamsInfoMap);
    const mainTeam = inc.equipe && inc.equipe !== '-' && inc.equipe !== '—' ? inc.equipe : 'Sem Despacho';
    const mainSt = inc.statusEquipe || 'Sem Despacho';
    const equipesSummary = desl.length > 0
      ? desl.map((r) => `${r.equipe} (${r.eqStatus})`).join(', ')
      : (mainTeam !== 'Sem Despacho' ? `${mainTeam} (${mainSt})` : 'Sem equipe vinculada');

    const incNum = inc.ordem || inc.numero || '-';
    const nivelTensao = String(inc.tensao || inc.nivelTensao || '-').toUpperCase();
    const duracaoStr = inc.duracao || '-';
    const dataInicioFull = String(inc.dataInicio || inc.inicio || '-');
    const dataInicioShort = dataInicioFull.replace(/\/20\d{2}/, '').trim();
    const baseStr = String(inc.base || inc.sucursal || '-');
    const conjuntoStr = String(inc.conjunto || inc.base || '-');
    const clientesVal = inc.clientes != null ? inc.clientes : 0;
    const chiVal = inc.chi != null ? Math.round(Number(inc.chi)) : 0;

    const block1 = [
      headerLines.join('\n'),
      `Clientes: ${clientesVal} | CHI: ${chiVal}`,
      `INCIDÊNCIA: ${incNum} | ${nivelTensao}`,
      `DURAÇÃO: ${duracaoStr} | DATA DE INÍCIO: ${dataInicioShort}`,
      `BASE / CONJUNTO: ${baseStr} / ${conjuntoStr}`,
      `EQUIPES: ${equipesSummary}`
    ].join('\n');

    const readMoreSeparator = '\n' + '\u200E'.repeat(3000) + '\n\n';
    const block2Lines = [
      '📋 DADOS DA INCIDÊNCIA:',
      `DATA DE INÍCIO: ${dataInicioFull}`,
      `STATUS: ${inc.estado || inc.status || '-'}`,
      `PREVISÃO DE ATENDIMENTO: ${inc.previsao || inc.dataPrevisaoAtendimento || '-'}`,
      `POLO: ${inc.polo || '-'}`,
      `BASE / CONJUNTO: ${baseStr} / ${conjuntoStr}`,
      `ALIMENTADOR: ${inc.alimentador || '-'}`,
      `P.E.: ${peVal}`,
      `PONTO ELÉTRICO COMPLETO: ${inc.pontoEletrico || '-'}`,
      `REINCIDENTE: ${isReincidente ? 'Sim ⚠️' : 'Não'}`,
      `MUNICÍPIO: ${inc.local || inc.municipio || '-'}`,
      `NÍVEL TENSÃO: ${nivelTensao}`,
      `ATRIBUIÇÃO PRINCIPAL: ${mainTeam} (${mainSt})`,
      `TIPO DE RECLAMAÇÃO: ${inc.tipo || inc.tipoReclamacao || '-'}`,
      `CAUSA: ${inc.causa || '-'}`,
      `OBSERVAÇÃO: ${inc.observacao || inc.observacoes || '-'}`
    ];

    if (inc.notas) block2Lines.push(`Notas: ${inc.notas}`);
    if (Array.isArray(clientesCriticos) && clientesCriticos.length > 0) {
      block2Lines.push('', '⚠️ CLIENTES CRÍTICOS COM AVISO:');
      for (const cli of clientesCriticos) {
        block2Lines.push(`- UC ${cli.uc || cli.numeroCliente || '-'}: ${cli.nome || cli.nomeCliente || 'Sem Nome'}${cli.aviso ? ` | Aviso: ${cli.aviso}` : ''}`);
      }
    }

    block2Lines.push('', '🚚 DESLOCAMENTOS (EQUIPESBRCE + ProdutividadeM300):');
    if (desl.length > 0) {
      for (const row of desl) {
        block2Lines.push(`* ${row.equipe} (${row.eqStatus}): Atribuída: ${row.acionada} | Desloc.: ${row.emDeslocamento} | No Local: ${row.noLocal} | Liberada: ${row.liberada}`);
      }
    } else {
      block2Lines.push('* Nenhuma equipe vinculada no EquipesBrCE / ProdutividadeM300.');
    }

    const rawMentions = routeTarget.mentions || '';
    if (rawMentions) {
      const parts = this._parseMentions(rawMentions);
      if (parts.length > 0) {
        block2Lines.push('', `*Cc:* ${parts.map((m) => '@' + m).join(' ')}`);
      }
    }

    return block1 + readMoreSeparator + block2Lines.join('\n');
  }

  _parseMentions(raw) {
    if (!raw) return [];
    if (Array.isArray(raw)) raw = raw.join(', ');
    const str = String(raw).trim();
    if (!str) return [];

    let tokens = [];
    if (/[,;\n]/.test(str)) tokens = str.split(/[,;\n]+/);
    else if (/@/.test(str) && (str.match(/@/g) || []).length > 1) tokens = str.split(/\s+(?=@)/);
    else tokens = [str];

    const result = [];
    const seen = new Set();
    for (const t of tokens) {
      const clean = t.trim().replace(/^@+/, '').trim();
      if (clean && !seen.has(clean.toLowerCase())) {
        seen.add(clean.toLowerCase());
        result.push(clean);
      }
    }
    return result;
  }

  _parseHours(duracaoStr) {
    if (!duracaoStr || duracaoStr === '-' || duracaoStr === '—') return 0;
    const str = String(duracaoStr).trim();
    if (str.includes(':')) {
      const parts = str.split(':');
      return (parseInt(parts[0], 10) || 0) + ((parseInt(parts[1], 10) || 0) / 60);
    }
    const match = str.match(/([\d.]+)\s*h?/i);
    return match ? parseFloat(match[1]) : 0;
  }

  _isProgramada(inc) {
    if (!inc) return false;
    return Boolean(inc.isProgramada || inc.isTrabalhoProgramado) ||
      /PROGRAMAD/i.test(String(inc.tipo || inc.tipoReclamacao || inc.tipoAgrupamento || inc.alimentador || inc.causa || inc.observacoes || inc.observacao || '')) ||
      /TRABALHO EM TENS/i.test(String(inc.tipo || inc.tensao || inc.nivelTensaoComTipo || ''));
  }

  _isPrevisaoExpirada(inc) {
    if (!this._isProgramada(inc)) return false;
    const prevStr = inc.previsao || inc.dataPrevisaoAtendimento;
    if (!prevStr || prevStr === '-' || prevStr === '—' || prevStr === 'N/D') return false;
    const parts = String(prevStr).trim().split(/[\s/:]+/);
    if (parts.length >= 5) {
      const day = parseInt(parts[0], 10);
      const month = parseInt(parts[1], 10) - 1;
      let year = parseInt(parts[2], 10);
      if (year < 100) year += 2000;
      const dt = new Date(year, month, day, parseInt(parts[3], 10), parseInt(parts[4], 10), parts.length > 5 ? parseInt(parts[5], 10) : 0);
      return !isNaN(dt.getTime()) && dt.getTime() < Date.now();
    }
    return false;
  }

  _hasValidStageValue(val) { return hasValidStageValue(val); }
  _isOrderConcluded(ord) { return isOrderConcluded(ord); }
  _cleanDigits(s) { return cleanDigits(s); }
  _isOrderMatching(a, b) { return isOrderMatching(a, b); }
  _isOrderSuperseded(targetOrdem, tInfo) { return isOrderSuperseded(targetOrdem, tInfo); }
  _getTeamLatestActivityTimestamp(tInfo) { return getTeamLatestActivityTimestamp(tInfo); }
  _parseTimestamp(val) { return parseTimestamp(val); }

  _hasSecondResourceIndicator(inc, deslRows = []) {
    if (Array.isArray(deslRows) && deslRows.length >= 2) return true;
    if (inc && (inc.temSegundoRecurso || inc.segundoRecursoSolicitadoEm)) return true;
    const obsText = `${(inc && inc.observacao) || ''} ${(inc && inc.observacoes) || ''} ${(inc && inc.notas) || ''}`;
    if (!obsText.trim()) return false;
    return /\b(2[º°o]?\s*recurso|segundo\s+recurso|equipe\s+pesada|linha\s+viva|caminh[aã]o\s+cesto|cesto\s+a[eé]reo|guindauto|munck|skay|sky\b|solicita\w*\s+(?:apoio|recurso|equipe)|aguardando\s+(?:apoio|recurso|equipe|pesada)|necess[aá]ri[oa]\s+(?:apoio|recurso|equipe|pesada|cesto|skay|sky|munck|guindauto|poda|linha\s+viva))/i.test(obsText);
  }

  _checkSla2Recurso(inc, deslRows = []) {
    const incConcluida = /CONCLU|FINALIZ|ENCERRAD|INACTIVE/i.test(String((inc && (inc.estado || inc.status)) || ''));
    if (incConcluida) return null;

    const clientes = Number((inc && (inc.clientes ?? inc.clientesAfetadosAtual ?? inc.afetacaoMaxima)) ?? 0);
    const completedTeams = Array.isArray(deslRows)
      ? deslRows.filter((r) => (
          hasValidStageValue(r.acionada) && hasValidStageValue(r.emDeslocamento) &&
          hasValidStageValue(r.noLocal) && hasValidStageValue(r.liberada) &&
          !isNaN(r.liberadaTimestamp) && r.liberadaTimestamp > 0
        )).sort((a, b) => a.liberadaTimestamp - b.liberadaTimestamp)
      : [];

    // Afetação zerada com 2+ equipes concluídas/liberadas: probabilidade mínima de precisar de 3º recurso
    if (clientes <= 0 && completedTeams.length >= 2) return null;

    // Sem evidência real de 2º recurso (apenas 1 equipe sem indicação de apoio/2º recurso)
    if (!this._hasSecondResourceIndicator(inc, deslRows)) return null;

    if (completedTeams.length > 0) {
      const firstTeam = completedTeams[0];
      const elapsedHours = (Date.now() - firstTeam.liberadaTimestamp) / 3600000;
      if (elapsedHours >= 5) {
        return {
          label: 'Regra 3: Prazo de 2º Recurso Excedido (> 5h)',
          detail: `1ª equipe (${firstTeam.equipe}) liberada há ${elapsedHours.toFixed(1)}h. Limite de 5h ultrapassado.`
        };
      }
      if (elapsedHours >= 4) {
        const remainingMin = Math.max(0, Math.round((5 - elapsedHours) * 60));
        return {
          label: 'Regra 3: Prazo de 2º Recurso em Alerta (>= 4h)',
          detail: `1ª equipe (${firstTeam.equipe}) liberada há ${elapsedHours.toFixed(1)}h. Restam ${remainingMin} min para 5h.`
        };
      }
    }

    if (inc && inc.segundoRecursoSolicitadoEm) {
      const elapsedMinutes = (Date.now() - new Date(inc.segundoRecursoSolicitadoEm).getTime()) / 60000;
      if (elapsedMinutes >= 300) return { label: 'Regra 3: Prazo de 2º Recurso Excedido (> 5h)', detail: `${Math.round(elapsedMinutes / 60)}h desde a solicitação sem atendimento` };
      if (elapsedMinutes >= 240) return { label: 'Regra 3: Prazo de 2º Recurso em Alerta (>= 4h)', detail: 'Atingiu 4h de espera sem confirmação' };
    }
    return null;
  }

  _checkFaltaDespacho(inc, baseMetrics = {}, deslRows = []) {
    const duracaoH = this._parseHours(inc.duracao);
    if (duracaoH < 2) return false;
    if (Array.isArray(deslRows) && deslRows.some((r) => r.eqStatus && r.eqStatus !== 'Sem Despacho')) return false;
    const eq = inc.equipe && inc.equipe !== '-' && inc.equipe !== '—' ? inc.equipe.trim() : '';
    if (eq) return false;

    const clientes = Number(inc.clientes || 0);
    const isMT = String(inc.tensao || '').toUpperCase().includes('MT');
    if (clientes >= 100) return true;
    if (isMT && duracaoH >= 2) return true;
    if (clientes >= 50 && (baseMetrics.indicePorEquipe || 0) <= 5.5) return true;
    return false;
  }

  _checkTeamStagnation(inc, teamsInfoMap = {}, deslRows = []) {
    const rawOrd = inc.ordem || inc.numero || '';
    if (Array.isArray(deslRows) && deslRows.length > 0) {
      for (const row of deslRows) {
        const st = String(row.eqStatus || '');
        if (st.includes('Concluída') || (row.liberada && row.liberada !== '-' && row.liberada !== '—')) continue;
        const tInfo = (teamsInfoMap && (teamsInfoMap[row.equipe] || teamsInfoMap[String(row.equipe).toUpperCase()])) || {};
        if (Array.isArray(tInfo.incidents) && tInfo.incidents.length > 0 && !tInfo.incidents.some((i) => !isOrderConcluded(i))) continue;
        if (isOrderSuperseded(rawOrd, tInfo)) continue;
        const latestActivity = getTeamLatestActivityTimestamp(tInfo);
        if (!isNaN(latestActivity) && (Date.now() - latestActivity) < 2 * 3600000 && !st.includes('No Local')) continue;

        const isActiveStage = st === '📲 Atribuída' || st === '🚚 A Caminho' || st === '🛠️ No Local';
        if (isActiveStage && !isNaN(row.lastStageTimestamp)) {
          const nowTs = Date.now();
          const rawElapsedMs = nowTs - row.lastStageTimestamp;
          const breakOverlapMs = calculateBreakOverlapMs(row.lastStageTimestamp, nowTs, tInfo);
          const effectiveElapsedMs = Math.max(0, rawElapsedMs - breakOverlapMs);
          if (effectiveElapsedMs >= 2 * 3600000) {
            const diffMin = Math.round(effectiveElapsedMs / 60000);
            const filial = (tInfo.filial && tInfo.filial !== 'N/D' ? tInfo.filial : '') || (row.filial && row.filial !== 'N/D' ? row.filial : '') || (inc.filial && inc.filial !== 'N/D' ? inc.filial : '');
            return { team: row.equipe, status: row.eqStatus, tempo: `${Math.floor(diffMin / 60)}h ${diffMin % 60}m`, filial };
          }
        }
      }
      return null;
    }

    if (!inc.equipe || inc.equipe === '-' || inc.equipe === '—') return null;
    if (this._parseHours(inc.duracao) < 2) return null;

    const eqName = String(inc.equipe).trim();
    const tInfo = (teamsInfoMap && (teamsInfoMap[eqName] || teamsInfoMap[eqName.toUpperCase()])) || {};
    const status = inc.statusEquipe || tInfo.status || 'Em atendimento';
    if (String(status).includes('Concluída')) return null;
    if (Array.isArray(tInfo.incidents) && tInfo.incidents.length > 0 && !tInfo.incidents.some((i) => !isOrderConcluded(i))) return null;
    if (Array.isArray(tInfo.incidents)) {
      const targetInc = tInfo.incidents.find((i) => isOrderMatching(i.ordem || i.ORDEM || i.order_number, rawOrd));
      if (targetInc && isOrderConcluded(targetInc)) return null;
    }
    if (isOrderSuperseded(rawOrd, tInfo)) return null;
    const latestAct = getTeamLatestActivityTimestamp(tInfo);
    if (!isNaN(latestAct) && (Date.now() - latestAct) < 2 * 3600000 && !String(status).includes('No Local')) return null;

    const tempoStr = inc.tempoNoStatus || tInfo.tempoNoStatus;
    if (tempoStr && (tempoStr.includes('2h') || tempoStr.includes('3h') || tempoStr.includes('4h') || tempoStr.includes('5h') || tempoStr.includes('6h'))) {
      const filial = (tInfo.filial && tInfo.filial !== 'N/D' ? tInfo.filial : '') || (inc.filial && inc.filial !== 'N/D' ? inc.filial : '');
      return { team: inc.equipe, status, tempo: tempoStr, filial };
    }
    return null;
  }

  evaluateCriticalInquiry(inc, teamsInfoMap = {}, deslRows = null) {
    return evaluateCriticalInquiry(this, inc, teamsInfoMap, deslRows);
  }

  buildCriticalInquiryDossier(inc, teamsInfoMap = {}, sdeDetails = null, sdeAnalysis = null) {
    return buildCriticalInquiryDossier(this, inc, teamsInfoMap, sdeDetails, sdeAnalysis);
  }

  formatCriticalInquiryMessage(inc, dossier = null, routeTarget = {}, teamsInfoMap = {}) {
    return formatCriticalInquiryMessage(this, inc, dossier, routeTarget, teamsInfoMap);
  }
}

module.exports = RulesEngine;
