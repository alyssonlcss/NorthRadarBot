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

module.exports = {
  decodeSpotfireBuffer,
  parseDelimitedTextToJson,
  mapExportRowToDeslocamento
};
