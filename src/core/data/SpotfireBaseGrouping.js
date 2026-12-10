/**
 * SpotfireBaseGrouping
 *
 * Classifica equipes do M300 por Polo, Base Operacional (via polos.json),
 * Categoria (emergency vs extra) e Vínculo (propria vs parceira),
 * gerando o bloco `emTurnoPorBase` para uso direto no método M300 e na Regra 9.
 */
const fs = require('fs');
const path = require('path');

let _cachedPolos = null;
let _cachedPolosPath = null;

function loadPolosJson(polosFilePath) {
  const targetPath = polosFilePath || path.resolve(__dirname, '../../../polos.json');
  if (_cachedPolos && _cachedPolosPath === targetPath) return _cachedPolos;
  try {
    if (fs.existsSync(targetPath)) {
      _cachedPolos = JSON.parse(fs.readFileSync(targetPath, 'utf8'));
      _cachedPolosPath = targetPath;
      return _cachedPolos;
    }
  } catch (err) {
    console.warn('[SpotfireBaseGrouping] Erro ao carregar polos.json:', err.message);
  }
  return { polos: [] };
}

function collectExtraTags(polosConfig, poloObj) {
  const tags = new Set();
  const addFrom = (p) => {
    if (p && p.extraTeamTags && typeof p.extraTeamTags === 'object') {
      Object.values(p.extraTeamTags).forEach((t) => {
        if (t) tags.add(String(t).trim().toUpperCase());
      });
    }
  };
  if (poloObj) addFrom(poloObj);
  if (tags.size === 0 && polosConfig && Array.isArray(polosConfig.polos)) {
    polosConfig.polos.forEach(addFrom);
  }
  return [...tags];
}

function classifyM300Team(eqObj, polosConfig, keywords = {}) {
  const teamName = String((eqObj && (eqObj.Equipe || eqObj.equipe)) || '').trim().toUpperCase();
  if (!teamName) return null;

  const polosList = (polosConfig && Array.isArray(polosConfig.polos)) ? polosConfig.polos : [];
  let matchedPolo = null;
  let matchedBase = null;
  let matchedByOther = false;

  for (const polo of polosList) {
    for (const base of (polo.bases || [])) {
      const otherList = Array.isArray(base.otherTeams) ? base.otherTeams : [];
      if (otherList.some((p) => teamName.includes(String(p).trim().toUpperCase()))) {
        matchedPolo = polo;
        matchedBase = base;
        matchedByOther = true;
        break;
      }
      const emergList = Array.isArray(base.emergencyTeams) ? base.emergencyTeams : [];
      if (emergList.some((p) => teamName.includes(String(p).trim().toUpperCase()))) {
        matchedPolo = polo;
        matchedBase = base;
        break;
      }
    }
    if (matchedBase) break;
  }

  if (!matchedBase) return null;

  const extraTags = collectExtraTags(polosConfig, matchedPolo);
  const tipoUpper = String(eqObj['Tipo Equipe'] || '').trim().toUpperCase();
  const hasExtraTag = extraTags.some((tag) => teamName.includes(tag));
  const isExtraByTipo = Boolean(tipoUpper) && !tipoUpper.includes('EMERG');
  const isExtra = matchedByOther || hasExtraTag || isExtraByTipo;

  let ownership = 'parceira';
  const propPatterns = Array.isArray(matchedBase.propria) ? matchedBase.propria : [];
  const parcPatterns = Array.isArray(matchedBase.parceira) ? matchedBase.parceira : [];
  const filialUpper = String(eqObj.Base || eqObj.filial || '').trim().toUpperCase();

  if (propPatterns.some((p) => teamName.includes(String(p).trim().toUpperCase()))) {
    ownership = 'propria';
  } else if (parcPatterns.some((p) => teamName.includes(String(p).trim().toUpperCase()))) {
    ownership = 'parceira';
  } else if (filialUpper && keywords) {
    const propKw = Array.isArray(keywords.propria) ? keywords.propria : [];
    const parcKw = Array.isArray(keywords.parceiras) ? keywords.parceiras : [];
    if (propKw.some((k) => filialUpper.includes(String(k).trim().toUpperCase()))) {
      ownership = 'propria';
    } else if (parcKw.some((k) => filialUpper.includes(String(k).trim().toUpperCase()))) {
      ownership = 'parceira';
    }
  }

  return {
    team: teamName,
    poloName: String(matchedPolo.name || '').trim().toUpperCase(),
    baseName: matchedBase.name,
    category: isExtra ? 'extra' : 'emergency',
    ownership
  };
}

/**
 * Enriquece cada equipe com `poloOperacional`, `baseOperacional`, `categoria` e `vinculo`
 * e retorna o agrupamento `emTurnoPorBase` (usando exclusivamente `emTurno`).
 */
function buildEmTurnoPorBase(emTurnoList = [], { polosFilePath = null, keywords = {} } = {}) {
  const polosConfig = loadPolosJson(polosFilePath);
  const buckets = new Map();

  const enrichedEmTurno = (Array.isArray(emTurnoList) ? emTurnoList : []).map((eq) => {
    const cls = classifyM300Team(eq, polosConfig, keywords);
    if (!cls) {
      return {
        ...eq,
        poloOperacional: String(eq['Base DAP'] || '').trim() || 'N/D',
        baseOperacional: 'Sem Base Mapeada',
        categoria: 'unknown',
        vinculo: 'N/D'
      };
    }

    const key = `${cls.poloName}|${cls.baseName}`;
    if (!buckets.has(key)) {
      buckets.set(key, {
        polo: cls.poloName,
        base: cls.baseName,
        totalEmTurno: 0,
        emergencyTotal: 0,
        emergencyPropria: 0,
        emergencyParceira: 0,
        extrasTotal: 0,
        equipes: []
      });
    }

    const b = buckets.get(key);
    const enriched = {
      ...eq,
      poloOperacional: cls.poloName,
      baseOperacional: cls.baseName,
      categoria: cls.category,
      vinculo: cls.ownership
    };

    if (cls.category === 'emergency') {
      b.emergencyTotal++;
      if (cls.ownership === 'propria') b.emergencyPropria++;
      else b.emergencyParceira++;
      b.totalEmTurno++;
      b.equipes.push(cls.team);
    } else {
      b.extrasTotal++;
      b.totalEmTurno++;
      b.equipes.push(cls.team);
    }

    return enriched;
  });

  const emTurnoPorBase = [...buckets.values()].sort((a, b) => {
    if (a.polo !== b.polo) return a.polo.localeCompare(b.polo);
    return a.base.localeCompare(b.base);
  });

  return {
    emTurno: enrichedEmTurno,
    emTurnoPorBase
  };
}

module.exports = {
  classifyM300Team,
  buildEmTurnoPorBase
};
