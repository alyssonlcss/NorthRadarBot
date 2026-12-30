const fs = require('fs');
const path = require('path');
const os = require('os');
const {
  createDefaultSourcesConfig,
  normalizeSourcesConfig,
  isSourceGloballyEnabled
} = require('../config/DataSourcesConfig');

class ConfigStore {
  constructor(appDataPath) {
    this._dir = appDataPath || path.join(os.homedir(), '.northradar-bot');
    this._configFile = path.join(this._dir, 'config.json');
    this._historyFile = path.join(this._dir, 'history.json');
    this._init();
  }

  _init() {
    try {
      if (!fs.existsSync(this._dir)) {
        fs.mkdirSync(this._dir, { recursive: true });
      }
      if (!fs.existsSync(this._configFile)) {
        fs.writeFileSync(this._configFile, JSON.stringify(this._defaultConfig(), null, 2), 'utf8');
      }
      if (!fs.existsSync(this._historyFile)) {
        fs.writeFileSync(this._historyFile, JSON.stringify({ sentAlerts: [], logs: [] }, null, 2), 'utf8');
      }
    } catch (err) {
      console.error('[ConfigStore] Falha ao inicializar armazenamento local:', err);
    }
  }

  _parseEnvList(raw) {
    if (!raw) return [];
    return String(raw).split(/[,;/|]+/).map((k) => k.trim()).filter(Boolean);
  }

  _defaultConfig() {
    return {
      robotActive: true,
      cycleMinutes: Number(process.env.CYCLE_MINUTES || 3),
      polos: (process.env.SPOTFIRE_POLOS || 'ATLANTICO,DECEN,DNORT').split(',').map((p) => p.trim()).filter(Boolean),
      whatsapp: {
        autoSend: process.env.WHATSAPP_AUTO_SEND !== 'false',
        groupName: process.env.WHATSAPP_DEFAULT_GROUP || 'Alertas Operacionais COI',
        mentionsByRule: {
          reincidente: '',
          duracao18h: '',
          chi1000: '',
          clientes100: '',
          previsaoExpirada: '',
          sla2Recurso: '',
          faltaDespacho: '',
          estagnacaoEquipe: ''
        },
        mentionsByRuleBase: {
          previsaoExpirada: {},
          sla2Recurso: {}
        },
        ruleGroups: {
          reincidente: '',
          duracao18h: '',
          chi1000: '',
          clientes100: '',
          previsaoExpirada: '',
          sla2Recurso: '',
          faltaDespacho: '',
          estagnacaoEquipe: ''
        },
        teamRouting: [],
        criticalInquiry: {
          autoSend: false,
          groupName: '',
          mentions: ''
        }
      },
      keywords: {
        propria: this._parseEnvList(process.env.PROPRIA_FILIAL_KEYWORDS),
        parceiras: this._parseEnvList(process.env.PARCEIRAS_FILIAL_KEYWORDS)
      },
      sources: createDefaultSourcesConfig(),
      shiftReport: this._defaultShiftReport()
    };
  }

  _defaultShiftReport() {
    return {
      enabled: false,
      groupName: '',
      testGroupName: '',
      mentions: '',
      schedules: [
        { id: 'turno_b', label: 'Turno B (Manhã)', time: '10:00', includeForecast: true, forecastShift: 'C' },
        { id: 'turno_c', label: 'Turno C (Tarde)', time: '15:30', includeForecast: true, forecastShift: 'D' }
      ],
      forecasts: {},
      dynamicMode: {
        enabled: true,
        threshold3h: 4.0,
        threshold1h: 5.0
      }
    };
  }

