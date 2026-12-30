/**
 * shiftDynamicSection
 *
 * Renderiza e gerencia a seção de envio dinâmico (contingência 3h/1h por índice global)
 * no painel da Regra 9 (Equipes em Turno).
 */

const { icon } = require('./uiIcons');

function buildDynamicModeHtml() {
  return `
    <div style="border-top: 1px solid var(--border); padding-top: 14px; margin-bottom: 16px;">
      <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 10px;">
        <div>
          <h4 class="heading-with-icon" style="margin: 0 0 2px 0;">${icon('zap', 15)} Envio Dinâmico por Índice Global (Contingência)</h4>
          <span class="sub-hint">Índice Global = Incidências ativas sem data fim ÷ Total de equipes em turno (Emergenciais + Extras), somando todos os polos monitorados. Durante a contingência, os horários programados fixos são desativados automaticamente e voltam ao normal ao encerrar.</span>
        </div>
        <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap;">
          <button type="button" class="btn-secondary" id="btnRefreshShiftDynamic">${icon('refresh', 14)} Calcular Índice Agora</button>
          <div id="shiftDynInfinitySend" class="infinity-send-btn" data-side="test" role="group" aria-label="Disparar envio dinâmico (Teste ou Principal)">
            <svg class="infinity-send-svg" viewBox="0 0 80 34" aria-hidden="true">
              <defs>
                <linearGradient id="infGradTest" x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stop-color="#2563eb" />
                  <stop offset="100%" stop-color="#0ea5e9" />
                </linearGradient>
                <linearGradient id="infGradMain" x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stop-color="#059669" />
                  <stop offset="100%" stop-color="#10b981" />
                </linearGradient>
              </defs>
              <path class="infinity-fill-left" d="M 40 17 C 34 8, 27 2.5, 18.5 2.5 C 9.5 2.5, 3 8.8, 3 17 C 3 25.2, 9.5 31.5, 18.5 31.5 C 27 31.5, 34 26, 40 17 Z" />
              <path class="infinity-fill-right" d="M 40 17 C 46 8, 53 2.5, 61.5 2.5 C 70.5 2.5, 77 8.8, 77 17 C 77 25.2, 70.5 31.5, 61.5 31.5 C 53 31.5, 46 26, 40 17 Z" />
              <path class="infinity-send-track" d="M 40 17 C 34 8, 27 2.5, 18.5 2.5 C 9.5 2.5, 3 8.8, 3 17 C 3 25.2, 9.5 31.5, 18.5 31.5 C 27 31.5, 34 26, 40 17 C 46 8, 53 2.5, 61.5 2.5 C 70.5 2.5, 77 8.8, 77 17 C 77 25.2, 70.5 31.5, 61.5 31.5 C 53 31.5, 46 26, 40 17 Z" />
              <path class="infinity-send-loop" d="M 40 17 C 34 8, 27 2.5, 18.5 2.5 C 9.5 2.5, 3 8.8, 3 17 C 3 25.2, 9.5 31.5, 18.5 31.5 C 27 31.5, 34 26, 40 17 C 46 8, 53 2.5, 61.5 2.5 C 70.5 2.5, 77 8.8, 77 17 C 77 25.2, 70.5 31.5, 61.5 31.5 C 53 31.5, 46 26, 40 17 Z" />
            </svg>
            <button type="button" class="infinity-send-half" data-target="test" title="Testar envio dinâmico no Grupo de Teste" aria-label="Testar envio no Grupo de Teste">${icon('flask', 13)}</button>
            <button type="button" class="infinity-send-half" data-target="main" title="Enviar agora no Grupo Principal (valendo)" aria-label="Enviar agora no Grupo Principal">${icon('send', 13)}</button>
          </div>
        </div>
      </div>

      <div style="margin-bottom: 10px;">
        <label class="toggle-control">
          <input type="checkbox" id="chkShiftDynamicEnabled" checked />
          <span>Ativar disparos extras automáticos quando o índice global ultrapassar os limites</span>
        </label>
      </div>

      <div class="form-row" style="gap: 12px; margin-bottom: 10px;">
        <div style="flex: 1;">
          <label class="field-label" for="inputShiftDynThreshold3h">Acima de (envio a cada 3h)</label>
          <input type="number" id="inputShiftDynThreshold3h" class="form-input" step="0.1" min="0.1" max="50" value="4.0" />
        </div>
        <div style="flex: 1;">
          <label class="field-label" for="inputShiftDynThreshold1h">A partir de (envio a cada 1h)</label>
          <input type="number" id="inputShiftDynThreshold1h" class="form-input" step="0.1" min="0.1" max="50" value="5.0" />
        </div>
      </div>

      <div id="shiftDynamicStatusBox" style="background: var(--bg-panel, #0f172a); border: 1px solid var(--border); border-radius: 8px; padding: 10px 12px; font-size: 12px;">
        <span class="sub-hint">Clique em "Calcular Índice Agora" para consultar o índice global em tempo real.</span>
      </div>
    </div>
  `;
}

