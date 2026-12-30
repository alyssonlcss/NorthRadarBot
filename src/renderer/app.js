const { ipcRenderer } = require('electron');
const { initEndpointsTestPanel } = require('./modules/endpointsTestPanel');
const { initCriticalPanel } = require('./modules/criticalPanel');
const { initRoutingPanel } = require('./modules/routingPanel');
const { initShiftReportPanel } = require('./modules/shiftReportPanel');
const { initSourcesConfigPanel } = require('./modules/sourcesConfigPanel');
const { icon, hydrateStaticIcons } = require('./modules/uiIcons');
const { buildInfinityPair, bindInfinityHover } = require('./modules/infinityButtons');

const state = {
  currentConfig: {},
  currentHistory: { sentAlerts: [], logs: [] },
  currentCriticalIncidences: [],
  onDemandCriticalIncidences: [],
  polosBasesList: [],
  isFormInitialized: false,
  userHasUnsavedEdits: false
};

let routingCtrl = null;
let criticalCtrl = null;
let shiftReportCtrl = null;
let sourcesCtrl = null;

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

document.addEventListener('DOMContentLoaded', async () => {
  hydrateStaticIcons();
  setupTabs();
  routingCtrl = initRoutingPanel({ ipcRenderer, state, escapeHtml, renderMetrics });
  shiftReportCtrl = initShiftReportPanel({ ipcRenderer, state, escapeHtml });
  sourcesCtrl = initSourcesConfigPanel({ ipcRenderer, state });
  criticalCtrl = initCriticalPanel({ ipcRenderer, state, escapeHtml });
  initEndpointsTestPanel({ ipcRenderer, escapeHtml });
  setupCoreListeners();

  await refreshState();

  ipcRenderer.on('whatsapp:status', (event, { status, qr }) => updateWhatsAppStatus(status, qr));
  ipcRenderer.on('whatsapp:qr', (event, qr) => updateQrCode(qr));
  ipcRenderer.on('alert:new', async () => refreshState());
  ipcRenderer.on('config:updated', async () => refreshState());
  ipcRenderer.on('critical:updated', (event, list) => {
    state.currentCriticalIncidences = Array.isArray(list) ? list : [];
    criticalCtrl?.renderCriticalIncidences();
  });

  setInterval(refreshState, 5000);
});

function setupTabs() {
  const tabs = document.querySelectorAll('.nav-tab');
  tabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      tabs.forEach((t) => t.classList.remove('active'));
      document.querySelectorAll('.tab-view').forEach((v) => v.classList.remove('active'));
      tab.classList.add('active');
      document.getElementById(`view-${tab.dataset.tab}`)?.classList.add('active');
    });
  });
}

