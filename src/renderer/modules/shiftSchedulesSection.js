/**
 * shiftSchedulesSection
 *
 * Renderiza e coleta a tabela de "Envios Agendados por Dia" na Regra 9,
 * incluindo o seletor de validade (em dias) e sinalização de expiração.
 */

const { icon } = require('./uiIcons');
const {
  computeValidUntil,
  isScheduleExpired,
  formatDateKeyBr
} = require('../../core/shift/ShiftScheduleValidity');

function buildValidityHintHtml(validUntil, expired, idx) {
  if (!validUntil) return '';
  const brDate = formatDateKeyBr(validUntil);
  if (!brDate) return '';
  if (expired) {
    return `
      <div style="margin-top:4px; font-size:11px; color:#fda4af; display:flex; align-items:center; justify-content:space-between; gap:6px;">
        <span>Expirado (${brDate})</span>
        <button type="button" class="btn-shift-renew" data-idx="${idx}" style="background:none; border:none; color:#38bdf8; cursor:pointer; padding:0; font-size:11px; font-weight:600; text-decoration:underline;">Renovar</button>
      </div>
    `;
  }
  return `<div class="sub-hint" style="margin-top:4px; font-size:11px;">Até ${brDate}</div>`;
}

function parsePositiveDays(raw) {
  const str = String(raw ?? '').trim();
  if (!str) return null;
  const n = parseInt(str, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function collectSchedulesFromDom(fallbackSchedules = []) {
  const rows = document.querySelectorAll('#shiftSchedulesBody tr[data-idx]');
  if (!rows.length) return fallbackSchedules;
  const out = [];
  rows.forEach((tr, i) => {
    const id = tr.dataset.id || `slot_${i + 1}`;
    const label = tr.querySelector('.shift-label-input')?.value.trim() || `Envio ${i + 1}`;
    const time = tr.querySelector('.shift-time-input')?.value.trim() || '10:00';
    const forecastVal = tr.querySelector('.shift-forecast-select')?.value || '';
    const validityDays = parsePositiveDays(tr.querySelector('.shift-validity-input')?.value);
    const existingUntil = String(tr.dataset.validUntil || '').trim();
    const validUntil = validityDays
      ? (existingUntil || computeValidUntil(validityDays))
      : '';

    out.push({
      id,
      label,
      time,
      includeForecast: Boolean(forecastVal),
      forecastShift: forecastVal,
      validityDays,
      validUntil
    });
  });
  return out;
}

function renderSchedulesTable({
  schedules,
  escapeHtml,
  onSyncFromDom,
  onDelete,
  onPreview,
  onSend,
  onChangeValidity,
  onRenew
}) {
  const tbody = document.getElementById('shiftSchedulesBody');
  const countInp = document.getElementById('inputShiftCount');
  if (!tbody) return;
  if (countInp) countInp.value = String(schedules.length);

  if (schedules.length === 0) {
    tbody.innerHTML = '<tr><td colspan="5" class="empty-state">Nenhum horário configurado. Clique em "+ Horário".</td></tr>';
    return;
  }

  tbody.innerHTML = schedules.map((s, idx) => {
    const fcVal = s.includeForecast && s.forecastShift ? String(s.forecastShift).toUpperCase() : '';
    const validUntil = String(s.validUntil || '').trim();
    const expired = isScheduleExpired(s);
    const rowStyle = expired ? ' style="opacity:0.65; background:rgba(239,68,68,0.06);"' : '';

    return `
      <tr data-idx="${idx}" data-id="${escapeHtml(s.id || `slot_${idx + 1}`)}" data-valid-until="${escapeHtml(validUntil)}"${rowStyle}>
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
          <div style="display:flex; align-items:center; gap:5px;">
            <input type="number" min="1" max="3650" step="1" class="form-input shift-validity-input" data-idx="${idx}" value="${s.validityDays && Number(s.validityDays) > 0 ? Number(s.validityDays) : ''}" placeholder="Sem limite" title="Quantidade de dias de validade (deixe vazio para permanente)" style="width:92px;" />
            <span class="sub-hint" style="font-size:11px;">dias</span>
          </div>
          ${buildValidityHintHtml(validUntil, expired, idx)}
        </td>
        <td>
          <div class="tri-infinity-btn" data-side="send" role="group" aria-label="Ações do agendamento">
            <svg class="infinity-send-svg" viewBox="0 0 116 34" aria-hidden="true">
              <defs>
                <linearGradient id="triP_${idx}" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#2563eb" /><stop offset="100%" stop-color="#0ea5e9" /></linearGradient>
                <linearGradient id="triS_${idx}" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#059669" /><stop offset="100%" stop-color="#10b981" /></linearGradient>
                <linearGradient id="triD_${idx}" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#dc2626" /><stop offset="100%" stop-color="#ef4444" /></linearGradient>
              </defs>
              <path class="tri-fill tri-fill-preview" fill="url(#triP_${idx})" d="M 39 17 C 33.5 8, 26.5 2.5, 18.5 2.5 C 9.5 2.5, 3 8.8, 3 17 C 3 25.2, 9.5 31.5, 18.5 31.5 C 26.5 31.5, 33.5 26, 39 17 Z" />
              <path class="tri-fill tri-fill-send" fill="url(#triS_${idx})" d="M 39 17 C 44.5 7, 50.5 2.5, 58 2.5 C 65.5 2.5, 71.5 7, 77 17 C 71.5 27, 65.5 31.5, 58 31.5 C 50.5 31.5, 44.5 27, 39 17 Z" />
              <path class="tri-fill tri-fill-delete" fill="url(#triD_${idx})" d="M 77 17 C 82.5 8, 89.5 2.5, 97.5 2.5 C 106.5 2.5, 113 8.8, 113 17 C 113 25.2, 106.5 31.5, 97.5 31.5 C 89.5 31.5, 82.5 26, 77 17 Z" />
              <path class="infinity-send-track" d="M 39 17 C 33.5 8, 26.5 2.5, 18.5 2.5 C 9.5 2.5, 3 8.8, 3 17 C 3 25.2, 9.5 31.5, 18.5 31.5 C 26.5 31.5, 33.5 26, 39 17 C 44.5 7, 50.5 2.5, 58 2.5 C 65.5 2.5, 71.5 7, 77 17 C 82.5 26, 89.5 31.5, 97.5 31.5 C 106.5 31.5, 113 25.2, 113 17 C 113 8.8, 106.5 2.5, 97.5 2.5 C 89.5 2.5, 82.5 8, 77 17 C 71.5 27, 65.5 31.5, 58 31.5 C 50.5 31.5, 44.5 27, 39 17 Z" />
              <path class="tri-infinity-loop" d="M 39 17 C 33.5 8, 26.5 2.5, 18.5 2.5 C 9.5 2.5, 3 8.8, 3 17 C 3 25.2, 9.5 31.5, 18.5 31.5 C 26.5 31.5, 33.5 26, 39 17 C 44.5 7, 50.5 2.5, 58 2.5 C 65.5 2.5, 71.5 7, 77 17 C 82.5 26, 89.5 31.5, 97.5 31.5 C 106.5 31.5, 113 25.2, 113 17 C 113 8.8, 106.5 2.5, 97.5 2.5 C 89.5 2.5, 82.5 8, 77 17 C 71.5 27, 65.5 31.5, 58 31.5 C 50.5 31.5, 44.5 27, 39 17 Z" />
            </svg>
            <button type="button" class="infinity-send-half tri-infinity-half btn-shift-preview" data-side-key="preview" data-idx="${idx}" title="Visualizar prévia" aria-label="Visualizar prévia">${icon('eye', 13)}</button>
            <button type="button" class="infinity-send-half tri-infinity-half btn-shift-send" data-side-key="send" data-idx="${idx}" title="Enviar agora no WhatsApp" aria-label="Enviar agora">${icon('send', 13)}</button>
            <button type="button" class="infinity-send-half tri-infinity-half btn-shift-del" data-side-key="delete" data-idx="${idx}" title="Remover horário" aria-label="Remover horário">${icon('trash', 13)}</button>
          </div>
        </td>
      </tr>
    `;
  }).join('');

  tbody.querySelectorAll('.shift-validity-input').forEach((inp) => {
    inp.addEventListener('change', () => {
      const idx = Number(inp.dataset.idx);
      const days = parsePositiveDays(inp.value);
      inp.value = days ? String(days) : '';
      const newUntil = days ? computeValidUntil(days) : '';
      const tr = inp.closest('tr');
      if (tr) tr.dataset.validUntil = newUntil;
      if (typeof onSyncFromDom === 'function') onSyncFromDom();
      if (typeof onChangeValidity === 'function') onChangeValidity(idx, days, newUntil);
    });
  });

  tbody.querySelectorAll('.btn-shift-renew').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (typeof onSyncFromDom === 'function') onSyncFromDom();
      if (typeof onRenew === 'function') onRenew(Number(btn.dataset.idx));
    });
  });

  tbody.querySelectorAll('.tri-infinity-btn').forEach((wrap) => {
    wrap.querySelectorAll('.tri-infinity-half').forEach((hBtn) => {
      hBtn.addEventListener('mouseenter', () => {
        if (!wrap.classList.contains('is-sending') && hBtn.dataset.sideKey) {
          wrap.dataset.side = hBtn.dataset.sideKey;
        }
      });
    });
  });

  tbody.querySelectorAll('.btn-shift-del').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (typeof onSyncFromDom === 'function') onSyncFromDom();
      if (typeof onDelete === 'function') onDelete(Number(btn.dataset.idx));
    });
  });

  tbody.querySelectorAll('.btn-shift-preview').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (typeof onPreview === 'function') onPreview(Number(btn.dataset.idx));
    });
  });

  tbody.querySelectorAll('.btn-shift-send').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (typeof onSend === 'function') onSend(Number(btn.dataset.idx), btn);
    });
  });
}

module.exports = {
  collectSchedulesFromDom,
  renderSchedulesTable
};
