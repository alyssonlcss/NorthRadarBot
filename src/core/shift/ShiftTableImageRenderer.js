/**
 * ShiftTableImageRenderer
 *
 * Gera um card HTML estilizado (tema escuro executivo) com a tabela de Tempo Real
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
    width: 760px;
    background: #0b1220;
    color: #e2e8f0;
    font-family: 'Segoe UI', -apple-system, BlinkMacSystemFont, Roboto, Arial, sans-serif;
    padding: 20px;
  }
  .card {
    background: linear-gradient(180deg, #111c33 0%, #0f172a 100%);
    border: 1px solid #26344d;
    border-radius: 16px;
    padding: 24px 26px;
    box-shadow: 0 12px 30px rgba(0, 0, 0, 0.45);
  }
  .header {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    border-bottom: 1px solid #23314a;
    padding-bottom: 16px;
    margin-bottom: 18px;
  }
  .title {
    font-size: 26px;
    font-weight: 800;
    color: #f8fafc;
    letter-spacing: 0.3px;
  }
  .subtitle {
    margin-top: 6px;
    font-size: 16px;
    color: #94a3b8;
  }
  .pill-polo {
    background: rgba(59, 130, 246, 0.18);
    border: 1px solid rgba(59, 130, 246, 0.45);
    color: #60a5fa;
    padding: 7px 16px;
    border-radius: 999px;
    font-size: 15px;
    font-weight: 800;
    letter-spacing: 0.6px;
    white-space: nowrap;
  }
  .kpi-row {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 12px;
    margin-bottom: 20px;
  }
  .kpi {
    background: #16233d;
    border: 1px solid #263654;
    border-radius: 12px;
    padding: 13px 15px;
  }
  .kpi-label {
    font-size: 13.5px;
    text-transform: uppercase;
    letter-spacing: 0.5px;
    color: #94a3b8;
    font-weight: 700;
  }
  .kpi-val {
    font-size: 32px;
    font-weight: 800;
    margin-top: 4px;
    line-height: 1.1;
  }
  .kpi-sub {
    font-size: 14px;
    color: #94a3b8;
    margin-top: 4px;
  }
  .val-total { color: #38bdf8; }
  .val-emerg { color: #34d399; }
  .val-extra { color: #fbbf24; }
  .section { margin-top: 16px; }
  .section-title {
    font-size: 16px;
    font-weight: 800;
    letter-spacing: 0.4px;
    color: #38bdf8;
    margin-bottom: 10px;
  }
  .section-title.forecast { color: #c084fc; }
  table {
    width: 100%;
    border-collapse: collapse;
    border-radius: 12px;
    overflow: hidden;
    background: #0f1a2e;
    border: 1px solid #23314a;
  }
  thead th {
    background: #1a2946;
    color: #cbd5e1;
    font-size: 15px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.4px;
    padding: 12px 10px;
    border-bottom: 1px solid #2b3c5c;
  }
  tbody td {
    padding: 12px 10px;
    font-size: 18px;
    border-bottom: 1px solid #1b2942;
    color: #e2e8f0;
  }
  tbody tr:nth-child(even) { background: rgba(30, 41, 59, 0.35); }
  tfoot td {
    background: #172540;
    padding: 13px 10px;
    font-size: 18px;
    font-weight: 800;
    color: #f8fafc;
    border-top: 2px solid #334a70;
  }
  .col-base { text-align: left; font-weight: 700; }
  .col-num { text-align: center; font-variant-numeric: tabular-nums; }
  .col-total { color: #38bdf8; font-weight: 800; }
  .col-emerg { color: #34d399; font-weight: 700; }
  .col-extra { color: #fbbf24; font-weight: 700; }
  .footer {
    margin-top: 16px;
    display: flex;
    justify-content: space-between;
    font-size: 13px;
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
    width: 760,
    height: 820,
    show: false,
    frame: false,
    transparent: false,
    backgroundColor: '#0b1220',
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
    win.setContentSize(760, safeHeight);
    await new Promise((r) => setTimeout(r, 80));

    const nativeImg = await win.webContents.capturePage({ x: 0, y: 0, width: 760, height: safeHeight });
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
