/**
 * Configuração canônica de fontes de dados do NorthRadarBot
 * e helpers de resolução (toggle global vs. fontes selecionadas por regra).
 */

const SOURCE_KEYS = ['openview', 'equipesBrCe', 'm300', 'openbt', 'sde'];

const DEFAULT_SOURCES_ENABLED = {
  openview: true,
  equipesBrCe: true,
  m300: true,
  openbt: true,
  sde: true
};

const DEFAULT_SOURCES_BY_RULE = {
  reincidente: ['openview'],
  duracao18h: ['openview'],
  chi1000: ['openview'],
  clientes100: ['openview'],
  previsaoExpirada: ['openview'],
  sla2Recurso: ['openview', 'equipesBrCe', 'm300'],
  faltaDespacho: ['openview', 'equipesBrCe', 'm300'],
  estagnacaoEquipe: ['openview', 'equipesBrCe', 'm300'],
  shiftReport: ['openview', 'm300', 'openbt'],
  criticalInquiry: ['openview', 'equipesBrCe', 'm300', 'sde']
};

const RULE_KEYS_FOR_CYCLE = [
  'reincidente',
  'duracao18h',
  'chi1000',
  'clientes100',
  'previsaoExpirada',
  'sla2Recurso',
  'faltaDespacho',
  'estagnacaoEquipe'
];

function createDefaultSourcesConfig() {
  const byRule = {};
  for (const [k, list] of Object.entries(DEFAULT_SOURCES_BY_RULE)) {
    byRule[k] = [...list];
  }
  return {
    enabled: { ...DEFAULT_SOURCES_ENABLED },
    byRule
  };
}

function normalizeSourcesConfig(raw) {
  const def = createDefaultSourcesConfig();
  if (!raw || typeof raw !== 'object') return def;

  const enabled = {};
  const rawEnabled = (raw.enabled && typeof raw.enabled === 'object') ? raw.enabled : {};
  for (const key of SOURCE_KEYS) {
    enabled[key] = rawEnabled[key] === undefined ? def.enabled[key] : Boolean(rawEnabled[key]);
  }

  const byRule = {};
  const rawByRule = (raw.byRule && typeof raw.byRule === 'object') ? raw.byRule : {};
  const isFirstOpenbtMigration = rawEnabled.openbt === undefined;
  for (const ruleKey of Object.keys(DEFAULT_SOURCES_BY_RULE)) {
    if (Array.isArray(rawByRule[ruleKey])) {
      const list = rawByRule[ruleKey].filter((s) => SOURCE_KEYS.includes(s));
      if (isFirstOpenbtMigration && ruleKey === 'shiftReport' && !list.includes('openbt')) {
        list.push('openbt');
      }
      byRule[ruleKey] = [...new Set(list)];
    } else {
      byRule[ruleKey] = [...def.byRule[ruleKey]];
    }
  }

  return { enabled, byRule };
}

function isSourceGloballyEnabled(config, sourceKey) {
  if (!SOURCE_KEYS.includes(sourceKey)) return false;
  const sources = normalizeSourcesConfig(config && config.sources);
  return Boolean(sources.enabled[sourceKey]);
}

function getEffectiveSourcesForRule(config, ruleKey) {
  const sources = normalizeSourcesConfig(config && config.sources);
  const configured = Array.isArray(sources.byRule[ruleKey])
    ? sources.byRule[ruleKey]
    : (DEFAULT_SOURCES_BY_RULE[ruleKey] || []);
  return configured.filter((src) => Boolean(sources.enabled[src]));
}

function ruleUsesSource(config, ruleKey, sourceKey) {
  return getEffectiveSourcesForRule(config, ruleKey).includes(sourceKey);
}

/**
 * Calcula a união de fontes efetivamente necessárias para um conjunto de regras,
 * respeitando sempre o toggle global (se desativada no geral, nunca entra).
 */
function getRequiredSourcesForRules(config, ruleKeys = []) {
  const required = new Set();
  for (const rk of ruleKeys) {
    for (const src of getEffectiveSourcesForRule(config, rk)) {
      required.add(src);
    }
  }
  return required;
}

module.exports = {
  SOURCE_KEYS,
  DEFAULT_SOURCES_ENABLED,
  DEFAULT_SOURCES_BY_RULE,
  RULE_KEYS_FOR_CYCLE,
  createDefaultSourcesConfig,
  normalizeSourcesConfig,
  isSourceGloballyEnabled,
  getEffectiveSourcesForRule,
  ruleUsesSource,
  getRequiredSourcesForRules
};
