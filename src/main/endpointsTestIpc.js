/**
 * IPC handler para testes manuais de endpoints (aba Logs | Tests).
 * Respeita o toggle global de fontes: se uma fonte estiver desativada no Geral,
 * bloqueia a requisição sem disparar login.
 */

async function probeJsonRequest(url, token, options = {}) {
  const headers = { Accept: 'application/json', 'User-Agent': 'NorthRadarBot-Desktop/1.0' };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
    if (options.sessionCookie) {
      headers.Cookie = `mapa_session=${token}`;
    }
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetch(url, { method: 'GET', headers, signal: controller.signal });
    const rawText = await res.text();
    let parsed = null;
    try {
      parsed = rawText ? JSON.parse(rawText) : null;
    } catch (_) {
      parsed = null;
    }
    return {
      ok: res.ok,
      statusCode: res.status,
      statusText: res.statusText || '',
      data: parsed,
      rawText
    };
  } catch (err) {
    const causeMsg = err && err.cause ? (err.cause.message || err.cause.code || String(err.cause)) : '';
    const fullMsg = causeMsg ? `${err.message} (${causeMsg})` : err.message;
    return {
      ok: false,
      statusCode: 0,
      statusText: err && err.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK_ERROR',
      error: fullMsg,
      data: null,
      rawText: ''
    };
  } finally {
    clearTimeout(timeout);
  }
}

