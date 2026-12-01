const path = require('path');
const fs = require('fs');

class RoutingResolver {
  constructor(configStore, polosFilePath) {
    this._store = configStore;
    this._polosPath = polosFilePath || path.resolve(__dirname, '../../../polos.json');
    this._polosData = null;
    this._loadPolosConfig();
  }

  _loadPolosConfig() {
    try {
      if (fs.existsSync(this._polosPath)) {
        this._polosData = JSON.parse(fs.readFileSync(this._polosPath, 'utf8'));
      }
    } catch (err) {
      console.warn('[RoutingResolver] Não foi possível carregar polos.json:', err.message);
    }
  }

  _parseKeywordsList(listOrStr, envVarName) {
    if (Array.isArray(listOrStr)) {
      const cleaned = listOrStr.map((k) => String(k || '').trim()).filter(Boolean);
      if (cleaned.length > 0) return cleaned;
    } else if (typeof listOrStr === 'string' && listOrStr.trim()) {
      const cleaned = listOrStr.split(/[,;/|]+/).map((k) => k.trim()).filter(Boolean);
      if (cleaned.length > 0) return cleaned;
    }
    const envVal = envVarName ? process.env[envVarName] : '';
    if (envVal) {
      return String(envVal).split(/[,;/|]+/).map((k) => k.trim()).filter(Boolean);
    }
    return [];
  }

  _matchesTeamPattern(normTeam, pattern) {
    const p = String(pattern || '').trim().toUpperCase();
    if (!p || !normTeam) return false;
    return p.startsWith('-') ? normTeam.includes(p) : normTeam.startsWith(p);
  }

  _resolveTeamFromPolos(normTeam) {
    if (!normTeam || !this._polosData || !Array.isArray(this._polosData.polos)) {
      return { base: undefined, polo: undefined, teamType: null };
    }

    let matchedBase = null;
    let matchedPolo = null;

    // 1. Localiza a base/polo pelos prefixos de equipe (evitando falsos positivos com tags genéricas tipo "-9"/"-2")
    for (const polo of this._polosData.polos) {
      for (const base of (polo.bases || [])) {
        const prefixPools = [
          ...(base.parceira || []),
          ...(base.propria || []),
          ...(base.emergencyTeams || []),
          ...(base.otherTeams || [])
        ];
        const hasPrefixMatch = prefixPools.some((pref) => {
          const p = String(pref || '').trim().toUpperCase();
          return p && !p.startsWith('-') && normTeam.startsWith(p);
        });
        if (hasPrefixMatch) {
          matchedBase = base;
          matchedPolo = polo;
          break;
        }
      }
      if (matchedBase) break;
    }

    if (matchedBase) {
      if ((matchedBase.parceira || []).some((p) => this._matchesTeamPattern(normTeam, p))) {
        return { base: matchedBase.name, polo: matchedPolo.name, teamType: 'PARCEIRA' };
      }
      if ((matchedBase.propria || []).some((p) => this._matchesTeamPattern(normTeam, p))) {
        return { base: matchedBase.name, polo: matchedPolo.name, teamType: 'PROPRIA' };
      }
      return { base: matchedBase.name, polo: matchedPolo.name, teamType: null };
    }

    return { base: undefined, polo: undefined, teamType: null };
  }