  getConfig() {
    try {
      const data = fs.readFileSync(this._configFile, 'utf8');
      const parsed = JSON.parse(data);
      const envPropria = this._parseEnvList(process.env.PROPRIA_FILIAL_KEYWORDS);
      const envParceiras = this._parseEnvList(process.env.PARCEIRAS_FILIAL_KEYWORDS);
      const cfgKeywords = parsed.keywords || {};
      const propria = Array.isArray(cfgKeywords.propria) && cfgKeywords.propria.filter(Boolean).length > 0
        ? cfgKeywords.propria.map((k) => String(k).trim()).filter(Boolean)
        : envPropria;
      const parceiras = Array.isArray(cfgKeywords.parceiras) && cfgKeywords.parceiras.filter(Boolean).length > 0
        ? cfgKeywords.parceiras.map((k) => String(k).trim()).filter(Boolean)
        : envParceiras;
      parsed.keywords = { propria, parceiras };
      parsed.whatsapp = parsed.whatsapp || {};
      const currByRuleBase = parsed.whatsapp.mentionsByRuleBase || {};
      parsed.whatsapp.mentionsByRuleBase = {
        previsaoExpirada: { ...(currByRuleBase.previsaoExpirada || {}) },
        sla2Recurso: { ...(currByRuleBase.sla2Recurso || {}) }
      };
      const defShift = this._defaultShiftReport();
      const curShift = parsed.shiftReport || {};
      const curDyn = (curShift.dynamicMode && typeof curShift.dynamicMode === 'object') ? curShift.dynamicMode : {};
      const t3 = Number(curDyn.threshold3h);
      const t1 = Number(curDyn.threshold1h);
      parsed.shiftReport = {
        enabled: Boolean(curShift.enabled),
        groupName: typeof curShift.groupName === 'string' ? curShift.groupName : '',
        testGroupName: typeof curShift.testGroupName === 'string' ? curShift.testGroupName : '',
        mentions: typeof curShift.mentions === 'string' ? curShift.mentions : '',
        schedules: Array.isArray(curShift.schedules) ? curShift.schedules : defShift.schedules,
        forecasts: (curShift.forecasts && typeof curShift.forecasts === 'object') ? curShift.forecasts : {},
        dynamicMode: {
          enabled: curDyn.enabled !== false,
          threshold3h: Number.isFinite(t3) && t3 > 0 ? t3 : defShift.dynamicMode.threshold3h,
          threshold1h: Number.isFinite(t1) && t1 > 0 ? t1 : defShift.dynamicMode.threshold1h
        }
      };
      parsed.sources = normalizeSourcesConfig(parsed.sources);
      return parsed;
    } catch (err) {
      return this._defaultConfig();
    }
  }

  isSourceEnabled(sourceKey) {
    return isSourceGloballyEnabled(this.getConfig(), sourceKey);
  }

  saveConfig(newConfig) {
    try {
      const current = this.getConfig();
      const merged = {
        ...current,
        ...newConfig,
        polos: Array.isArray(newConfig.polos) ? newConfig.polos : (current.polos || ['ATLANTICO', 'DECEN', 'DNORT']),
        whatsapp: {
          ...(current.whatsapp || {}),
          ...(newConfig.whatsapp || {}),
          ruleGroups: {
            ...((current.whatsapp && current.whatsapp.ruleGroups) || {}),
            ...((newConfig.whatsapp && newConfig.whatsapp.ruleGroups) || {})
          },
          mentionsByRule: {
            ...((current.whatsapp && current.whatsapp.mentionsByRule) || {}),
            ...((newConfig.whatsapp && newConfig.whatsapp.mentionsByRule) || {})
          },
          mentionsByRuleBase: {
            previsaoExpirada: {
              ...((current.whatsapp && current.whatsapp.mentionsByRuleBase && current.whatsapp.mentionsByRuleBase.previsaoExpirada) || {}),
              ...((newConfig.whatsapp && newConfig.whatsapp.mentionsByRuleBase && newConfig.whatsapp.mentionsByRuleBase.previsaoExpirada) || {})
            },
            sla2Recurso: {
              ...((current.whatsapp && current.whatsapp.mentionsByRuleBase && current.whatsapp.mentionsByRuleBase.sla2Recurso) || {}),
              ...((newConfig.whatsapp && newConfig.whatsapp.mentionsByRuleBase && newConfig.whatsapp.mentionsByRuleBase.sla2Recurso) || {})
            }
          },
          criticalInquiry: {
            ...((current.whatsapp && current.whatsapp.criticalInquiry) || { autoSend: false, groupName: '', mentions: '' }),
            ...((newConfig.whatsapp && newConfig.whatsapp.criticalInquiry) || {})
          }
        },
        sources: newConfig.sources
          ? normalizeSourcesConfig({
              enabled: {
                ...((current.sources && current.sources.enabled) || {}),
                ...((newConfig.sources && newConfig.sources.enabled) || {})
              },
              byRule: {
                ...((current.sources && current.sources.byRule) || {}),
                ...((newConfig.sources && newConfig.sources.byRule) || {})
              }
            })
          : normalizeSourcesConfig(current.sources),
        shiftReport: newConfig.shiftReport
          ? {
              ...(current.shiftReport || this._defaultShiftReport()),
              ...newConfig.shiftReport,
              schedules: Array.isArray(newConfig.shiftReport.schedules)
                ? newConfig.shiftReport.schedules
                : ((current.shiftReport && current.shiftReport.schedules) || this._defaultShiftReport().schedules),
              forecasts: {
                ...((current.shiftReport && current.shiftReport.forecasts) || {}),
                ...((newConfig.shiftReport && newConfig.shiftReport.forecasts) || {})
              },
              dynamicMode: {
                ...((current.shiftReport && current.shiftReport.dynamicMode) || this._defaultShiftReport().dynamicMode),
                ...((newConfig.shiftReport && newConfig.shiftReport.dynamicMode) || {})
              }
            }
          : (current.shiftReport || this._defaultShiftReport())
      };
      fs.writeFileSync(this._configFile, JSON.stringify(merged, null, 2), 'utf8');
      return merged;
    } catch (err) {
      console.error('[ConfigStore] Falha ao salvar configurações:', err);
      throw err;
    }
  }