function readDynamicModeFromDom() {
  const enabled = document.getElementById('chkShiftDynamicEnabled')?.checked !== false;
  const t3 = parseFloat(document.getElementById('inputShiftDynThreshold3h')?.value || '4.0');
  const t1 = parseFloat(document.getElementById('inputShiftDynThreshold1h')?.value || '5.0');
  return {
    enabled,
    threshold3h: Number.isFinite(t3) && t3 > 0 ? t3 : 4.0,
    threshold1h: Number.isFinite(t1) && t1 > 0 ? t1 : 5.0
  };
}

function populateDynamicModeDom(dynamicMode) {
  const dyn = (dynamicMode && typeof dynamicMode === 'object') ? dynamicMode : {};
  const chk = document.getElementById('chkShiftDynamicEnabled');
  const in3 = document.getElementById('inputShiftDynThreshold3h');
  const in1 = document.getElementById('inputShiftDynThreshold1h');
  if (chk) chk.checked = dyn.enabled !== false;
  if (in3) in3.value = String(Number.isFinite(Number(dyn.threshold3h)) ? dyn.threshold3h : 4.0);
  if (in1) in1.value = String(Number.isFinite(Number(dyn.threshold1h)) ? dyn.threshold1h : 5.0);
}

function renderSchedulesContingencyState(status, escapeHtml) {
  const banner = document.getElementById('shiftSchedulesContingencyBanner');
  const badge = document.getElementById('shiftSchedulesContingencyBadge');
  const tableWrap = document.getElementById('shiftSchedulesTableWrap');

  const paused = Boolean(status && (status.fixedSchedulesPaused || status.mode === 'every_3h' || status.mode === 'every_1h'));
  if (!paused) {
    if (banner) {
      banner.style.display = 'none';
      banner.innerHTML = '';
    }
    if (badge) {
      badge.style.display = 'none';
      badge.innerHTML = '';
    }
    if (tableWrap) {
      tableWrap.style.opacity = '';
      tableWrap.style.borderColor = '';
    }
    return;
  }

  const color = status.mode === 'every_1h' ? '#ef4444' : '#f59e0b';
  const ratioStr = Number(status.ratio || 0).toFixed(2).replace('.', ',');
  const modeLabel = escapeHtml(status.modeLabel || 'Contingência');

  if (badge) {
    badge.style.display = 'inline-flex';
    badge.innerHTML = `
      <span style="display:inline-flex; align-items:center; gap:4px; padding:2px 8px; border-radius:999px; font-size:11px; font-weight:700; background:${color}22; color:${color}; border:1px solid ${color}66; margin-left:8px;">
        ${icon('pauseCircle', 12)} Desativado (Contingência)
      </span>
    `;
  }

  if (banner) {
    banner.style.display = 'flex';
    banner.style.alignItems = 'flex-start';
    banner.style.gap = '10px';
    banner.style.padding = '10px 12px';
    banner.style.borderRadius = '8px';
    banner.style.background = `${color}18`;
    banner.style.border = `1px solid ${color}66`;
    banner.style.color = color === '#ef4444' ? '#fecaca' : '#fde68a';
    banner.style.fontSize = '12px';
    banner.innerHTML = `
      <span style="flex-shrink:0; margin-top:1px; color:${color};">${icon('pauseCircle', 16)}</span>
      <div>
        <div style="font-weight:700; margin-bottom:2px; color:${color};">
          Horários programados desativados automaticamente — ${modeLabel}
        </div>
        <div>
          Por conta da contingência ativa (Índice Global <strong>${ratioStr}</strong>), os disparos automáticos nos horários abaixo estão temporariamente desativados. Assim que sair da contingência, a programação normal volta automaticamente.
        </div>
      </div>
    `;
  }

  if (tableWrap) {
    tableWrap.style.opacity = '0.72';
    tableWrap.style.borderColor = `${color}66`;
  }
}