  detectTeamTypeAndEmpresa(teamName, filialStr, keywords = {}) {
    const normTeam = String(teamName || '').trim().toUpperCase();
    const polosMatch = this._resolveTeamFromPolos(normTeam);
    const baseInfo = {};
    if (polosMatch.base) baseInfo.base = polosMatch.base;
    if (polosMatch.polo) baseInfo.polo = polosMatch.polo;

    const propriaKeywords = this._parseKeywordsList(keywords.propria, 'PROPRIA_FILIAL_KEYWORDS');
    const parceirasKeywords = this._parseKeywordsList(keywords.parceiras, 'PARCEIRAS_FILIAL_KEYWORDS');
    const filialRaw = String(filialStr || '').trim();
    const filialNorm = (filialRaw && filialRaw.toUpperCase() !== 'N/D') ? this._normalizeStr(filialRaw) : '';

    // 1. Verificação por palavra-chave configurada (.env / config do usuário) na filial
    if (filialNorm) {
      for (const kw of parceirasKeywords) {
        const normKw = this._normalizeStr(kw);
        if (normKw && filialNorm.includes(normKw)) {
          return { teamType: 'PARCEIRA', empresa: kw, ...baseInfo };
        }
      }

      for (const kw of propriaKeywords) {
        const normKw = this._normalizeStr(kw);
        if (normKw && filialNorm.includes(normKw)) {
          return { teamType: 'PROPRIA', empresa: 'PROPRIA', ...baseInfo };
        }
      }

      // 2. Descoberta dinâmica pelo prefixo da filial (ex: "Empresa - Polo")
      // Só classifica dinamicamente como parceira se o prefixo da equipe no polos.json não for explicitamente PROPRIA
      if (filialRaw.includes('-') && polosMatch.teamType !== 'PROPRIA') {
        const discovered = filialRaw.split('-')[0].trim();
        const normDiscovered = this._normalizeStr(discovered);
        if (
          normDiscovered &&
          normDiscovered !== 'N/D' &&
          !propriaKeywords.some((p) => {
            const np = this._normalizeStr(p);
            return np && normDiscovered.includes(np);
          })
        ) {
          return { teamType: 'PARCEIRA', empresa: discovered, ...baseInfo };
        }
      }
    }

    // 3. Fallback pelos prefixos/padrões do polos.json quando a filial não identifica a empresa
    if (polosMatch.teamType === 'PARCEIRA') {
      return { teamType: 'PARCEIRA', empresa: 'PARCEIRA', ...baseInfo };
    }
    if (polosMatch.teamType === 'PROPRIA') {
      return { teamType: 'PROPRIA', empresa: 'PROPRIA', ...baseInfo };
    }

    // 4. Fallback pelo padrão de nome da equipe (ex: -RD- vs -SG-)
    if (normTeam.includes('-RD-') || normTeam.includes('_RD_')) {
      return { teamType: 'PARCEIRA', empresa: 'Parceira RD', ...baseInfo };
    }
    return { teamType: 'PROPRIA', empresa: 'PROPRIA', ...baseInfo };
  }

  getBasesByPolo() {
    if (!this._polosData || !Array.isArray(this._polosData.polos)) return [];
    return this._polosData.polos.map((polo) => ({
      polo: polo.name,
      bases: (polo.bases || []).map((base) => ({
        name: base.name,
        alimentadoresCount: Array.isArray(base.alimentadores) ? base.alimentadores.length : 0
      }))
    }));
  }

  resolveBaseByAlimentador(alimentador) {
    if (!alimentador || !this._polosData || !Array.isArray(this._polosData.polos)) return null;
    const raw = String(alimentador).trim().toUpperCase();
    if (!raw || raw === '-' || raw === '—' || raw === 'N/D') return null;

    // Extrai candidatos: valor completo, sem espaços internos, e primeiro token alfanumérico (ex: "ALIM01A1 - DESC")
    const compact = raw.replace(/\s+/g, '');
    const firstToken = raw.split(/[\s\-/,;]+/)[0] || '';
    const candidates = [...new Set([raw, compact, firstToken].filter(Boolean))];

    for (const polo of this._polosData.polos) {
      for (const base of (polo.bases || [])) {
        const alims = base.alimentadores || [];
        const matched = alims.some((a) => {
          const normA = String(a).trim().toUpperCase();
          return candidates.includes(normA);
        });
        if (matched) {
          return { base: base.name, polo: polo.name };
        }
      }
    }
    return null;
  }

