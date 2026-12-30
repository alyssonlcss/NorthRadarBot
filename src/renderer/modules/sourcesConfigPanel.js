/**
 * sourcesConfigPanel.js
 *
 * Renderiza e persiste:
 * 1. Toggles gerais de ativação/desativação das fontes na aba Regras > Geral.
 * 2. Seleção de quais fontes cada regra utiliza (Regras 1..9 e Apuração Crítica).
 */
const {
  SOURCE_KEYS,
  normalizeSourcesConfig
} = require('../../core/config/DataSourcesConfig');
const { icon } = require('./uiIcons');

const SOURCE_META = [
  {
    key: 'openview',
    iconName: 'radar',
    name: 'Openview DAPI',
    shortName: 'Openview',
    desc: 'Incidências ativas/programadas (/incidencias/consultar) e login JWT Openview.'
  },
  {
    key: 'equipesBrCe',
    iconName: 'truck',
    name: 'EquipesBrCE (3 métodos)',
    shortName: 'EquipesBrCE',
    desc: 'Viaturas e ordens via /cached, /incidents e /incidents/extras (sem batch-info). Desativar bloqueia o login AD.'
  },
  {
    key: 'm300',
    iconName: 'barChart',
    name: 'Produtividade M300 (Spotfire)',
    shortName: 'Produtividade M300',
    desc: 'Tabela de deslocamentos com todas as ordens e equipes em turno. Substitui EquipesBrCE quando desativado.'
  },
  {
    key: 'openbt',
    iconName: 'users',
    name: 'Painel BT (Equipes em Turno)',
    shortName: 'Painel BT',
    desc: 'Recursos ativos em turno via /api/painel/recursos (Microsoft SSO), filtrados pelo lead (3 letras) do polo.'
  },
  {
    key: 'sde',
    iconName: 'zap',
    name: 'SDE Detalhe & Manobras',
    shortName: 'SDE',
    desc: 'Detalhes de causa e manobras ANEEL (SAC_Detalhe_Inci.asp) para Apuração Crítica.'
  }
];

const RULE_SOURCE_MOUNTS = [
  { ruleKey: 'reincidente', panelId: 'rulePanel-reincidente', allowed: ['openview'] },
  { ruleKey: 'duracao18h', panelId: 'rulePanel-duracao18h', allowed: ['openview'] },
  { ruleKey: 'chi1000', panelId: 'rulePanel-chi1000', allowed: ['openview'] },
  { ruleKey: 'clientes100', panelId: 'rulePanel-clientes100', allowed: ['openview'] },
  { ruleKey: 'previsaoExpirada', panelId: 'rulePanel-previsaoExpirada', allowed: ['openview'] },
  { ruleKey: 'sla2Recurso', panelId: 'rulePanel-sla2Recurso', allowed: ['openview', 'equipesBrCe', 'm300'] },
  { ruleKey: 'faltaDespacho', panelId: 'rulePanel-faltaDespacho', allowed: ['openview', 'equipesBrCe', 'm300'] },
  { ruleKey: 'estagnacaoEquipe', panelId: 'rulePanel-estagnacaoEquipe', allowed: ['openview', 'equipesBrCe', 'm300'] },
  { ruleKey: 'shiftReport', panelId: 'rulePanel-shiftReport', allowed: ['openview', 'equipesBrCe', 'm300', 'openbt'] },
  { ruleKey: 'criticalInquiry', panelId: 'view-critical', allowed: ['openview', 'equipesBrCe', 'm300', 'sde'] }
];

