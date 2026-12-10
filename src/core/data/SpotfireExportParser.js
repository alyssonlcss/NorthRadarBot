/**
 * SpotfireExportParser
 *
 * Decodifica buffers retornados pela exportação de tabelas do Spotfire Web Player
 * (UTF-16LE/BE com BOM, UTF-8 com/sem BOM, Latin1) e converte TSV/CSV em JSON estruturado,
 * além de mapear colunas dinamicamente para o modelo de deslocamentos M300.
 */

function decodeSpotfireBuffer(buffer) {
  if (!buffer || buffer.length === 0) return '';
  if (!Buffer.isBuffer(buffer)) return String(buffer);

  // BOM UTF-16LE (FF FE) — formato muito comum em exportações .txt/.xls do Spotfire
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.slice(2).toString('utf16le');
  }
  // BOM UTF-16BE (FE FF)
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const swapped = Buffer.allocUnsafe(buffer.length - 2);
    for (let i = 2; i + 1 < buffer.length; i += 2) {
      swapped[i - 2] = buffer[i + 1];
      swapped[i - 1] = buffer[i];
    }
    return swapped.toString('utf16le');
  }
  // BOM UTF-8 (EF BB BF)
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return buffer.slice(3).toString('utf8');
  }

  // Heurística para UTF-16LE sem BOM (presença frequente de bytes 0x00 alternados)
  let nullOdd = 0;
  const sampleLen = Math.min(buffer.length, 200);
  for (let i = 1; i < sampleLen; i += 2) {
    if (buffer[i] === 0x00) nullOdd++;
  }
  if (sampleLen >= 20 && nullOdd > sampleLen * 0.3) {
    return buffer.toString('utf16le');
  }

  const utf8 = buffer.toString('utf8');
  if (utf8.includes('\uFFFD')) {
    return buffer.toString('latin1');
  }
  return utf8;
}

function detectDelimiter(headerLine) {
  const line = String(headerLine || '');
  const counts = {
    '\t': (line.match(/\t/g) || []).length,
    ';': (line.match(/;/g) || []).length,
    ',': (line.match(/,/g) || []).length
  };
  if (counts['\t'] >= counts[';'] && counts['\t'] >= counts[','] && counts['\t'] > 0) return '\t';
  if (counts[';'] >= counts[','] && counts[';'] > 0) return ';';
  if (counts[','] > 0) return ',';
  return '\t';
}

function parseDelimitedRows(text, delimiter) {
  const rows = [];
  let currentRow = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        currentField += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"' && currentField.length === 0) {
      inQuotes = true;
      continue;
    }

    if (ch === delimiter) {
      currentRow.push(currentField.trim());
      currentField = '';
      continue;
    }

    if (ch === '\r' && next === '\n') {
      currentRow.push(currentField.trim());
      rows.push(currentRow);
      currentRow = [];
      currentField = '';
      i++;
      continue;
    }

    if (ch === '\n' || ch === '\r') {
      currentRow.push(currentField.trim());
      rows.push(currentRow);
      currentRow = [];
      currentField = '';
      continue;
    }

    currentField += ch;
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField.trim());
    rows.push(currentRow);
  }

  return rows.filter((r) => r.some((cell) => cell !== ''));
}

function parseDelimitedTextToJson(rawText) {
  const cleanText = String(rawText || '').replace(/^\uFEFF/, '').trim();
  if (!cleanText) {
    return { delimiter: '\t', headers: [], rowCount: 0, rows: [] };
  }

  const firstLine = cleanText.split(/\r?\n/, 1)[0] || '';
  const delimiter = detectDelimiter(firstLine);
  const matrix = parseDelimitedRows(cleanText, delimiter);
  if (matrix.length === 0) {
    return { delimiter, headers: [], rowCount: 0, rows: [] };
  }

  // Deduplica nomes de colunas repetidos
  const seenHeaders = new Map();
  const headers = matrix[0].map((rawHeader, idx) => {
    const base = String(rawHeader || `col_${idx + 1}`).trim() || `col_${idx + 1}`;
    const count = seenHeaders.get(base) || 0;
    seenHeaders.set(base, count + 1);
    return count === 0 ? base : `${base}_${count + 1}`;
  });

  const rows = [];
  for (let i = 1; i < matrix.length; i++) {
    const cells = matrix[i];
    const obj = {};
    let hasAnyValue = false;
    for (let c = 0; c < headers.length; c++) {
      const val = c < cells.length ? cells[c] : '';
      if (val !== '') hasAnyValue = true;
      obj[headers[c]] = val;
    }
    if (hasAnyValue) rows.push(obj);
  }

  return {
    delimiter,
    headers,
    rowCount: rows.length,
    rows
  };
}

