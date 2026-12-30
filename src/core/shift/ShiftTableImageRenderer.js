/**
 * ShiftTableImageRenderer
 *
 * Gera um único card HTML executivo (tema claro) unificando a tabela de Tempo Real
 * com as Equipes Extras por Base:
 * - Emergência: Própria / Parceira (separadas por barra)
 * - Manutenção: Leve / Pesada (separadas por barra, incluindo EP em Pesada)
 * - Demais tipos de Extras em colunas dedicadas por base
 *
 * Renderiza para PNG de alta nitidez via Electron BrowserWindow oculta.
 */

function escapeHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const COLUMN_ABBREV_MAP = {
  'LINHA VIVA': { abbr: 'LV', full: 'Linha Viva' },
  'PODA': { abbr: 'PD', full: 'Poda' },
  'PODA PES.': { abbr: 'PD', full: 'Poda' },
  'PODA LEVE': { abbr: 'PD', full: 'Poda' },
  'COMERCIAL': { abbr: 'COM', full: 'Comercial' },
  'OBRAS': { abbr: 'OB', full: 'Obras' },
  'PERDAS': { abbr: 'PR', full: 'Perdas' },
  'INSPETOR': { abbr: 'INS', full: 'Inspetor' },
  'INSPECAO': { abbr: 'INS', full: 'Inspeção' },
  'MOTORIZADA': { abbr: 'MOT', full: 'Motorizada' },
  'MEDICAO': { abbr: 'MED', full: 'Medição' },
  'FISCALIZ.': { abbr: 'FIS', full: 'Fiscalização' },
  'LIG. NOVA': { abbr: 'LN', full: 'Lig. Nova' },
  'RECONST.': { abbr: 'REC', full: 'Reconstrução' },
  'TERMOG.': { abbr: 'TER', full: 'Termografia' },
  'SUBEST.': { abbr: 'SE', full: 'Subestação' },
  'PLANTAO': { abbr: 'PLT', full: 'Plantão' },
  'APOIO': { abbr: 'AP', full: 'Apoio' },
  'EXTRA': { abbr: 'EXT', full: 'Extra' }
};

function getExtraColumnMeta(tipo) {
  const clean = String(tipo || '').trim();
  const norm = clean.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/\s+/g, ' ');
  if (COLUMN_ABBREV_MAP[norm]) return COLUMN_ABBREV_MAP[norm];
  const letters = norm.replace(/[^A-Z0-9]/g, '');
  const abbr = (letters.slice(0, 3) || 'EXT').toUpperCase();
  return { abbr, full: clean || 'Extra' };
}

function isManutLeve(tipo) {
  return /^manut\.?\s*leve$/i.test(String(tipo || '').trim());
}

function isManutPesada(tipo) {
  return /^manut\.?\s*pes(\.|ada)?$/i.test(String(tipo || '').trim());
}

function buildUnifiedExtrasColumns(bases = []) {
  let totalManutLeve = 0;
  let totalManutPes = 0;
  const otherTotals = new Map();

  for (const b of bases) {
    for (const item of (Array.isArray(b.extrasByType) ? b.extrasByType : [])) {
      if (!item || !item.tipo) continue;
      const count = Number(item.count || 0);
      if (count <= 0) continue;
      if (isManutLeve(item.tipo)) {
        totalManutLeve += count;
      } else if (isManutPesada(item.tipo)) {
        totalManutPes += count;
      } else {
        otherTotals.set(item.tipo, (otherTotals.get(item.tipo) || 0) + count);
      }
    }
  }

  const otherCols = Array.from(otherTotals.entries())
    .sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0], 'pt-BR'))
    .map(([tipo, total]) => {
      const meta = getExtraColumnMeta(tipo);
      return { tipo, total, abbr: meta.abbr, full: meta.full };
    });

  return {
    hasManut: (totalManutLeve + totalManutPes) > 0,
    totalManutLeve,
    totalManutPes,
    otherCols
  };
}