  resolveIncidenceBase(incData = {}) {
    if (!incData) return { base: '', polo: '', source: '', alimentador: '' };

    let alim = incData.alimentador ? String(incData.alimentador).trim() : '';
    if (!alim) {
      const obsText = String(incData.observacao || incData.observacoes || '');
      const match = obsText.match(/ALIMENTADOR:\s*([A-Z0-9\-\s]+?)(?:[\s,;|\n]|$)/i);
      if (match && match[1]) {
        alim = match[1].trim().toUpperCase();
      }
    }

    if (alim) {
      const fromAlim = this.resolveBaseByAlimentador(alim);
      if (fromAlim) {
        return {
          base: fromAlim.base,
          polo: fromAlim.polo,
          source: 'alimentador',
          alimentador: alim
        };
      }
    }

    const fallbackBase = String(incData.base || '').trim();
    if (fallbackBase && fallbackBase.toUpperCase() !== 'N/D' && fallbackBase.toUpperCase() !== 'TODAS') {
      return {
        base: fallbackBase,
        polo: incData.polo || '',
        source: 'incData',
        alimentador: alim
      };
    }

    return { base: '', polo: incData.polo || '', source: '', alimentador: alim };
  }

  _resolveMentionsForRuleBase(wa, ruleKey, baseName) {
    const byRuleBase = wa && wa.mentionsByRuleBase && wa.mentionsByRuleBase[ruleKey];
    if (!byRuleBase || typeof byRuleBase !== 'object' || !baseName) return '';

    const cleanTarget = this._cleanBase(baseName);
    if (!cleanTarget) return '';

    // 1. Match exato normalizado (prioritário)
    for (const [cfgBase, cfgMentions] of Object.entries(byRuleBase)) {
      const trimmed = String(cfgMentions || '').trim();
      if (!trimmed) continue;
      if (this._cleanBase(cfgBase) === cleanTarget) {
        return trimmed;
      }
    }

    // 2. Match flexível via _matchesBase (ex: "C.S. Base Alpha" vs "Base Alpha")
    for (const [cfgBase, cfgMentions] of Object.entries(byRuleBase)) {
      const trimmed = String(cfgMentions || '').trim();
      if (!trimmed) continue;
      if (this._matchesBase(this._cleanBase(cfgBase), cleanTarget)) {
        return trimmed;
      }
    }

    return '';
  }

  _normalizeStr(s) {
    return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().trim();
  }

  _cleanBase(s) {
    return this._normalizeStr(s)
      .replace(/^C\.?S\.?\s+/i, '')
      .replace(/^CENTRO\s+DE\s+SERVI[CÇ]OS\s+/i, '')
      .replace(/^BASE\s+/i, '')
      .trim();
  }

  _matchesBase(cleanRouteBase, cleanTargetBase) {
    if (!cleanRouteBase || !cleanTargetBase || cleanTargetBase === 'TODAS' || cleanTargetBase === 'N/D') {
      return false;
    }
    return cleanRouteBase === cleanTargetBase ||
      cleanTargetBase.includes(cleanRouteBase) ||
      cleanRouteBase.includes(cleanTargetBase);
  }

  _matchesRouteEmpresa(routeEmpresa, detectedEmpresa) {
    const rawRoute = String(routeEmpresa || '').trim();
    const normRoute = this._normalizeStr(rawRoute);
    if (!normRoute || normRoute === 'TODAS') return { constrained: false, matched: true };

    const normDetected = this._normalizeStr(detectedEmpresa);
    if (!normDetected || normDetected === 'PARCEIRA' || normDetected === 'PARCEIRA RD' || normDetected === 'PROPRIA') {
      return { constrained: true, matched: false };
    }

    // Suporta múltiplas empresas na mesma regra separadas por /, vírgula, ponto-e-vírgula ou pipe
    const tokens = rawRoute
      .split(/[/,;|]+/)
      .map((t) => this._normalizeStr(t))
      .filter((t) => t && t !== 'TODAS');

    if (tokens.length === 0) return { constrained: false, matched: true };

    const matched = tokens.some((tok) => (
      normDetected === tok ||
      normDetected.includes(tok) ||
      tok.includes(normDetected)
    ));
    return { constrained: true, matched };
  }

