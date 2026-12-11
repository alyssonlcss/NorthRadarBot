const path = require('path');
const fs = require('fs');

let _polosCache = null;
function resolveBaseFromAlim(alim) {
  if (!alim) return '';
  if (!_polosCache) {
    try {
      const p = path.resolve(__dirname, '../../../polos.json');
      if (fs.existsSync(p)) _polosCache = JSON.parse(fs.readFileSync(p, 'utf8'));
    } catch (_) {}
  }
  if (!_polosCache || !Array.isArray(_polosCache.polos)) return '';
  const norm = String(alim).trim().toUpperCase();
  for (const polo of _polosCache.polos) {
    for (const base of (polo.bases || [])) {
      if ((base.alimentadores || []).some((a) => String(a).trim().toUpperCase() === norm)) {
        return base.name;
      }
    }
  }
  return '';
}

class OpenviewApiClient {
  constructor(authClient, configStore) {
    this._auth = authClient;
    this._store = configStore;
    const rawUrl = (process.env.OPENVIEW_DOMAIN_API || process.env.OPENVIEW_API_URL || '').trim();
    this._baseUrl = rawUrl ? rawUrl.replace(/\/$/, '') : '';
  }

  _requireBaseUrl() {
    if (!this._baseUrl) {
      throw new Error('Variável obrigatória ausente no .env: OPENVIEW_DOMAIN_API (ou OPENVIEW_API_URL).');
    }
    return this._baseUrl;
  }

  setStore(configStore) {
    this._store = configStore;
  }

  _log(level, msg) {
    if (this._store && typeof this._store.addLog === 'function') {
      this._store.addLog(level, msg);
    }
    console.log(`[OpenviewApi] [${level}] ${msg}`);
  }

  async getIncidencias(polo = 'ATLANTICO') {
    const baseUrl = this._requireBaseUrl();
    const token = await this._auth.getToken();
    const today = new Date();
    // Consulta ocorrências das últimas 24 horas
    const startDate = new Date(today.getTime() - 24 * 60 * 60 * 1000);
    const dateStr = startDate.toISOString().slice(0, 10) + ' 00:00:00';
    const url = `${baseUrl}/incidencias/consultar?colNumOrder=0&orderAsc=true&skip=0&take=5000&dataInicio=${encodeURIComponent(dateStr)}&polos=${encodeURIComponent(polo)}&estados=ACTIVO,PROGRAMADO`;

    const res = await fetch(url, {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Accept': 'application/json',
        'User-Agent': 'NorthRadarBot-Desktop/1.0'
      }
    });

    if (!res.ok) {
      if (res.status === 401) {
        this._log('AUTH', `⚠️ [Openview DAPI] Resposta 401 (Não Autorizado) no polo ${polo}. Token corporativo expirou durante a execução! Disparando renovação automática...`);
        // Token expirado ou rejeitado pela API - força renovação via browser sem parar o bot
        await this._auth.authenticate(true, true);
        this._log('AUTH', `✅ [Openview DAPI] Token renovado com sucesso! Reenviando requisição do polo ${polo}...`);
        return this.getIncidencias(polo);
      }
      throw new Error(`Erro na API Openview (${res.status}): ${res.statusText}`);
    }

    const json = await res.json();
    const rawList = Array.isArray(json) ? json : (json.itens || json.data || json.items || []);

