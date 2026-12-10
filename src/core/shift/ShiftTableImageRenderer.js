/**
 * ShiftTableImageRenderer
 *
 * Gera um card HTML estilizado (tema claro executivo) com a tabela de Tempo Real
 * da Regra 9 e renderiza para PNG de alta nitidez usando uma janela oculta do Electron.
 */

function escapeHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildShiftReportHtml(report) {
  const schedLabel = (report.schedule && report.schedule.label) ? report.schedule.label : 'Equipes em Turno';
  const rt = report.realtime || { emergencyTotal: 0, emergencyPropria: 0, emergencyParceira: 0, extrasTotal: 0, bases: [] };
  const rtTotal = (rt.emergencyTotal || 0) + (rt.extrasTotal || 0);

  const rtRowsHtml = (rt.bases || []).map((b) => {
    const baseTotal = (b.emergencyTotal || 0) + (b.extrasTotal || 0);
    return `
      <tr>
        <td class="col-base">${escapeHtml(b.baseName)}</td>
        <td class="col-num col-total">${baseTotal}</td>
        <td class="col-num col-emerg">${b.emergencyTotal}</td>
        <td class="col-num">${b.emergencyPropria}</td>
        <td class="col-num">${b.emergencyParceira}</td>
        <td class="col-num col-extra">${b.extrasTotal}</td>
      </tr>
    `;
  }).join('');

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: 820px;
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
    font-size: 34px;
    font-weight: 800;
    color: #0f172a;
    letter-spacing: 0.3px;
    line-height: 1.15;
  }
  .subtitle {
    margin-top: 6px;
    font-size: 20px;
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
    font-size: 16px;
    text-transform: uppercase;
    letter-spacing: 0.5px;
    color: #475569;
    font-weight: 700;
  }
  .kpi-val {
    font-size: 44px;
    font-weight: 800;
    margin-top: 4px;
    line-height: 1.08;
  }
  .kpi-sub {
    font-size: 17px;
    color: #475569;
    margin-top: 6px;
  }
  .val-total { color: #0284c7; }
  .val-emerg { color: #059669; }
  .val-extra { color: #d97706; }
  .section { margin-top: 18px; }
  .section-title {
    font-size: 21px;
    font-weight: 800;
    letter-spacing: 0.4px;
    color: #0369a1;
    margin-bottom: 12px;
  }
  .section-title.forecast { color: #7e22ce; }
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
    font-size: 18px;
    font-weight: 800;
    text-transform: uppercase;
    letter-spacing: 0.3px;
    padding: 14px 8px;
    border-bottom: 2px solid #cbd5e1;
    white-space: nowrap;
  }
  tbody td {
    padding: 14px 8px;
    font-size: 24px;
    border-bottom: 1px solid #e2e8f0;
    color: #0f172a;
  }
  tbody tr:nth-child(even) { background: #f8fafc; }
  tfoot td {
    background: #e0f2fe;
    padding: 15px 8px;
    font-size: 24px;
    font-weight: 800;
    color: #0f172a;
    border-top: 2px solid #0284c7;
  }
  .col-base { text-align: left; font-weight: 700; padding-left: 14px; }
  .col-num { text-align: center; font-variant-numeric: tabular-nums; }
  .col-total { color: #0284c7; font-weight: 800; }
  .col-emerg { color: #059669; font-weight: 700; }
  .col-extra { color: #d97706; font-weight: 700; }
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
        <div class="kpi-sub">Apoio / Obras / Poda</div>
      </div>
    </div>

    <div class="section">
      <div class="section-title">📊 TEMPO REAL (AGORA) — POR BASE</div>
      <table>
        <thead>
          <tr>
            <th class="col-base">Base</th>
            <th class="col-num">Total</th>
            <th class="col-num">Emerg.</th>
            <th class="col-num">Próprias</th>
            <th class="col-num">Parceiras</th>
            <th class="col-num">Extras</th>
          </tr>
        </thead>
        <tbody>
          ${rtRowsHtml}
        </tbody>
        <tfoot>
          <tr>
            <td class="col-base">TOTAL POLO</td>
            <td class="col-num col-total">${rtTotal}</td>
            <td class="col-num col-emerg">${rt.emergencyTotal}</td>
            <td class="col-num">${rt.emergencyPropria}</td>
            <td class="col-num">${rt.emergencyParceira}</td>
            <td class="col-num col-extra">${rt.extrasTotal}</td>
          </tr>
        </tfoot>
      </table>
    </div>

    <div class="footer">
      <span>NorthRadarBot • Monitoramento Operacional</span>
      <span>Fonte: Tempo Real</span>
    </div>
  </div>
</body>
</html>`;
}

/**
 * Renderiza o card HTML da Regra 9 para PNG via Electron BrowserWindow oculta.
 * Retorna `{ buffer, dataUrl }` ou `null` se executado fora do processo principal do Electron.
 */
async function renderShiftReportPng(report) {
  let BrowserWindow = null;
  try {
    const electron = require('electron');
    BrowserWindow = electron && electron.BrowserWindow;
  } catch (_) {
    return null;
  }
  if (!BrowserWindow) return null;

  const html = buildShiftReportHtml(report);
  const win = new BrowserWindow({
    width: 820,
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
    win.setContentSize(820, safeHeight);
    await new Promise((r) => setTimeout(r, 80));

    const nativeImg = await win.webContents.capturePage({ x: 0, y: 0, width: 820, height: safeHeight });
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

module.exports = {
  buildShiftReportHtml,
  renderShiftReportPng
};
