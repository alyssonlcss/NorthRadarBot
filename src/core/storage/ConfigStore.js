const fs = require('fs');
const path = require('path');
const os = require('os');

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
      return parsed;
    } catch (err) {
      return this._defaultConfig();
    }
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
        }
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
}

module.exports = ConfigStore;

