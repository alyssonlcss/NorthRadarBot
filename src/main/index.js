require('dotenv').config();
const { app, BrowserWindow, Tray, Menu, ipcMain, Notification, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');

const ConfigStore = require('../core/storage/ConfigStore');
const OpenviewAuthClient = require('../core/auth/OpenviewAuthClient');
const EquipesBrCeAuthClient = require('../core/auth/EquipesBrCeAuthClient');
const OpenviewApiClient = require('../core/data/OpenviewApiClient');
const SpotfireScraper = require('../core/data/SpotfireScraper');
const EquipesBrCeClient = require('../core/data/EquipesBrCeClient');
const RoutingResolver = require('../core/diagnosis/RoutingResolver');
const RulesEngine = require('../core/diagnosis/RulesEngine');
const WhatsAppClient = require('../core/whatsapp/WhatsAppClient');
const AlertDaemon = require('../core/AlertDaemon');

let mainWindow = null;
let tray = null;
let configStore = null;
let authClient = null;
let equipesBrCeAuthClient = null;
let openviewClient = null;
let spotfireScraper = null;
let equipesBrCeClient = null;
let routingResolver = null;
let rulesEngine = null;
let whatsappClient = null;
let alertDaemon = null;

// Garante instância única (não abre múltiplos apps iguais)
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    initServices();
    createMainWindow();
    createSystemTray();
  });
}

function initServices() {
  configStore = new ConfigStore();
  authClient = new OpenviewAuthClient(configStore);
  equipesBrCeAuthClient = new EquipesBrCeAuthClient(configStore);
  openviewClient = new OpenviewApiClient(authClient, configStore);
  spotfireScraper = new SpotfireScraper();
  equipesBrCeClient = new EquipesBrCeClient(equipesBrCeAuthClient);
  routingResolver = new RoutingResolver(configStore);
  rulesEngine = new RulesEngine(routingResolver, configStore);
  whatsappClient = new WhatsAppClient();
  alertDaemon = new AlertDaemon(
    configStore,
    openviewClient,
    spotfireScraper,
    equipesBrCeClient,
    rulesEngine,
    routingResolver,
    whatsappClient
  );

  // Notificações do Windows em novos alertas
  alertDaemon.on('alert', ({ inc, rule, target }) => {
    if (Notification.isSupported()) {
      new Notification({
        title: `🚨 Alerta: ${rule.label}`,
        body: `Incidência ${inc.ordem} encaminhada para [${target.groupName}].`
      }).show();
    }
    if (mainWindow) {
      mainWindow.webContents.send('alert:new', { inc, rule, target });
    }
  });

  alertDaemon.on('critical:updated', (criticalList) => {
    if (mainWindow) {
      mainWindow.webContents.send('critical:updated', criticalList);
    }
  });

  whatsappClient.on('status', (st) => {
    if (mainWindow) {
      mainWindow.webContents.send('whatsapp:status', {
        status: st,
        qr: whatsappClient.getQrCode()
      });
    }
    updateTrayMenu();
  });

  whatsappClient.on('qr', (qr) => {
    if (mainWindow) {
      mainWindow.webContents.send('whatsapp:qr', qr);
    }
  });

  // Inicia serviços
  const isHeadless = process.env.WHATSAPP_HEADLESS === 'true';
  whatsappClient.start(isHeadless);
  alertDaemon.start();
}