function getBaseExtrasBreakdown(base) {
  let manutLeve = 0;
  let manutPes = 0;
  const otherMap = new Map();

  for (const item of (Array.isArray(base.extrasByType) ? base.extrasByType : [])) {
    if (!item || !item.tipo) continue;
    const count = Number(item.count || 0);
    if (isManutLeve(item.tipo)) manutLeve += count;
    else if (isManutPesada(item.tipo)) manutPes += count;
    else otherMap.set(item.tipo, (otherMap.get(item.tipo) || 0) + count);
  }

  return { manutLeve, manutPes, otherMap };
}

function formatPairCell(a, b, activeClass) {
  const numA = Number(a || 0);
  const numB = Number(b || 0);
  const clsA = numA > 0 ? activeClass : 'col-zero';
  const clsB = numB > 0 ? activeClass : 'col-zero';
  return `<span class="${clsA}">${numA}</span><span class="slash">|</span><span class="${clsB}">${numB}</span>`;
}

function buildShiftReportHtml(report) {
  const schedLabel = (report.schedule && report.schedule.label) ? report.schedule.label : 'Equipes em Turno';
  const rt = report.realtime || { emergencyTotal: 0, emergencyPropria: 0, emergencyParceira: 0, extrasTotal: 0, bases: [] };
  const bases = Array.isArray(rt.bases) ? rt.bases : [];
  const rtTotal = (rt.emergencyTotal || 0) + (rt.extrasTotal || 0);

  const extrasCols = buildUnifiedExtrasColumns(bases);
  const activeExtraLabels = [
    ...(extrasCols.hasManut ? ['Manutenção'] : []),
    ...extrasCols.otherCols.map((c) => c.tipo)
  ];
  const extrasKpiSub = activeExtraLabels.length > 0
    ? activeExtraLabels.join(' | ')
    : 'Nenhuma extra em turno';
  const totalDataCols = 3 + (extrasCols.hasManut ? 1 : 0) + extrasCols.otherCols.length;
  const width = totalDataCols > 7 ? Math.min(1040, 820 + (totalDataCols - 7) * 75) : 820;
  const compact = totalDataCols >= 7;

  const manutThHtml = extrasCols.hasManut
    ? `<th class="col-num"><div class="th-main">MAN</div><div class="th-sub">Leve | Pes.</div></th>`
    : '';
  const otherThHtml = extrasCols.otherCols
    .map((c) => `<th class="col-num"><div class="th-main">${escapeHtml(c.abbr)}</div></th>`)
    .join('');

  const legendItems = [
    '<span><strong>EMG</strong>: Emergência (Próp.: Própria, Parc.: Parceira)</span>',
    ...(extrasCols.hasManut ? ['<span><strong>MAN</strong>: Manutenção (Leve, Pes.: Pesada)</span>'] : []),
    ...extrasCols.otherCols.map((c) => `<span><strong>${escapeHtml(c.abbr)}</strong>: ${escapeHtml(c.full)}</span>`)
  ];
  const legendHtml = legendItems.join('<span class="leg-sep">•</span>');

  const rowsHtml = bases.map((b) => {
    const baseTotal = (b.emergencyTotal || 0) + (b.extrasTotal || 0);
    const { manutLeve, manutPes, otherMap } = getBaseExtrasBreakdown(b);
    const manutTdHtml = extrasCols.hasManut
      ? `<td class="col-num">${formatPairCell(manutLeve, manutPes, 'col-extra')}</td>`
      : '';
    const otherTdHtml = extrasCols.otherCols.map((c) => {
      const val = otherMap.get(c.tipo) || 0;
      return `<td class="col-num ${val > 0 ? 'col-extra' : 'col-zero'}">${val}</td>`;
    }).join('');

    return `
      <tr>
        <td class="col-base">${escapeHtml(b.baseName)}</td>
        <td class="col-num col-total">${baseTotal}</td>
        <td class="col-num">${formatPairCell(b.emergencyPropria, b.emergencyParceira, 'col-emerg')}</td>
        ${manutTdHtml}
        ${otherTdHtml}
      </tr>
    `;
  }).join('');

  const manutFootHtml = extrasCols.hasManut
    ? `<td class="col-num">${formatPairCell(extrasCols.totalManutLeve, extrasCols.totalManutPes, 'col-extra')}</td>`
    : '';
  const otherFootHtml = extrasCols.otherCols
    .map((c) => `<td class="col-num col-extra">${c.total}</td>`)
    .join('');

  return {
    width,
    html: `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: ${width}px;
    background: #f1f5f9;
    color: #0f172a;
    font-family: 'Segoe UI', -apple-system, BlinkMacSystemFont, Roboto, Arial, sans-serif;
    padding: 16px;
  }
  .card {
    background: #ffffff;
    border: 1px solid #cbd5e1;
    border-radius: 18px;
    padding: 24px 26px;
    box-shadow: 0 8px 24px rgba(15, 23, 42, 0.08);
  }
  .header {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    border-bottom: 2px solid #e2e8f0;
    padding-bottom: 16px;
    margin-bottom: 20px;
  }
  .title {
    font-size: 33px;
    font-weight: 800;
    color: #0f172a;
    letter-spacing: 0.3px;
    line-height: 1.15;
  }
  .subtitle {
    margin-top: 6px;
    font-size: 19px;
    color: #475569;
  }
  .pill-polo {
    background: #dbeafe;
    border: 1px solid #93c5fd;
    color: #1d4ed8;
    padding: 8px 18px;
    border-radius: 999px;
    font-size: 19px;
    font-weight: 800;
    letter-spacing: 0.6px;
    white-space: nowrap;
  }
  .kpi-row {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 12px;
    margin-bottom: 22px;
  }
  .kpi {
    background: #f8fafc;
    border: 1px solid #cbd5e1;
    border-radius: 14px;
    padding: 14px 16px;
  }
  .kpi-label {
    font-size: 15px;
    text-transform: uppercase;
    letter-spacing: 0.5px;
    color: #475569;
    font-weight: 700;
  }
  .kpi-val {
    font-size: 42px;
    font-weight: 800;
    margin-top: 4px;
    line-height: 1.08;
  }
  .kpi-sub {
    font-size: 16px;
    color: #475569;
    margin-top: 6px;
  }
  .val-total { color: #0284c7; }
  .val-emerg { color: #059669; }
  .val-extra { color: #d97706; }
  .section { margin-top: 16px; }
  .section-title {
    font-size: 20px;
    font-weight: 800;
    letter-spacing: 0.4px;
    color: #0369a1;
    margin-bottom: 12px;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    border-radius: 12px;
    overflow: hidden;
    background: #ffffff;
    border: 1px solid #cbd5e1;
  }
  thead th {
    background: #e2e8f0;
    color: #1e293b;
    font-size: ${compact ? '15px' : '17px'};
    font-weight: 800;
    text-transform: uppercase;
    letter-spacing: 0.25px;
    padding: 12px 8px 10px;
    border-bottom: 2px solid #cbd5e1;
    white-space: nowrap;
    vertical-align: top;
  }
  .th-main {
    line-height: 1.15;
  }
  .th-sub {
    font-size: ${compact ? '11px' : '12px'};
    font-weight: 700;
    color: #475569;
    text-transform: none;
    letter-spacing: 0.1px;
    margin-top: 3px;
    line-height: 1.1;
  }
  tbody td {
    padding: 13px 8px;
    font-size: ${compact ? '20px' : '22px'};
    border-bottom: 1px solid #e2e8f0;
    color: #0f172a;
    white-space: nowrap;
  }
  tbody tr:nth-child(even) { background: #f8fafc; }
  tfoot td {
    background: #e0f2fe;
    padding: 14px 8px;
    font-size: ${compact ? '20px' : '22px'};
    font-weight: 800;
    color: #0f172a;
    border-top: 2px solid #0284c7;
    white-space: nowrap;
  }
  .col-base { text-align: left; font-weight: 700; padding-left: 14px; }
  .col-num { text-align: center; font-variant-numeric: tabular-nums; }
  .col-total { color: #0284c7; font-weight: 800; }
  .col-emerg { color: #059669; font-weight: 700; }
  .col-extra { color: #d97706; font-weight: 700; }
  .col-zero { color: #94a3b8; font-weight: 500; }
  .slash { color: #94a3b8; font-weight: 500; margin: 0 5px; }
  .table-legend {
    margin-top: 10px;
    padding: 7px 12px;
    background: #f8fafc;
    border: 1px solid #e2e8f0;
    border-radius: 8px;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 8px;
    font-size: 12px;
    color: #64748b;
    line-height: 1.35;
  }
  .table-legend strong { color: #334155; font-weight: 700; }
  .leg-sep { color: #cbd5e1; }
  .footer {
    margin-top: 18px;
    display: flex;
    justify-content: space-between;
    font-size: 15px;
    color: #64748b;
  }
</style>
</head>
<body>
  <div class="card" id="captureRoot">
    <div class="header">
      <div>
        <div class="title">📋 EQUIPES EM TURNO</div>
        <div class="subtitle">🕐 ${escapeHtml(schedLabel)} • ${escapeHtml(report.generatedAtLabel || '')}</div>
      </div>
      <div class="pill-polo">POLO ${escapeHtml(report.polo)}</div>
    </div>

    <div class="kpi-row">
      <div class="kpi">
        <div class="kpi-label">Total em Turno</div>
        <div class="kpi-val val-total">${rtTotal}</div>
        <div class="kpi-sub">Emergenciais + Extras</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Emergenciais</div>
        <div class="kpi-val val-emerg">${rt.emergencyTotal}</div>
        <div class="kpi-sub">${rt.emergencyPropria} Próprias / ${rt.emergencyParceira} Parceiras</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Extras em Turno</div>
        <div class="kpi-val val-extra">${rt.extrasTotal}</div>
        <div class="kpi-sub">${escapeHtml(extrasKpiSub)}</div>
      </div>
    </div>

    <div class="section">
      <div class="section-title">📊 TEMPO REAL (AGORA) — POR BASE</div>
      <table>
        <thead>
          <tr>
            <th class="col-base"><div class="th-main">Base</div></th>
            <th class="col-num"><div class="th-main">Total</div></th>
            <th class="col-num"><div class="th-main">EMG</div><div class="th-sub">Próp. | Parc.</div></th>
            ${manutThHtml}
            ${otherThHtml}
          </tr>
        </thead>
        <tbody>
          ${rowsHtml}
        </tbody>
        <tfoot>
          <tr>
            <td class="col-base">TOTAL POLO</td>
            <td class="col-num col-total">${rtTotal}</td>
            <td class="col-num">${formatPairCell(rt.emergencyPropria, rt.emergencyParceira, 'col-emerg')}</td>
            ${manutFootHtml}
            ${otherFootHtml}
          </tr>
        </tfoot>
      </table>
      <div class="table-legend">${legendHtml}</div>
    </div>

    <div class="footer">
      <span>NorthRadarBot • Alysson Pinheiro</span>
    </div>
  </div>
</body>
</html>`
  };
}