    return rawList.map((item) => {
      let alim = item.alimentador ? String(item.alimentador).trim() : '';
      if (!alim && item.observacao) {
        const match = String(item.observacao).match(/ALIMENTADOR:\s*([A-Z0-9]+)/i);
        if (match) alim = match[1].trim().toUpperCase();
      }

      let base = (item.sucursal || item.regiao || item.base || '').trim();
      if (!base && alim) {
        base = resolveBaseFromAlim(alim);
      }

      const isProgramada = Boolean(item.isProgramada || item.isTrabalhoProgramado) ||
        /PROGRAMAD/i.test(String(item.tipo || item.tipoReclamacao || item.tipoAgrupamento || item.alimentador || item.causa || item.observacoes || item.observacao || '')) ||
        /TRABALHO EM TENS/i.test(String(item.tipo || item.nivelTensaoComTipo || ''));

      return {
        ...item,
        ordem: item.numero || item.ordem || '',
        base: base || 'N/D',
        polo: item.polo || polo,
        tipo: item.tipo || item.nivelTensaoComTipo || item.nivelTensao || '',
        tensao: item.nivelTensao || '',
        duracao: item.duracao || '',
        chi: Number(item.conh || item.chi || 0),
        clientes: Number(item.clientesAfetadosAtual ?? item.afetacaoMaxima ?? item.clientes ?? 0),
        equipe: item.equipeAtribuida || item.equipeDeslocada || item.equipe || '',
        statusEquipe: item.estado || '',
        previsao: item.dataPrevisaoAtendimento || '',
        dataPrevisaoAtendimento: item.dataPrevisaoAtendimento || '',
        isProgramada: isProgramada,
        alimentador: alim,
        cd: item.cd || '',
        pontoEletrico: item.pontoEletrico || '',
        reincidente: Boolean(item.reincidente === true || String(item.reincidente).toLowerCase() === 'true'),
        municipio: item.municipio || '',
        local: item.municipio ? `${item.municipio} - ${item.conjunto || ''}` : (item.observacao || '')
      };
    });
  }

  async getJornadasAbertas(polo = 'ATLANTICO', options = {}) {
    const baseUrl = this._requireBaseUrl();
    const token = await this._auth.getToken();
    const now = options.date instanceof Date ? options.date : new Date();
    const pad2 = (n) => String(n).padStart(2, '0');
    const dateStr = typeof options.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(options.date)
      ? options.date
      : `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;

    const take = Number(options.take || 100);
    const allItens = [];
    let total = 0;
    let skip = 0;
    const maxPages = 20;

    for (let pageIdx = 0; pageIdx < maxPages; pageIdx++) {
      const url = `${baseUrl}/dashboards/grid-jornadas-equipes/jornadas-abertas/paginada?colNumOrder=7&orderAsc=true&skip=${skip}&take=${take}&dataInicio=${encodeURIComponent(dateStr)}&dataFim=${encodeURIComponent(dateStr)}&polos=${encodeURIComponent(polo)}`;
      const res = await fetch(url, {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Accept': 'application/json, text/plain, */*',
          'User-Agent': 'NorthRadarBot-Desktop/1.0'
        }
      });

      if (!res.ok) {
        if (res.status === 401 && !options._retried) {
          this._log('AUTH', `⚠️ [Openview DAPI] 401 em jornadas-abertas (${polo}). Renovando token...`);
          await this._auth.authenticate(true, true);
          return this.getJornadasAbertas(polo, { ...options, _retried: true });
        }
        throw new Error(`Erro em Openview jornadas-abertas (${res.status}): ${res.statusText}`);
      }

      const json = await res.json();
      const pageItens = Array.isArray(json) ? json : (Array.isArray(json.itens) ? json.itens : (json.items || json.data || []));
      total = Number(json && json.total != null ? json.total : pageItens.length);
      allItens.push(...pageItens);

      if (pageItens.length === 0 || allItens.length >= total || pageItens.length < take) {
        break;
      }
      skip += take;
    }

    return {
      polo,
      date: dateStr,
      total: total || allItens.length,
      itens: allItens
    };
  }

  async getTeamsInfoBatch(teamNames = []) {
    if (!teamNames || teamNames.length === 0) return {};
    const baseUrl = this._requireBaseUrl();
    const token = await this._auth.getToken();
    const url = `${baseUrl}/api/equipes/batch`;

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ teams: teamNames })
      });
      if (res.ok) {
        const json = await res.json();
        return json.data || json || {};
      }
    } catch {
      // Fallback gracioso se a rota batch não existir no DAPI direto
    }
    return {};
  }
}

module.exports = OpenviewApiClient;

