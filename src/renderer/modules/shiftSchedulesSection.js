/**
 * shiftSchedulesSection
 *
 * Renderiza e coleta a tabela de "Envios Agendados por Dia" na Regra 9,
 * incluindo o seletor de validade (em dias) e sinalização de expiração.
 */

const { buildInfinityTriple, bindInfinityHover } = require('./infinityButtons');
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
          ${buildInfinityTriple({
            uid: `slot_${idx}`,
            initialIndex: 1,
            ariaLabel: 'Ações do agendamento',
            items: [
              { icon: 'eye', color: 'blue', className: 'btn-shift-preview', title: 'Visualizar prévia', attrs: `data-slot-idx="${idx}"` },
              { icon: 'send', color: 'green', className: 'btn-shift-send', title: 'Enviar agora no WhatsApp', attrs: `data-slot-idx="${idx}"` },
              { icon: 'trash', color: 'red', className: 'btn-shift-del', title: 'Remover horário', attrs: `data-slot-idx="${idx}"` }
            ]
          })}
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

  bindInfinityHover(tbody);

  tbody.querySelectorAll('.btn-shift-del').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (typeof onSyncFromDom === 'function') onSyncFromDom();
      if (typeof onDelete === 'function') onDelete(Number(btn.dataset.slotIdx));
    });
  });

  tbody.querySelectorAll('.btn-shift-preview').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (typeof onPreview === 'function') onPreview(Number(btn.dataset.slotIdx));
    });
  });

  tbody.querySelectorAll('.btn-shift-send').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (typeof onSend === 'function') onSend(Number(btn.dataset.slotIdx), btn);
    });
  });
}

module.exports = {
  collectSchedulesFromDom,
  renderSchedulesTable
};