function setupCoreListeners() {
  document.getElementById('chkAutoSend')?.addEventListener('change', async (e) => {
    state.currentConfig.whatsapp = state.currentConfig.whatsapp || {};
    state.currentConfig.whatsapp.autoSend = e.target.checked;
    await ipcRenderer.invoke('save-config', state.currentConfig);
  });

  document.getElementById('btnRunNow')?.addEventListener('click', async () => {
    const btn = document.getElementById('btnRunNow');
    btn.innerHTML = `${icon('loader', 14, 'spin')} Executando...`;
    btn.disabled = true;
    try {
      await ipcRenderer.invoke('trigger-cycle-now');
    } finally {
      setTimeout(() => {
        btn.innerHTML = `${icon('zap', 14)} Varredura Agora`;
        btn.disabled = false;
        refreshState();
      }, 2000);
    }
  });

  const btnDisconnectWa = document.getElementById('btnDisconnectWa');
  btnDisconnectWa?.addEventListener('click', async () => {
    btnDisconnectWa.innerHTML = `${icon('loader', 14, 'spin')} Desconectando...`;
    btnDisconnectWa.disabled = true;
    try {
      await ipcRenderer.invoke('disconnect-whatsapp');
    } finally {
      btnDisconnectWa.innerHTML = `${icon('plug', 14)} Desconectar`;
      btnDisconnectWa.disabled = false;
      await refreshState();
    }
  });

  const btnReconnectWa = document.getElementById('btnReconnectWa');
  btnReconnectWa?.addEventListener('click', async () => {
    btnReconnectWa.innerHTML = `${icon('loader', 14, 'spin')} Reconectando...`;
    btnReconnectWa.disabled = true;
    try {
      await ipcRenderer.invoke('reconnect-whatsapp');
    } finally {
      btnReconnectWa.innerHTML = `${icon('refresh', 14)} Reconectar`;
      btnReconnectWa.disabled = false;
      await refreshState();
    }
  });

  const logsSlot = document.getElementById('consoleLogsActionsSlot');
  if (logsSlot) {
    logsSlot.innerHTML = buildInfinityPair({
      uid: 'console_logs',
      left: { id: 'btnCopyLogs', icon: 'copy', color: 'blue', title: 'Copiar todos os logs' },
      right: { id: 'btnClearLogs', icon: 'trash', color: 'red', title: 'Limpar tela do console' },
      ariaLabel: 'Ações dos logs de execução'
    });
    bindInfinityHover(logsSlot);
  }

  const btnCopyLogs = document.getElementById('btnCopyLogs');
  btnCopyLogs?.addEventListener('click', async () => {
    const logs = state.currentHistory.logs || [];
    if (logs.length === 0) {
      alert('Não há logs para copiar no momento.');
      return;
    }
    const plainText = logs.map((l) => `[${l.timestamp}] [${l.level}] ${l.message}`).join('\n');
    try {
      await navigator.clipboard.writeText(plainText);
    } catch (_) {
      const ta = document.createElement('textarea');
      ta.value = plainText;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    const orig = btnCopyLogs.innerHTML;
    btnCopyLogs.innerHTML = icon('check', 13);
    setTimeout(() => { btnCopyLogs.innerHTML = orig; }, 1800);
  });

  document.getElementById('btnClearLogs')?.addEventListener('click', async () => {
    try {
      await ipcRenderer.invoke('clear-logs');
    } catch (_) {}
    state.currentHistory.logs = [];
    renderConsoleLogs();
  });
}

function populateFormInputs(config, force = false) {
  if (state.userHasUnsavedEdits && !force) return;

  const polos = config.polos || ['ATLANTICO', 'DECEN', 'DNORT'];
  const chkAtl = document.getElementById('chkPoloAtlantico');
  const chkDec = document.getElementById('chkPoloDecen');
  const chkDno = document.getElementById('chkPoloDnort');
  if (chkAtl) chkAtl.checked = polos.includes('ATLANTICO');
  if (chkDec) chkDec.checked = polos.includes('DECEN');
  if (chkDno) chkDno.checked = polos.includes('DNORT');

  const inputCycleMinutes = document.getElementById('inputCycleMinutes');
  if (inputCycleMinutes) inputCycleMinutes.value = Math.max(1, Number(config.cycleMinutes || 3));

  const inputDefaultGroup = document.getElementById('inputDefaultGroup');
  if (inputDefaultGroup && config.whatsapp) inputDefaultGroup.value = config.whatsapp.groupName || '';

  const chkAutoSend = document.getElementById('chkAutoSend');
  if (chkAutoSend && config.whatsapp) chkAutoSend.checked = config.whatsapp.autoSend !== false;

  const ruleKeys = ['reincidente', 'duracao18h', 'chi1000', 'clientes100', 'previsaoExpirada', 'sla2Recurso', 'faltaDespacho'];
  const ruleGroups = (config.whatsapp && config.whatsapp.ruleGroups) || {};
  const mentionsByRule = (config.whatsapp && config.whatsapp.mentionsByRule) || {};
  ruleKeys.forEach((key) => {
    const inputG = document.getElementById(`ruleGroup_${key}`);
    const inputM = document.getElementById(`ruleMention_${key}`);
    if (inputG) inputG.value = ruleGroups[key] || '';
    if (inputM) inputM.value = mentionsByRule[key] || '';
  });

  const critCfg = (config.whatsapp && config.whatsapp.criticalInquiry) || {};
  const chkCritAuto = document.getElementById('chkCriticalAutoSend');
  const inpCritGroups = document.getElementById('inputCriticalGroups');
  const inpCritMentions = document.getElementById('inputCriticalMentions');
  if (chkCritAuto) chkCritAuto.checked = Boolean(critCfg.autoSend);
  if (inpCritGroups) inpCritGroups.value = critCfg.groupName || '';
  if (inpCritMentions) inpCritMentions.value = critCfg.mentions || '';

  routingCtrl?.renderRuleBaseMentionsTable(true, true);
  routingCtrl?.renderRouteBaseSelect();
  routingCtrl?.renderRouteEmpresaDropdown();
  routingCtrl?.updatePolosDropdownLabel();
  shiftReportCtrl?.populate(config);
  sourcesCtrl?.renderAll();
}

async function refreshState() {
  const res = await ipcRenderer.invoke('get-state');
  state.currentConfig = res.config || {};
  state.currentHistory = res.history || { sentAlerts: [], logs: [] };
  if (Array.isArray(res.criticalIncidences)) state.currentCriticalIncidences = res.criticalIncidences;
  if (Array.isArray(res.polosBases) && res.polosBases.length > 0) state.polosBasesList = res.polosBases;

  renderHeaderStatus(res.whatsappStatus);
  if (res.qrCode && res.whatsappStatus === 'AWAITING_QR') updateQrCode(res.qrCode);

  renderMetrics();
  renderHistoryTable();
  routingCtrl?.renderRoutesTable();
  criticalCtrl?.renderCriticalIncidences();
  renderConsoleLogs();

  if (!state.isFormInitialized) {
    populateFormInputs(state.currentConfig);
    state.isFormInitialized = true;
  }
}

function renderHeaderStatus(waStatus) {
  const robotDot = document.getElementById('robotStatusDot');
  const robotText = document.getElementById('robotStatusText');
  const isRobotActive = state.currentConfig.robotActive !== false;

  robotDot.className = isRobotActive ? 'status-dot on' : 'status-dot warn';
  robotText.textContent = isRobotActive ? 'Robô Ativo' : 'Robô Pausado';

  const waDot = document.getElementById('waStatusDot');
  const waText = document.getElementById('waStatusText');
  if (waStatus === 'READY') {
    waDot.className = 'status-dot on';
    waText.textContent = 'WhatsApp Conectado';
    showQrSuccess();
  } else if (waStatus === 'AWAITING_QR') {
    waDot.className = 'status-dot warn';
    waText.textContent = 'Aguardando QR Code';
  } else {
    waDot.className = 'status-dot err';
    waText.textContent = 'WhatsApp Desconectado';
    showQrDisconnected();
  }
}

function updateWhatsAppStatus(status, qr) {
  renderHeaderStatus(status);
  if (qr) {
    updateQrCode(qr);
  } else if (status === 'AWAITING_QR') {
    const qrImg = document.getElementById('qrImage');
    const qrPlaceholder = document.getElementById('qrPlaceholder');
    const qrSuccess = document.getElementById('qrSuccess');
    if (qrSuccess) qrSuccess.style.display = 'none';
    if (qrImg) qrImg.style.display = 'none';
    if (qrPlaceholder) {
      qrPlaceholder.style.display = 'block';
      qrPlaceholder.innerHTML = `<span class="heading-with-icon">${icon('loader', 16, 'spin')} Carregando sessão do WhatsApp Web...</span>`;
    }
  }
}

function updateQrCode(qrBase64) {
  if (!qrBase64) return;
  const qrImg = document.getElementById('qrImage');
  const qrPlaceholder = document.getElementById('qrPlaceholder');
  const qrSuccess = document.getElementById('qrSuccess');
  if (qrPlaceholder) qrPlaceholder.style.display = 'none';
  if (qrSuccess) qrSuccess.style.display = 'none';
  if (qrImg) {
    qrImg.src = qrBase64;
    qrImg.style.display = 'block';
  }
}

function showQrSuccess() {
  const qrImg = document.getElementById('qrImage');
  const qrPlaceholder = document.getElementById('qrPlaceholder');
  const qrSuccess = document.getElementById('qrSuccess');
  if (qrPlaceholder) qrPlaceholder.style.display = 'none';
  if (qrImg) qrImg.style.display = 'none';
  if (qrSuccess) qrSuccess.style.display = 'flex';
}

function showQrDisconnected() {
  const qrImg = document.getElementById('qrImage');
  const qrPlaceholder = document.getElementById('qrPlaceholder');
  const qrSuccess = document.getElementById('qrSuccess');
  if (qrSuccess) qrSuccess.style.display = 'none';
  if (qrImg) qrImg.style.display = 'none';
  if (qrPlaceholder) {
    qrPlaceholder.style.display = 'block';
    qrPlaceholder.innerHTML = `<span class="heading-with-icon">${icon('plug', 16)} WhatsApp Desconectado</span><p style="font-size: 11.5px; color: #64748b; margin-top: 6px;">Clique em "Reconectar" para iniciar uma nova sessão.</p>`;
  }
}

function renderMetrics() {
  const alerts = state.currentHistory.sentAlerts || [];
  const todayStr = new Date().toISOString().slice(0, 10);
  const alertsToday = alerts.filter((a) => a.timestamp && a.timestamp.startsWith(todayStr)).length;

  document.getElementById('metricAlertsToday').textContent = alertsToday;
  document.getElementById('metricCycleMins').textContent = `${state.currentConfig.cycleMinutes || 3} min`;
  document.getElementById('metricPolos').textContent = (state.currentConfig.polos || []).join(', ') || 'Nenhum';
}

function renderHistoryTable() {
  const tbody = document.getElementById('historyTableBody');
  const alerts = state.currentHistory.sentAlerts || [];
  document.getElementById('historyCount').textContent = `${alerts.length} alertas`;

  if (alerts.length === 0) {
    tbody.innerHTML = '<tr><td colspan="7" class="empty-state">Nenhum alerta disparado na sessão atual.</td></tr>';
    return;
  }

  tbody.innerHTML = alerts.slice(0, 50).map((a) => {
    let time = '-';
    if (a.timestamp) {
      const dt = new Date(a.timestamp);
      if (!isNaN(dt.getTime())) {
        const dd = String(dt.getDate()).padStart(2, '0');
        const mm = String(dt.getMonth() + 1).padStart(2, '0');
        time = `${dd}/${mm} ${dt.toLocaleTimeString('pt-BR')}`;
      }
    }
    return `
      <tr>
        <td style="white-space: nowrap;"><strong>${time}</strong></td>
        <td>${escapeHtml(a.tipo)}</td>
        <td><strong>${escapeHtml(a.incidencia)}</strong></td>
        <td>${escapeHtml(a.equipe || '-')}</td>
        <td>${escapeHtml(a.base || '-')}</td>
        <td>${escapeHtml(a.group || 'Padrão')}</td>
        <td>${escapeHtml(a.mentions || '-')}</td>
      </tr>
    `;
  }).join('');
}

function renderConsoleLogs() {
  const consoleBox = document.getElementById('consoleBox');
  const logs = state.currentHistory.logs || [];
  if (logs.length === 0) {
    consoleBox.innerHTML = '<div class="console-empty">Aguardando primeiros registros de log...</div>';
    return;
  }

  consoleBox.innerHTML = logs.map((l) => `
    <div class="console-entry">
      <span class="console-time">[${l.timestamp}]</span>
      <span class="console-level ${l.level}">${l.level}</span>
      <span class="console-msg">${escapeHtml(l.message)}</span>
    </div>
  `).join('');
}