  getHistory() {
    try {
      const data = fs.readFileSync(this._historyFile, 'utf8');
      return JSON.parse(data);
    } catch (err) {
      return { sentAlerts: [], logs: [] };
    }
  }

  recordSentAlert(alertEntry) {
    try {
      const hist = this.getHistory();
      hist.sentAlerts = hist.sentAlerts || [];
      hist.sentAlerts.unshift({
        id: alertEntry.id || Date.now().toString(),
        timestamp: new Date().toISOString(),
        tipo: alertEntry.tipo,
        incidencia: alertEntry.incidencia,
        equipe: alertEntry.equipe,
        base: alertEntry.base,
        group: alertEntry.group,
        mentions: alertEntry.mentions,
        preview: alertEntry.preview || ''
      });
      // Mantém últimos 500 alertas
      if (hist.sentAlerts.length > 500) {
        hist.sentAlerts = hist.sentAlerts.slice(0, 500);
      }
      fs.writeFileSync(this._historyFile, JSON.stringify(hist, null, 2), 'utf8');
    } catch (err) {
      console.error('[ConfigStore] Erro ao registrar alerta:', err);
    }
  }

  isAlertInCooldown(incidencia, ruleKey, cooldownMinutes = 120) {
    try {
      const hist = this.getHistory();
      const cutoff = Date.now() - (cooldownMinutes * 60 * 1000);
      return (hist.sentAlerts || []).some((a) => {
        return a.incidencia === incidencia &&
          a.tipo === ruleKey &&
          new Date(a.timestamp).getTime() > cutoff;
      });
    } catch (err) {
      return false;
    }
  }

  _formatLogTimestamp(d = new Date()) {
    const pad = (n) => String(n).padStart(2, '0');
    const day = pad(d.getDate());
    const month = pad(d.getMonth() + 1);
    const year = d.getFullYear();
    const hours = pad(d.getHours());
    const minutes = pad(d.getMinutes());
    const seconds = pad(d.getSeconds());
    return `${day}/${month}/${year} ${hours}:${minutes}:${seconds}`;
  }

  addLog(level, message) {
    try {
      const hist = this.getHistory();
      hist.logs = hist.logs || [];
      hist.logs.unshift({
        timestamp: this._formatLogTimestamp(),
        level: level || 'INFO',
        message
      });
      if (hist.logs.length > 500) {
        hist.logs = hist.logs.slice(0, 500);
      }
      fs.writeFileSync(this._historyFile, JSON.stringify(hist, null, 2), 'utf8');
    } catch (err) {
      console.error('[ConfigStore] Erro ao gravar log:', err);
    }
  }

