/**
 * ShiftReportFormatter
 *
 * Responsável por abreviar `{Tipo Equipe}` vindo do Spotfire Produtividade M300,
 * agrupar equipes extras por tipo em cada base e formatar a legenda da imagem PNG
 * e o texto completo (fallback) da Regra 9.
 */

function pad2(n) {
  return String(n).padStart(2, '0');
}

function getTodayKey(now = new Date()) {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

function formatDateTimeBr(now = new Date()) {
  return `${pad2(now.getDate())}/${pad2(now.getMonth() + 1)}/${now.getFullYear()} às ${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
}

function parseTimeToMinutes(hhmm) {
  const m = String(hhmm || '').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = parseInt(m[1], 10);
  const min = parseInt(m[2], 10);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

function stripAccents(str) {
  return String(str || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

const EXACT_TYPE_MAP = {
  'CORTE E RELIGACAO': 'Comercial',
  'CORTE / RELIGACAO': 'Comercial',
  'COMERCIAL - CORTE E RELIGA': 'Comercial',
  'CORTE': 'Comercial',
  'RELIGACAO': 'Comercial',
  'MANUT LEVE': 'Manut. Leve',
  'MANUT PESADA': 'Manut. Pes.',
  'LINHA VIVA REDUZIDA': 'Linha Viva',
  'PODA': 'Poda',
  'PODA DE ARVORES': 'Poda',
  'PODA DE ARVORE': 'Poda',
  'PODA PESADA': 'Poda Pes.',
  'PODA LEVE': 'Poda Leve',
  'LINHA VIVA': 'Linha Viva',
  'MANUTENCAO LINHA VIVA': 'Linha Viva',
  'MANUTENCAO': 'Manut.',
  'MANUTENCAO DE REDE': 'Manut. Rede',
  'MANUTENCAO PREVENTIVA': 'Manut. Prev.',
  'MANUTENCAO CORRETIVA': 'Manut. Corr.',
  'MANUTENCAO LEVE': 'Manut. Leve',
  'MANUTENCAO PESADA': 'Manut. Pes.',
  'OBRAS': 'Obras',
  'OBRA': 'Obras',
  'CONSTRUCAO': 'Obras',
  'CONSTRUCAO E OBRAS': 'Obras',
  'COMERCIAL': 'Comercial',
  'SERVICOS COMERCIAIS': 'Comercial',
  'ATENDIMENTO COMERCIAL': 'Comercial',
  'INSPECAO': 'Inspeção',
  'FISCALIZACAO': 'Fiscaliz.',
  'COMBATE A PERDAS': 'Perdas',
  'PERDAS': 'Perdas',
  'LIGACAO NOVA': 'Lig. Nova',
  'MEDICAO': 'Medição',
  'RECONSTRUCAO': 'Reconst.',
  'TERMOGRAFIA': 'Termog.',
  'SUBESTACAO': 'Subest.',
  'EMERGENCIA': 'Emerg.',
  'APOIO': 'Apoio',
  'PLANTAO': 'Plantão'
};

const EXTRA_TAG_KEY_LABEL = {
  poda: 'Poda',
  manutencaoLeve: 'Manut. Leve',
  leveManutencao: 'Manut. Leve',
  manutencaoPesada: 'Manut. Pes.',
  equipeApoio: 'Manut. Pes.',
  linhaVivaCompleta: 'Linha Viva',
  linhaVivaLeve: 'Linha Viva',
  linhaViva: 'Linha Viva',
  corte: 'Comercial',
  perdas: 'Perdas',
  inspetor: 'Inspetor',
  motorizada: 'Motorizada'
};

const TAG_FALLBACK_MAP = {
  PD: 'Poda',
  CO: 'Comercial',
  ML: 'Manut. Leve',
  LM: 'Manut. Leve',
  MP: 'Manut. Pes.',
  EP: 'Manut. Pes.',
  LC: 'Linha Viva',
  LL: 'Linha Viva',
  LV: 'Linha Viva',
  OB: 'Obras',
  CM: 'Comercial',
  IN: 'Perdas',
  EN: 'Inspetor',
  MO: 'Motorizada',
  MD: 'Medição',
  PR: 'Perdas'
};

const WORD_ABBREV = [
  [/\bmanutencao\b/gi, 'Manut.'],
  [/\bservicos?\b/gi, 'Serv.'],
  [/\batendimento\b/gi, 'Atend.'],
  [/\breligacao\b/gi, 'Relig.'],
  [/\bconstrucao\b/gi, 'Const.'],
  [/\bpreventiva\b/gi, 'Prev.'],
  [/\bcorretiva\b/gi, 'Corr.'],
  [/\bdistribuicao\b/gi, 'Distr.'],
  [/\boperacao\b/gi, 'Oper.'],
  [/\bequipamentos?\b/gi, 'Equip.'],
  [/\biluminacao\b/gi, 'Ilum.'],
  [/\bpublica\b/gi, 'Púb.'],
  [/\bcomerciais\b/gi, 'Comerc.'],
  [/\bemergencial\b/gi, 'Emerg.'],
  [/\bemergencia\b/gi, 'Emerg.'],
  [/\bfiscalizacao\b/gi, 'Fiscaliz.'],
  [/\binstalacao\b/gi, 'Instal.'],
  [/\bligacao\b/gi, 'Lig.']
];

function toTitleCase(text) {
  return String(text || '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => (w.length <= 2 && /^(de|da|do|e|a|o)$/.test(w) ? w : (w[0].toUpperCase() + w.slice(1))))
    .join(' ');
}

function resolveTypeFromPolosJson(teamCode, extraTeamTags = null) {
  const upperTeam = String(teamCode || '').trim().toUpperCase();
  if (!upperTeam) return '';

  // 1. Checa primeiro as tags configuradas em polos.json (extraTeamTags)
  if (extraTeamTags && typeof extraTeamTags === 'object') {
    for (const [key, rawTag] of Object.entries(extraTeamTags)) {
      const tag = String(rawTag || '').trim().toUpperCase();
      if (tag && upperTeam.includes(tag)) {
        return EXTRA_TAG_KEY_LABEL[key] || toTitleCase(key.replace(/([A-Z])/g, ' $1'));
      }
    }
  }

  // 2. Fallback pela sigla padrão do código (ex.: EQP-PD-01A -> PD -> Poda)
  const m = upperTeam.match(/^[A-Z]{2,4}-([A-Z]{2})-/);
  if (m && TAG_FALLBACK_MAP[m[1]]) return TAG_FALLBACK_MAP[m[1]];
  return '';
}

function abbreviateTeamType(rawType, teamCode = '', extraTeamTags = null) {
  // Dupla checagem com polos.json: a sigla oficial da equipe prevalece sobre
  // classificações genéricas/incorretas do Spotfire (ex.: EQP-PD-01A vindo como "MANUTENÇÃO")
  const fromJson = resolveTypeFromPolosJson(teamCode, extraTeamTags);
  if (fromJson) return fromJson;

  const clean = String(rawType || '').trim();
  if (!clean || clean === '-' || clean === '(Empty)') {
    return 'Extra';
  }

  const norm = stripAccents(clean).toUpperCase().replace(/\s+/g, ' ').trim();
  if (EXACT_TYPE_MAP[norm]) return EXACT_TYPE_MAP[norm];

  // Verifica prefixos/palavras-chave conhecidos
  for (const [key, abbr] of Object.entries(EXACT_TYPE_MAP)) {
    if (norm.includes(key) && key.length >= 6) return abbr;
  }

  // Abrevia palavras longas mantendo legibilidade
  let result = toTitleCase(clean);
  if (result.length > 14) {
    let ascii = stripAccents(result);
    for (const [regex, rep] of WORD_ABBREV) {
      ascii = ascii.replace(regex, rep);
    }
    result = ascii.replace(/\s+/g, ' ').trim();
  }
  if (result.length > 18) {
    result = `${result.slice(0, 17).trim()}.`;
  }
  return result || 'Extra';
}

function summarizeExtrasByType(extrasMap, extraTeamTags = null) {
  const counts = new Map();
  for (const [teamCode, rawType] of extrasMap.entries()) {
    const label = abbreviateTeamType(rawType, teamCode, extraTeamTags);
    counts.set(label, (counts.get(label) || 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([tipo, count]) => ({ tipo, count }))
    .sort((a, b) => (b.count - a.count) || a.tipo.localeCompare(b.tipo, 'pt-BR'));
}

function buildExtrasLines(basesSummary = []) {
  const lines = ['*Equipes Extras:*'];
  for (const b of basesSummary) {
    const types = Array.isArray(b.extrasByType) ? b.extrasByType : [];
    if (types.length === 0) {
      lines.push(`${b.baseName}: 0`);
    } else {
      const detail = types.map((t) => `${t.count} ${t.tipo}`).join(', ');
      lines.push(`${b.baseName}: ${detail}`);
    }
  }
  return lines;
}

function buildForecastSummary(scheduleItem, poloObj, cfg) {
  if (!scheduleItem || !scheduleItem.includeForecast || !scheduleItem.forecastShift) return null;
  const shiftKey = String(scheduleItem.forecastShift).trim().toUpperCase();
  const allForecasts = (cfg && cfg.shiftReport && cfg.shiftReport.forecasts) || {};
  const forecastBases = [];
  let fPropTotal = 0;
  let fParcTotal = 0;

  for (const base of ((poloObj && poloObj.bases) || [])) {
    const entry = (allForecasts[base.name] && allForecasts[base.name][shiftKey]) || { propria: 0, parceira: 0 };
    const p = Math.max(0, Number(entry.propria || 0));
    const t = Math.max(0, Number(entry.parceira || 0));
    fPropTotal += p;
    fParcTotal += t;
    forecastBases.push({ baseName: base.name, propria: p, parceira: t, total: p + t });
  }

  return {
    shift: shiftKey,
    totalPropria: fPropTotal,
    totalParceira: fParcTotal,
    total: fPropTotal + fParcTotal,
    bases: forecastBases
  };
}

function buildForecastLines(forecast) {
  if (!forecast) return [];
  const shiftKey = String(forecast.shift || '').trim().toUpperCase();
  const loginCutoff = shiftKey === 'C'
    ? ' | Login até 15hrs'
    : (shiftKey === 'D' ? ' | Login até 22hrs' : '');
  const lines = [
    `🔮 *PREVISÃO — TURNO ${shiftKey}${loginCutoff}*`,
    `• Total Previsto: *${forecast.total}* (${forecast.totalPropria} Próprias / ${forecast.totalParceira} Parceiras)`,
    '────────────────────'
  ];
  for (const b of (forecast.bases || [])) {
    lines.push(`• ${b.baseName}: *${b.total}* (${b.propria} Próprias / ${b.parceira} Parceiras)`);
  }
  return lines;
}

function formatImageCaption(report, options = {}) {
  if (!report) return '';
  const blocks = [];

  if (!options.omitExtrasText) {
    const bases = (report.realtime && Array.isArray(report.realtime.bases)) ? report.realtime.bases : [];
    if (bases.length > 0) {
      blocks.push(buildExtrasLines(bases).join('\n'));
    }
  }

  if (report.forecast) {
    blocks.push(buildForecastLines(report.forecast).join('\n'));
  }

  return blocks.join('\n\n');
}

function formatWhatsAppMessage(report) {
  const schedLabel = (report.schedule && report.schedule.label) ? report.schedule.label : 'Equipes em Turno';
  const rt = report.realtime;
  const rtTotalEmTurno = (rt.emergencyTotal || 0) + (rt.extrasTotal || 0);

  const lines = [
    `📋 *EQUIPES EM TURNO — POLO ${report.polo}*`,
    `🕐 *${schedLabel}* | ${report.generatedAtLabel}`,
    '',
    '📊 *TEMPO REAL (AGORA)*',
    `• *Total Polo:* *${rtTotalEmTurno}* | Emerg: *${rt.emergencyTotal}* (${rt.emergencyPropria} Próprias / ${rt.emergencyParceira} Parceiras) | Extras: *${rt.extrasTotal}*`,
    '────────────────────'
  ];

  for (const b of rt.bases) {
    const baseTotal = (b.emergencyTotal || 0) + (b.extrasTotal || 0);
    lines.push(`• *${b.baseName}:* *${baseTotal}* | Emerg: ${b.emergencyTotal} (${b.emergencyPropria} Próprias / ${b.emergencyParceira} Parceiras) | Extras: ${b.extrasTotal}`);
  }

  const caption = formatImageCaption(report);
  if (caption) {
    lines.push('');
    lines.push(caption);
  }

  return lines.join('\n');
}

module.exports = {
  getTodayKey,
  formatDateTimeBr,
  parseTimeToMinutes,
  abbreviateTeamType,
  summarizeExtrasByType,
  buildForecastSummary,
  formatImageCaption,
  formatWhatsAppMessage
};