function normalizeHeaderKey(key) {
  return String(key || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();
}

function pickColumnValue(row, patterns = []) {
  if (!row || typeof row !== 'object') return '';
  const entries = Object.entries(row);
  for (const pat of patterns) {
    for (const [k, v] of entries) {
      const nk = normalizeHeaderKey(k);
      if (pat instanceof RegExp ? pat.test(nk) : nk === pat) {
        const str = String(v == null ? '' : v).trim();
        if (str !== '' && str !== '(Empty)' && str !== '-') return str;
      }
    }
  }
  return '';
}

/**
 * Converte uma linha JSON genérica da exportação M300 para o formato esperado
 * pelo RulesEngine, DeslocamentosConsolidator e ShiftTeamsReporter, mantendo os campos originais.
 */
function mapExportRowToDeslocamento(row) {
  if (!row || typeof row !== 'object') return null;

  const equipe = pickColumnValue(row, [
    /^EQUIPE$/, /^RECURSO$/, /^VIATURA$/, /^TEAM$/, /\bEQUIPE\b/, /\bRECURSO\b/
  ]);
  const ordem = pickColumnValue(row, [
    /^ORDEM$/, /^INCIDENCIA$/, /^NUM.*INCIDENCIA$/, /^OS$/, /^NUMERO$/, /\bORDEM\b/, /\bINCIDENCIA\b/
  ]);
  const polo = pickColumnValue(row, [/^POLO$/, /^REGIONAL$/, /^UNIDADE$/, /\bPOLO\b/]);
  const filial = pickColumnValue(row, [/^FILIAL$/, /^EMPRESA$/, /^PARCEIRA$/, /^BASE$/, /\bFILIAL\b/]);
  const eqStatus = pickColumnValue(row, [/^STATUS/, /^ESTADO/, /^SITUACAO/, /^ETAPA/]);
  const acionada = pickColumnValue(row, [/DESPACH/, /ACIONAD/, /ATRIBU/]);
  const emDeslocamento = pickColumnValue(row, [/DESLOC/, /CAMINHO/, /INICIO DESL/]);
  const noLocal = pickColumnValue(row, [/NO LOCAL/, /CHEGADA/, /ATENDIMENTO/]);
  const liberada = pickColumnValue(row, [/LIBERAD/, /CONCLUS/, /FINALIZ/, /FIM/]);

  if (!equipe && !ordem) return null;

  return {
    ...row,
    equipe,
    ordem,
    polo,
    filial,
    eqStatus,
    acionada,
    despachado: acionada,
    emDeslocamento,
    aCaminho: emDeslocamento,
    noLocal,
    liberada
  };
}

function cleanSpotfireCellValue(val) {
  if (val == null) return '';
  const s = String(val).trim();
  return s === '(Empty)' ? '' : s;
}

function cleanSpotfireRow(row) {
  const out = {};
  for (const [k, v] of Object.entries(row || {})) {
    out[k] = cleanSpotfireCellValue(v);
  }
  return out;
}

/**
 * Associa a tabela Deslocamentos (table2) dentro de cada equipe do Painel Acompanhamento (table1)
 * pelo campo "Equipe", adicionando o array `ordens: []` em cada equipe.
 */
function mergePainelWithDeslocamentos(painelRows = [], deslocamentosRows = []) {
  const ordensByEquipe = new Map();

  for (const rawDesl of (Array.isArray(deslocamentosRows) ? deslocamentosRows : [])) {
    const desl = cleanSpotfireRow(rawDesl);
    const eqName = String(desl.Equipe || desl.equipe || '').trim();
    if (!eqName) continue;
    const eqKey = eqName.toUpperCase();
    const ord = String(desl.Ordem || desl.ordem || '').trim();
    if (!ord) continue;

    if (!ordensByEquipe.has(eqKey)) ordensByEquipe.set(eqKey, []);
    ordensByEquipe.get(eqKey).push(desl);
  }

  const equipes = [];
  const seenEquipes = new Set();

  for (const rawPainel of (Array.isArray(painelRows) ? painelRows : [])) {
    const painel = cleanSpotfireRow(rawPainel);
    const eqName = String(painel.Equipe || painel.equipe || '').trim();
    if (!eqName) continue;
    const eqKey = eqName.toUpperCase();
    seenEquipes.add(eqKey);

    equipes.push({
      ...painel,
      ordens: ordensByEquipe.get(eqKey) || []
    });
  }

  // Inclui eventual equipe que apareceu só em Deslocamentos mas não no Painel
  for (const [eqKey, ordList] of ordensByEquipe.entries()) {
    if (seenEquipes.has(eqKey)) continue;
    equipes.push({
      Equipe: eqKey,
      ordens: ordList
    });
  }

  return equipes;
}

function parseHHMMToMinutes(val) {
  const m = String(val || '').trim().match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const h = parseInt(m[1], 10);
  const min = parseInt(m[2], 10);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

function hasActiveOrderInList(ordens = []) {
  if (!Array.isArray(ordens) || ordens.length === 0) return false;
  return ordens.some((o) => {
    if (!o) return false;
    if (String(o['Em Atendimento'] || '').trim() === '1') return true;
    const lib = String(o.liberada || o.Liberada || '').trim();
    if (lib) return false;
    const hasStage = Boolean(
      String(o['No Local'] || '').trim() ||
      String(o['A Caminho'] || '').trim() ||
      String(o.Despachado || '').trim()
    );
    return hasStage;
  });
}

/**
 * Classifica uma equipe do Painel Acompanhamento (+ ordens[]) em:
 * - emTurno
 * - turnoAindaComecara
 * - turnoFinalizado
 */
function classifyEquipeShiftStatus(eq, nowDate = new Date()) {
  const emTrabalho = String(eq && eq['Em Trabalho'] || '').trim().toUpperCase() === 'SIM';
  const login = String(eq && eq.Login || '').trim();
  const logoff = String(eq && eq.LogOff || '').trim();
  const inicioCalend = String(eq && (eq['Inicio Calendário'] || eq['Início Calendário']) || '').trim();
  const ordens = Array.isArray(eq && eq.ordens) ? eq.ordens : [];
  const hasActiveOrder = hasActiveOrderInList(ordens);

  // 1. Em Turno
  if (emTrabalho) {
    return { bucket: 'emTurno', statusTurno: 'EM_TURNO', motivoTurno: 'Em Trabalho = Sim' };
  }
  if (hasActiveOrder) {
    return { bucket: 'emTurno', statusTurno: 'EM_TURNO', motivoTurno: 'Ordem ativa em deslocamento/atendimento' };
  }
  if (login && !logoff) {
    return { bucket: 'emTurno', statusTurno: 'EM_TURNO', motivoTurno: 'Login ativo sem LogOff' };
  }

  // 2. Turno Futuro (Início Calendário futuro e sem ordens no dia)
  const nowMin = nowDate.getHours() * 60 + nowDate.getMinutes();
  const inicioMin = parseHHMMToMinutes(inicioCalend);
  if (inicioMin !== null && inicioMin > nowMin && ordens.length === 0) {
    return {
      bucket: 'turnoFuturo',
      statusTurno: 'TURNO_FUTURO',
      motivoTurno: logoff
        ? `Início previsto às ${inicioCalend} (logoff residual às ${logoff})`
        : `Início previsto às ${inicioCalend}`
    };
  }

  // 3. Turno Finalizado (ou não apresentada)
  if (logoff) {
    return { bucket: 'turnoFinalizado', statusTurno: 'TURNO_FINALIZADO', motivoTurno: `LogOff às ${logoff}` };
  }
  if (!login && ordens.length === 0) {
    return { bucket: 'turnoFinalizado', statusTurno: 'NAO_APRESENTADA', motivoTurno: 'Sem login / não se apresentou' };
  }
  return { bucket: 'turnoFinalizado', statusTurno: 'TURNO_FINALIZADO', motivoTurno: 'Turno encerrado' };
}

function groupEquipesByShiftStatus(equipes = [], nowDate = new Date()) {
  const emTurno = [];
  const turnoFuturo = [];
  const turnoFinalizado = [];
  let totalOrdens = 0;

  for (const eq of (Array.isArray(equipes) ? equipes : [])) {
    const cls = classifyEquipeShiftStatus(eq, nowDate);
    const enriched = {
      ...eq,
      statusTurno: cls.statusTurno,
      motivoTurno: cls.motivoTurno
    };
    totalOrdens += Array.isArray(eq.ordens) ? eq.ordens.length : 0;

    if (cls.bucket === 'emTurno') emTurno.push(enriched);
    else if (cls.bucket === 'turnoFuturo') turnoFuturo.push(enriched);
    else turnoFinalizado.push(enriched);
  }

  return {
    resumo: {
      totalEquipes: emTurno.length + turnoFuturo.length + turnoFinalizado.length,
      emTurno: emTurno.length,
      turnoFuturo: turnoFuturo.length,
      turnoFinalizado: turnoFinalizado.length,
      totalOrdens
    },
    emTurno,
    turnoFuturo,
    turnoFinalizado
  };
}

/**
 * Converte o array unificado `equipes` (Painel + ordens[]) nos artefatos usados
 * por RulesEngine, DeslocamentosConsolidator e ShiftTeamsReporter.
 */
function buildM300ArtifactsFromEquipes(equipes = [], poloFilter = '') {
  const targetPolo = String(poloFilter || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .trim().toUpperCase();

  const deslocamentos = [];
  const teamsInfoMap = {};
  const filteredEquipes = [];

  for (const eq of (Array.isArray(equipes) ? equipes : [])) {
    const eqName = String(eq.Equipe || eq.equipe || '').trim();
    if (!eqName) continue;
    const eqUpper = eqName.toUpperCase();

    const baseDapNorm = String(eq['Base DAP'] || eq.polo || '')
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .trim().toUpperCase();
    if (targetPolo && baseDapNorm && !baseDapNorm.includes(targetPolo)) {
      continue;
    }

    const shiftCls = classifyEquipeShiftStatus(eq);
    const enrichedEq = { ...eq, statusTurno: shiftCls.statusTurno, motivoTurno: shiftCls.motivoTurno };
    filteredEquipes.push(enrichedEq);

    const ordens = Array.isArray(eq.ordens) ? eq.ordens : [];
    const statusDesloc = String(eq['Status Desloc'] || '').trim();
    const emTrabalho = shiftCls.bucket === 'emTurno';
    const login = String(eq.Login || '').trim();
    const logoff = String(eq.LogOff || '').trim();
    const fimCalend = String(eq['Fim calendário'] || eq['Fim Calendário'] || '').trim();
    const inicioCalend = String(eq['Inicio Calendário'] || eq['Início Calendário'] || '').trim();
    const placa = String(eq.Placa || '').trim();

    const incidents = [];
    for (const o of ordens) {
      const ordNum = String(o.Ordem || o.ordem || '').trim();
      const desp = String(o.Despachado || '').trim();
      const aCam = String(o['A Caminho'] || '').trim();
      const noLoc = String(o['No Local'] || '').trim();
      const lib = String(o.liberada || o.Liberada || '').trim();

      deslocamentos.push({
        ...o,
        equipe: eqName,
        ordem: ordNum,
        polo: eq['Base DAP'] || '',
        filial: eq.Base || '',
        eqStatus: statusDesloc,
        acionada: desp,
        despachado: desp,
        emDeslocamento: aCam,
        aCaminho: aCam,
        noLocal: noLoc,
        liberada: lib,
        emTrabalho,
        login,
        logoff
      });

      if (ordNum) {
        incidents.push({
          ordem: ordNum,
          ORDEM: ordNum,
          assigned_raw: desp || null,
          dispatched_raw: aCam || null,
          arrival_raw: noLoc || null,
          released_raw: lib || null,
          status: lib ? 'CONCLUIDA' : (noLoc ? 'NO LOCAL' : (aCam ? 'A CAMINHO' : (desp ? 'DESPACHADA' : statusDesloc)))
        });
      }
    }

    // Também inclui a equipe em deslocamentos mesmo se ainda não tiver ordens, caso esteja em turno
    if (ordens.length === 0 && emTrabalho) {
      deslocamentos.push({
        equipe: eqName,
        ordem: '',
        polo: eq['Base DAP'] || '',
        filial: eq.Base || '',
        eqStatus: statusDesloc,
        acionada: '',
        despachado: '',
        emDeslocamento: '',
        aCaminho: '',
        noLocal: '',
        liberada: '',
        emTrabalho,
        login,
        logoff
      });
    }

    const teamInfo = {
      team: eqName,
      filial: eq.Base || 'N/D',
      status: statusDesloc || (emTrabalho ? 'Ativa' : 'Fora de Turno'),
      plate: placa || 'N/A',
      shiftStart: login || '-',
      shiftEnd: fimCalend || '-',
      scheduledStart: inicioCalend || '-',
      logoff: logoff || null,
      emTrabalho,
      tipoEquipe: eq['Tipo Equipe'] || '',
      baseDap: eq['Base DAP'] || '',
      onBreak: /refei[cç][aã]o|intervalo/i.test(statusDesloc),
      incidents
    };
    teamsInfoMap[eqName] = teamInfo;
    teamsInfoMap[eqUpper] = teamInfo;
  }

  return {
    equipes: filteredEquipes,
    deslocamentos,
    teamsInfoMap
  };
}

module.exports = {
  decodeSpotfireBuffer,
  parseDelimitedTextToJson,
  mapExportRowToDeslocamento,
  cleanSpotfireCellValue,
  mergePainelWithDeslocamentos,
  classifyEquipeShiftStatus,
  groupEquipesByShiftStatus,
  buildM300ArtifactsFromEquipes
};