  resolveTarget(ruleKey, incData, teamName, teamsInfoMap = {}) {
    const cfg = this._store.getConfig();
    const wa = cfg.whatsapp || {};
    const defaultGroup = wa.groupName || 'Alertas Operacionais COI';

    // Regras 2 a 8: Incidências
    if (ruleKey !== 'estagnacaoEquipe') {
      const specificGroup = wa.ruleGroups && wa.ruleGroups[ruleKey] ? wa.ruleGroups[ruleKey].trim() : '';
      const fallbackMentions = wa.mentionsByRule && wa.mentionsByRule[ruleKey] ? wa.mentionsByRule[ruleKey].trim() : '';
      let mentions = fallbackMentions;
      let resolvedBase = '';
      let resolvedBaseSource = '';

      // Regras 3 (sla2Recurso) e 4 (previsaoExpirada): marcação de N supervisores por Base identificada pelo alimentador (polos.json)
      if (ruleKey === 'sla2Recurso' || ruleKey === 'previsaoExpirada') {
        const baseInfo = this.resolveIncidenceBase(incData);
        resolvedBase = baseInfo.base || '';
        resolvedBaseSource = baseInfo.source || '';
        if (resolvedBase) {
          const baseMentions = this._resolveMentionsForRuleBase(wa, ruleKey, resolvedBase);
          if (baseMentions) {
            mentions = baseMentions;
          }
        }
      }

      const isSpecific = Boolean(specificGroup);
      const groupNames = isSpecific
        ? specificGroup.split(/[,;\n]+/).map(g => g.trim()).filter(Boolean)
        : [defaultGroup];

      return {
        groupName: groupNames[0] || defaultGroup,
        groupNames: groupNames.length > 0 ? groupNames : [defaultGroup],
        mentions: mentions || '',
        resolvedBase,
        resolvedBaseSource,
        isSpecific,
        ruleType: 'INCIDENCIA'
      };
    }

    // Regra 1: Estagnação de Equipe (Roteamento Hierárquico)
    const teamInfo = (teamsInfoMap && (teamsInfoMap[teamName] || teamsInfoMap[String(teamName).toUpperCase()])) || {};
    const rawTeamFilial = teamInfo.filial && String(teamInfo.filial).toUpperCase() !== 'N/D' ? teamInfo.filial : '';
    const rawIncFilial = incData && incData.filial && String(incData.filial).toUpperCase() !== 'N/D' ? incData.filial : '';
    const filial = rawTeamFilial || rawIncFilial || '';
    const detected = this.detectTeamTypeAndEmpresa(teamName, filial, cfg.keywords);

    // Identifica base da equipe (prioritária no roteamento de equipe) e base da ocorrência (priorizando alimentador no polos.json)
    let teamBase = teamInfo.base || detected.base;
    const baseFromAlim = this.resolveIncidenceBase(incData);
    let incBase = (baseFromAlim && baseFromAlim.source === 'alimentador' && baseFromAlim.base)
      ? baseFromAlim.base
      : incData.base;
    if (!incBase || incBase === 'N/D' || incBase === 'TODAS') {
      incBase = teamBase || 'TODAS';
    }
    const hasKnownTeamBase = Boolean(teamBase && teamBase !== 'N/D' && teamBase !== 'TODAS');
    if (!hasKnownTeamBase) {
      teamBase = incBase || 'TODAS';
    }

    const polo = incData.polo || teamInfo.polo || detected.polo || (baseFromAlim && baseFromAlim.polo) || 'TODOS';
    const normPolo = this._normalizeStr(polo);

    const teamRoutes = Array.isArray(wa.teamRouting) ? wa.teamRouting : [];
    let bestMatch = null;
    let highestScore = -1;

    for (const r of teamRoutes) {
      let score = 0;
      const normRouteBase = this._normalizeStr(r.base);

      // Base: quando a base da equipe é conhecida (ex: prefixo EQP- -> Base Alpha), exige casamento com ela
      // para não rotear por engano para outra base vinda da sucursal do Openview.
      // Só recorre à base da ocorrência quando a base da equipe não foi identificada.
      if (normRouteBase && normRouteBase !== 'TODAS') {
        const cleanRouteBase = this._cleanBase(r.base);
        const cleanTeamBase = this._cleanBase(teamBase);
        const cleanIncBase = this._cleanBase(incBase);

        if (this._matchesBase(cleanRouteBase, cleanTeamBase)) {
          score += 100; // Casou perfeitamente com a base da equipe estagnada
        } else if (!hasKnownTeamBase && this._matchesBase(cleanRouteBase, cleanIncBase)) {
          score += 80;  // Fallback para a base da ocorrência apenas quando a base da equipe é desconhecida
        } else {
          continue; // Não casa com a base
        }
      }

      // Empresa Parceira específica (suporta empresa única ou múltiplas separadas por "/", ",", ";" ou "|")
      const empresaCheck = this._matchesRouteEmpresa(r.empresa, detected.empresa);
      if (empresaCheck.constrained) {
        if (empresaCheck.matched) {
          score += 50;
        } else {
          continue; // Não casa com a empresa
        }
      }

      // Tipo de Equipe (PROPRIA vs PARCEIRA)
      const normRouteType = this._normalizeStr(r.teamType);
      const normDetectedType = this._normalizeStr(detected.teamType);
      if (normRouteType && normRouteType !== 'TODAS') {
        if (normRouteType === normDetectedType) {
          score += 20;
        } else {
          continue;
        }
      }

      // Polo
      const normRoutePolo = this._normalizeStr(r.polo);
      if (normRoutePolo && normRoutePolo !== 'TODOS') {
        if (normRoutePolo === normPolo) {
          score += 10;
        } else {
          continue;
        }
      }

      if (score > highestScore) {
        highestScore = score;
        bestMatch = r;
      }
    }

    if (bestMatch) {
      const specificGroup = (bestMatch.groupName || '').trim();
      const isSpecific = Boolean(specificGroup);
      const gNames = isSpecific
        ? specificGroup.split(/[,;\n]+/).map(g => g.trim()).filter(Boolean)
        : [defaultGroup];

      return {
        groupName: gNames[0] || defaultGroup,
        groupNames: gNames.length > 0 ? gNames : [defaultGroup],
        mentions: bestMatch.mentions || '',
        teamType: detected.teamType,
        empresa: detected.empresa,
        matchedRule: bestMatch,
        isSpecific,
        ruleType: 'EQUIPE_ROUTED'
      };
    }

    // Fallback da Regra 1
    const fallbackMentions = wa.mentionsByRule && wa.mentionsByRule.estagnacaoEquipe ? wa.mentionsByRule.estagnacaoEquipe.trim() : '';
    const fallbackGroup = wa.ruleGroups && wa.ruleGroups.estagnacaoEquipe ? wa.ruleGroups.estagnacaoEquipe.trim() : '';
    const isSpecific = Boolean(fallbackGroup);
    const fbGroupNames = isSpecific
      ? fallbackGroup.split(/[,;\n]+/).map(g => g.trim()).filter(Boolean)
      : [defaultGroup];

    return {
      groupName: fbGroupNames[0] || defaultGroup,
      groupNames: fbGroupNames.length > 0 ? fbGroupNames : [defaultGroup],
      mentions: fallbackMentions || '',
      teamType: detected.teamType,
      empresa: detected.empresa,
      isSpecific,
      ruleType: 'EQUIPE_FALLBACK'
    };
  }

