const { icon } = require('./uiIcons');
const { buildInfinityPair, bindInfinityHover } = require('./infinityButtons');

function initRoutingPanel({ ipcRenderer, state, escapeHtml, renderMetrics }) {
  let editingRouteIndex = null;
  let isRuleBaseTableRendered = false;

  function resetRouteForm() {
    editingRouteIndex = null;
    const selBase = document.getElementById('selRouteBase');
    const selType = document.getElementById('selRouteType');
    const divEmp = document.getElementById('divRouteEmpresa');
    const inpGrp = document.getElementById('inputRouteGroup');
    const inpMen = document.getElementById('inputRouteMentions');
    const btnAdd = document.getElementById('btnAddRoute');
    const btnCancel = document.getElementById('btnCancelEditRoute');

    if (selBase) selBase.value = 'TODAS';
    if (selType) selType.value = 'TODAS';
    if (divEmp) divEmp.style.display = 'none';
    setSelectedEmpresas([]);
    if (inpGrp) inpGrp.value = '';
    if (inpMen) inpMen.value = '';
    if (btnAdd) {
      btnAdd.innerHTML = `${icon('plus', 14)} Adicionar Regra`;
      btnAdd.style.backgroundColor = '';
    }
    if (btnCancel) btnCancel.style.display = 'none';
  }

  function getAvailableParceirasList() {
    const set = new Map();
    const addEmp = (raw) => {
      const clean = String(raw || '').trim();
      if (!clean || clean.toUpperCase() === 'TODAS') return;
      const key = clean.toLowerCase();
      if (!set.has(key)) set.set(key, clean);
    };

    const cfgParceiras = (state.currentConfig.keywords && state.currentConfig.keywords.parceiras) || [];
    cfgParceiras.forEach(addEmp);

    const routes = (state.currentConfig.whatsapp && state.currentConfig.whatsapp.teamRouting) || [];
    routes.forEach((r) => {
      if (r && r.empresa && String(r.empresa).toUpperCase() !== 'TODAS') {
        String(r.empresa).split(/[/,;|]+/).forEach(addEmp);
      }
    });

    return [...set.values()];
  }

  function getSelectedEmpresas() {
    const checkboxes = document.querySelectorAll('#empresaDropdownMenu input[type="checkbox"]:checked');
    return Array.from(checkboxes).map((cb) => cb.value.trim()).filter(Boolean);
  }

  function updateEmpresaDropdownLabel() {
    const labelEl = document.getElementById('empresaDropdownLabel');
    if (!labelEl) return;
    const selected = getSelectedEmpresas();
    labelEl.textContent = selected.length > 0 ? selected.join(' / ') : 'Todas as Parceiras';
  }

  function setSelectedEmpresas(empresasList = []) {
    const normSet = new Set(empresasList.map((e) => String(e || '').trim().toLowerCase()).filter(Boolean));
    document.querySelectorAll('#empresaDropdownMenu input[type="checkbox"]').forEach((cb) => {
      cb.checked = normSet.has(cb.value.trim().toLowerCase());
    });
    updateEmpresaDropdownLabel();
  }

  function renderRouteEmpresaDropdown(preselected = null) {
    const menu = document.getElementById('empresaDropdownMenu');
    if (!menu) return;
    const currentSelected = Array.isArray(preselected) ? preselected : getSelectedEmpresas();
    const list = getAvailableParceirasList();

    if (list.length === 0) {
      menu.innerHTML = '<div class="sub-hint" style="padding: 6px 8px;">Configure PARCEIRAS_FILIAL_KEYWORDS no .env para listar empresas.</div>';
      updateEmpresaDropdownLabel();
      return;
    }

    menu.innerHTML = list.map((emp) => `
      <label class="polos-dropdown-item">
        <input type="checkbox" value="${escapeHtml(emp)}" />
        <div class="polo-info"><strong>${escapeHtml(emp)}</strong></div>
      </label>
    `).join('');

    menu.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
      cb.addEventListener('change', () => updateEmpresaDropdownLabel());
    });

    setSelectedEmpresas(currentSelected);
  }

  function getSelectedPolosList() {
    const chkAtl = document.getElementById('chkPoloAtlantico');
    const chkDec = document.getElementById('chkPoloDecen');
    const chkDno = document.getElementById('chkPoloDnort');
    if (chkAtl || chkDec || chkDno) {
      const selected = [];
      if (chkAtl?.checked) selected.push('ATLANTICO');
      if (chkDec?.checked) selected.push('DECEN');
      if (chkDno?.checked) selected.push('DNORT');
      if (selected.length > 0) return selected;
    }
    const cfgPolos = Array.isArray(state.currentConfig.polos) && state.currentConfig.polos.length > 0
      ? state.currentConfig.polos
      : ['ATLANTICO', 'DECEN', 'DNORT'];
    return cfgPolos.map((p) => String(p).trim().toUpperCase());
  }

  function updatePolosDropdownLabel() {
    const labelEl = document.getElementById('polosDropdownLabel');
    if (!labelEl) return;
    const selected = getSelectedPolosList();
    const namesMap = { ATLANTICO: 'ATLÂNTICO', DECEN: 'DECEN', DNORT: 'DNORT' };
    if (selected.length === 0) labelEl.textContent = 'Selecione os polos...';
    else if (selected.length === 3) labelEl.textContent = 'Todos os Polos (ATLÂNTICO, DECEN, DNORT)';
    else labelEl.textContent = selected.map((p) => namesMap[p] || p).join(', ');
  }

  function collectRuleBaseMentionsFromDom() {
    const inputs = document.querySelectorAll('.rule-base-mention-input');
    if (!inputs || inputs.length === 0) return null;

    const existing = (state.currentConfig.whatsapp && state.currentConfig.whatsapp.mentionsByRuleBase) || {};
    const result = {
      previsaoExpirada: { ...(existing.previsaoExpirada || {}) },
      sla2Recurso: { ...(existing.sla2Recurso || {}) }
    };

    inputs.forEach((inp) => {
      const ruleKey = inp.dataset.rule;
      const baseName = inp.dataset.base;
      if (!ruleKey || !baseName) return;
      if (!result[ruleKey]) result[ruleKey] = {};
      result[ruleKey][baseName] = inp.value.trim();
    });
    return result;
  }

  function renderRuleBaseMentionsTable(force = false, ignoreUnsaved = false) {
    const ruleTables = [
      { ruleKey: 'sla2Recurso', tbody: document.getElementById('ruleBaseMentionsBody_sla2Recurso') },
      { ruleKey: 'previsaoExpirada', tbody: document.getElementById('ruleBaseMentionsBody_previsaoExpirada') }
    ].filter((t) => Boolean(t.tbody));

    if (ruleTables.length === 0) return;
    if (isRuleBaseTableRendered && !force) return;
    if (state.userHasUnsavedEdits && isRuleBaseTableRendered && !ignoreUnsaved) return;

    if (!Array.isArray(state.polosBasesList) || state.polosBasesList.length === 0) {
      ruleTables.forEach(({ tbody }) => {
        tbody.innerHTML = '<tr><td colspan="2" class="empty-state">Nenhuma base encontrada no polos.json.</td></tr>';
      });
      return;
    }

    const selectedPolos = getSelectedPolosList();
    const filteredPolos = state.polosBasesList.filter((pg) =>
      selectedPolos.includes(String(pg.polo || '').trim().toUpperCase())
    );

    if (filteredPolos.length === 0) {
      ruleTables.forEach(({ tbody }) => {
        tbody.innerHTML = '<tr><td colspan="2" class="empty-state">Selecione ao menos um polo em "Geral" para exibir suas bases correspondentes.</td></tr>';
      });
      isRuleBaseTableRendered = true;
      return;
    }

    const byRuleBase = (state.currentConfig.whatsapp && state.currentConfig.whatsapp.mentionsByRuleBase) || {};

    for (const { ruleKey, tbody } of ruleTables) {
      const ruleMap = byRuleBase[ruleKey] || {};
      const rowsHtml = [];
      for (const poloGroup of filteredPolos) {
        const poloName = poloGroup.polo || 'POLO';
        rowsHtml.push(`<tr class="polo-group-row"><td colspan="2"><strong class="heading-with-icon">${icon('globe', 13)} POLO ${escapeHtml(poloName)}</strong></td></tr>`);
        for (const baseObj of (poloGroup.bases || [])) {
          const baseName = baseObj.name;
          const alimCount = baseObj.alimentadoresCount || 0;
          const val = ruleMap[baseName] || '';
          rowsHtml.push(`
            <tr>
              <td><strong>${escapeHtml(baseName)}</strong><div class="sub-hint">${alimCount} alimentador(es) no polos.json</div></td>
              <td>
                <input type="text" class="form-input rule-base-mention-input" style="width:100%;"
                  data-rule="${escapeHtml(ruleKey)}" data-base="${escapeHtml(baseName)}"
                  value="${escapeHtml(val)}" placeholder="@Supervisor 1, @Supervisor 2, telefone..." />
              </td>
            </tr>
          `);
        }
      }
      tbody.innerHTML = rowsHtml.join('');
    }
    isRuleBaseTableRendered = true;
  }

  function renderRouteBaseSelect() {
    const sel = document.getElementById('selRouteBase');
    if (!sel || !Array.isArray(state.polosBasesList) || state.polosBasesList.length === 0) return;

    const prevValue = sel.value || 'TODAS';
    const selectedPolos = getSelectedPolosList();
    const filteredPolos = state.polosBasesList.filter((pg) =>
      selectedPolos.includes(String(pg.polo || '').trim().toUpperCase())
    );
    const poloLabels = {
      ATLANTICO: 'Polo Atlântico',
      DECEN: 'Polo Centro-Norte (DECEN)',
      DNORT: 'Polo Norte (DNORT)'
    };

    let html = '<option value="TODAS">Todas as Bases</option>';
    const availableBases = new Set(['TODAS']);
    for (const poloGroup of filteredPolos) {
      const poloKey = String(poloGroup.polo || '').trim().toUpperCase();
      html += `<optgroup label="${escapeHtml(poloLabels[poloKey] || `Polo ${poloGroup.polo}`)}">`;
      for (const baseObj of (poloGroup.bases || [])) {
        availableBases.add(baseObj.name);
        html += `<option value="${escapeHtml(baseObj.name)}">${escapeHtml(baseObj.name)}</option>`;
      }
      html += '</optgroup>';
    }
    sel.innerHTML = html;
    sel.value = availableBases.has(prevValue) ? prevValue : 'TODAS';
  }

  function renderRoutesTable() {
    const tbody = document.getElementById('routesTableBody');
    if (!tbody) return;
    const routes = (state.currentConfig.whatsapp && state.currentConfig.whatsapp.teamRouting) || [];
    if (routes.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" class="empty-state">Nenhuma regra cadastrada. O alerta usará o grupo padrão.</td></tr>';
      return;
    }

    tbody.innerHTML = routes.map((r, idx) => {
      const typeLabel = r.teamType === 'PROPRIA' ? 'Própria' : (r.empresa && r.empresa !== 'TODAS' ? `Parceira: ${r.empresa}` : 'Parceira (Todas)');
      const isEditing = typeof editingRouteIndex === 'number' && editingRouteIndex === idx;
      return `
        <tr style="${isEditing ? 'background-color: rgba(59, 130, 246, 0.12); outline: 2px solid #3b82f6;' : ''}">
          <td><strong>${escapeHtml(r.base)}</strong></td>
          <td>${escapeHtml(typeLabel)}</td>
          <td>${escapeHtml(r.groupName || 'Grupo Padrão')}</td>
          <td>${escapeHtml(r.mentions || 'Nenhum')}</td>
          <td style="white-space: nowrap; text-align: center;">
            ${buildInfinityPair({
              uid: `route_${idx}`,
              left: { icon: 'edit', color: 'blue', title: 'Editar Regra', attrs: `onclick="editRoute(${idx})"` },
              right: { icon: 'trash', color: 'red', title: 'Excluir Regra', attrs: `onclick="deleteRoute(${idx})"` },
              ariaLabel: 'Ações da regra'
            })}
          </td>
        </tr>
      `;
    }).join('');
    bindInfinityHover(tbody);
  }

  async function saveSelectedPolos(showFeedback = true) {
    const selected = [];
    if (document.getElementById('chkPoloAtlantico')?.checked) selected.push('ATLANTICO');
    if (document.getElementById('chkPoloDecen')?.checked) selected.push('DECEN');
    if (document.getElementById('chkPoloDnort')?.checked) selected.push('DNORT');

    if (selected.length === 0) {
      alert('Selecione pelo menos um polo operacional para monitoramento.');
      const atl = document.getElementById('chkPoloAtlantico');
      if (atl) atl.checked = true;
      selected.push('ATLANTICO');
    }

    const draftByBase = collectRuleBaseMentionsFromDom();
    if (draftByBase) {
      state.currentConfig.whatsapp = state.currentConfig.whatsapp || {};
      state.currentConfig.whatsapp.mentionsByRuleBase = draftByBase;
    }

    state.currentConfig.polos = selected;
    const inpCycle = document.getElementById('inputCycleMinutes');
    if (inpCycle) {
      const parsedCycle = Math.max(1, Math.min(60, parseInt(inpCycle.value || '3', 10) || 3));
      inpCycle.value = String(parsedCycle);
      state.currentConfig.cycleMinutes = parsedCycle;
    }
    const inpDefGroup = document.getElementById('inputDefaultGroup');
    if (inpDefGroup) {
      state.currentConfig.whatsapp = state.currentConfig.whatsapp || {};
      state.currentConfig.whatsapp.groupName = inpDefGroup.value.trim();
    }
    await ipcRenderer.invoke('save-config', state.currentConfig);
    if (showFeedback) state.userHasUnsavedEdits = false;

    renderRuleBaseMentionsTable(true, true);
    renderRouteBaseSelect();
    updatePolosDropdownLabel();

    if (showFeedback) {
      const btn = document.getElementById('btnSavePolos');
      if (btn) {
        const orig = btn.innerHTML;
        btn.innerHTML = `${icon('check', 14)} Salvo!`;
        setTimeout(() => { btn.innerHTML = orig; }, 2000);
      }
    }
    renderMetrics();
  }

  async function saveAllRuleDestinations(triggerBtn) {
    const ruleKeys = ['reincidente', 'duracao18h', 'chi1000', 'clientes100', 'previsaoExpirada', 'sla2Recurso', 'faltaDespacho'];
    state.currentConfig.whatsapp = state.currentConfig.whatsapp || {};
    state.currentConfig.whatsapp.ruleGroups = state.currentConfig.whatsapp.ruleGroups || {};
    state.currentConfig.whatsapp.mentionsByRule = state.currentConfig.whatsapp.mentionsByRule || {};

    ruleKeys.forEach((key) => {
      const inputG = document.getElementById(`ruleGroup_${key}`);
      const inputM = document.getElementById(`ruleMention_${key}`);
      if (inputG) state.currentConfig.whatsapp.ruleGroups[key] = inputG.value.trim();
      if (inputM) state.currentConfig.whatsapp.mentionsByRule[key] = inputM.value.trim();
    });

    const collectedByBase = collectRuleBaseMentionsFromDom();
    if (collectedByBase) state.currentConfig.whatsapp.mentionsByRuleBase = collectedByBase;

    await ipcRenderer.invoke('save-config', state.currentConfig);
    state.userHasUnsavedEdits = false;
    if (triggerBtn) {
      const origHtml = triggerBtn.innerHTML;
      triggerBtn.innerHTML = `${icon('check', 14)} Salvo!`;
      setTimeout(() => { triggerBtn.innerHTML = origHtml; }, 2000);
    }
  }

  // Listeners
  const selRouteType = document.getElementById('selRouteType');
  const divRouteEmpresa = document.getElementById('divRouteEmpresa');
  if (selRouteType && divRouteEmpresa) {
    selRouteType.addEventListener('change', () => {
      divRouteEmpresa.style.display = selRouteType.value === 'PARCEIRA' ? 'block' : 'none';
    });
  }

  document.getElementById('btnAddRoute')?.addEventListener('click', async () => {
    const base = document.getElementById('selRouteBase').value;
    const teamType = document.getElementById('selRouteType').value;
    const selectedEmpresas = getSelectedEmpresas();
    const empresa = selectedEmpresas.length > 0 ? selectedEmpresas.join('/') : 'TODAS';
    const groupName = document.getElementById('inputRouteGroup').value.trim();
    const mentions = document.getElementById('inputRouteMentions').value.trim();

    state.currentConfig.whatsapp = state.currentConfig.whatsapp || {};
    state.currentConfig.whatsapp.teamRouting = state.currentConfig.whatsapp.teamRouting || [];

    const routeData = { polo: 'TODOS', base, teamType, empresa: teamType === 'PARCEIRA' ? empresa : 'TODAS', groupName, mentions };
    if (editingRouteIndex !== null && editingRouteIndex >= 0 && editingRouteIndex < state.currentConfig.whatsapp.teamRouting.length) {
      state.currentConfig.whatsapp.teamRouting[editingRouteIndex] = routeData;
    } else {
      state.currentConfig.whatsapp.teamRouting.push(routeData);
    }
    await ipcRenderer.invoke('save-config', state.currentConfig);
    renderRoutesTable();
    resetRouteForm();
  });

  document.getElementById('btnCancelEditRoute')?.addEventListener('click', () => {
    resetRouteForm();
    renderRoutesTable();
  });

  document.getElementById('btnSavePolos')?.addEventListener('click', () => saveSelectedPolos(true));
  ['chkPoloAtlantico', 'chkPoloDecen', 'chkPoloDnort'].forEach((id) => {
    document.getElementById(id)?.addEventListener('change', () => saveSelectedPolos(false));
  });

  const empresaDropdownWrap = document.getElementById('empresaDropdownWrap');
  const btnEmpresaDropdown = document.getElementById('btnEmpresaDropdown');
  if (btnEmpresaDropdown && empresaDropdownWrap) {
    btnEmpresaDropdown.addEventListener('click', (e) => {
      e.stopPropagation();
      const isOpen = empresaDropdownWrap.classList.toggle('open');
      btnEmpresaDropdown.setAttribute('aria-expanded', String(isOpen));
    });
    document.addEventListener('click', (e) => {
      if (!empresaDropdownWrap.contains(e.target)) {
        empresaDropdownWrap.classList.remove('open');
        btnEmpresaDropdown.setAttribute('aria-expanded', 'false');
      }
    });
  }

  const polosDropdownWrap = document.getElementById('polosDropdownWrap');
  const btnPolosDropdown = document.getElementById('btnPolosDropdown');
  if (btnPolosDropdown && polosDropdownWrap) {
    btnPolosDropdown.addEventListener('click', (e) => {
      e.stopPropagation();
      const isOpen = polosDropdownWrap.classList.toggle('open');
      btnPolosDropdown.setAttribute('aria-expanded', String(isOpen));
    });
    document.addEventListener('click', (e) => {
      if (!polosDropdownWrap.contains(e.target)) {
        polosDropdownWrap.classList.remove('open');
        btnPolosDropdown.setAttribute('aria-expanded', 'false');
      }
    });
  }

  document.getElementById('view-routing')?.addEventListener('input', () => {
    state.userHasUnsavedEdits = true;
  });

  const routingNavItems = document.querySelectorAll('.routing-nav-item');
  routingNavItems.forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetPanelKey = btn.dataset.rulePanel;
      routingNavItems.forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.routing-panel').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById(`rulePanel-${targetPanelKey}`)?.classList.add('active');
      document.dispatchEvent(new CustomEvent('rule-panel-opened', { detail: { panel: targetPanelKey } }));
    });
  });

  document.querySelectorAll('.btn-save-rule').forEach((btn) => {
    btn.addEventListener('click', () => saveAllRuleDestinations(btn));
  });

  window.editRoute = (idx) => {
    const routes = (state.currentConfig.whatsapp && state.currentConfig.whatsapp.teamRouting) || [];
    const r = routes[idx];
    if (!r) return;
    editingRouteIndex = idx;
    document.getElementById('selRouteBase').value = r.base || 'TODAS';
    document.getElementById('selRouteType').value = r.teamType || 'TODAS';

    const divEmpresa = document.getElementById('divRouteEmpresa');
    if (r.teamType === 'PARCEIRA') {
      divEmpresa.style.display = 'block';
      const parsedEmpresas = (r.empresa && String(r.empresa).toUpperCase() !== 'TODAS')
        ? String(r.empresa).split(/[/,;|]+/).map((e) => e.trim()).filter(Boolean)
        : [];
      renderRouteEmpresaDropdown(parsedEmpresas);
    } else {
      divEmpresa.style.display = 'none';
      setSelectedEmpresas([]);
    }
    document.getElementById('inputRouteGroup').value = r.groupName || '';
    document.getElementById('inputRouteMentions').value = r.mentions || '';

    const btnAdd = document.getElementById('btnAddRoute');
    btnAdd.innerHTML = `${icon('save', 14)} Atualizar Regra`;
    btnAdd.style.backgroundColor = '#10b981';
    const btnCancel = document.getElementById('btnCancelEditRoute');
    if (btnCancel) btnCancel.style.display = 'block';
    renderRoutesTable();
    document.getElementById('selRouteBase').scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  window.deleteRoute = async (idx) => {
    if (state.currentConfig.whatsapp && state.currentConfig.whatsapp.teamRouting) {
      state.currentConfig.whatsapp.teamRouting.splice(idx, 1);
      if (editingRouteIndex === idx) resetRouteForm();
      else if (editingRouteIndex !== null && editingRouteIndex > idx) editingRouteIndex--;
      await ipcRenderer.invoke('save-config', state.currentConfig);
      renderRoutesTable();
    }
  };

  return {
    renderRoutesTable,
    renderRuleBaseMentionsTable,
    renderRouteBaseSelect,
    renderRouteEmpresaDropdown,
    updatePolosDropdownLabel
  };
}

module.exports = { initRoutingPanel };
