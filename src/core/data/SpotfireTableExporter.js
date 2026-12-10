/**
 * SpotfireTableExporter
 *
 * Helpers de automação de página do Spotfire Web Player para descobrir as 2 tabelas
 * renderizadas no bookmark e acionar o fluxo nativo de exportação (ContextMenu -> Export -> Table/Data),
 * gerando sempre um novo ToolResult dinâmico na sessão ativa e convertendo para JSON.
 */
const fs = require('fs');
const path = require('path');
const {
  decodeSpotfireBuffer,
  parseDelimitedTextToJson
} = require('./SpotfireExportParser');

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Localiza as visualizações de tabela visíveis na página do Spotfire,
 * ordenadas da esquerda para a direita (e de cima para baixo).
 */
async function discoverSpotfireTables(page) {
  return page.evaluate(() => {
    const selectors = [
      '.sf-element-visual.sfc-graphical-table',
      '.sf-element-visual.sfc-table',
      '.sf-element-visual.sfc-cross-table',
      '.sf-element-visual',
      '.sf-element-table-view',
      '.sf-element-cross-table-view',
      '.sfc-canvas'
    ];
    const seen = new Set();
    const candidates = [];

    for (const sel of selectors) {
      const els = document.querySelectorAll(sel);
      for (const el of els) {
        const visual = el.closest('.sf-element-visual') || el;
        if (seen.has(visual)) continue;

        const cls = String(visual.className || '');
        // Ignora explicitamente áreas de texto e KPIs (não são tabelas exportáveis)
        if (cls.includes('sfc-text-area') || cls.includes('sfc-kpi-chart')) continue;

        const isKnownTableVisual =
          cls.includes('sfc-graphical-table') ||
          cls.includes('sfc-table') ||
          cls.includes('sfc-cross-table');

        const rect = visual.getBoundingClientRect();
        if (rect.width < 180 || rect.height < 100) continue;
        if (rect.bottom <= 0 || rect.right <= 0) continue;

        const hasTableContent = isKnownTableVisual || Boolean(
          visual.querySelector('.sfc-value-cell, .sf-element-table-cell, .sfc-cell, .sf-element-table-view, .sf-element-cross-table-view, .sfc-row, .sfc-canvas')
        );
        if (!hasTableContent) continue;

        seen.add(visual);

        const titleEl = visual.querySelector('.sf-element-visual-title, .sf-title, [class*="title"]');
        const title = titleEl ? titleEl.innerText.trim() : '';

        // Ponto seguro de clique direito: PRIORIZA .sfc-value-cell (evita .sfc-row-header que não abre Export na Graphical Table!)
        const bodyEl = visual.querySelector('.sf-element-visual-content, .sf-element-table-view, .sf-element-cross-table-view, .sfc-canvas') || visual;
        const bRect = bodyEl.getBoundingClientRect();
        let clickX = Math.round(bRect.left + Math.min(bRect.width * 0.45, Math.max(80, bRect.width / 2)));
        let clickY = Math.round(bRect.top + Math.min(bRect.height * 0.45, Math.max(60, bRect.height / 2)));

        const valueCells = Array.from(visual.querySelectorAll('.sfc-value-cell, .sf-element-table-cell:not(.sfc-row-header), .sfc-cell, td'));
        const validCell = valueCells.find((c) => {
          const cr = c.getBoundingClientRect();
          return cr.width > 20 && cr.height > 10 && cr.top > rect.top + 30 && cr.left > rect.left + 10;
        });
        if (validCell) {
          const cr = validCell.getBoundingClientRect();
          clickX = Math.round(cr.left + Math.min(cr.width / 2, 40));
          clickY = Math.round(cr.top + cr.height / 2);
        }

        const altClickX = Math.round(bRect.left + bRect.width * 0.5);
        const altClickY = Math.round(bRect.top + Math.max(70, bRect.height * 0.5));

        candidates.push({
          title,
          rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
          clickX,
          clickY,
          altClickX,
          altClickY
        });
      }
    }

    // Ordena por posição visual (topo -> baixo, esquerda -> direita)
    candidates.sort((a, b) => {
      if (Math.abs(a.rect.top - b.rect.top) > 160) return a.rect.top - b.rect.top;
      return a.rect.left - b.rect.left;
    });

    return candidates;
  });
}