async function renderHtmlToPng(html, width = 860) {
  let BrowserWindow = null;
  try {
    const electron = require('electron');
    BrowserWindow = electron && electron.BrowserWindow;
  } catch (_) {
    return null;
  }
  if (!BrowserWindow) return null;

  const win = new BrowserWindow({
    width,
    height: 920,
    show: false,
    frame: false,
    transparent: false,
    backgroundColor: '#f1f5f9',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true
    }
  });

  try {
    const dataUri = `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
    await win.loadURL(dataUri);
    await new Promise((r) => setTimeout(r, 120));

    const contentHeight = await win.webContents.executeJavaScript(
      'Math.ceil(document.body.getBoundingClientRect().height)'
    );
    const safeHeight = Math.max(260, Math.min(1800, Number(contentHeight) || 600));
    win.setContentSize(width, safeHeight);
    await new Promise((r) => setTimeout(r, 80));

    const nativeImg = await win.webContents.capturePage({ x: 0, y: 0, width, height: safeHeight });
    const buffer = nativeImg.toPNG();
    if (!buffer || buffer.length === 0) return null;
    return {
      buffer,
      dataUrl: `data:image/png;base64,${buffer.toString('base64')}`
    };
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}

/**
 * Renderiza o card HTML unificado da Regra 9 para PNG via Electron BrowserWindow oculta.
 */
async function renderShiftReportPng(report) {
  const { html, width } = buildShiftReportHtml(report);
  return renderHtmlToPng(html, width);
}

module.exports = {
  escapeHtml,
  buildUnifiedExtrasColumns,
  renderHtmlToPng,
  buildShiftReportHtml,
  renderShiftReportPng
};
