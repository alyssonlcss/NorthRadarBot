const { translateAction, classifyElement } = require('./SdeActionGlossary');

class SdeManobrasClient {
  constructor(configStore) {
    this._store = configStore;
    this._baseUrl = (process.env.SDE_DETALHE_URL || '').trim();
    this._cache = new Map();
    this._cacheTtlMs = 2 * 60 * 1000; // 2 minutos de cache
  }

  _requireBaseUrl() {
    if (!this._baseUrl) {
      throw new Error('Variável obrigatória ausente no .env: SDE_DETALHE_URL.');
    }
    return this._baseUrl;
  }

  _log(level, msg) {
    if (this._store && typeof this._store.addLog === 'function') {
      this._store.addLog(level, msg);
    }
    console.log(`[SdeManobrasClient] [${level}] ${msg}`);
  }

  translateAction(rawAction) {
    return translateAction(rawAction);
  }

  classifyElement(elemento, acao) {
    return classifyElement(elemento, acao);
  }

  isSourceEnabled() {
    if (this._store && typeof this._store.isSourceEnabled === 'function') {
      return this._store.isSourceEnabled('sde');
    }
    return true;
  }

  async getIncidenceDetails(inciRef, forceRefresh = false) {
    if (!inciRef) return null;
    if (!this.isSourceEnabled()) return null;
    this._requireBaseUrl();
    const cleanRef = String(inciRef).trim();
    if (!cleanRef) return null;

    if (!forceRefresh && this._cache.has(cleanRef)) {
      const cached = this._cache.get(cleanRef);
      if (Date.now() - cached.fetchedAt < this._cacheTtlMs) {
        return cached.data;
      }
    }

    // Tenta a referência original e variações (com/sem zeros à esquerda ou prefixo BA)
    const candidates = [cleanRef];
    if (/^\d+$/.test(cleanRef)) {
      const padded10 = cleanRef.padStart(10, '0');
      if (!candidates.includes(padded10)) candidates.push(padded10);
      const baRef = 'BA' + cleanRef.replace(/^0+/, '').padStart(8, '0');
      if (!candidates.includes(baRef)) candidates.push(baRef);
    }

    for (const ref of candidates) {
      try {
        const html = await this._fetchHtml(ref);
        if (html && html.includes('Detalhe Incid') && (html.includes('Manobras') || html.includes('Refer'))) {
          const parsed = this.parseHtml(html, ref);
          if (parsed && (parsed.referencia || parsed.manobras.length > 0 || parsed.observacao)) {
            this._cache.set(cleanRef, { fetchedAt: Date.now(), data: parsed });
            return parsed;
          }
        }
      } catch (err) {
        this._log('WARN', `Falha ao consultar SAC_Detalhe_Inci para ${ref}: ${err.message}`);
      }
    }

    return null;
  }

