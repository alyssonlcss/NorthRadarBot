const { icon } = require('./uiIcons');
const { buildInfinityPair, bindInfinityHover, setInfinityPairSide } = require('./infinityButtons');

const ENDPOINT_DEFINITIONS = [
  {
    source: 'auth',
    iconName: 'key',
    title: '1. Autenticação Openview (Token JWT)',
    defaultUrl: 'OpenviewAuthClient.getToken()',
    meta: 'Clique em "Enviar Request" para testar o token corporativo.',
    searchPlaceholder: 'Pesquisar no retorno...',
    paramsHtml: ''
  },
  {
    source: 'openview',
    iconName: 'radar',
    title: '2. Openview DAPI — Incidências',
    defaultUrl: 'GET /incidencias/consultar?polos=...',
    meta: 'Consulta incidências ativas/programadas do polo selecionado.',
    searchPlaceholder: 'Pesquisar no retorno (ordem, alimentador, base, equipe...)',
    paramsHtml: `
      <div class="endpoint-card-params">
        <select id="epParam_openview_polo" class="form-input" style="max-width: 170px;">
          <option value="ATLANTICO">Polo: ATLANTICO</option>
          <option value="DECEN">Polo: DECEN</option>
          <option value="DNORT">Polo: DNORT</option>
        </select>
        <input type="text" id="epParam_openview_ordem" class="form-input ep-enter-run" data-source="openview" placeholder="Filtrar por nº da incidência (opcional, ex: 0000000001)" />
      </div>`
  },
  {
    source: 'eb_vehicles',
    iconName: 'truck',
    title: '3. EquipesBrCE — Viaturas (/cached)',
    defaultUrl: 'GET /api/teams/vehicles/cached',
    meta: 'Retorna viaturas ativas em cache no EquipesBrCE.',
    searchPlaceholder: 'Pesquisar no retorno (equipe, filial, placa, técnico...)',
    paramsHtml: ''
  },
  {
    source: 'eb_incidents',
    iconName: 'clipboard',
    title: '4. EquipesBrCE — Incidentes (/incidents)',
    defaultUrl: 'GET /api/incidents',
    meta: 'Retorna incidentes emergenciais e CREWS vinculadas no EquipesBrCE.',
    searchPlaceholder: 'Pesquisar no retorno (ordem, equipe, status...)',
    paramsHtml: ''
  },
  {
    source: 'eb_extras',
    iconName: 'layers',
    title: '5. EquipesBrCE — Extras (/incidents/extras)',
    defaultUrl: 'GET /api/incidents/extras',
    meta: 'Retorna incidências extras (não emergenciais: DTs, anomalias, programadas) e CREWS.',
    searchPlaceholder: 'Pesquisar no retorno (ordem, equipe, tipo, status...)',
    paramsHtml: ''
  },
  {
    source: 'eb_team_info',
    iconName: 'user',
    title: '6. EquipesBrCE — Detalhe da Equipe (/info/:equipe)',
    defaultUrl: 'GET /api/teams/info/{equipe}',
    meta: 'Consulta manual individual (não usada em lote no ciclo). Informe a equipe e clique em Enviar.',
    searchPlaceholder: 'Pesquisar no retorno (ordem, filial, horário...)',
    paramsHtml: `
      <div class="endpoint-card-params">
        <input type="text" id="epParam_eb_team_info_equipe" class="form-input ep-enter-run" data-source="eb_team_info" placeholder="Parâmetro obrigatório: Nome da Equipe (ex: EQP-CO-01A)" />
      </div>`
  },
  {
    source: 'sde',
    iconName: 'zap',
    title: '7. SDE — Detalhe &amp; Manobras (SAC_Detalhe_Inci.asp)',
    defaultUrl: 'GET SAC_Detalhe_Inci.asp?referencia={ordem}',
    meta: 'Informe a referência SDE acima e clique em "Enviar Request" (ou pressione Enter).',
    searchPlaceholder: 'Pesquisar no retorno (manobra, elemento, causa...)',
    paramsHtml: `
      <div class="endpoint-card-params">
        <input type="text" id="epParam_sde_ordem" class="form-input ep-enter-run" data-source="sde" placeholder="Parâmetro obrigatório: Nº da Incidência ou Ref. SDE (ex: 0000000001)" />
      </div>`
  },
  {
    source: 'eb_merged',
    iconName: 'link',
    title: '8. EquipesBrCE — equipesIncidencias (Merge 3 Métodos)',
    defaultUrl: 'EquipesBrCeClient.getEquipesIncidencias(polos)',
    meta: 'Padrão NorthRadar: mescla /cached + /incidents + /incidents/extras em 1 request por método.',
    searchPlaceholder: 'Pesquisar no retorno (equipe, ordem, filial...)',
    paramsHtml: `
      <div class="endpoint-card-params">
        <select id="epParam_eb_merged_polo" class="form-input" style="max-width: 240px;">
          <option value="ATLANTICO">Polo: ATLANTICO</option>
          <option value="DECEN">Polo: DECEN</option>
          <option value="DNORT">Polo: DNORT</option>
          <option value="ATLANTICO,DECEN,DNORT">Todos os Polos</option>
        </select>
      </div>`
  },
  {
    source: 'm300',
    iconName: 'barChart',
    title: '9. Produtividade M300 — Equipes + ordens[] (Spotfire)',
    defaultUrl: 'SpotfireScraper.getEquipesComOrdens({ forceRefresh: true })',
    meta: 'Mescla Painel Acompanhamento + Deslocamentos por "Equipe" adicionando ordens[] em cada equipe (método usado nas regras).',
    searchPlaceholder: 'Pesquisar (equipe, ordem, Base DAP, Status Desloc, Em Trabalho...)',
    paramsHtml: ''
  },
  {
    source: 'openbt',
    iconName: 'users',
    title: '10. Painel BT — Recursos em Turno (Filtrado por Lead)',
    defaultUrl: 'GET {OPENBT_API_URL}/api/painel/recursos?departamentos=',
    meta: 'Retorna equipes em turno via Microsoft SSO filtradas pelo lead (3 primeiras letras) das bases do polo selecionado.',
    searchPlaceholder: 'Pesquisar equipe, lead, estado, tipo...',
    paramsHtml: ''
  }
];

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function initEndpointsTestPanel({ ipcRenderer, escapeHtml }) {
  const gridEl = document.getElementById('endpointsGrid');
  if (gridEl) {
    gridEl.innerHTML = ENDPOINT_DEFINITIONS.map((ep) => `
      <div class="endpoint-card" data-source="${ep.source}">
        <div class="endpoint-card-header">
          <div>
            <h4 class="heading-with-icon">${icon(ep.iconName, 14)} ${ep.title}</h4>
            <span class="sub-hint" id="epUrl_${ep.source}">${ep.defaultUrl}</span>
          </div>
          <div class="endpoint-actions">
            <span class="endpoint-status-pill idle" id="epStatus_${ep.source}">Aguardando</span>
            ${buildInfinityPair({
              uid: `ep_act_${ep.source}`,
              left: { icon: 'play', color: 'green', className: 'btn-run-endpoint', title: 'Enviar requisição', attrs: `data-source="${ep.source}"` },
              right: { icon: 'copy', color: 'blue', className: 'btn-copy-endpoint', title: 'Copiar retorno JSON', attrs: `data-source="${ep.source}"` },
              ariaLabel: 'Enviar ou copiar retorno'
            })}
          </div>
        </div>
        ${ep.paramsHtml}
        <div class="endpoint-meta" id="epMeta_${ep.source}">${ep.meta}</div>
        <div class="endpoint-search-bar">
          <input type="text" class="form-input endpoint-search-input" id="epSearch_${ep.source}" data-source="${ep.source}" placeholder="${ep.searchPlaceholder}" />
          <span class="endpoint-search-count" id="epSearchCount_${ep.source}"></span>
          ${buildInfinityPair({
            uid: `ep_nav_${ep.source}`,
            extraClass: 'compact',
            left: { icon: 'chevronUp', color: 'blue', className: 'endpoint-search-nav', title: 'Ocorrência anterior', attrs: `data-source="${ep.source}" data-dir="-1"` },
            right: { icon: 'chevronDown', color: 'indigo', className: 'endpoint-search-nav', title: 'Próxima ocorrência', attrs: `data-source="${ep.source}" data-dir="1"` },
            ariaLabel: 'Navegar ocorrências'
          })}
        </div>
        <pre class="endpoint-output" id="epOut_${ep.source}">// Retorno aparecerá aqui...</pre>
      </div>
    `).join('');
    bindInfinityHover(gridEl);
  }

  // Sub-abas dentro de Logs | Tests
  const logSubtabBtns = document.querySelectorAll('.subtab-btn[data-log-subtab]');
  logSubtabBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.logSubtab;
      logSubtabBtns.forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.subtab-view').forEach((v) => v.classList.remove('active'));
      btn.classList.add('active');
      const view = document.getElementById(`logSubtab-${target}`);
      if (view) view.classList.add('active');
    });
  });

  const endpointLastPayloads = new Map();
  const endpointLastRawData = new Map();
  const endpointSearchIndex = new Map();

  function highlightActiveMatch(sourceKey, idx) {
    const outEl = document.getElementById(`epOut_${sourceKey}`);
    const countEl = document.getElementById(`epSearchCount_${sourceKey}`);
    if (!outEl) return;
    const marks = outEl.querySelectorAll('mark.ep-highlight');
    if (marks.length === 0) return;

    const safeIdx = ((idx % marks.length) + marks.length) % marks.length;
    endpointSearchIndex.set(sourceKey, safeIdx);
    marks.forEach((m, i) => m.classList.toggle('active', i === safeIdx));
    marks[safeIdx]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (countEl) countEl.textContent = `${safeIdx + 1} / ${marks.length}`;
  }

  function renderEndpointOutput(sourceKey) {
    const outEl = document.getElementById(`epOut_${sourceKey}`);
    const countEl = document.getElementById(`epSearchCount_${sourceKey}`);
    const searchInput = document.getElementById(`epSearch_${sourceKey}`);
    if (!outEl) return;

    const rawJson = endpointLastPayloads.get(sourceKey);
    const rawData = endpointLastRawData.get(sourceKey);
    if (rawJson === undefined) return;

    const query = (searchInput?.value || '').trim();
    if (!query) {
      if (countEl) countEl.textContent = '';
      endpointSearchIndex.set(sourceKey, -1);
      outEl.textContent = rawJson;
      return;
    }

    const qLower = query.toLowerCase();
    let targetText = rawJson;
    let filteredInfo = '';

    if (Array.isArray(rawData)) {
      const matchedItems = rawData.filter((item) => JSON.stringify(item).toLowerCase().includes(qLower));
      targetText = JSON.stringify(matchedItems, null, 2);
      filteredInfo = `${matchedItems.length}/${rawData.length} item(ns)`;
    }

    const escapedHtml = escapeHtml(targetText);
    const regex = new RegExp(escapeRegex(escapeHtml(query)), 'gi');
    let matchCount = 0;
    outEl.innerHTML = escapedHtml.replace(regex, (m) => {
      matchCount++;
      return `<mark class="ep-highlight">${m}</mark>`;
    });

    if (matchCount > 0) {
      endpointSearchIndex.set(sourceKey, 0);
      highlightActiveMatch(sourceKey, 0);
      if (countEl) countEl.textContent = filteredInfo ? `${filteredInfo} (${matchCount}x)` : `1 / ${matchCount}`;
    } else {
      endpointSearchIndex.set(sourceKey, -1);
      if (countEl) countEl.textContent = '0 encontrado';
    }
  }

  async function runEndpointTest(sourceKey) {
    const statusEl = document.getElementById(`epStatus_${sourceKey}`);
    const metaEl = document.getElementById(`epMeta_${sourceKey}`);
    const urlEl = document.getElementById(`epUrl_${sourceKey}`);
    const outEl = document.getElementById(`epOut_${sourceKey}`);
    const runBtn = document.querySelector(`.btn-run-endpoint[data-source="${sourceKey}"]`);
    const runWrap = runBtn?.closest('.inf-btn');
    const runOrigHtml = runBtn ? runBtn.innerHTML : '';

    const globalPolo = document.getElementById('testParamPolo')?.value || 'ATLANTICO';
    const globalEquipe = (document.getElementById('testParamEquipe')?.value || '').trim();
    const globalOrdem = (document.getElementById('testParamOrdem')?.value || '').trim();

    let polo = globalPolo;
    let equipe = globalEquipe;
    let ordem = globalOrdem;

    if (sourceKey === 'openview') {
      polo = document.getElementById('epParam_openview_polo')?.value || globalPolo;
      ordem = (document.getElementById('epParam_openview_ordem')?.value || '').trim() || globalOrdem;
    } else if (sourceKey === 'eb_team_info') {
      equipe = (document.getElementById('epParam_eb_team_info_equipe')?.value || '').trim() || globalEquipe;
    } else if (sourceKey === 'sde') {
      ordem = (document.getElementById('epParam_sde_ordem')?.value || '').trim() || globalOrdem;
    } else if (sourceKey === 'eb_merged') {
      polo = document.getElementById('epParam_eb_merged_polo')?.value || globalPolo;
    } else if (sourceKey === 'm300') {
      polo = document.getElementById('epParam_m300_polo')?.value || globalPolo;
    }

    if (statusEl) {
      statusEl.className = 'endpoint-status-pill loading';
      statusEl.innerHTML = `${icon('loader', 11, 'spin')} Enviando...`;
    }
    if (runBtn) {
      runBtn.disabled = true;
      runBtn.innerHTML = icon('loader', 13, 'spin');
    }
    if (runWrap) {
      setInfinityPairSide(runWrap, 'left');
      runWrap.classList.add('is-sending');
    }

    try {
      const res = await ipcRenderer.invoke('test-endpoint', { source: sourceKey, polo, equipe, ordem });
      const rawJson = JSON.stringify(res.data, null, 2);
      endpointLastPayloads.set(sourceKey, rawJson);
      endpointLastRawData.set(sourceKey, res.data);

      if (urlEl && res.endpoint) urlEl.textContent = res.endpoint;
      if (statusEl) {
        statusEl.className = `endpoint-status-pill ${res.ok ? 'ok' : 'err'}`;
        const codeLabel = res.statusCode > 0 ? `${res.statusCode} ${res.statusText || ''}`.trim() : (res.statusText || (res.ok ? 'OK' : 'ERRO'));
        statusEl.innerHTML = `${icon(res.ok ? 'checkCircle' : 'xCircle', 12)} ${escapeHtml(codeLabel)} (${res.elapsedMs}ms)`;
      }
      if (metaEl) metaEl.textContent = res.summary || (res.ok ? 'Requisição concluída.' : (res.error || 'Falha na requisição.'));
      renderEndpointOutput(sourceKey);
    } catch (err) {
      if (statusEl) {
        statusEl.className = 'endpoint-status-pill err';
        statusEl.innerHTML = `${icon('xCircle', 12)} ERRO`;
      }
      if (metaEl) metaEl.textContent = `Falha: ${err.message}`;
      if (outEl) outEl.textContent = JSON.stringify({ error: err.message }, null, 2);
    } finally {
      if (runBtn) {
        runBtn.disabled = false;
        runBtn.innerHTML = runOrigHtml;
      }
      if (runWrap) runWrap.classList.remove('is-sending');
    }
  }

  document.querySelectorAll('.btn-run-endpoint').forEach((btn) => {
    btn.addEventListener('click', () => runEndpointTest(btn.dataset.source));
  });
  document.querySelectorAll('.ep-enter-run').forEach((inp) => {
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        runEndpointTest(inp.dataset.source);
      }
    });
  });
  document.querySelectorAll('.endpoint-search-input').forEach((inp) => {
    inp.addEventListener('input', () => renderEndpointOutput(inp.dataset.source));
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const src = inp.dataset.source;
        highlightActiveMatch(src, (endpointSearchIndex.get(src) ?? -1) + (e.shiftKey ? -1 : 1));
      }
    });
  });
  document.querySelectorAll('.endpoint-search-nav').forEach((btn) => {
    btn.addEventListener('click', () => {
      const src = btn.dataset.source;
      highlightActiveMatch(src, (endpointSearchIndex.get(src) ?? -1) + Number(btn.dataset.dir || 1));
    });
  });
  document.querySelectorAll('.btn-copy-endpoint').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const src = btn.dataset.source;
      const text = endpointLastPayloads.get(src) || document.getElementById(`epOut_${src}`)?.textContent || '';
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
      } catch (_) {
        const ta = document.createElement('textarea');
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      const orig = btn.innerHTML;
      btn.innerHTML = icon('check', 13);
      setTimeout(() => { btn.innerHTML = orig; }, 1500);
    });
  });

  const btnTestAllEndpoints = document.getElementById('btnTestAllEndpoints');
  if (btnTestAllEndpoints) {
    btnTestAllEndpoints.addEventListener('click', async () => {
      const orig = btnTestAllEndpoints.innerHTML;
      btnTestAllEndpoints.innerHTML = `${icon('loader', 14, 'spin')} Testando fontes...`;
      btnTestAllEndpoints.disabled = true;
      try {
        const equipe = (document.getElementById('epParam_eb_team_info_equipe')?.value || document.getElementById('testParamEquipe')?.value || '').trim();
        const ordem = (document.getElementById('epParam_sde_ordem')?.value || document.getElementById('testParamOrdem')?.value || '').trim();
        const sourcesToRun = ['auth', 'openview', 'eb_vehicles', 'eb_incidents', 'eb_extras', 'eb_merged'];
        if (equipe) sourcesToRun.push('eb_team_info');
        if (ordem) sourcesToRun.push('sde');
        await Promise.all(sourcesToRun.map((s) => runEndpointTest(s)));
      } finally {
        btnTestAllEndpoints.innerHTML = orig;
        btnTestAllEndpoints.disabled = false;
      }
    });
  }
}

module.exports = { initEndpointsTestPanel };