async function inspectVisibleMenuItems(page) {
  return page.evaluate(() => {
    const itemSelectors = [
      '.sf-element-menu-item',
      '.sf-element-list-box-item',
      '[role="menuitem"]',
      '[class*="menu-item"]',
      '[class*="MenuItem"]',
      '[class*="menuItem"]',
      '.sf-menu-item',
      'li[class*="menu"]',
      'tr[class*="MenuItem"]',
      '.sf-element-menu div, .sf-element-menu span, [role="menu"] div, [role="menu"] span, [class*="menu-container"] div, [class*="menu-container"] span'
    ];
    const seen = new Set();
    const out = [];
    for (const sel of itemSelectors) {
      document.querySelectorAll(sel).forEach((el) => {
        if (seen.has(el)) return;
        const rect = el.getBoundingClientRect();
        // Ignora barra de menu superior (top <= 30)
        if (rect.top <= 30 || rect.width <= 10 || rect.height <= 10 || rect.height > 60) return;
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return;
        const txt = (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ');
        if (!txt || txt.length > 80) return;
        if (el.children.length > 3) return;
        seen.add(el);
        out.push({
          text: txt,
          x: Math.round(rect.left + rect.width / 2),
          y: Math.round(rect.top + rect.height / 2)
        });
      });
    }
    return out;
  });
}

async function waitForMenuItemByRegex(page, regexList, excludeRegex = null, timeoutMs = 3500) {
  const deadline = Date.now() + timeoutMs;
  let lastResult = { found: false, visibleItems: [] };
  while (Date.now() < deadline) {
    lastResult = await clickMenuItemByRegex(page, regexList, excludeRegex);
    if (lastResult.found) return lastResult;
    await sleep(200);
  }
  return lastResult;
}

async function clickMenuItemByRegex(page, regexList, excludeRegex = null) {
  const items = await inspectVisibleMenuItems(page);
  for (const rx of regexList) {
    for (const item of items) {
      if (excludeRegex && excludeRegex.test(item.text)) continue;
      if (rx.test(item.text)) {
        return { found: true, ...item, visibleItems: items.map((i) => i.text) };
      }
    }
  }
  return { found: false, visibleItems: items.map((i) => i.text) };
}

async function confirmExportModalIfPresent(page) {
  const btn = await page.evaluate(() => {
    const candidates = Array.from(document.querySelectorAll(
      'button, input[type="button"], input[type="submit"], .sf-element-button, [role="button"]'
    ));
    const rx = /^(ok|export|exportar|baixar|download|confirmar|sim|yes)$/i;
    for (const el of candidates) {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      const txt = (el.innerText || el.value || el.textContent || '').trim();
      if (rx.test(txt)) {
        return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2), text: txt };
      }
    }
    return null;
  });

  if (btn) {
    await page.mouse.click(btn.x, btn.y);
    return true;
  }
  return false;
}

async function waitForNewDownloadedFile(downloadDir, existingFilesSet, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const entries = fs.readdirSync(downloadDir);
      const finished = entries.filter((name) => {
        if (existingFilesSet.has(name)) return false;
        if (name.endsWith('.crdownload') || name.endsWith('.tmp') || name.endsWith('.part')) return false;
        const full = path.join(downloadDir, name);
        try {
          const st = fs.statSync(full);
          return st.isFile() && st.size > 0;
        } catch {
          return false;
        }
      });

      if (finished.length > 0) {
        const chosen = finished[0];
        const fullPath = path.join(downloadDir, chosen);
        // Pequena espera para garantir flush completo em disco
        await sleep(250);
        const buf = fs.readFileSync(fullPath);
        try { fs.unlinkSync(fullPath); } catch (_) {}
        return { fileName: chosen, buffer: buf };
      }
    } catch (_) {}
    await sleep(250);
  }
  return null;
}