  async _fetchHtml(ref) {
    const url = `${this._baseUrl}?inci_ref=${encodeURIComponent(ref)}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);

    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: {
          'Accept': 'text/html,application/xhtml+xml',
          'User-Agent': 'NorthRadarBot-Desktop/1.0'
        },
        signal: controller.signal
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const buf = await res.arrayBuffer();
      return new TextDecoder('iso-8859-1').decode(buf);
    } finally {
      clearTimeout(timeout);
    }
  }

  _cleanHtmlText(raw) {
    if (!raw) return '';
    return String(raw)
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/\r\n/g, '\n')
      .trim();
  }

  _parseSdeTimestamp(dateStr) {
    if (!dateStr) return NaN;
    const m = String(dateStr).trim().match(/(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}):(\d{2})(?::(\d{2}))?/);
    if (!m) return NaN;
    const day = parseInt(m[1], 10);
    const month = parseInt(m[2], 10) - 1;
    const year = parseInt(m[3], 10);
    const hour = parseInt(m[4], 10);
    const min = parseInt(m[5], 10);
    const sec = m[6] ? parseInt(m[6], 10) : 0;
    return new Date(year, month, day, hour, min, sec).getTime();
  }

  parseHtml(html, fallbackRef = '') {
    const result = {
      referencia: fallbackRef,
      tipo: '',
      estado: '',
      causa: '',
      dep: '',
      potencia: '',
      nivelTensao: '',
      resp: '',
      observacao: '',
      datas: {
        inicio: '',
        inicioReparacao: '',
        fim: '',
        fimReparacao: '',
        fechamento: '',
        localizacao: '',
        validacao: '',
        prevResoluc: ''
      },
      manobras: [],
      totalManobras: 0
    };

    // 1. Extrai pares Label -> Dados das tabelas de cabeçalho e datas
    const pairRegex = /<td[^>]*class="tabConsLabel1"[^>]*>([\s\S]*?)<\/td>\s*<td[^>]*class="tabConsDados1"[^>]*>([\s\S]*?)<\/td>/gi;
    let match;
    while ((match = pairRegex.exec(html)) !== null) {
      const label = this._cleanHtmlText(match[1]).replace(/:$/, '').trim().toUpperCase();
      const value = this._cleanHtmlText(match[2]);

      if (label.includes('REFER')) result.referencia = value || result.referencia;
      else if (label === 'TIPO') result.tipo = value;
      else if (label === 'ESTADO') result.estado = value;
      else if (label === 'CAUSA') result.causa = value;
      else if (label === 'DEP') result.dep = value;
      else if (label.startsWith('POT')) result.potencia = value;
      else if (label.includes('TENS')) result.nivelTensao = value;
      else if (label === 'RESP') result.resp = value;
      else if (label.startsWith('OBSERVA') && value.length > result.observacao.length) {
        result.observacao = value;
      } else if (label === 'INÍCIO' || label === 'INICIO') result.datas.inicio = value;
      else if (label.includes('INÍCIO REPARA') || label.includes('INICIO REPARA')) result.datas.inicioReparacao = value;
      else if (label === 'FIM') result.datas.fim = value;
      else if (label.includes('FIM REPARA')) result.datas.fimReparacao = value;
      else if (label === 'FECHAMENTO') result.datas.fechamento = value;
      else if (label.includes('LOCALIZA')) result.datas.localizacao = value;
      else if (label.includes('VALIDA')) result.datas.validacao = value;
      else if (label.includes('PREV. RESOLUC')) result.datas.prevResoluc = value;
    }

    // 2. Extrai linhas da tabela de Manobras (9 colunas tabConsDados1)
    const manobrasIdx = html.indexOf('>Manobras<');
    if (manobrasIdx !== -1) {
      const manobrasHtml = html.slice(manobrasIdx);
      const rowRegex = /<tr\s+TabelaLinha1[^>]*>([\s\S]*?)<\/tr>/gi;
      let rMatch;
      while ((rMatch = rowRegex.exec(manobrasHtml)) !== null) {
        const rowContent = rMatch[1];
        const cells = [...rowContent.matchAll(/<td[^>]*class="tabConsDados1"[^>]*>([\s\S]*?)<\/td>/gi)]
          .map((m) => this._cleanHtmlText(m[1]));

        if (cells.length >= 8 && /\d{2}\/\d{2}\/\d{4}/.test(cells[0])) {
          const dataStr = cells[0];
          const subest = cells[1] || '';
          const parque = cells[2] || '';
          const linha = cells[3] || '';
          const elemento = cells[4] || '';
          const acao = cells[5] || '';
          const rawCds = cells[6] || '';
          const rawClts = cells[7] || '';
          const obs = cells[8] || '';

          const nCds = rawCds !== '' ? Number(rawCds) : null;
          const nClts = rawClts !== '' ? Number(rawClts) : null;

          const alimCode = (subest && linha)
            ? `${subest}${linha.length <= 2 ? linha.padStart(2, '0') : linha}`
            : (subest || linha || '');

          const elClass = this.classifyElement(elemento, acao);

          result.manobras.push({
            data: dataStr,
            shortTime: (dataStr.match(/(\d{2}:\d{2}(?::\d{2})?)/) || [])[1] || dataStr,
            shortDateTime: dataStr.replace(/\/\d{4}/, ''),
            timestamp: this._parseSdeTimestamp(dataStr),
            subest,
            parque,
            linha,
            alimentador: alimCode,
            subestLinha: [subest, linha].filter(Boolean).join(' '),
            elemento,
            elementoInfo: elClass,
            acao,
            acaoLabel: this.translateAction(acao),
            nCds,
            nClts,
            observacao: obs
          });
        }
      }
    }

    result.totalManobras = result.manobras.length;
    return result;
  }

  /**
   * Executa a análise matemática completa das manobras segundo o PRODIST Módulo 8 da ANEEL:
   * - Filtro de 3 minutos (180s) em TODAS as janelas entre manobras (início e pós-pico)
   * - Cálculo do Pico FEC (maior afetação com duração >= 3 min)
   * - Patamares de Afetação Real (>= 3 min) e cálculo do CHI por janela
   * - Identificação do Range de Horário de Maior CHI, Alimentadores (Subest/Linha) e Elementos
   * - Detecção de Transferências de Carga entre Alimentadores/Subestações, Rejeições de Religamento e Grupo Gerador
   */
  analyzeManeuvers(sdeData, isStillActive = true, currentClientsFallback = 0) {
    const emptyAnalysis = {
      hasManeuvers: false,
      totalManobras: 0,
      initialPeakClients: 0,
      savedWithin3MinClients: 0,
      fecClients: currentClientsFallback || 0,
      currentRealClients: currentClientsFallback || 0,
      totalChiFromManeuvers: 0,
      officialAneelChi: 0,
      realWindows: [],
      maxChiWindow: null,
      transientSteps: [],
      alimentadoresEnvolvidos: [],
      elementosManobrados: [],
      loadTransfers: [],
      rejectedClosings: [],
      zonaProtegidaEvents: [],
      hasGenerator: false,
      lastManeuverTime: null,
      lastManeuverElapsedMs: 0,
      lastManeuverElapsedFormatted: '-'
    };

    if (!sdeData || !Array.isArray(sdeData.manobras) || sdeData.manobras.length === 0) {
      return emptyAnalysis;
    }

    const manobras = [...sdeData.manobras].filter((m) => !isNaN(m.timestamp)).sort((a, b) => a.timestamp - b.timestamp);
    if (manobras.length === 0) return emptyAnalysis;

    const endRefTs = (!isStillActive && sdeData.datas && sdeData.datas.fim)
      ? (this._parseSdeTimestamp(sdeData.datas.fim) || Date.now())
      : Date.now();

    // 1. Mapeia alimentadores, elementos, gerador, zona protegida e rejeições [CR] -> [OAB]
    const alimSet = new Set();
    const elemSet = new Set();
    const rejectedClosings = [];
    const zonaProtegidaEvents = [];
    let hasGenerator = false;

    for (let i = 0; i < manobras.length; i++) {
      const m = manobras[i];
      const actUpper = String(m.acao || '').trim().toUpperCase().replace(/\s+/g, '');

      if (m.subestLinha) alimSet.add(m.subestLinha);
      if (m.elemento) elemSet.add(`${m.elemento} (${m.subestLinha || '-'})`);

      if (actUpper === 'G+') hasGenerator = true;
      if (actUpper === 'ENT' || actUpper === 'DEV' || actUpper === 'ERE' || actUpper === 'DRE') {
        zonaProtegidaEvents.push({
          acao: actUpper,
          label: m.acaoLabel,
          data: m.data,
          shortTime: m.shortTime,
          timestamp: m.timestamp,
          obs: m.observacao
        });
      }

      // Detecta tentativa de fechamento rejeitada ([CR]/[OCR] seguida de [OAB] no mesmo elemento em <= 60s)
      if ((actUpper === 'CR' || actUpper === 'OCR') && m.elemento) {
        for (let j = i + 1; j < manobras.length; j++) {
          const nextM = manobras[j];
          if (nextM.timestamp - m.timestamp > 60000) break;
          const nextAct = String(nextM.acao || '').trim().toUpperCase().replace(/\s+/g, '');
          if (nextM.elemento === m.elemento && (nextAct === 'OAB' || nextAct === 'AB')) {
            rejectedClosings.push({
              elemento: m.elemento,
              subestLinha: m.subestLinha,
              shortTime: m.shortTime,
              data: m.data,
              timestamp: m.timestamp
            });
            break;
          }
        }
      }
    }

    if (/GERADOR|GRUPO\s+GERADOR/i.test(String(sdeData.observacao || ''))) {
      hasGenerator = true;
    }

    // 2. Constrói a linha do tempo de mudanças de afetação (N Clts)
    // Regra SDE:
    // - Se nClts !== null: novo patamar explícito de clientes
    // - Se nClts === null e nCds === 0 (em fechamento CR/OCR/PA-/PF-/PU-): afetação zerou (0 clientes)
    // - Se nClts === null e nCds === null: manobra interna sem alterar número de clientes atuais
    const affectationEvents = [];
    let currentClts = 0;
    let initialPeakClients = 0;

    for (const m of manobras) {
      let nextClts = currentClts;
      let changed = false;

      if (m.nClts !== null && !isNaN(m.nClts)) {
        nextClts = m.nClts;
        changed = true;
      } else if (m.nCds === 0) {
        nextClts = 0;
        changed = true;
      }

      if (nextClts > initialPeakClients) {
        initialPeakClients = nextClts;
      }

      if (changed || affectationEvents.length === 0) {
        affectationEvents.push({
          timestamp: m.timestamp,
          data: m.data,
          shortTime: m.shortTime,
          shortDateTime: m.shortDateTime,
          clientes: nextClts,
          nCds: m.nCds,
          subest: m.subest,
          linha: m.linha,
          subestLinha: m.subestLinha,
          elemento: m.elemento,
          acao: m.acao,
          acaoLabel: m.acaoLabel,
          maneuversInStep: [m]
        });
        currentClts = nextClts;
      } else if (affectationEvents.length > 0) {
        affectationEvents[affectationEvents.length - 1].maneuversInStep.push(m);
      }
    }

    // 3. Calcula a duração (delta t) de cada evento de afetação e aplica o filtro ANEEL de 3 minutos (180.000 ms)
    const ANEEL_3MIN_MS = 180 * 1000;
    const rawSteps = [];
    const transientSteps = [];

    for (let i = 0; i < affectationEvents.length; i++) {
      const ev = affectationEvents[i];
      const nextTs = (i + 1 < affectationEvents.length)
        ? affectationEvents[i + 1].timestamp
        : Math.max(ev.timestamp, endRefTs);

      const durationMs = Math.max(0, nextTs - ev.timestamp);
      const isValidAneel = durationMs >= ANEEL_3MIN_MS || (ev.clientes === 0 && i === affectationEvents.length - 1);

      const stepObj = {
        ...ev,
        endTimestamp: nextTs,
        endShortTime: (i + 1 < affectationEvents.length)
          ? affectationEvents[i + 1].shortTime
          : (isStillActive ? 'Agora' : this._formatTimeOnly(nextTs)),
        durationMs,
        durationFormatted: this._formatDurationMs(durationMs),
        isValidAneel
      };

      rawSteps.push(stepObj);
      if (!isValidAneel && ev.clientes > 0) {
        transientSteps.push(stepObj);
      }
    }

    // 4. Consolida os Patamares de Afetação Real (>= 3 minutos), fundindo patamares consecutivos
    // de mesma afetação que foram interrompidos apenas por "piscas" < 3 minutos (ex: 4359 -> 4697 por 14s -> 4359)
    const realWindows = [];
    for (const step of rawSteps) {
      if (!step.isValidAneel) {
        // Se já existe uma janela real aberta antes deste pisca (< 3 min), o relógio dos clientes
        // da janela real anterior continua rodando durante o pisca!
        if (realWindows.length > 0) {
          const prevWin = realWindows[realWindows.length - 1];
          prevWin.endTimestamp = step.endTimestamp;
          prevWin.endShortTime = step.endShortTime;
          prevWin.durationMs = Math.max(0, prevWin.endTimestamp - prevWin.startTimestamp);
          prevWin.durationFormatted = this._formatDurationMs(prevWin.durationMs);
          prevWin.chi = Math.round((prevWin.clientes * (prevWin.durationMs / 3600000)) * 100) / 100;
          prevWin.transientPiscas.push({
            shortTime: step.shortTime,
            clientes: step.clientes,
            durationSec: Math.round(step.durationMs / 1000),
            elemento: step.elemento,
            acao: step.acao
          });
        }
        continue;
      }

      if (step.clientes <= 0) continue;

      const prevWin = realWindows.length > 0 ? realWindows[realWindows.length - 1] : null;
      if (prevWin && prevWin.clientes === step.clientes) {
        // Mesmo patamar de Afetação Real retomado após pisca < 3 min -> unifica!
        prevWin.endTimestamp = step.endTimestamp;
        prevWin.endShortTime = step.endShortTime;
        prevWin.durationMs = Math.max(0, prevWin.endTimestamp - prevWin.startTimestamp);
        prevWin.durationFormatted = this._formatDurationMs(prevWin.durationMs);
        prevWin.chi = Math.round((prevWin.clientes * (prevWin.durationMs / 3600000)) * 100) / 100;
        for (const m of step.maneuversInStep) {
          if (m.subestLinha && !prevWin.alimentadores.includes(m.subestLinha)) {
            prevWin.alimentadores.push(m.subestLinha);
          }
          const elTag = `${m.elemento || m.subestLinha || 'Trecho'} [${m.acao}]`;
          if (!prevWin.elementos.includes(elTag)) {
            prevWin.elementos.push(elTag);
          }
        }
      } else {
        const alims = [];
        const elems = [];
        for (const m of step.maneuversInStep) {
          if (m.subestLinha && !alims.includes(m.subestLinha)) alims.push(m.subestLinha);
          const elTag = `${m.elemento || m.subestLinha || 'Trecho'} [${m.acao}]`;
          if (!elems.includes(elTag)) elems.push(elTag);
        }
        const chi = Math.round((step.clientes * (step.durationMs / 3600000)) * 100) / 100;
        realWindows.push({
          startTimestamp: step.timestamp,
          endTimestamp: step.endTimestamp,
          startShortTime: step.shortTime,
          endShortTime: step.endShortTime,
          clientes: step.clientes,
          durationMs: step.durationMs,
          durationFormatted: step.durationFormatted,
          chi,
          triggerSubestLinha: step.subestLinha,
          triggerElemento: step.elemento,
          triggerAcao: step.acao,
          triggerAcaoLabel: step.acaoLabel,
          alimentadores: alims,
          elementos: elems,
          transientPiscas: []
        });
      }
    }

    // 5. Pico FEC (Maior afetação que durou >= 3 minutos)
    let fecClients = 0;
    for (const w of realWindows) {
      if (w.clientes > fecClients) fecClients = w.clientes;
    }
    if (fecClients === 0 && currentClientsFallback > 0) {
      fecClients = currentClientsFallback;
    }

    const savedWithin3MinClients = Math.max(0, initialPeakClients - fecClients);

    // 6. Total CHI das janelas reais e Identificação da Janela de Maior CHI (Vilão do CHI)
    let totalChiFromManeuvers = 0;
    let maxChiWindow = null;
    for (const w of realWindows) {
      totalChiFromManeuvers += w.chi;
      if (!maxChiWindow || w.chi > maxChiWindow.chi) {
        maxChiWindow = w;
      }
    }
    totalChiFromManeuvers = Math.round(totalChiFromManeuvers * 100) / 100;

    // Adiciona percentual de contribuição de cada janela no CHI
    for (const w of realWindows) {
      w.chiSharePercent = totalChiFromManeuvers > 0
        ? Math.round((w.chi / totalChiFromManeuvers) * 100)
        : 0;
    }

    // Cálculo do CHI Oficial ANEEL (contando desde t0 da ocorrência para os clientes >= 3 min)
    const t0 = manobras[0].timestamp;
    let officialAneelChi = totalChiFromManeuvers;
    if (realWindows.length > 0 && realWindows[0].startTimestamp > t0) {
      const initial3MinGraceHours = (realWindows[0].startTimestamp - t0) / 3600000;
      officialAneelChi = Math.round((totalChiFromManeuvers + (realWindows[0].clientes * initial3MinGraceHours)) * 100) / 100;
    }

    // 7. Detecta Transferências de Carga / Recomposições entre Patamares Reais
    const loadTransfers = [];
    for (let i = 1; i < realWindows.length; i++) {
      const prevW = realWindows[i - 1];
      const currW = realWindows[i];
      const deltaClients = currW.clientes - prevW.clientes;
      const isCrossFeeder = prevW.triggerSubestLinha && currW.triggerSubestLinha && prevW.triggerSubestLinha !== currW.triggerSubestLinha;

      loadTransfers.push({
        shortTime: currW.startShortTime,
        fromClients: prevW.clientes,
        toClients: currW.clientes,
        deltaClients,
        type: deltaClients < 0 ? 'RECOMPOSICAO_TRANSFERENCIA' : 'AMPLIACAO_AFETACAO',
        isCrossFeeder,
        fromSubestLinha: prevW.triggerSubestLinha,
        toSubestLinha: currW.triggerSubestLinha,
        elemento: currW.triggerElemento,
        acao: currW.triggerAcao,
        waitBeforeTransferFormatted: prevW.durationFormatted,
        waitBeforeTransferMs: prevW.durationMs
      });
    }

    const lastM = manobras[manobras.length - 1];
    const lastElapsedMs = Math.max(0, endRefTs - lastM.timestamp);
    const currentRealClients = isStillActive
      ? (realWindows.length > 0 ? realWindows[realWindows.length - 1].clientes : currentClientsFallback)
      : 0;

    return {
      hasManeuvers: true,
      totalManobras: manobras.length,
      initialPeakClients,
      savedWithin3MinClients,
      fecClients,
      currentRealClients,
      totalChiFromManeuvers,
      officialAneelChi,
      realWindows,
      maxChiWindow,
      transientSteps,
      alimentadoresEnvolvidos: [...alimSet],
      elementosManobrados: [...elemSet],
      loadTransfers,
      rejectedClosings,
      zonaProtegidaEvents,
      hasGenerator,
      lastManeuverTime: lastM.shortTime,
      lastManeuverAction: `${lastM.elemento || lastM.subestLinha || 'ZP'} [${lastM.acao}]`,
      lastManeuverElapsedMs: lastElapsedMs,
      lastManeuverElapsedFormatted: this._formatDurationMs(lastElapsedMs)
    };
  }

  _formatTimeOnly(ts) {
    if (isNaN(ts)) return '-';
    const d = new Date(ts);
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  _formatDurationMs(ms) {
    if (isNaN(ms) || ms <= 0) return '0m';
    const totalSec = Math.round(ms / 1000);
    if (totalSec < 60) return `${totalSec}s`;
    const totalMin = Math.floor(totalSec / 60);
    const sec = totalSec % 60;
    if (totalMin < 60) {
      return sec > 0 && totalMin < 10 ? `${totalMin}m ${sec}s` : `${totalMin}m`;
    }
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    return `${h}h ${String(m).padStart(2, '0')}m`;
  }
}

module.exports = SdeManobrasClient;