function registerEndpointsTestIpc(ipcMain, getDeps) {
  ipcMain.handle('test-endpoint', async (event, payload = {}) => {
    const {
      configStore,
      authClient,
      equipesBrCeAuthClient,
      openviewClient,
      openbtClient,
      equipesBrCeClient,
      spotfireScraper,
      alertDaemon
    } = getDeps();

    const { source, polo = 'ATLANTICO', equipe = '', ordem = '' } = payload;
    const t0 = Date.now();
    const cleanPolo = String(polo || 'ATLANTICO').trim().toUpperCase();
    const cleanEquipe = String(equipe || '').trim().toUpperCase();
    const cleanOrdem = String(ordem || '').trim();
    const normOrdem = cleanOrdem.replace(/^0+/, '');

    const buildHttpError = (probe, endpoint) => ({
      ok: false,
      source,
      statusCode: probe.statusCode,
      statusText: probe.statusText,
      endpoint,
      elapsedMs: Date.now() - t0,
      summary: probe.statusCode > 0
        ? `HTTP ${probe.statusCode} ${probe.statusText}`
        : `Erro de rede: ${probe.error || probe.statusText}`,
      error: probe.error || `HTTP ${probe.statusCode} ${probe.statusText}`,
      data: {
        error: probe.error || `HTTP ${probe.statusCode} ${probe.statusText}`,
        statusCode: probe.statusCode,
        statusText: probe.statusText,
        endpoint,
        responseBody: probe.data !== null ? probe.data : (probe.rawText ? probe.rawText.slice(0, 4000) : null)
      }
    });

    const requireEnabled = (sourceKey, label) => {
      if (configStore && typeof configStore.isSourceEnabled === 'function' && !configStore.isSourceEnabled(sourceKey)) {
        throw new Error(`Fonte "${label}" está desativada em Regras > Geral. Ative-a para enviar requisições/login.`);
      }
    };

    try {
      if (source === 'auth') {
        requireEnabled('openview', 'Openview DAPI');
        const token = await authClient.getToken();
        const masked = token
          ? `${token.slice(0, 18)}...${token.slice(-12)} (${token.length} chars)`
          : null;
        const expTs = authClient._tokenExpiresAt || 0;
        return {
          ok: Boolean(token),
          source,
          statusCode: token ? 200 : 401,
          statusText: token ? 'OK' : 'NO_TOKEN',
          endpoint: authClient._portalUrl || 'Não configurado (OPENVIEW_PORTAL_URL)',
          elapsedMs: Date.now() - t0,
          summary: token ? 'Token JWT válido' : 'Token ausente ou inválido',
          data: {
            authenticated: Boolean(token),
            tokenPreview: masked,
            valid: Boolean(authClient.isTokenValid()),
            expiresAt: expTs > 0 ? new Date(expTs).toISOString() : 'Indeterminado',
            expiresAtLocal: expTs > 0 ? new Date(expTs).toLocaleString('pt-BR') : 'Indeterminado',
            portalUrl: authClient._portalUrl || null
          }
        };
      }

      if (source === 'openview') {
        requireEnabled('openview', 'Openview DAPI');
        const baseUrl = openviewClient._requireBaseUrl();
        const token = await authClient.getToken();
        const startDate = new Date(Date.now() - 24 * 60 * 60 * 1000);
        const dateStr = startDate.toISOString().slice(0, 10) + ' 00:00:00';
        const url = `${baseUrl}/incidencias/consultar?colNumOrder=0&orderAsc=true&skip=0&take=5000&dataInicio=${encodeURIComponent(dateStr)}&polos=${encodeURIComponent(cleanPolo)}&estados=ACTIVO,PROGRAMADO`;
        const probe = await probeJsonRequest(url, token);
        if (!probe.ok) return buildHttpError(probe, url);

        const rawList = Array.isArray(probe.data)
          ? probe.data
          : ((probe.data && (probe.data.itens || probe.data.data || probe.data.items)) || []);
        const filtered = cleanOrdem
          ? rawList.filter((i) => {
              const ord = String(i.ordem || i.numero || '').trim();
              return ord.includes(cleanOrdem) || ord.replace(/^0+/, '').includes(normOrdem);
            })
          : rawList;
        return {
          ok: true,
          source,
          statusCode: probe.statusCode,
          statusText: probe.statusText,
          endpoint: url,
          elapsedMs: Date.now() - t0,
          summary: cleanOrdem
            ? `HTTP ${probe.statusCode} | ${filtered.length} encontrada(s) de ${rawList.length} no polo ${cleanPolo}`
            : `HTTP ${probe.statusCode} | ${rawList.length} ocorrência(s) no polo ${cleanPolo}`,
          count: filtered.length,
          data: filtered
        };
      }

      if (source === 'eb_vehicles' || source === 'eb_incidents' || source === 'eb_extras' || source === 'eb_team_info' || source === 'eb_merged') {
        requireEnabled('equipesBrCe', 'EquipesBrCE');
        if (!equipesBrCeClient || !equipesBrCeClient.isConfigured()) {
          throw new Error('EQUIPESBRCE_API não configurada no .env.');
        }

        const runEbProbe = async (url) => {
          const token = await equipesBrCeAuthClient.ensureToken();
          let probe = await probeJsonRequest(url, token, { sessionCookie: true });
          if (probe.statusCode === 401) {
            probe = await probeJsonRequest(url, await equipesBrCeAuthClient.reAuthenticate(), { sessionCookie: true });
          }
          return probe;
        };

        if (source === 'eb_vehicles') {
          const url = `${equipesBrCeClient._baseUrl}/api/teams/vehicles/cached?outros=true`;
          const probe = await runEbProbe(url);
          if (!probe.ok) return buildHttpError(probe, url);
          const vehicles = Array.isArray(probe.data)
            ? probe.data
            : (probe.data && Array.isArray(probe.data.vehicles) ? probe.data.vehicles : []);
          const filtered = cleanEquipe
            ? vehicles.filter((v) => String(v.Team || '').toUpperCase().includes(cleanEquipe))
            : vehicles;
          return {
            ok: true,
            source,
            statusCode: probe.statusCode,
            statusText: probe.statusText,
            endpoint: url,
            elapsedMs: Date.now() - t0,
            summary: cleanEquipe
              ? `HTTP ${probe.statusCode} | ${filtered.length} viatura(s) filtrada(s) de ${vehicles.length}`
              : `HTTP ${probe.statusCode} | ${vehicles.length} viatura(s) em cache`,
            count: filtered.length,
            data: filtered
          };
        }

        if (source === 'eb_incidents') {
          const url = `${equipesBrCeClient._baseUrl}/api/incidents`;
          const probe = await runEbProbe(url);
          if (!probe.ok) return buildHttpError(probe, url);
          const incidents = Array.isArray(probe.data)
            ? probe.data
            : (probe.data && Array.isArray(probe.data.incidents) ? probe.data.incidents : []);
          const filtered = cleanOrdem
            ? incidents.filter((i) => {
                const ord = String(i.ORDEM || i.ordem || '').trim();
                return ord.includes(cleanOrdem) || ord.replace(/^0+/, '').includes(normOrdem);
              })
            : incidents;
          return {
            ok: true,
            source,
            statusCode: probe.statusCode,
            statusText: probe.statusText,
            endpoint: url,
            elapsedMs: Date.now() - t0,
            summary: cleanOrdem
              ? `HTTP ${probe.statusCode} | ${filtered.length} incidente(s) filtrado(s) de ${incidents.length}`
              : `HTTP ${probe.statusCode} | ${incidents.length} incidente(s) ativos`,
            count: filtered.length,
            data: filtered
          };
        }

        if (source === 'eb_extras') {
          const url = `${equipesBrCeClient._baseUrl}/api/incidents/extras`;
          const probe = await runEbProbe(url);
          if (!probe.ok) return buildHttpError(probe, url);
          const extras = Array.isArray(probe.data)
            ? probe.data
            : (probe.data && Array.isArray(probe.data.incidents) ? probe.data.incidents : (probe.data && Array.isArray(probe.data.items) ? probe.data.items : []));
          const filtered = cleanOrdem
            ? extras.filter((i) => {
                const ord = String(i.ORDEM || i.ordem || '').trim();
                return ord.includes(cleanOrdem) || ord.replace(/^0+/, '').includes(normOrdem);
              })
            : extras;
          return {
            ok: true,
            source,
            statusCode: probe.statusCode,
            statusText: probe.statusText,
            endpoint: url,
            elapsedMs: Date.now() - t0,
            summary: cleanOrdem
              ? `HTTP ${probe.statusCode} | ${filtered.length} extra(s) filtrada(s) de ${extras.length}`
              : `HTTP ${probe.statusCode} | ${extras.length} incidência(s) extra(s)`,
            count: filtered.length,
            data: filtered
          };
        }

        if (source === 'eb_team_info') {
          if (!cleanEquipe) {
            throw new Error('Informe o nome da equipe no campo "Equipe" acima (ex: EQP-CO-01A).');
          }
          const url = `${equipesBrCeClient._baseUrl}/api/teams/info/${encodeURIComponent(cleanEquipe)}`;
          const probe = await runEbProbe(url);
          if (!probe.ok) return buildHttpError(probe, url);
          const data = (probe.data && probe.data.data && probe.data.data[cleanEquipe])
            ? probe.data.data[cleanEquipe]
            : (probe.data && probe.data.data ? probe.data.data : probe.data);
          return {
            ok: Boolean(data),
            source,
            statusCode: probe.statusCode,
            statusText: probe.statusText,
            endpoint: url,
            elapsedMs: Date.now() - t0,
            summary: data
              ? `HTTP ${probe.statusCode} | Equipe ${cleanEquipe} | Filial: ${data.filial || 'N/D'} | ${Array.isArray(data.incidents) ? data.incidents.length : 0} ordem(ns)`
              : `HTTP ${probe.statusCode} | Sem retorno para equipe ${cleanEquipe}`,
            data: data || { message: `Nenhum dado retornado para a equipe ${cleanEquipe}`, raw: probe.data }
          };
        }

        if (source === 'eb_merged') {
          const merged = await equipesBrCeClient.getEquipesIncidencias(cleanPolo, { forceRefresh: true });
          return {
            ok: Boolean(merged.success),
            source,
            statusCode: merged.success ? 200 : 500,
            statusText: merged.success ? 'OK' : 'ERROR',
            endpoint: `${equipesBrCeClient._baseUrl}/equipesIncidencias?polos=${cleanPolo} (cached + incidents + extras)`,
            elapsedMs: Date.now() - t0,
            summary: `HTTP 200 | ${merged.items.length} equipe(s) do polo ${cleanPolo} | ${merged.incidents.length} incidente(s) | ${(merged.extras || []).length} extra(s)`,
            data: merged
          };
        }
      }

      if (source === 'openbt') {
        requireEnabled('openbt', 'Painel BT (Equipes em Turno)');
        if (!openbtClient || !openbtClient.isConfigured()) {
          throw new Error('OPENBT_API_URL não configurada no .env.');
        }
        const reporter = alertDaemon && alertDaemon.getShiftReporter();
        const poloObj = reporter && typeof reporter._getPoloConfig === 'function' ? reporter._getPoloConfig(cleanPolo) : null;
        const btRes = await openbtClient.getRecursosForPolo(poloObj, { forceRefresh: true });
        const filtered = cleanEquipe
          ? btRes.items.filter((i) => String(i.team || '').includes(cleanEquipe))
          : btRes.items;
        return {
          ok: true,
          source,
          statusCode: 200,
          statusText: 'OK',
          endpoint: `${openbtClient._auth.getBaseUrl()}/api/painel/recursos?departamentos= (filtrado por lead do polo ${cleanPolo})`,
          elapsedMs: Date.now() - t0,
          summary: `HTTP 200 | ${filtered.length} equipe(s) do polo ${cleanPolo} em turno (de ${btRes.totalState} no estado)`,
          count: filtered.length,
          data: filtered
        };
      }

      if (source === 'm300') {
        requireEnabled('m300', 'Produtividade M300 (Spotfire)');
        if (!spotfireScraper || !spotfireScraper.isConfigured()) {
          throw new Error('SPOTFIRE_BOOKMARK_URL / SPOTFIRE_REPORT_URL não configurada no .env.');
        }
        const merged = await spotfireScraper.getEquipesComOrdens({ forceRefresh: true });
        const r = merged.resumo || {};
        return {
          ok: true,
          source,
          statusCode: 200,
          statusText: 'OK',
          endpoint: 'SpotfireScraper.getEquipesComOrdens() (Em Turno | Turno Futuro | Turno Finalizado)',
          elapsedMs: Date.now() - t0,
          summary: `${r.totalEquipes || 0} equipe(s) | Em Turno: ${r.emTurno || 0} | Turno Futuro: ${r.turnoFuturo || 0} | Finalizado: ${r.turnoFinalizado || 0} | ${r.totalOrdens || 0} ordem(ns)`,
          count: r.totalEquipes || 0,
          data: merged
        };
      }

      if (source === 'sde') {
        requireEnabled('sde', 'SDE Detalhe & Manobras');
        if (!cleanOrdem) {
          throw new Error('Informe o nº da incidência ou referência SDE no campo "Incidência / SDE" acima.');
        }
        const sdeClient = alertDaemon && alertDaemon._sdeClient;
        if (!sdeClient) {
          throw new Error('SdeManobrasClient não inicializado.');
        }
        const sdeBaseUrl = sdeClient._requireBaseUrl();
        const sdeUrl = `${sdeBaseUrl}?referencia=${encodeURIComponent(cleanOrdem)}`;
        const details = await sdeClient.getIncidenceDetails(cleanOrdem, true);
        const analysis = details ? sdeClient.analyzeManeuvers(details, true, 0) : null;
        return {
          ok: Boolean(details),
          source,
          statusCode: details ? 200 : 404,
          statusText: details ? 'OK' : 'NOT_FOUND',
          endpoint: sdeUrl,
          elapsedMs: Date.now() - t0,
          summary: details
            ? `HTTP 200 | Ref: ${details.referencia || cleanOrdem} | ${analysis ? analysis.totalManobras : 0} manobra(s)`
            : `HTTP 404 | Nenhum dado encontrado no SDE para "${cleanOrdem}"`,
          data: details ? { details, analysis } : { error: `Incidência "${cleanOrdem}" não encontrada no SDE.`, endpoint: sdeUrl }
        };
      }

      throw new Error(`Fonte desconhecida: ${source}`);
    } catch (err) {
      const causeMsg = err && err.cause ? (err.cause.message || err.cause.code || String(err.cause)) : '';
      const fullError = causeMsg ? `${err.message} (${causeMsg})` : err.message;
      return {
        ok: false,
        source,
        statusCode: 0,
        statusText: 'ERROR',
        endpoint: '',
        elapsedMs: Date.now() - t0,
        summary: `Erro: ${fullError}`,
        error: fullError,
        data: {
          error: fullError,
          statusCode: 0,
          stack: err && err.stack ? String(err.stack).split('\n').slice(0, 4).join('\n') : undefined
        }
      };
    }
  });
}

module.exports = { registerEndpointsTestIpc };