function renderDynamicStatus(status, escapeHtml) {
  renderSchedulesContingencyState(status, escapeHtml);
  const box = document.getElementById('shiftDynamicStatusBox');
  if (!box) return;
  if (!status) {
    box.innerHTML = '<span class="sub-hint">Sem dados de índice calculados ainda.</span>';
    return;
  }

  const badgeColors = {
    every_1h: '#ef4444',
    every_3h: '#f59e0b',
    normal: '#10b981',
    disabled: '#64748b'
  };
  const color = badgeColors[status.mode] || '#38bdf8';
  const ratioStr = Number(status.ratio || 0).toFixed(2).replace('.', ',');
  const poloBreakdown = (status.byPolo || [])
    .map((p) => `${escapeHtml(p.polo)}: ${p.activeIncidences} inc. / ${p.teamsTotal} eq.`)
    .join(' • ');

  const dispatchInfo = [
    status.lastDispatchAtLabel ? `Último envio automático: ${escapeHtml(status.lastDispatchAtLabel)}` : 'Último envio automático: —',
    status.nextDispatchAtLabel ? `Próximo dinâmico: ${escapeHtml(status.nextDispatchAtLabel)}` : ''
  ].filter(Boolean).join(' | ');

  box.innerHTML = `
    <div style="display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:8px; margin-bottom:4px;">
      <span>
        <span style="display:inline-block; padding:2px 8px; border-radius:999px; font-size:11px; font-weight:700; background:${color}22; color:${color}; border:1px solid ${color}66; margin-right:6px;">
          ${escapeHtml(status.modeLabel || status.mode)}
        </span>
        <strong>Índice Global: ${ratioStr}</strong>
        <span class="sub-hint">(${status.totalActiveIncidences} inc. ativas sem data fim ÷ ${status.totalTeamsOnShift} equipes em turno)</span>
      </span>
      <span class="sub-hint">Atualizado: ${escapeHtml(status.evaluatedAtLabel || '')}</span>
    </div>
    ${poloBreakdown ? `<div class="sub-hint" style="margin-bottom:2px;">Polos: ${poloBreakdown}</div>` : ''}
    <div class="sub-hint">${dispatchInfo}</div>
  `;
}

async function refreshDynamicStatus({ ipcRenderer, getSelectedPolos, escapeHtml, forceRefresh = false }) {
  try {
    const res = await ipcRenderer.invoke('shift-report-dynamic-status', {
      polos: getSelectedPolos(),
      forceRefresh: Boolean(forceRefresh)
    });
    if (res && res.ok && res.status) {
      renderDynamicStatus(res.status, escapeHtml);
    }
  } catch (_) {}
}