function createMainWindow() {
  const iconPath = path.join(__dirname, '../../assets/icon.png');

  mainWindow = new BrowserWindow({
    width: 1080,
    height: 740,
    minWidth: 880,
    minHeight: 600,
    title: 'NorthRadarBot — Alertas WhatsApp Autônomos',
    backgroundColor: '#0f172a',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));

  // Minimiza para bandeja em vez de fechar
  mainWindow.on('close', (event) => {
    if (!app.isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
}

function createSystemTray() {
  const iconPath = path.join(__dirname, '../../assets/icon.png');
  let trayIcon = null;

  try {
    if (fs.existsSync(iconPath)) {
      trayIcon = nativeImage.createFromPath(iconPath);
    } else {
      // 16x16 PNG fallback
      const blank16x16 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAAUSURBVDhPY/wPBAxUAMpoaCBhAACe3g/h9mHhqwAAAABJRU5ErkJggg==';
      trayIcon = nativeImage.createFromDataURL(blank16x16);
    }

    tray = new Tray(trayIcon);
    tray.setToolTip('NorthRadarBot — Alertas Operacionais');
    updateTrayMenu();

    tray.on('double-click', () => {
      if (mainWindow) {
        mainWindow.show();
        mainWindow.focus();
      }
    });
  } catch (err) {
    console.warn('[Tray] Não foi possível inicializar o ícone de bandeja:', err.message);
  }
}

function updateTrayMenu() {
  if (!tray) return;
  const cfg = configStore ? configStore.getConfig() : {};
  const isRunning = cfg.robotActive !== false;
  const waStatus = whatsappClient ? whatsappClient.getStatus() : 'DISCONNECTED';

  const contextMenu = Menu.buildFromTemplate([
    { label: 'NorthRadarBot', enabled: false },
    { label: `WhatsApp: ${waStatus}`, enabled: false },
    { type: 'separator' },
    {
      label: isRunning ? '⏸ Pausar Robô' : '▶ Ativar Robô',
      click: () => {
        configStore.saveConfig({ robotActive: !isRunning });
        if (!isRunning) alertDaemon.start();
        else alertDaemon.stop();
        updateTrayMenu();
        if (mainWindow) mainWindow.webContents.send('config:updated');
      }
    },
    {
      label: 'Abrir Painel',
      click: () => {
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
        }
      }
    },
    { type: 'separator' },
    {
      label: 'Sair Completamente',
      click: () => {
        app.isQuitting = true;
        app.quit();
      }
    }
  ]);

  tray.setContextMenu(contextMenu);
}

app.on('before-quit', async () => {
  app.isQuitting = true;
  if (whatsappClient) {
    try {
      await whatsappClient.stop();
    } catch (_) {}
  }
});

// IPC Handlers
ipcMain.handle('get-state', () => {
  return {
    config: configStore.getConfig(),
    history: configStore.getHistory(),
    whatsappStatus: whatsappClient.getStatus(),
    qrCode: whatsappClient.getQrCode(),
    criticalIncidences: alertDaemon ? alertDaemon.getCriticalIncidences() : [],
    polosBases: routingResolver ? routingResolver.getBasesByPolo() : []
  };
});

ipcMain.handle('get-critical-incidences', () => {
  return alertDaemon ? alertDaemon.getCriticalIncidences() : [];
});

ipcMain.handle('send-critical-inquiry', async (event, payload) => {
  if (!alertDaemon) throw new Error('Daemon não inicializado.');
  return alertDaemon.sendCriticalInquiryManual(payload);
});

ipcMain.handle('inspect-sde-incidence', async (event, inciRef) => {
  if (!alertDaemon) throw new Error('Daemon não inicializado.');
  return alertDaemon.inspectIncidenceOnDemand(inciRef);
});

ipcMain.handle('save-config', (event, newConfig) => {
  return configStore.saveConfig(newConfig);
});

ipcMain.handle('disconnect-whatsapp', async () => {
  if (whatsappClient) {
    await whatsappClient.stop();
  }
  return { success: true };
});

ipcMain.handle('reconnect-whatsapp', async () => {
  if (whatsappClient) {
    await whatsappClient.stop();
    const isHeadless = process.env.WHATSAPP_HEADLESS === 'true';
    await whatsappClient.start(isHeadless);
  }
  return { success: true };
});

ipcMain.handle('trigger-cycle-now', async () => {
  await alertDaemon.runCycle();
  return { success: true };
});

ipcMain.handle('clear-logs', () => {
  if (configStore) {
    return configStore.clearLogs();
  }
  return false;
});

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

ipcMain.handle('test-endpoint', async (event, payload = {}) => {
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

  try {
    if (source === 'auth') {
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

    if (source === 'eb_vehicles') {
      if (!equipesBrCeClient || !equipesBrCeClient.isConfigured()) {
        throw new Error('EQUIPESBRCE_API não configurada no .env.');
      }
      const token = await equipesBrCeAuthClient.ensureToken();
      const url = `${equipesBrCeClient._baseUrl}/api/teams/vehicles/cached?outros=true`;
      let probe = await probeJsonRequest(url, token, { sessionCookie: true });
      if (probe.statusCode === 401) {
        probe = await probeJsonRequest(url, await equipesBrCeAuthClient.reAuthenticate(), { sessionCookie: true });
      }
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
      if (!equipesBrCeClient || !equipesBrCeClient.isConfigured()) {
        throw new Error('EQUIPESBRCE_API não configurada no .env.');
      }
      const token = await equipesBrCeAuthClient.ensureToken();
      const url = `${equipesBrCeClient._baseUrl}/api/incidents`;
      let probe = await probeJsonRequest(url, token, { sessionCookie: true });
      if (probe.statusCode === 401) {
        probe = await probeJsonRequest(url, await equipesBrCeAuthClient.reAuthenticate(), { sessionCookie: true });
      }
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

    if (source === 'eb_team_info') {
      if (!equipesBrCeClient || !equipesBrCeClient.isConfigured()) {
        throw new Error('EQUIPESBRCE_API não configurada no .env.');
      }
      if (!cleanEquipe) {
        throw new Error('Informe o nome da equipe no campo "Equipe" acima (ex: EQP-CO-01A).');
      }
      const token = await equipesBrCeAuthClient.ensureToken();
      const url = `${equipesBrCeClient._baseUrl}/api/teams/info/${encodeURIComponent(cleanEquipe)}`;
      let probe = await probeJsonRequest(url, token, { sessionCookie: true });
      if (probe.statusCode === 401) {
        probe = await probeJsonRequest(url, await equipesBrCeAuthClient.reAuthenticate(), { sessionCookie: true });
      }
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

    if (source === 'sde') {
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

    if (source === 'eb_merged') {
      if (!equipesBrCeClient || !equipesBrCeClient.isConfigured()) {
        throw new Error('EQUIPESBRCE_API não configurada no .env.');
      }
      const token = await equipesBrCeAuthClient.ensureToken();
      const urlCached = `${equipesBrCeClient._baseUrl}/api/teams/vehicles/cached?outros=true`;
      const urlInc = `${equipesBrCeClient._baseUrl}/api/incidents`;
      const [probeCached, probeInc] = await Promise.all([
        probeJsonRequest(urlCached, token, { sessionCookie: true }),
        probeJsonRequest(urlInc, token, { sessionCookie: true })
      ]);
      if (!probeCached.ok) return buildHttpError(probeCached, urlCached);
      if (!probeInc.ok) return buildHttpError(probeInc, urlInc);

      const merged = await equipesBrCeClient.getEquipesIncidencias(cleanPolo);
      return {
        ok: Boolean(merged.success),
        source,
        statusCode: 200,
        statusText: 'OK',
        endpoint: `${equipesBrCeClient._baseUrl}/equipesIncidencias?polos=${cleanPolo} (cached + incidents)`,
        elapsedMs: Date.now() - t0,
        summary: `HTTP 200 | ${merged.items.length} equipe(s) do polo ${cleanPolo} | ${merged.incidents.length} incidente(s) totais`,
        data: merged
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

require('./shiftReportIpc').registerShiftReportIpc(ipcMain, () => alertDaemon, configStore);