  clearLogs() {
    try {
      const hist = this.getHistory();
      hist.logs = [];
      fs.writeFileSync(this._historyFile, JSON.stringify(hist, null, 2), 'utf8');
      return true;
    } catch (err) {
      console.error('[ConfigStore] Erro ao limpar logs:', err);
      return false;
    }
  }

  recordShiftDailyTeamsWithOrders(dateKey, polo, teamNames = []) {
    try {
      const hist = this.getHistory();
      const cache = hist.shiftDailyOrders && hist.shiftDailyOrders.date === dateKey
        ? hist.shiftDailyOrders
        : { date: dateKey, byPolo: {} };
      const pKey = String(polo || '').trim().toUpperCase();
      const existing = new Set(Array.isArray(cache.byPolo[pKey]) ? cache.byPolo[pKey] : []);
      let changed = hist.shiftDailyOrders?.date !== dateKey;
      for (const t of teamNames) {
        const clean = String(t || '').trim().toUpperCase();
        if (clean && !existing.has(clean)) {
          existing.add(clean);
          changed = true;
        }
      }
      if (changed) {
        cache.byPolo[pKey] = [...existing];
        hist.shiftDailyOrders = cache;
        fs.writeFileSync(this._historyFile, JSON.stringify(hist, null, 2), 'utf8');
      }
    } catch (err) {
      console.error('[ConfigStore] Erro ao gravar shiftDailyOrders:', err);
    }
  }

  getShiftDailyTeamsWithOrders(dateKey, polo) {
    try {
      const hist = this.getHistory();
      if (!hist.shiftDailyOrders || hist.shiftDailyOrders.date !== dateKey) return [];
      const pKey = String(polo || '').trim().toUpperCase();
      return Array.isArray(hist.shiftDailyOrders.byPolo?.[pKey]) ? hist.shiftDailyOrders.byPolo[pKey] : [];
    } catch {
      return [];
    }
  }

  hasShiftReportDispatched(dispatchKey) {
    try {
      const hist = this.getHistory();
      const list = Array.isArray(hist.shiftDispatchedKeys) ? hist.shiftDispatchedKeys : [];
      return list.includes(dispatchKey);
    } catch {
      return false;
    }
  }

  markShiftReportDispatched(dispatchKey) {
    try {
      const hist = this.getHistory();
      const list = Array.isArray(hist.shiftDispatchedKeys) ? hist.shiftDispatchedKeys : [];
      if (!list.includes(dispatchKey)) {
        list.unshift(dispatchKey);
        hist.shiftDispatchedKeys = list.slice(0, 200);
        fs.writeFileSync(this._historyFile, JSON.stringify(hist, null, 2), 'utf8');
      }
    } catch (err) {
      console.error('[ConfigStore] Erro ao marcar shiftDispatchedKeys:', err);
    }
  }

  getShiftLastDispatchAt() {
    try {
      const hist = this.getHistory();
      const ts = Number(hist.shiftLastDispatchAt || 0);
      return Number.isFinite(ts) && ts > 0 ? ts : 0;
    } catch {
      return 0;
    }
  }

  setShiftLastDispatchAt(timestampMs = Date.now()) {
    try {
      const hist = this.getHistory();
      hist.shiftLastDispatchAt = Number(timestampMs) || Date.now();
      fs.writeFileSync(this._historyFile, JSON.stringify(hist, null, 2), 'utf8');
    } catch (err) {
      console.error('[ConfigStore] Erro ao gravar shiftLastDispatchAt:', err);
    }
  }

  getShiftAuditHistory() {
    try {
      const hist = this.getHistory();
      return Array.isArray(hist.shiftAuditHistory) ? hist.shiftAuditHistory : [];
    } catch {
      return [];
    }
  }

  saveShiftAuditHistory(entries = []) {
    try {
      const hist = this.getHistory();
      hist.shiftAuditHistory = Array.isArray(entries) ? entries.slice(0, 20) : [];
      fs.writeFileSync(this._historyFile, JSON.stringify(hist, null, 2), 'utf8');
    } catch (err) {
      console.error('[ConfigStore] Erro ao gravar shiftAuditHistory:', err);
    }
  }
}

module.exports = ConfigStore;