function bindDynamicSectionEvents({ ipcRenderer, getSelectedPolos, saveShiftReportConfig, refreshAuditLog, escapeHtml }) {
  const btn = document.getElementById('btnRefreshShiftDynamic');
  if (btn) {
    btn.addEventListener('click', async () => {
      const box = document.getElementById('shiftDynamicStatusBox');
      const orig = btn.innerHTML;
      btn.disabled = true;
      btn.innerHTML = `${icon('loader', 14, 'spin')} Calculando...`;
      if (box) box.innerHTML = '<span class="sub-hint">Consultando incidências ativas e equipes em turno...</span>';
      try {
        await saveShiftReportConfig(true);
        const res = await ipcRenderer.invoke('shift-report-dynamic-status', {
          polos: getSelectedPolos(),
          forceRefresh: true
        });
        if (res && res.ok) {
          renderDynamicStatus(res.status, escapeHtml);
        } else if (box) {
          box.innerHTML = `<span class="heading-with-icon" style="color:#fda4af;">${icon('xCircle', 14)} ${escapeHtml((res && res.error) || 'Falha ao calcular índice')}</span>`;
        }
      } finally {
        btn.disabled = false;
        btn.innerHTML = orig;
      }
    });
  }

  const infWrap = document.getElementById('shiftDynInfinitySend');
  if (infWrap) {
    const halves = infWrap.querySelectorAll('.infinity-send-half');
    let isSending = false;

    halves.forEach((halfBtn) => {
      halfBtn.addEventListener('mouseenter', () => {
        if (!isSending) infWrap.dataset.side = halfBtn.dataset.target === 'main' ? 'main' : 'test';
      });

      halfBtn.addEventListener('click', async () => {
        if (isSending) return;
        const targetMode = halfBtn.dataset.target === 'main' ? 'main' : 'test';
        const targetLabel = targetMode === 'main' ? 'Grupo Principal' : 'Grupo de Teste';
        const box = document.getElementById('shiftDynamicStatusBox');
        const origHtml = halfBtn.innerHTML;

        isSending = true;
        infWrap.dataset.side = targetMode;
        infWrap.classList.add('is-sending');
        halves.forEach((h) => { h.disabled = true; });
        halfBtn.innerHTML = `${icon('loader', 13, 'spin')}`;
        if (box) box.innerHTML = `<span class="sub-hint">Gerando a tabela unificada e enviando para o ${targetLabel}...</span>`;

        try {
          await saveShiftReportConfig(true);
          const res = await ipcRenderer.invoke('shift-report-dynamic-test-send', {
            polos: getSelectedPolos(),
            targetMode
          });
          if (res && res.status) {
            renderDynamicStatus(res.status, escapeHtml);
          }
          if (box) {
            const destText = res && res.targetGroup ? ` [${escapeHtml(res.targetGroup)}]` : '';
            const banner = res && res.ok
              ? `<div class="heading-with-icon" style="margin-top:6px; color:#6ee7b7; font-weight:700;">${icon('checkCircle', 13)} Enviado com sucesso para${destText}!</div>`
              : `<div class="heading-with-icon" style="margin-top:6px; color:#fda4af; font-weight:700;">${icon('xCircle', 13)} ${escapeHtml((res && res.error) || 'Falha no envio de teste')}</div>`;
            box.insertAdjacentHTML('beforeend', banner);
          }
        } finally {
          isSending = false;
          infWrap.classList.remove('is-sending');
          halfBtn.innerHTML = origHtml;
          halves.forEach((h) => { h.disabled = false; });
          if (typeof refreshAuditLog === 'function') await refreshAuditLog();
        }
      });
    });
  }
}

module.exports = {
  buildDynamicModeHtml,
  readDynamicModeFromDom,
  populateDynamicModeDom,
  renderSchedulesContingencyState,
  renderDynamicStatus,
  refreshDynamicStatus,
  bindDynamicSectionEvents
};
