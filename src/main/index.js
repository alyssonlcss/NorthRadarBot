require('dotenv').config();
const { app, BrowserWindow, Tray, Menu, ipcMain, Notification, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');

const ConfigStore = require('../core/storage/ConfigStore');
const OpenviewAuthClient = require('../core/auth/OpenviewAuthClient');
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
  openviewClient = new OpenviewApiClient(authClient, configStore);
  spotfireScraper = new SpotfireScraper();
  equipesBrCeClient = new EquipesBrCeClient(authClient);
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

ipcMain.handle('test-endpoint', async (event, payload = {}) => {
  const { source, polo = 'ATLANTICO', equipe = '', ordem = '', view = 'byOrder' } = payload;
  const t0 = Date.now();
  const cleanPolo = String(polo || 'ATLANTICO').trim().toUpperCase();
  const cleanEquipe = String(equipe || '').trim().toUpperCase();
  const cleanOrdem = String(ordem || '').trim();
  const normOrdem = cleanOrdem.replace(/^0+/, '');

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
        endpoint: authClient._portalUrl || 'Não configurado (OPENVIEW_PORTAL_URL)',
        elapsedMs: Date.now() - t0,
        summary: token ? 'Token JWT válido' : 'Token ausente',
        data: {
          authenticated: Boolean(token),
          tokenPreview: masked,
          valid: Boolean(authClient.isTokenValid()),
          expiresAt: expTs > 0 ? new Date(expTs).toISOString() : 'Indeterminado',
          expiresAtLocal: expTs > 0 ? new Date(expTs).toLocaleString('pt-BR') : 'Indeterminado',
          portalUrl: authClient._portalUrl
        }
      };
    }

    if (source === 'openview') {
      const list = await openviewClient.getIncidencias(cleanPolo);
      const filtered = cleanOrdem
        ? list.filter((i) => {
            const ord = String(i.ordem || i.numero || '').trim();
            return ord.includes(cleanOrdem) || ord.replace(/^0+/, '').includes(normOrdem);
          })
        : list;
      return {
        ok: true,
        source,
        endpoint: `${openviewClient._baseUrl}/incidencias/consultar?polos=${cleanPolo}&estados=ACTIVO,PROGRAMADO`,
        elapsedMs: Date.now() - t0,
        summary: cleanOrdem
          ? `${filtered.length} encontrada(s) de ${list.length} no polo ${cleanPolo}`
          : `${list.length} ocorrência(s) no polo ${cleanPolo}`,
        count: filtered.length,
        data: filtered
      };
    }

    if (source === 'eb_vehicles') {
      if (!equipesBrCeClient || !equipesBrCeClient.isConfigured()) {
        throw new Error('EQUIPESBRCE_API_URL não configurada no .env.');
      }
      const vehicles = await equipesBrCeClient.getVehiclesCached();
      const filtered = cleanEquipe
        ? vehicles.filter((v) => String(v.Team || '').toUpperCase().includes(cleanEquipe))
        : vehicles;
      return {
        ok: true,
        source,
        endpoint: `${equipesBrCeClient._baseUrl}/api/teams/vehicles/cached`,
        elapsedMs: Date.now() - t0,
        summary: cleanEquipe
          ? `${filtered.length} viatura(s) filtrada(s) de ${vehicles.length}`
          : `${vehicles.length} viatura(s) em cache`,
        count: filtered.length,
        data: filtered
      };
    }

    if (source === 'eb_incidents') {
      if (!equipesBrCeClient || !equipesBrCeClient.isConfigured()) {
        throw new Error('EQUIPESBRCE_API_URL não configurada no .env.');
      }
      const incidents = await equipesBrCeClient.getIncidents();
      const filtered = cleanOrdem
        ? incidents.filter((i) => {
            const ord = String(i.ORDEM || i.ordem || '').trim();
            return ord.includes(cleanOrdem) || ord.replace(/^0+/, '').includes(normOrdem);
          })
        : incidents;
      return {
        ok: true,
        source,
        endpoint: `${equipesBrCeClient._baseUrl}/api/incidents`,
        elapsedMs: Date.now() - t0,
        summary: cleanOrdem
          ? `${filtered.length} incidente(s) filtrado(s) de ${incidents.length}`
          : `${incidents.length} incidente(s) ativos`,
        count: filtered.length,
        data: filtered
      };
    }

    if (source === 'eb_team_info') {
      if (!equipesBrCeClient || !equipesBrCeClient.isConfigured()) {
        throw new Error('EQUIPESBRCE_API_URL não configurada no .env.');
      }
      if (!cleanEquipe) {
        throw new Error('Informe o nome da equipe no campo "Equipe" acima (ex: EQP-CO-01A).');
      }
      const data = await equipesBrCeClient.getTeamInfo(cleanEquipe, true);
      return {
        ok: Boolean(data),
        source,
        endpoint: `${equipesBrCeClient._baseUrl}/api/teams/info/${encodeURIComponent(cleanEquipe)}`,
        elapsedMs: Date.now() - t0,
        summary: data
          ? `Equipe ${cleanEquipe} | Filial: ${data.filial || 'N/D'} | ${Array.isArray(data.incidents) ? data.incidents.length : 0} ordem(ns)`
          : `Sem retorno para equipe ${cleanEquipe}`,
        data: data || { message: `Nenhum dado retornado para a equipe ${cleanEquipe}` }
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
      const details = await sdeClient.getIncidenceDetails(cleanOrdem, true);
      const analysis = details ? sdeClient.analyzeManeuvers(details, true, 0) : null;
      return {
        ok: Boolean(details),
        source,
        endpoint: `${sdeClient._baseUrl}?referencia=${encodeURIComponent(cleanOrdem)}`,
        elapsedMs: Date.now() - t0,
        summary: details
          ? `Ref: ${details.referencia || cleanOrdem} | ${analysis ? analysis.totalManobras : 0} manobra(s)`
          : `Nenhum dado encontrado no SDE para "${cleanOrdem}"`,
        data: details ? { details, analysis } : { message: `Incidência "${cleanOrdem}" não encontrada no SDE.` }
      };
    }

    if (source === 'eb_merged') {
      if (!equipesBrCeClient || !equipesBrCeClient.isConfigured()) {
        throw new Error('EQUIPESBRCE_API_URL não configurada no .env.');
      }
      const merged = await equipesBrCeClient.getEquipesIncidencias(cleanPolo);
      return {
        ok: Boolean(merged.success),
        source,
        endpoint: `${equipesBrCeClient._baseUrl}/equipesIncidencias?polos=${cleanPolo} (cached + incidents)`,
        elapsedMs: Date.now() - t0,
        summary: `${merged.items.length} equipe(s) do polo ${cleanPolo} | ${merged.incidents.length} incidente(s) totais`,
        data: merged
      };
    }

    throw new Error(`Fonte desconhecida: ${source}`);
  } catch (err) {
    return {
      ok: false,
      source,
      endpoint: '',
      elapsedMs: Date.now() - t0,
      summary: `Erro: ${err.message}`,
      error: err.message,
      data: { error: err.message }
    };
  }
});