function initSourcesConfigPanel({ ipcRenderer, state }) {
  function getNormalizedSources() {
    return normalizeSourcesConfig(state.currentConfig && state.currentConfig.sources);
  }

  async function persistSources(nextSources) {
    state.currentConfig = state.currentConfig || {};
    state.currentConfig.sources = normalizeSourcesConfig(nextSources);
    const saved = await ipcRenderer.invoke('save-config', state.currentConfig);
    if (saved && saved.sources) {
      state.currentConfig.sources = normalizeSourcesConfig(saved.sources);
    }
    renderAll();
  }

  function renderGlobalToggles() {
    const container = document.getElementById('globalSourcesContainer');
    if (!container) return;

    const sources = getNormalizedSources();
    container.innerHTML = SOURCE_META.map((src) => {
      const isOn = Boolean(sources.enabled[src.key]);
      return `
        <label class="source-toggle-card ${isOn ? 'is-on' : 'is-off'}">
          <div class="source-toggle-info">
            <div class="source-toggle-title">
              <span class="heading-with-icon">${icon(src.iconName, 15)} <strong>${src.name}</strong></span>
              <span class="source-status-badge ${isOn ? 'on' : 'off'}">${isOn ? 'Ativa' : 'Desativada (sem login)'}</span>
            </div>
            <div class="sub-hint">${src.desc}</div>
          </div>
          <span class="switch-control">
            <input type="checkbox" class="chk-global-source" data-source="${src.key}" ${isOn ? 'checked' : ''} />
            <span class="switch-slider"></span>
          </span>
        </label>
      `;
    }).join('');

    container.querySelectorAll('.chk-global-source').forEach((chk) => {
      chk.addEventListener('change', async () => {
        const key = chk.dataset.source;
        const curr = getNormalizedSources();
        curr.enabled[key] = chk.checked;
        await persistSources(curr);
      });
    });
  }

  function ensureRuleBox(panelEl, ruleKey) {
    if (!panelEl) return null;
    const card = panelEl.querySelector('.section-card');
    if (!card) return null;

    let box = card.querySelector(`.rule-sources-box[data-rule-sources="${ruleKey}"]`);
    if (!box) {
      box = document.createElement('div');
      box.className = 'rule-sources-box';
      box.dataset.ruleSources = ruleKey;
      const header = card.querySelector('.section-card-header');
      if (header && header.nextSibling) {
        card.insertBefore(box, header.nextSibling);
      } else {
        card.appendChild(box);
      }
    }
    return box;
  }

  function renderRuleSelectors() {
    const sources = getNormalizedSources();

    for (const mount of RULE_SOURCE_MOUNTS) {
      const panelEl = document.getElementById(mount.panelId);
      const box = ensureRuleBox(panelEl, mount.ruleKey);
      if (!box) continue;

      const selected = Array.isArray(sources.byRule[mount.ruleKey]) ? sources.byRule[mount.ruleKey] : [];
      const chipsHtml = mount.allowed.map((srcKey) => {
        const meta = SOURCE_META.find((m) => m.key === srcKey);
        if (!meta) return '';
        const isGlobalOn = Boolean(sources.enabled[srcKey]);
        const isChecked = selected.includes(srcKey);
        const disabledAttr = isGlobalOn ? '' : 'disabled';
        const stateCls = !isGlobalOn ? 'globally-off' : (isChecked ? 'checked' : '');
        const suffix = isGlobalOn ? '' : ' <em>(Desativada no Geral)</em>';

        return `
          <label class="rule-source-chip ${stateCls}" title="${meta.desc}">
            <input type="checkbox" class="chk-rule-source" data-rule="${mount.ruleKey}" data-source="${srcKey}" ${isChecked ? 'checked' : ''} ${disabledAttr} />
            <span class="heading-with-icon">${icon(meta.iconName, 13)} ${meta.shortName}${suffix}</span>
          </label>
        `;
      }).join('');

      box.innerHTML = `
        <div class="rule-sources-label heading-with-icon">${icon('plug', 13)} Fontes utilizadas nesta regra <span class="sub-hint">(1 request por método no ciclo)</span></div>
        <div class="rule-sources-chips">${chipsHtml}</div>
      `;

      box.querySelectorAll('.chk-rule-source').forEach((chk) => {
        chk.addEventListener('change', async () => {
          const rKey = chk.dataset.rule;
          const sKey = chk.dataset.source;
          const curr = getNormalizedSources();
          const list = new Set(Array.isArray(curr.byRule[rKey]) ? curr.byRule[rKey] : []);
          if (chk.checked) list.add(sKey);
          else list.delete(sKey);
          curr.byRule[rKey] = [...list].filter((k) => SOURCE_KEYS.includes(k));
          await persistSources(curr);
        });
      });
    }
  }

  function renderAll() {
    renderGlobalToggles();
    renderRuleSelectors();
  }

  return {
    renderAll
  };
}

module.exports = { initSourcesConfigPanel };
