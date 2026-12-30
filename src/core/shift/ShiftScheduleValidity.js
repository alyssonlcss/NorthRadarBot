/**
 * ShiftScheduleValidity
 *
 * Gerencia a validade (em dias) dos horários agendados da Regra 9.
 * Um agendamento com `validityDays` > 0 recebe `validUntil` no formato YYYY-MM-DD
 * (válido até o final daquele dia no fuso local). Após essa data, não dispara automaticamente.
 */

const { getTodayKey } = require('./ShiftReportFormatter');

function computeValidUntil(days, baseDate = new Date()) {
  const n = parseInt(days, 10);
  if (!Number.isFinite(n) || n <= 0) return '';
  const target = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate() + n);
  return getTodayKey(target);
}

function isValidDateKey(val) {
  return typeof val === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(val.trim());
}

function isScheduleExpired(schedule, now = new Date()) {
  if (!schedule || typeof schedule !== 'object') return false;
  const validUntil = String(schedule.validUntil || '').trim();
  if (!isValidDateKey(validUntil)) return false;
  const todayKey = getTodayKey(now);
  return todayKey > validUntil;
}

function formatDateKeyBr(dateKey) {
  if (!isValidDateKey(dateKey)) return '';
  const [y, m, d] = dateKey.trim().split('-');
  return `${d}/${m}/${y}`;
}

module.exports = {
  computeValidUntil,
  isValidDateKey,
  isScheduleExpired,
  formatDateKeyBr
};