async function fetchToolResultInPage(page, url) {
  const b64 = await page.evaluate(async (targetUrl) => {
    const res = await fetch(targetUrl, { credentials: 'include' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const arr = new Uint8Array(await res.arrayBuffer());
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < arr.length; i += chunk) {
      bin += String.fromCharCode.apply(null, arr.subarray(i, i + chunk));
    }
    return btoa(bin);
  }, url);
  return Buffer.from(b64, 'base64');
}

async function extractDomFallbackForRect(page, rect) {
  return page.evaluate((box) => {
    const visuals = Array.from(document.querySelectorAll('.sf-element-visual, .sf-element-table-view, .sfc-canvas'));
    let target = null;
    for (const v of visuals) {
      const r = v.getBoundingClientRect();
      if (Math.abs(r.left - box.left) < 40 && Math.abs(r.top - box.top) < 40) {
        target = v;
        break;
      }
    }
    if (!target) return { headers: [], rows: [] };

    const headerCells = Array.from(target.querySelectorAll('.sf-element-table-header .sf-element-table-cell, .sfc-header-cell, th'))
      .map((c) => c.innerText.trim())
      .filter(Boolean);

    const rowEls = Array.from(target.querySelectorAll('.sfc-row, .sfc-table-row, tbody tr'));
    const rows = [];
    for (const rEl of rowEls) {
      const cells = Array.from(rEl.querySelectorAll('.sfc-cell, .cell-text, td')).map((c) => c.innerText.trim());
      if (cells.length === 0 || !cells.some(Boolean)) continue;
      const obj = {};
      cells.forEach((val, idx) => {
        const key = headerCells[idx] || `col_${idx + 1}`;
        obj[key] = val;
      });
      rows.push(obj);
    }
    return { headers: headerCells, rows };
  }, rect);
}

/**
 * Exporta uma única tabela do Spotfire acionando o menu de contexto nativo (sempre gera um novo ToolResult).
 */
async function exportSingleTable(page, tableMeta, index, downloadDir) {
  const existingFiles = new Set(fs.existsSync(downloadDir) ? fs.readdirSync(downloadDir) : []);
  let capturedToolResultUrl = '';

  const onRequest = (req) => {
    const u = req.url();
    if (u && u.includes('/ToolResult/')) {
      capturedToolResultUrl = u;
    }
  };
  page.on('request', onRequest);

  const debugTrace = { clickedPoints: [], menuItems: [], subMenuItems: [] };

  try {
    const pointsToTry = [
      { x: tableMeta.clickX, y: tableMeta.clickY },
      ...(tableMeta.altClickX && (tableMeta.altClickX !== tableMeta.clickX || tableMeta.altClickY !== tableMeta.clickY)
        ? [{ x: tableMeta.altClickX, y: tableMeta.altClickY }]
        : [])
    ];

    let triggeredExport = false;
    for (const pt of pointsToTry) {
      await page.keyboard.press('Escape').catch(() => {});
      await sleep(200);

      debugTrace.clickedPoints.push(pt);
      // 1. Clique direito na tabela -> dispara GetContextMenu dinâmico do Spotfire
      await page.mouse.move(pt.x, pt.y);
      await sleep(150);
      await page.mouse.click(pt.x, pt.y, { button: 'right' });

      // 2. Aguarda "Exportar" / "Export" aparecer no menu de contexto (GetContextMenu é assíncrono)
      const exportMenu = await waitForMenuItemByRegex(
        page,
        [
          /exportar\s+tabela\s+cruzada/i,
          /export\s+cross\s*table/i,
          /^export\s+table$/i,
          /exportar\s+tabela/i,
          /exportar\s+dados/i,
          /export\s+data/i,
          /^exportar\b/i,
          /^export\b/i
        ],
        /without\s+value\s+formatting/i,
        3500
      );
      debugTrace.menuItems = [...new Set(exportMenu.visibleItems || [])];

      if (!exportMenu.found) continue;

      // Hover primeiro para abrir submenu (se houver), depois click
      await page.mouse.move(exportMenu.x, exportMenu.y);

      const subRegexes = [
        /^export\s+table$/i,
        /^exportar\s+tabela$/i,
        /tabela\s+cruzada/i,
        /cross\s*table/i,
        /^tabela$/i,
        /^table$/i,
        /exportar\s+tabela/i,
        /export\s+table/i,
        /dados\s+da\s+tabela/i,
        /table\s+data/i,
        /dados\s+da\s+visualiza/i,
        /visualization\s+data/i,
        /^dados$/i,
        /^data$/i,
        /csv|texto|text|excel/i
      ];
      const subExclude = /pdf|imagem|image|powerpoint|ppt|without\s+value\s+formatting/i;

      let subItem = await waitForMenuItemByRegex(page, subRegexes, subExclude, 1800);

      if (!subItem.found) {
        await page.mouse.click(exportMenu.x, exportMenu.y);
        subItem = await waitForMenuItemByRegex(page, subRegexes, subExclude, 2000);
      }

      debugTrace.subMenuItems = [...new Set(subItem.visibleItems || [])];

      if (subItem.found) {
        await page.mouse.click(subItem.x, subItem.y);
        await sleep(550);
      }

      // Se o Spotfire abrir modal (SetModal), confirma a exportação
      await confirmExportModalIfPresent(page);
      triggeredExport = true;
      break;
    }

    // 3. Aguarda o novo arquivo baixado no diretório efêmero
    let downloaded = triggeredExport ? await waitForNewDownloadedFile(downloadDir, existingFiles, 20000) : null;

    // Fallback: se o browser interceptou uma URL ToolResult nova mas não gravou em disco, baixa via fetch autenticado
    if (!downloaded && capturedToolResultUrl) {
      try {
        const buf = await fetchToolResultInPage(page, capturedToolResultUrl);
        if (buf && buf.length > 0) {
          downloaded = { fileName: 'ToolResult.txt', buffer: buf };
        }
      } catch (_) {}
    }

    if (downloaded && downloaded.buffer && downloaded.buffer.length > 0) {
      const text = decodeSpotfireBuffer(downloaded.buffer);
      const parsed = parseDelimitedTextToJson(text);
      return {
        index: index + 1,
        title: tableMeta.title || `Tabela ${index + 1}`,
        exportMethod: 'tool-result-export',
        fileName: downloaded.fileName,
        toolResultUrl: capturedToolResultUrl || null,
        delimiter: parsed.delimiter === '\t' ? 'TAB' : parsed.delimiter,
        headers: parsed.headers,
        rowCount: parsed.rowCount,
        rows: parsed.rows
      };
    }

    // Fallback final via DOM visível caso o menu de exportação não esteja disponível
    const domData = await extractDomFallbackForRect(page, tableMeta.rect);
    return {
      index: index + 1,
      title: tableMeta.title || `Tabela ${index + 1}`,
      exportMethod: 'dom-fallback',
      fileName: null,
      toolResultUrl: capturedToolResultUrl || null,
      debugTrace,
      headers: domData.headers,
      rowCount: domData.rows.length,
      rows: domData.rows
    };
  } finally {
    page.off('request', onRequest);
    await page.keyboard.press('Escape').catch(() => {});
  }
}

module.exports = {
  sleep,
  discoverSpotfireTables,
  exportSingleTable
};
