const {
  buildDynamicModeHtml,
  readDynamicModeFromDom,
  populateDynamicModeDom,
  refreshDynamicStatus,
  bindDynamicSectionEvents
} = require('./shiftDynamicSection');
const { icon } = require('./uiIcons');

function initShiftReportPanel({ ipcRenderer, state, escapeHtml }) {
  let localSchedules = [];
  let localForecasts = {};
  let isRendered = false;

  function getSelectedPolos() {
    const chkAtl = document.getElementById('chkPoloAtlantico');
    const chkDec = document.getElementById('chkPoloDecen');
    const chkDno = document.getElementById('chkPoloDnort');
    if (chkAtl || chkDec || chkDno) {
      const sel = [];
      if (chkAtl?.checked) sel.push('ATLANTICO');
      if (chkDec?.checked) sel.push('DECEN');
      if (chkDno?.checked) sel.push('DNORT');
      return sel;
    }
    const cfgPolos = Array.isArray(state.currentConfig.polos) ? state.currentConfig.polos : [];
    return cfgPolos.map((p) => String(p).trim().toUpperCase()).filter(Boolean);
  }

  function getDefaultSchedules() {
    return [
      { id: 'turno_b', label: 'Turno B (Manhã)', time: '10:00', includeForecast: true, forecastShift: 'C' },
      { id: 'turno_c', label: 'Turno C (Tarde)', time: '15:30', includeForecast: true, forecastShift: 'D' }
    ];
  }

  function ensureShell() {
    const container = document.getElementById('rulePanel-shiftReport');
    if (!container || container.dataset.shellReady === '1') return container;
    container.dataset.shellReady = '1';

    container.innerHTML = `
      <div class="section-card">
        <div class="section-card-header">
          <div>
            <h3 class="heading-with-icon">${icon('clipboard', 16)} Regra 9: Equipes em Turno (Agendado)</h3>
            <span class="sub-hint">Envia a quantidade de equipes disponíveis no polo e por base (Emergenciais Próprias/Parceiras + Extras atuantes no dia) + previsão do próximo turno</span>
          </div>
          <button type="button" class="btn-primary" id="btnSaveShiftReport">${icon('save', 14)} Salvar Equipes em Turno</button>
        </div>

        <div style="margin-bottom: 14px;">
          <label class="toggle-control">
            <input type="checkbox" id="chkShiftReportEnabled" />
            <span>Ativar envio automático nos horários configurados (1 mensagem por polo monitorado)</span>
          </label>
        </div>

        <div class="form-row" style="gap: 12px; margin-bottom: 16px;">
          <div style="flex: 1;">
            <label class="field-label">Grupo / Contato no WhatsApp (opcional)</label>
            <input type="text" id="inputShiftReportGroup" class="form-input" placeholder="Deixe em branco para usar o Grupo Padrão" />
          </div>
          <div style="flex: 1;">
            <label class="field-label">Menções (opcional, separadas por vírgula)</label>
            <input type="text" id="inputShiftReportMentions" class="form-input" placeholder="@Supervisor 1, @Coordenador" />
          </div>
        </div>

        <div style="border-top: 1px solid var(--border); padding-top: 14px; margin-bottom: 16px;">
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 10px;">
            <div>
              <h4 class="heading-with-icon" style="margin: 0 0 2px 0;">${icon('clock', 15)} Envios Agendados por Dia <span id="shiftSchedulesContingencyBadge" style="display: none;"></span></h4>
              <span class="sub-hint">Defina quantas vezes ao dia será enviado, o horário de cada disparo e se inclui previsão do próximo turno</span>
            </div>
            <div style="display: flex; align-items: center; gap: 8px;">
              <label class="sub-hint" for="inputShiftCount">Qtd. envios:</label>
              <input type="number" id="inputShiftCount" class="form-input" min="1" max="10" value="2" style="width: 68px; text-align: center;" />
              <button type="button" class="btn-secondary" id="btnAddShiftSlot">${icon('plus', 14)} Horário</button>
            </div>
          </div>

          <div id="shiftSchedulesContingencyBanner" style="display: none; margin-bottom: 10px;"></div>

          <div id="shiftSchedulesTableWrap" class="table-container">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Turno / Rótulo</th>
                  <th style="width: 115px;">Horário</th>
                  <th style="width: 190px;">Previsão Próximo Turno</th>
                  <th style="width: 230px;">Ações</th>
                </tr>
              </thead>
              <tbody id="shiftSchedulesBody"></tbody>
            </table>
          </div>
        </div>

        ${buildDynamicModeHtml()}

        <div style="border-top: 1px solid var(--border); padding-top: 14px; margin-bottom: 16px;">
          <div style="margin-bottom: 10px;">
            <h4 class="heading-with-icon" style="margin: 0 0 2px 0;">${icon('calendar', 15)} Previsão de Equipes por Base (Próximo Turno)</h4>
            <span class="sub-hint">Cadastre para cada base a quantidade de equipes Próprias e Parceiras previstas para entrar em cada turno</span>
          </div>
          <div class="table-container">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Base (Polo)</th>
                  <th style="text-align:center;">Turno C (Próprias / Parceiras)</th>
                  <th style="text-align:center;">Turno D (Próprias / Parceiras)</th>
                </tr>
              </thead>
              <tbody id="shiftForecastsBody"></tbody>
            </table>
          </div>
        </div>

        <div style="border-top: 1px solid var(--border); padding-top: 14px;">
          <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px;">
            <h4 class="heading-with-icon" style="margin: 0;">${icon('eye', 15)} Pré-visualização da Mensagem (Imagem PNG + Texto)</h4>
            <span class="sub-hint" id="shiftPreviewStatus">Clique em "Prévia" em qualquer horário para visualizar a contagem real</span>
          </div>
          <div id="shiftPreviewImages" style="display: none; flex-direction: column; gap: 12px; margin-bottom: 10px;"></div>
          <pre id="shiftPreviewOutput" style="background: var(--bg-panel, #0f172a); border: 1px solid var(--border); border-radius: 8px; padding: 12px; font-size: 12px; white-space: pre-wrap; max-height: 280px; overflow-y: auto; margin: 0; display: none;"></pre>
        </div>

        <div style="border-top: 1px solid var(--border); padding-top: 14px; margin-top: 14px;">
          <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px;">
            <div>
              <h4 class="heading-with-icon" style="margin: 0 0 2px 0;">${icon('search', 15)} Log de Auditoria por Envio (Equipes, Classificação e Ordens)</h4>
              <span class="sub-hint">Detalha quais equipes foram contadas em cada classificação e as ordens vinculadas em cada prévia ou envio</span>
            </div>
            <button type="button" id="btnRefreshShiftAuditLog" class="btn-secondary btn-sm">${icon('refresh', 13)} Atualizar Log</button>
          </div>
          <div id="shiftAuditLogContainer" style="display: flex; flex-direction: column; gap: 10px; max-height: 420px; overflow-y: auto; user-select: text; -webkit-user-select: text;">
            <div class="sub-hint">Nenhum envio ou prévia registrada nesta sessão ainda.</div>
          </div>
        </div>
      </div>
    `;

    bindStaticEvents();
    return container;
  }

  function collectSchedulesFromDom() {
    const rows = document.querySelectorAll('#shiftSchedulesBody tr[data-idx]');
    if (!rows.length) return localSchedules;
    const out = [];
    rows.forEach((tr, i) => {
      const id = tr.dataset.id || `slot_${i + 1}`;
      const label = tr.querySelector('.shift-label-input')?.value.trim() || `Envio ${i + 1}`;
      const time = tr.querySelector('.shift-time-input')?.value.trim() || '10:00';
      const forecastVal = tr.querySelector('.shift-forecast-select')?.value || '';
      out.push({
        id,
        label,
        time,
        includeForecast: Boolean(forecastVal),
        forecastShift: forecastVal
      });
    });
    localSchedules = out;
    return out;
  }

  function collectForecastsFromDom() {
    const inputs = document.querySelectorAll('.shift-fc-input');
    const result = { ...localForecasts };
    inputs.forEach((inp) => {
      const base = inp.dataset.base;
      const shift = inp.dataset.shift;
      const kind = inp.dataset.kind;
      if (!base || !shift || !kind) return;
      if (!result[base]) result[base] = {};
      if (!result[base][shift]) result[base][shift] = { propria: 0, parceira: 0 };
      result[base][shift][kind] = Math.max(0, parseInt(inp.value || '0', 10) || 0);
    });
    localForecasts = result;
    return result;
  }

  function renderSchedulesTable() {
    const tbody = document.getElementById('shiftSchedulesBody');
    const countInp = document.getElementById('inputShiftCount');
    if (!tbody) return;
    if (countInp) countInp.value = String(localSchedules.length);

    if (localSchedules.length === 0) {
      tbody.innerHTML = '<tr><td colspan="4" class="empty-state">Nenhum horário configurado. Clique em "+ Horário".</td></tr>';
      return;
    }

    tbody.innerHTML = localSchedules.map((s, idx) => {
      const fcVal = s.includeForecast && s.forecastShift ? String(s.forecastShift).toUpperCase() : '';
      return `
        <tr data-idx="${idx}" data-id="${escapeHtml(s.id || `slot_${idx + 1}`)}">
          <td><input type="text" class="form-input shift-label-input" value="${escapeHtml(s.label || '')}" placeholder="Ex: Turno B (Manhã)" /></td>
          <td><input type="time" class="form-input shift-time-input" value="${escapeHtml(s.time || '10:00')}" /></td>
          <td>
            <select class="form-input shift-forecast-select">
              <option value="" ${fcVal === '' ? 'selected' : ''}>Sem previsão</option>
              <option value="C" ${fcVal === 'C' ? 'selected' : ''}>+ Previsão Turno C</option>
              <option value="D" ${fcVal === 'D' ? 'selected' : ''}>+ Previsão Turno D</option>
            </select>
          </td>
          <td>
            <div class="shift-slot-actions">
              <button type="button" class="btn-secondary btn-shift-preview" data-idx="${idx}" title="Visualizar prévia">${icon('eye', 14)} Prévia</button>
              <button type="button" class="btn-primary btn-shift-send" data-idx="${idx}" title="Enviar agora no WhatsApp">${icon('send', 14)} Enviar</button>
              <button type="button" class="btn-danger btn-icon-only btn-shift-del" data-idx="${idx}" title="Remover horário">${icon('trash', 14)}</button>
            </div>
          </td>
        </tr>
      `;
    }).join('');

    tbody.querySelectorAll('.btn-shift-del').forEach((btn) => {
      btn.addEventListener('click', () => {
        collectSchedulesFromDom();
        const idx = Number(btn.dataset.idx);
        localSchedules.splice(idx, 1);
        renderSchedulesTable();
      });
    });

    tbody.querySelectorAll('.btn-shift-preview').forEach((btn) => {
      btn.addEventListener('click', () => runPreviewForSlot(Number(btn.dataset.idx)));
    });

    tbody.querySelectorAll('.btn-shift-send').forEach((btn) => {
      btn.addEventListener('click', () => runSendNowForSlot(Number(btn.dataset.idx), btn));
    });
  }

  function renderForecastsTable() {
    const tbody = document.getElementById('shiftForecastsBody');
    if (!tbody) return;

    if (!Array.isArray(state.polosBasesList) || state.polosBasesList.length === 0) {
      tbody.innerHTML = '<tr><td colspan="3" class="empty-state">Nenhuma base encontrada no polos.json.</td></tr>';
      return;
    }

    const selectedPolos = getSelectedPolos();
    const filteredPolos = state.polosBasesList.filter((pg) =>
      selectedPolos.includes(String(pg.polo || '').trim().toUpperCase())
    );

    if (filteredPolos.length === 0) {
      tbody.innerHTML = '<tr><td colspan="3" class="empty-state">Selecione ao menos um polo em "Geral" para exibir suas bases correspondentes.</td></tr>';
      return;
    }

    const cellInputs = (baseName, shift) => {
      const entry = (localForecasts[baseName] && localForecasts[baseName][shift]) || { propria: 0, parceira: 0 };
      return `
        <div style="display:flex; gap:4px; justify-content:center; align-items:center;">
          <input type="number" min="0" max="99" class="form-input shift-fc-input" style="width:52px; text-align:center; padding:4px;" title="Próprias Turno ${shift}" data-base="${escapeHtml(baseName)}" data-shift="${shift}" data-kind="propria" value="${Number(entry.propria || 0)}" />
          <span class="sub-hint">/</span>
          <input type="number" min="0" max="99" class="form-input shift-fc-input" style="width:52px; text-align:center; padding:4px;" title="Parceiras Turno ${shift}" data-base="${escapeHtml(baseName)}" data-shift="${shift}" data-kind="parceira" value="${Number(entry.parceira || 0)}" />
        </div>
      `;
    };

    const rowsHtml = [];
    for (const poloGroup of filteredPolos) {
      const poloName = poloGroup.polo || 'POLO';
      rowsHtml.push(`<tr class="polo-group-row"><td colspan="3"><strong class="heading-with-icon">${icon('globe', 13)} POLO ${escapeHtml(poloName)}</strong></td></tr>`);
      for (const baseObj of (poloGroup.bases || [])) {
        const baseName = baseObj.name;
        rowsHtml.push(`
          <tr>
            <td><strong>${escapeHtml(baseName)}</strong></td>
            <td>${cellInputs(baseName, 'C')}</td>
            <td>${cellInputs(baseName, 'D')}</td>
          </tr>
        `);
      }
    }

    tbody.innerHTML = rowsHtml.join('');
  }

  async function saveShiftReportConfig(silent = false) {
    collectSchedulesFromDom();
    collectForecastsFromDom();
    const enabled = Boolean(document.getElementById('chkShiftReportEnabled')?.checked);
    const groupName = document.getElementById('inputShiftReportGroup')?.value.trim() || '';
    const mentions = document.getElementById('inputShiftReportMentions')?.value.trim() || '';

    state.currentConfig.shiftReport = {
      enabled,
      groupName,
      mentions,
      schedules: localSchedules,
      forecasts: localForecasts,
      dynamicMode: readDynamicModeFromDom()
    };

    const res = await ipcRenderer.invoke('save-config', state.currentConfig);
    if (res && res.config) state.currentConfig = res.config;

    if (!silent) {
      refreshDynamicStatus({ ipcRenderer, getSelectedPolos, escapeHtml, forceRefresh: false });
      const btn = document.getElementById('btnSaveShiftReport');
      if (btn) {
        const orig = btn.innerHTML;
        btn.innerHTML = `${icon('check', 14)} Salvo!`;
        setTimeout(() => { btn.innerHTML = orig; }, 1800);
      }
    }
  }

  async function runPreviewForSlot(idx) {
    await saveShiftReportConfig(true);
    const sched = localSchedules[idx];
    const statusEl = document.getElementById('shiftPreviewStatus');
    const outEl = document.getElementById('shiftPreviewOutput');
    const imgsEl = document.getElementById('shiftPreviewImages');
    if (statusEl) statusEl.innerHTML = `<span class="heading-with-icon">${icon('loader', 13, 'spin')} Calculando equipes em turno e gerando imagem...</span>`;
    if (imgsEl) { imgsEl.style.display = 'none'; imgsEl.innerHTML = ''; }
    if (outEl) { outEl.style.display = 'block'; outEl.textContent = 'Carregando dados em tempo real...'; }

    const res = await ipcRenderer.invoke('shift-report-preview', { schedule: sched, polos: getSelectedPolos() });
    if (!res || !res.ok) {
      if (statusEl) statusEl.innerHTML = `<span class="heading-with-icon" style="color:#fda4af;">${icon('xCircle', 13)} Erro: ${escapeHtml((res && res.error) || 'falha ao gerar prévia')}</span>`;
      if (outEl) outEl.textContent = (res && res.error) || 'Erro desconhecido';
      return;
    }

    const reports = res.reports || [];
    const withImages = reports.filter((r) => r && r.imageDataUrl);
    if (imgsEl && withImages.length > 0) {
      imgsEl.innerHTML = withImages.map((r) => `
        <div style="background: rgba(15,23,42,0.5); border: 1px solid var(--border); border-radius: 10px; padding: 10px;">
          <img src="${r.imageDataUrl}" alt="Tabela Equipes em Turno - Polo ${escapeHtml(r.polo || '')}" style="display: block; width: 100%; max-width: 720px; height: auto; border-radius: 8px;" />
        </div>
      `).join('');
      imgsEl.style.display = 'flex';
    }

    const texts = reports
      .map((r) => (r.imageDataUrl ? (r.captionText || '') : r.messageText))
      .filter(Boolean)
      .join('\n\n════════════════════════════\n\n');
    if (statusEl) statusEl.innerHTML = `<span class="heading-with-icon" style="color:#6ee7b7;">${icon('checkCircle', 13)} Prévia gerada (${reports.length} polo(s)${withImages.length > 0 ? ' • imagem PNG pronta' : ''})</span>`;
    if (outEl) {
      if (texts) {
        outEl.style.display = 'block';
        outEl.textContent = texts;
      } else if (withImages.length > 0) {
        outEl.style.display = 'none';
      } else {
        outEl.style.display = 'block';
        outEl.textContent = 'Nenhum polo encontrado.';
      }
    }
    await refreshAuditLog();
  }

  function formatAuditTeamChip(item, showType = false) {
    const typeLabel = showType && item.tipo ? ` <span style="color:#fbbf24;">(${escapeHtml(item.tipo)})</span>` : '';
    const ordersStr = Array.isArray(item.orders) && item.orders.length > 0
      ? ` <span style="color:#94a3b8;">[${item.orders.map((o) => escapeHtml(o)).join(', ')}]</span>`
      : ' <span style="color:#64748b;">[sem ordem]</span>';
    return `<span style="display:inline-block; background:rgba(30,41,59,0.85); border:1px solid var(--border); border-radius:6px; padding:2px 7px; margin:2px 4px 2px 0; font-size:11.5px; user-select:text; -webkit-user-select:text; cursor:text;"><strong>${escapeHtml(item.team)}</strong>${typeLabel}${ordersStr}</span>`;
  }

  function buildAuditPlainText(entry) {
    const lines = [`[${entry.mode || 'LOG'}] Polo ${entry.polo} — ${entry.scheduleLabel} | ${entry.generatedAtLabel || ''} ${entry.status ? `(${entry.status})` : ''}`];
    if (Array.isArray(entry.excluded) && entry.excluded.length > 0) {
      lines.push(`Desconsideradas da Emergência: ${entry.excluded.join(' | ')}`);
    }
    const fmt = (arr, showType = false) => arr.length === 0
      ? '—'
      : arr.map((it) => `${it.team}${showType && it.tipo ? ` (${it.tipo})` : ''} [${(it.orders && it.orders.length > 0) ? it.orders.join(', ') : 'sem ordem'}]`).join(', ');
    for (const b of (entry.bases || [])) {
      const ep = b.emgPropria || [];
      const et = b.emgParceira || [];
      const ex = b.extras || [];
      lines.push(`\n${b.baseName} (Total: ${ep.length + et.length + ex.length} | Emg. Próp: ${ep.length} | Emg. Parc: ${et.length} | Extras: ${ex.length})`);
      lines.push(`  Emg. Próp. (${ep.length}): ${fmt(ep)}`);
      lines.push(`  Emg. Parc. (${et.length}): ${fmt(et)}`);
      lines.push(`  Extras (${ex.length}): ${fmt(ex, true)}`);
    }
    return lines.join('\n');
  }

  function renderAuditEntries(entries) {
    const box = document.getElementById('shiftAuditLogContainer');
    if (!box) return;
    if (!Array.isArray(entries) || entries.length === 0) {
      box.innerHTML = '<div class="sub-hint">Nenhum envio ou prévia registrada nesta sessão ainda.</div>';
      return;
    }

    box.innerHTML = entries.map((entry, idx) => {
      const badgeColor = entry.mode === 'ENVIO' ? '#10b981' : '#38bdf8';
      const excludedHtml = Array.isArray(entry.excluded) && entry.excluded.length > 0
        ? `<div style="margin-top:6px; padding:6px 8px; border-radius:6px; background:rgba(239,68,68,0.12); border:1px solid rgba(239,68,68,0.35); font-size:11.5px; color:#fca5a5;">
             <strong class="heading-with-icon">${icon('ban', 13)} Desconsideradas da Emergência:</strong> ${entry.excluded.map((x) => escapeHtml(x)).join(' • ')}
           </div>`
        : '';

      const basesHtml = (entry.bases || []).map((b) => {
        const epCount = (b.emgPropria || []).length;
        const etCount = (b.emgParceira || []).length;
        const exCount = (b.extras || []).length;
        return `
          <div style="margin-top:8px; padding:8px 10px; border-radius:8px; background:rgba(15,23,42,0.55); border:1px solid var(--border);">
            <div style="font-weight:700; font-size:12.5px; margin-bottom:5px; color:#e2e8f0;" class="heading-with-icon">
              ${icon('mapPin', 13)} ${escapeHtml(b.baseName)} <span style="font-weight:500; color:#94a3b8;">(Total: ${epCount + etCount + exCount} | Emg. Próp: ${epCount} | Emg. Parc: ${etCount} | Extras: ${exCount})</span>
            </div>
            <div style="font-size:11.5px; margin-bottom:3px;">
              <span style="color:#34d399; font-weight:700;">Emg. Próp. (${epCount}):</span>
              ${epCount > 0 ? b.emgPropria.map((it) => formatAuditTeamChip(it)).join('') : '<span class="sub-hint">—</span>'}
            </div>
            <div style="font-size:11.5px; margin-bottom:3px;">
              <span style="color:#60a5fa; font-weight:700;">Emg. Parc. (${etCount}):</span>
              ${etCount > 0 ? b.emgParceira.map((it) => formatAuditTeamChip(it)).join('') : '<span class="sub-hint">—</span>'}
            </div>
            <div style="font-size:11.5px;">
              <span style="color:#fbbf24; font-weight:700;">Extras (${exCount}):</span>
              ${exCount > 0 ? b.extras.map((it) => formatAuditTeamChip(it, true)).join('') : '<span class="sub-hint">—</span>'}
            </div>
          </div>
        `;
      }).join('');

      return `
        <details ${idx === 0 ? 'open' : ''} style="background: var(--bg-panel, #0f172a); border: 1px solid var(--border); border-radius: 10px; padding: 10px 12px; user-select: text; -webkit-user-select: text;">
          <summary style="cursor:pointer; display:flex; align-items:center; justify-content:space-between; gap:8px; font-size:12.5px; font-weight:700;">
            <span>
              <span style="display:inline-block; padding:2px 8px; border-radius:999px; font-size:10.5px; background:${badgeColor}22; color:${badgeColor}; border:1px solid ${badgeColor}66; margin-right:6px;">${escapeHtml(entry.mode || 'LOG')}</span>
              Polo ${escapeHtml(entry.polo)} — ${escapeHtml(entry.scheduleLabel)}
            </span>
            <span style="display:flex; align-items:center; gap:8px;">
              <span class="sub-hint">${escapeHtml(entry.generatedAtLabel || '')} ${entry.status ? `• ${escapeHtml(entry.status)}` : ''}</span>
              <button type="button" class="btn-secondary btn-sm btn-copy-shift-audit" data-audit-idx="${idx}" style="padding:3px 9px; font-size:11px;">${icon('copy', 12)} Copiar</button>
            </span>
          </summary>
          <div style="user-select: text; -webkit-user-select: text; cursor: text;">
            ${excludedHtml}
            ${basesHtml}
          </div>
        </details>
      `;
    }).join('');

    box.querySelectorAll('.btn-copy-shift-audit').forEach((btn) => {
      btn.addEventListener('click', async (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const entry = entries[Number(btn.dataset.auditIdx)];
        if (!entry) return;
        const text = buildAuditPlainText(entry);
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(text);
          } else {
            const ta = document.createElement('textarea');
            ta.value = text;
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            document.body.removeChild(ta);
          }
          const orig = btn.innerHTML;
          btn.innerHTML = `${icon('check', 12)} Copiado!`;
          setTimeout(() => { btn.innerHTML = orig; }, 1600);
        } catch (_) {}
      });
    });
  }

  async function refreshAuditLog() {
    try {
      const res = await ipcRenderer.invoke('shift-report-audit-log');
      if (res && res.ok) renderAuditEntries(res.entries || []);
    } catch (_) {}
  }

  async function runSendNowForSlot(idx, btn) {
    await saveShiftReportConfig(true);
    const sched = localSchedules[idx];
    const orig = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = `${icon('loader', 14, 'spin')} Enviando`;
    try {
      const res = await ipcRenderer.invoke('shift-report-send-now', { schedule: sched, polos: getSelectedPolos() });
      const statusEl = document.getElementById('shiftPreviewStatus');
      if (res && res.ok) {
        if (statusEl) statusEl.innerHTML = `<span class="heading-with-icon" style="color:#6ee7b7;">${icon('checkCircle', 13)} Enviado com sucesso para ${res.results.length} polo(s)!</span>`;
      } else {
        const err = (res && res.error) || (res?.results?.find((r) => !r.ok)?.error) || 'Falha no envio';
        if (statusEl) statusEl.innerHTML = `<span class="heading-with-icon" style="color:#fcd34d;">${icon('alert', 13)} ${escapeHtml(err)}</span>`;
      }
    } finally {
      btn.disabled = false;
      btn.innerHTML = orig;
      await refreshAuditLog();
    }
  }

  function bindStaticEvents() {
    document.getElementById('btnSaveShiftReport')?.addEventListener('click', () => saveShiftReportConfig(false));
    document.getElementById('btnRefreshShiftAuditLog')?.addEventListener('click', () => refreshAuditLog());
    bindDynamicSectionEvents({ ipcRenderer, getSelectedPolos, saveShiftReportConfig, refreshAuditLog, escapeHtml });

    document.getElementById('btnAddShiftSlot')?.addEventListener('click', () => {
      collectSchedulesFromDom();
      const nextNum = localSchedules.length + 1;
      localSchedules.push({
        id: `slot_${Date.now()}`,
        label: `Envio ${nextNum}`,
        time: '12:00',
        includeForecast: false,
        forecastShift: ''
      });
      renderSchedulesTable();
    });

    document.getElementById('inputShiftCount')?.addEventListener('change', (e) => {
      collectSchedulesFromDom();
      const target = Math.max(1, Math.min(10, parseInt(e.target.value || '1', 10) || 1));
      while (localSchedules.length < target) {
        localSchedules.push({
          id: `slot_${Date.now()}_${localSchedules.length}`,
          label: `Envio ${localSchedules.length + 1}`,
          time: '12:00',
          includeForecast: false,
          forecastShift: ''
        });
      }
      if (localSchedules.length > target) {
        localSchedules = localSchedules.slice(0, target);
      }
      renderSchedulesTable();
    });

    ['chkPoloAtlantico', 'chkPoloDecen', 'chkPoloDnort'].forEach((id) => {
      document.getElementById(id)?.addEventListener('change', () => {
        collectForecastsFromDom();
        renderForecastsTable();
      });
    });

    document.addEventListener('rule-panel-opened', (ev) => {
      if (ev && ev.detail && ev.detail.panel === 'shiftReport') {
        refreshDynamicStatus({ ipcRenderer, getSelectedPolos, escapeHtml, forceRefresh: false });
      }
    });
  }

  function populate(config) {
    ensureShell();
    const sr = (config && config.shiftReport) || {};
    const chk = document.getElementById('chkShiftReportEnabled');
    const grp = document.getElementById('inputShiftReportGroup');
    const men = document.getElementById('inputShiftReportMentions');
    if (chk) chk.checked = Boolean(sr.enabled);
    if (grp) grp.value = sr.groupName || '';
    if (men) men.value = sr.mentions || '';

    localSchedules = Array.isArray(sr.schedules) && sr.schedules.length > 0
      ? sr.schedules.map((s) => ({ ...s }))
      : getDefaultSchedules();
    localForecasts = sr.forecasts ? JSON.parse(JSON.stringify(sr.forecasts)) : {};
    populateDynamicModeDom(sr.dynamicMode);

    renderSchedulesTable();
    renderForecastsTable();
    refreshAuditLog();
    refreshDynamicStatus({ ipcRenderer, getSelectedPolos, escapeHtml, forceRefresh: false });
    isRendered = true;
  }

  return {
    populate,
    refreshForecastBases: () => {
      if (!isRendered) return;
      collectForecastsFromDom();
      renderForecastsTable();
    }
  };
}

module.exports = { initShiftReportPanel };
