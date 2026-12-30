/**
 * ShiftExtrasTableRenderer
 *
 * Gera a segunda imagem PNG (mesmo tema executivo da tabela padrão)
 * detalhando as Equipes Extras em turno por Base e por Tipo.
 */

const { escapeHtml, renderHtmlToPng } = require('./ShiftTableImageRenderer');

function collectExtrasTypeColumns(bases = []) {
  const totalsByType = new Map();
  for (const b of bases) {
    for (const item of (Array.isArray(b.extrasByType) ? b.extrasByType : [])) {
      if (!item || !item.tipo) continue;
      totalsByType.set(item.tipo, (totalsByType.get(item.tipo) || 0) + Number(item.count || 0));
    }
  }
  return Array.from(totalsByType.entries())
    .sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0], 'pt-BR'))
    .map(([tipo, total]) => ({ tipo, total }));
}

function buildShiftExtrasHtml(report) {
  const schedLabel = (report.schedule && report.schedule.label) ? report.schedule.label : 'Equipes em Turno';
  const rt = report.realtime || { extrasTotal: 0, bases: [] };
  const bases = Array.isArray(rt.bases) ? rt.bases : [];
  const typeCols = collectExtrasTypeColumns(bases);
  const width = typeCols.length > 5 ? Math.min(1100, 820 + (typeCols.length - 5) * 95) : 820;
  const compact = typeCols.length > 4;

  const headerColsHtml = typeCols.map((c) => `<th class="col-num">${escapeHtml(c.tipo)}</th>`).join('');

  const rowsHtml = bases.map((b) => {
    const countMap = new Map(
      (Array.isArray(b.extrasByType) ? b.extrasByType : []).map((t) => [t.tipo, Number(t.count || 0)])
    );
    const typeCells = typeCols.map((c) => {
      const val = countMap.get(c.tipo) || 0;
      const cls = val > 0 ? 'col-num col-extra' : 'col-num col-zero';
      return `<td class="${cls}">${val}</td>`;
    }).join('');
    return `
      <tr>
        <td class="col-base">${escapeHtml(b.baseName)}</td>
        <td class="col-num col-total">${Number(b.extrasTotal || 0)}</td>
        ${typeCells}
      </tr>
    `;
  }).join('');

  const footerColsHtml = typeCols.map((c) => `<td class="col-num col-extra">${c.total}</td>`).join('');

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
    margin-bottom: 18px;
  }
  .title {
    font-size: 32px;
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
    background: #fef3c7;
    border: 1px solid #fcd34d;
    color: #b45309;
    padding: 8px 18px;
    border-radius: 999px;
    font-size: 19px;
    font-weight: 800;
    letter-spacing: 0.6px;
    white-space: nowrap;
  }
  .section-title {
    font-size: 20px;
    font-weight: 800;
    letter-spacing: 0.4px;
    color: #b45309;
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
    letter-spacing: 0.2px;
    padding: 13px 8px;
    border-bottom: 2px solid #cbd5e1;
    white-space: nowrap;
  }
  tbody td {
    padding: 13px 8px;
    font-size: ${compact ? '21px' : '23px'};
    border-bottom: 1px solid #e2e8f0;
    color: #0f172a;
  }
  tbody tr:nth-child(even) { background: #f8fafc; }
  tfoot td {
    background: #fef3c7;
    padding: 14px 8px;
    font-size: ${compact ? '21px' : '23px'};
    font-weight: 800;
    color: #0f172a;
    border-top: 2px solid #d97706;
  }
  .col-base { text-align: left; font-weight: 700; padding-left: 14px; }
  .col-num { text-align: center; font-variant-numeric: tabular-nums; }
  .col-total { color: #0284c7; font-weight: 800; }
  .col-extra { color: #d97706; font-weight: 700; }
  .col-zero { color: #94a3b8; font-weight: 500; }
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
        <div class="title">🛠️ EQUIPES EXTRAS EM TURNO</div>
        <div class="subtitle">🕐 ${escapeHtml(schedLabel)} • ${escapeHtml(report.generatedAtLabel || '')}</div>
      </div>
      <div class="pill-polo">POLO ${escapeHtml(report.polo)}</div>
    </div>

    <div class="section">
      <div class="section-title">📊 DETALHAMENTO DE EXTRAS — POR BASE</div>
      <table>
        <thead>
          <tr>
            <th class="col-base">Base</th>
            <th class="col-num">Total</th>
            ${headerColsHtml}
          </tr>
        </thead>
        <tbody>
          ${rowsHtml}
        </tbody>
        <tfoot>
          <tr>
            <td class="col-base">TOTAL POLO</td>
            <td class="col-num col-total">${Number(rt.extrasTotal || 0)}</td>
            ${footerColsHtml}
          </tr>
        </tfoot>
      </table>
    </div>

    <div class="footer">
      <span>NorthRadarBot • Monitoramento Operacional</span>
      <span>Fonte: Tempo Real (Extras por Tipo)</span>
    </div>
  </div>
</body>
</html>`
  };
}

async function renderShiftExtrasPng(report) {
  const { html, width } = buildShiftExtrasHtml(report);
  return renderHtmlToPng(html, width);
}

module.exports = {
  collectExtrasTypeColumns,
  buildShiftExtrasHtml,
  renderShiftExtrasPng
};
