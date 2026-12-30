const { icon } = require('./uiIcons');

function initCriticalPanel({ ipcRenderer, state, escapeHtml }) {
  const criticalDraftMessages = new Map();

  function getCombinedCriticalList() {
    const map = new Map();
    for (const item of (state.currentCriticalIncidences || [])) {
      map.set(String(item.ordem), item);
    }
    for (const item of (state.onDemandCriticalIncidences || [])) {
      if (!map.has(String(item.ordem))) {
        map.set(String(item.ordem), item);
      }
    }
    return [...map.values()];
  }

  function renderCriticalIncidences() {
    const container = document.getElementById('criticalCardsContainer');
    const countBadge = document.getElementById('criticalListCount');
    const navBadge = document.getElementById('navCriticalBadge');
    if (!container) return;

    const activeEl = document.activeElement;
    if (activeEl && activeEl.classList && activeEl.classList.contains('crit-textarea')) return;

    const list = getCombinedCriticalList();
    if (countBadge) countBadge.textContent = `${list.length} incidência(s)`;
    if (navBadge) {
      navBadge.textContent = String(list.length);
      navBadge.style.background = list.length > 0 ? 'rgba(239, 68, 68, 0.25)' : '';
      navBadge.style.color = list.length > 0 ? '#fca5a5' : '';
    }

    if (list.length === 0) {
      container.innerHTML = '<div class="empty-state">Nenhuma incidência crítica ativa no momento (ou execute uma varredura / consulta SDE acima).</div>';
      return;
    }

    container.innerHTML = list.map((item) => {
      const ordKey = String(item.ordem);
      const msgDraft = criticalDraftMessages.has(ordKey) ? criticalDraftMessages.get(ordKey) : (item.messageText || '');
      const sa = item.sdeAnalysis || {};

      const teamsHtml = (item.teamAudits && item.teamAudits.length > 0)
        ? item.teamAudits.map((t) => {
            const exceeded = (t.exceededStages || []).map((s) => `<span style="color:#fda4af;font-weight:700;">${icon('alert', 12)} ${escapeHtml(s.label)}: ${escapeHtml(s.formatted)} (&gt;2h)</span>`).join(' | ');
            return `<li><strong>${escapeHtml(t.equipe)}</strong> (${escapeHtml(t.eqStatus)}): Atrib <code>${escapeHtml(t.acionada)}</code> | Desl <code>${escapeHtml(t.emDeslocamento)}</code> | Local <code>${escapeHtml(t.noLocal)}</code> | Lib <code>${escapeHtml(t.liberada)}</code> ${exceeded ? `<br>${exceeded}` : ''}</li>`;
          }).join('')
        : '<li>Sem deslocamentos registrados no EquipesBrCE.</li>';

      const manobrasHtml = (sa.hasManeuvers && Array.isArray(sa.realWindows) && sa.realWindows.length > 0)
        ? sa.realWindows.map((w) => {
            const isMax = sa.maxChiWindow && w.startTimestamp === sa.maxChiWindow.startTimestamp && sa.realWindows.length > 1;
            const badge = isMax ? `<strong style="color:#fbbf24;">${icon('flame', 12)} Maior CHI:</strong>` : '•';
            const elems = (w.elementos && w.elementos.length > 0) ? w.elementos.slice(0, 2).join(', ') : (w.triggerSubestLinha || '-');
            return `<li>${badge} <code>${escapeHtml(w.startShortTime)} &rarr; ${escapeHtml(w.endShortTime)}</code> (${escapeHtml(w.durationFormatted)}): <strong>${w.clientes} clts</strong> | <strong>${Math.round(w.chi)} CHI</strong> <span style="color:#94a3b8;">[${escapeHtml(elems)}]</span></li>`;
          }).join('')
        : '<li>Sem manobras extraídas do SDE para esta referência.</li>';

      const statusBadge = item.sentInCooldown
        ? `<span class="crit-pill ok">${icon('checkCircle', 12)} Coleta Já Enviada</span>`
        : `<span class="crit-pill warn">${icon('clock', 12)} Aguardando Envio</span>`;

      const virouBadge = item.virouDia ? `<span class="crit-pill danger">${icon('moon', 12)} Virou o Dia</span>` : '';
      const sdeBadge = item.isOnDemandSde ? `<span class="crit-pill info">${icon('search', 12)} Consulta SDE</span>` : '';

      return `
        <div class="critical-inc-card ${item.sentInCooldown ? 'sent' : ''}" id="critCard_${escapeHtml(ordKey)}">
          <div class="critical-card-top">
            <div class="critical-card-title">
              <h4>INCIDÊNCIA ${escapeHtml(ordKey)} — ${escapeHtml(item.base || 'N/D')} / ${escapeHtml(item.conjunto || '-')}</h4>
              <div class="critical-pills-row">
                <span class="crit-pill danger">${icon('zap', 12)} CHI: ${Number(item.chi || 0).toLocaleString('pt-BR')}</span>
                <span class="crit-pill warn">${icon('users', 12)} Clientes: ${item.clientes} (FEC &ge; 3m: ${item.fecClients || item.clientes})</span>
                <span class="crit-pill info">${icon('clock', 12)} Duração: ${escapeHtml(item.duracao || '-')}</span>
                ${virouBadge}
                ${sdeBadge}
              </div>
            </div>
            <div>${statusBadge}</div>
          </div>

          <div class="critical-card-body">
            <div class="critical-summary-col">
              <div class="crit-box">
                <div class="crit-box-title heading-with-icon">${icon('truck', 13)} Auditoria de Equipes &amp; Gaps (Régua 2h)</div>
                <ul class="crit-list">
                  ${teamsHtml}
                  <li style="margin-top:4px; color:#fda4af;"><strong>Pós-Liberação 1ª Equipe:</strong> ${escapeHtml(item.postReleaseNowFormatted || '-')} ${item.hasSecondTeam ? '(Com 2º recurso)' : '(Sem 2º recurso)'}</li>
                </ul>
              </div>

              <div class="crit-box">
                <div class="crit-box-title heading-with-icon">${icon('zap', 13)} Manobras SDE &amp; Regra ANEEL 3 Min (${sa.totalManobras || 0} manobras)</div>
                <ul class="crit-list">
                  ${sa.savedWithin3MinClients > 0 ? `<li style="color:#6ee7b7;">${icon('check', 12)} <strong>${sa.savedWithin3MinClients} clts</strong> normalizados em &lt; 3 min (Isentos ANEEL | Pico bruto: ${sa.initialPeakClients})</li>` : ''}
                  ${manobrasHtml}
                </ul>
              </div>

              <div class="crit-box">
                <div class="crit-box-title heading-with-icon">${icon('fileText', 13)} Observação (Openview / SDE)</div>
                <div style="color:#cbd5e1; line-height:1.45; max-height:95px; overflow-y:auto;">${escapeHtml(item.observacao || '-')}</div>
              </div>
            </div>

            <div class="crit-preview-col">
              <div style="display:flex; justify-content:space-between; align-items:center;">
                <label class="field-label heading-with-icon" style="margin:0;">${icon('eye', 13)} Prévia da Mensagem de Coleta de Informações (Editável antes de enviar)</label>
                <button type="button" class="btn-secondary btn-sm" onclick="resetCriticalDraft('${escapeHtml(ordKey)}')">${icon('rotateCcw', 12)} Restaurar Padrão</button>
              </div>
              <textarea class="crit-textarea" id="critMsg_${escapeHtml(ordKey)}" oninput="onCriticalDraftEdit('${escapeHtml(ordKey)}', this.value)">${escapeHtml(msgDraft)}</textarea>

              <div class="critical-card-actions">
                <span class="sub-hint" id="critSendFeedback_${escapeHtml(ordKey)}">
                  Destino: <strong>${escapeHtml((document.getElementById('inputCriticalGroups')?.value || (item.target && item.target.groupNames ? item.target.groupNames.join(', ') : '') || 'Grupo Padrão').trim())}</strong>
                </span>
                <button type="button" class="btn-send-inquiry heading-with-icon" id="btnSendCrit_${escapeHtml(ordKey)}" onclick="sendCriticalInquiry('${escapeHtml(ordKey)}')">
                  ${icon('send', 14)} Enviar Mensagem de Coleta de Informações
                </button>
              </div>
            </div>
          </div>
        </div>
      `;
    }).join('');
  }

  const viewCritical = document.getElementById('view-critical');
  if (viewCritical) {
    viewCritical.addEventListener('input', (e) => {
      if (e.target && (e.target.id === 'inputCriticalGroups' || e.target.id === 'inputCriticalMentions')) {
        state.userHasUnsavedEdits = true;
      }
    });
  }

  const btnSaveCriticalConfig = document.getElementById('btnSaveCriticalConfig');
  if (btnSaveCriticalConfig) {
    btnSaveCriticalConfig.addEventListener('click', async () => {
      const autoSend = Boolean(document.getElementById('chkCriticalAutoSend')?.checked);
      const groupName = (document.getElementById('inputCriticalGroups')?.value || '').trim();
      const mentions = (document.getElementById('inputCriticalMentions')?.value || '').trim();

      state.currentConfig.whatsapp = state.currentConfig.whatsapp || {};
      state.currentConfig.whatsapp.criticalInquiry = { autoSend, groupName, mentions };

      await ipcRenderer.invoke('save-config', state.currentConfig);
      state.userHasUnsavedEdits = false;
      const orig = btnSaveCriticalConfig.innerHTML;
      btnSaveCriticalConfig.innerHTML = `${icon('check', 14)} Salvo!`;
      setTimeout(() => { btnSaveCriticalConfig.innerHTML = orig; }, 2000);
    });
  }

  const chkCriticalAutoSend = document.getElementById('chkCriticalAutoSend');
  if (chkCriticalAutoSend) {
    chkCriticalAutoSend.addEventListener('change', async (e) => {
      state.currentConfig.whatsapp = state.currentConfig.whatsapp || {};
      state.currentConfig.whatsapp.criticalInquiry = state.currentConfig.whatsapp.criticalInquiry || {};
      state.currentConfig.whatsapp.criticalInquiry.autoSend = e.target.checked;
      await ipcRenderer.invoke('save-config', state.currentConfig);
    });
  }

  const btnInspectSde = document.getElementById('btnInspectSde');
  if (btnInspectSde) {
    btnInspectSde.addEventListener('click', async () => {
      const refVal = (document.getElementById('inputInspectSdeRef')?.value || '').trim();
      if (!refVal) {
        alert('Digite o número da incidência ou referência SDE (ex: 0042553079 ou BA02521204).');
        return;
      }
      const orig = btnInspectSde.innerHTML;
      btnInspectSde.innerHTML = `${icon('loader', 14, 'spin')} Extraindo do SDE...`;
      btnInspectSde.disabled = true;
      try {
        const entry = await ipcRenderer.invoke('inspect-sde-incidence', refVal);
        if (entry) {
          const idx = state.onDemandCriticalIncidences.findIndex((x) => String(x.ordem) === String(entry.ordem));
          if (idx >= 0) state.onDemandCriticalIncidences[idx] = entry;
          else state.onDemandCriticalIncidences.unshift(entry);
          criticalDraftMessages.set(String(entry.ordem), entry.messageText);
          renderCriticalIncidences();
        }
      } catch (err) {
        alert(`Falha ao consultar incidência no SDE: ${err.message}`);
      } finally {
        btnInspectSde.innerHTML = orig;
        btnInspectSde.disabled = false;
      }
    });
  }

  window.onCriticalDraftEdit = (ordem, val) => {
    criticalDraftMessages.set(String(ordem), val);
  };

  window.resetCriticalDraft = (ordem) => {
    const item = getCombinedCriticalList().find((x) => String(x.ordem) === String(ordem));
    criticalDraftMessages.delete(String(ordem));
    const ta = document.getElementById(`critMsg_${ordem}`);
    if (ta && item) ta.value = item.messageText || '';
  };

  window.sendCriticalInquiry = async (ordem) => {
    const item = getCombinedCriticalList().find((x) => String(x.ordem) === String(ordem));
    if (!item) return;

    const ta = document.getElementById(`critMsg_${ordem}`);
    const customMessage = ta ? ta.value.trim() : item.messageText;
    const groupName = (document.getElementById('inputCriticalGroups')?.value || '').trim();
    const mentions = (document.getElementById('inputCriticalMentions')?.value || '').trim();

    const btn = document.getElementById(`btnSendCrit_${ordem}`);
    const fb = document.getElementById(`critSendFeedback_${ordem}`);
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = `${icon('loader', 14, 'spin')} Enviando via WhatsApp...`;
    }

    try {
      const res = await ipcRenderer.invoke('send-critical-inquiry', {
        ordem,
        customMessage,
        groupName: groupName || undefined,
        mentions: mentions || undefined,
        entrySnapshot: item
      });
      item.sentInCooldown = true;
      if (fb) fb.innerHTML = `<span class="heading-with-icon" style="color:#6ee7b7; font-weight:700;">${icon('checkCircle', 13)} Enviado com sucesso para [${escapeHtml((res.sentGroups || []).join(', '))}]!</span>`;
      if (btn) btn.innerHTML = `${icon('checkCircle', 14)} Mensagem de Coleta Enviada!`;
      setTimeout(() => {
        if (btn) {
          btn.disabled = false;
          btn.innerHTML = `${icon('send', 14)} Reenviar Mensagem de Coleta de Informações`;
        }
        renderCriticalIncidences();
      }, 2500);
    } catch (err) {
      alert(`Erro ao enviar mensagem de coleta de informações: ${err.message}`);
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = `${icon('send', 14)} Enviar Mensagem de Coleta de Informações`;
      }
    }
  };

  return { renderCriticalIncidences };
}

module.exports = { initCriticalPanel };
