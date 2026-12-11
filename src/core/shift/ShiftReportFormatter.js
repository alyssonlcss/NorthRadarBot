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

const TAG_FALLBACK_MAP = {
  PD: 'Poda',
  CO: 'Comercial',
  ML: 'Manut.',
  LV: 'Linha Viva',
  OB: 'Obras',
  CM: 'Comercial',
  IN: 'Inspeção',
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

function abbreviateTeamType(rawType, teamCode = '') {
  const clean = String(rawType || '').trim();
  if (!clean || clean === '-' || clean === '(Empty)') {
    const m = String(teamCode || '').trim().toUpperCase().match(/^[A-Z]{2,4}-([A-Z]{2})-/);
    if (m && TAG_FALLBACK_MAP[m[1]]) return TAG_FALLBACK_MAP[m[1]];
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

function summarizeExtrasByType(extrasMap) {
  const counts = new Map();
  for (const [teamCode, rawType] of extrasMap.entries()) {
    const label = abbreviateTeamType(rawType, teamCode);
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

function buildForecastLines(forecast) {
  if (!forecast) return [];
  const lines = [
    `🔮 *PREVISÃO — TURNO ${forecast.shift}*`,
    `• Total Previsto: *${forecast.total}* (${forecast.totalPropria} Próprias / ${forecast.totalParceira} Parceiras)`,
    '────────────────────'
  ];
  for (const b of (forecast.bases || [])) {
    lines.push(`• ${b.baseName}: *${b.total}* (${b.propria} Próprias / ${b.parceira} Parceiras)`);
  }
  return lines;
}

function formatImageCaption(report) {
  if (!report) return '';
  const blocks = [];

  const bases = (report.realtime && Array.isArray(report.realtime.bases)) ? report.realtime.bases : [];
  if (bases.length > 0) {
    blocks.push(buildExtrasLines(bases).join('\n'));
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
  formatImageCaption,
  formatWhatsAppMessage
};