  resolveCriticalInquiryTarget(incData = {}, teamName = '', teamsInfoMap = {}) {
    const cfg = this._store.getConfig();
    const wa = cfg.whatsapp || {};
    const critCfg = wa.criticalInquiry || {};
    const defaultGroup = wa.groupName || 'Alertas Operacionais COI';

    const rawCritGroup = (critCfg.groupName || '').trim();
    const rawCritMentions = (critCfg.mentions || '').trim();

    // Tenta localizar supervisor/grupo da Base (respeitando vínculo/empresa da equipe quando informada)
    let baseMatch = null;
    let incBase = incData.base || '';
    if ((!incBase || incBase === 'N/D') && incData.alimentador) {
      const fromAlim = this.resolveBaseByAlimentador(incData.alimentador);
      if (fromAlim) incBase = fromAlim.base;
    }

    const teamInfo = teamName
      ? ((teamsInfoMap && (teamsInfoMap[teamName] || teamsInfoMap[String(teamName).toUpperCase()])) || {})
      : {};
    const rawFilial = (teamInfo.filial && String(teamInfo.filial).toUpperCase() !== 'N/D' ? teamInfo.filial : '') ||
      (incData.filial && String(incData.filial).toUpperCase() !== 'N/D' ? incData.filial : '');
    const detected = teamName ? this.detectTeamTypeAndEmpresa(teamName, rawFilial, cfg.keywords) : null;
    const cleanTeamBase = this._cleanBase((teamInfo && teamInfo.base) || (detected && detected.base) || '');
    const cleanIncBase = this._cleanBase(incBase);

    if ((cleanTeamBase || cleanIncBase) && Array.isArray(wa.teamRouting)) {
      let bestScore = -1;
      for (const r of wa.teamRouting) {
        const cleanRouteBase = this._cleanBase(r.base);
        if (!cleanRouteBase || cleanRouteBase === 'TODAS') continue;

        let score = 0;
        if (this._matchesBase(cleanRouteBase, cleanTeamBase)) {
          score += 100;
        } else if (this._matchesBase(cleanRouteBase, cleanIncBase)) {
          score += 80;
        } else {
          continue;
        }

        if (detected) {
          const empresaCheck = this._matchesRouteEmpresa(r.empresa, detected.empresa);
          if (empresaCheck.constrained) {
            if (empresaCheck.matched) score += 50;
            else continue;
          }
          const normRouteType = this._normalizeStr(r.teamType);
          if (normRouteType && normRouteType !== 'TODAS') {
            if (normRouteType === this._normalizeStr(detected.teamType)) score += 20;
            else continue;
          }
        }

        if (score > bestScore) {
          bestScore = score;
          baseMatch = r;
        }
      }
    }

    const groupStr = rawCritGroup || (baseMatch && baseMatch.groupName ? baseMatch.groupName.trim() : '') || defaultGroup;
    const groupNames = groupStr
      .split(/[,;\n]+/)
      .map((g) => g.trim())
      .filter(Boolean);

    // Combina menções configuradas na aba Crítica com supervisor da base (se não houver menção específica ou deduplicando)
    const mentionTokens = [];
    const addMentions = (str) => {
      if (!str) return;
      for (const part of String(str).split(/[,;\n]+/)) {
        const clean = part.trim().replace(/^@+/, '').trim();
        if (clean && !mentionTokens.some((x) => x.toLowerCase() === clean.toLowerCase())) {
          mentionTokens.push(clean);
        }
      }
    };

    addMentions(rawCritMentions);
    if (mentionTokens.length === 0 && baseMatch && baseMatch.mentions) {
      addMentions(baseMatch.mentions);
    }

    return {
      groupName: groupNames[0] || defaultGroup,
      groupNames: groupNames.length > 0 ? groupNames : [defaultGroup],
      mentions: mentionTokens.join(', '),
      isSpecific: Boolean(rawCritGroup),
      autoSend: Boolean(critCfg.autoSend)
    };
  }
}

module.exports = RoutingResolver;

