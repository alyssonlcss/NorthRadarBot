const fs = require('fs');
const os = require('os');
const path = require('path');

/**
 * Localiza o campo de legenda (caption) do modal de prévia de imagem no WhatsApp Web,
 * marcando-o com `data-nr-caption="1"` para garantir foco e inserção exatos.
 */
async function findMediaCaptionInput(page) {
  return page.evaluate(() => {
    document.querySelectorAll('[data-nr-caption="1"]').forEach((n) => n.removeAttribute('data-nr-caption'));

    const isVisible = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 80 && r.height > 14 && window.getComputedStyle(el).visibility !== 'hidden';
    };

    const specificSelectors = [
      '[data-testid="media-caption-input-container"] div[contenteditable="true"]',
      'div[contenteditable="true"][aria-placeholder*="legenda" i]',
      'div[contenteditable="true"][aria-placeholder*="caption" i]',
      'div[contenteditable="true"][aria-label*="legenda" i]',
      'div[contenteditable="true"][aria-label*="caption" i]',
      'div[contenteditable="true"][data-tab="10"]'
    ];

    for (const sel of specificSelectors) {
      const el = document.querySelector(sel);
      if (isVisible(el)) {
        el.setAttribute('data-nr-caption', '1');
        return '[data-nr-caption="1"]';
      }
    }

    // Fallback genérico: editor contenteditable visível fora da barra lateral (#side) e do footer normal (#main footer)
    const candidates = Array.from(document.querySelectorAll(
      'div[contenteditable="true"][role="textbox"], div[contenteditable="true"][data-lexical-editor="true"], div[contenteditable="true"]'
    ));
    for (const el of candidates) {
      if (!isVisible(el)) continue;
      if (el.closest('#side') || el.closest('#main footer')) continue;
      el.setAttribute('data-nr-caption', '1');
      return '[data-nr-caption="1"]';
    }

    return null;
  }).catch(() => null);
}

/**
 * Envia uma imagem PNG no chat já aberto do WhatsApp Web, garantindo a inserção
 * da legenda + menções (com fallback de digitação linha a linha e fallback pós-envio).
 */
async function sendImageInOpenChat(client, page, composer, composerSelector, task) {
  const buffer = Buffer.isBuffer(task.imageBuffer)
    ? task.imageBuffer
    : (typeof task.imageBuffer === 'string' && task.imageBuffer.includes('base64,'))
      ? Buffer.from(task.imageBuffer.split('base64,')[1], 'base64')
      : Buffer.from(task.imageBuffer);

  const fileName = task.fileName || 'equipes-turno.png';
  const sendBtnSelector = '[data-testid="send"], span[data-icon="send"], span[data-icon="wds-ic-send-filled"], div[role="button"][aria-label*="Enviar" i], div[role="button"][aria-label*="Send" i]';

  await composer.click();
  await new Promise((r) => setTimeout(r, 150));

  // 1. Tenta colar a imagem PNG direto via ClipboardEvent('paste')
  const base64 = buffer.toString('base64');
  await page.evaluate((sel, b64, name) => {
    try {
      const el = document.querySelector(sel);
      if (!el || typeof DataTransfer === 'undefined' || typeof ClipboardEvent === 'undefined') return false;
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const file = new File([bytes], name, { type: 'image/png' });
      const dt = new DataTransfer();
      dt.items.add(file);
      el.focus();
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      return true;
    } catch (_) {
      return false;
    }
  }, composerSelector, base64, fileName).catch(() => false);

  let resolvedCaptionSel = null;
  for (let i = 0; i < 12; i++) {
    resolvedCaptionSel = await findMediaCaptionInput(page);
    if (resolvedCaptionSel) break;
    await new Promise((r) => setTimeout(r, 300));
  }

  let previewReady = Boolean(resolvedCaptionSel);
  if (!previewReady) {
    previewReady = Boolean(await page.waitForSelector(sendBtnSelector, { timeout: 1000 }).catch(() => null));
  }

  // 2. Fallback: anexa via input[type="file"] usando arquivo temporário
  if (!previewReady) {
    const tmpPath = path.join(os.tmpdir(), `northradar-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.png`);
    try {
      fs.writeFileSync(tmpPath, buffer);
      const attachSelector = '[data-testid="clip"], button[title*="Anexar" i], button[title*="Attach" i], button[aria-label*="Anexar" i], button[aria-label*="Attach" i], span[data-icon="plus"], span[data-icon="plus-rounded"]';
      const attachBtn = await page.$(attachSelector);
      if (attachBtn) {
        await attachBtn.click();
        await new Promise((r) => setTimeout(r, 400));
      }
      const fileInput = await page.waitForSelector('input[type="file"][accept*="image"]', { timeout: 6000 });
      if (!fileInput) throw new Error('Input de anexo de imagem não encontrado no WhatsApp Web.');
      await fileInput.uploadFile(tmpPath);
      for (let i = 0; i < 20; i++) {
        resolvedCaptionSel = await findMediaCaptionInput(page);
        if (resolvedCaptionSel) break;
        await new Promise((r) => setTimeout(r, 300));
      }
      previewReady = Boolean(resolvedCaptionSel) || Boolean(await page.waitForSelector(sendBtnSelector, { timeout: 4000 }).catch(() => null));
    } finally {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch (_) {}
    }
  }

  if (!previewReady) {
    throw new Error('Prévia de envio de imagem não abriu no WhatsApp Web.');
  }

  await new Promise((r) => setTimeout(r, 350));

  // 3. Insere legenda + menções no campo de legenda da prévia
  const mentionsList = client._parseMentions(task.mentions);
  const hasMentions = mentionsList.length > 0;
  const captionText = String(task.messageText || '').trim();
  let captionInserted = false;

  if (captionText || hasMentions) {
    if (!resolvedCaptionSel) {
      resolvedCaptionSel = await findMediaCaptionInput(page);
    }
    if (resolvedCaptionSel) {
      const captionEl = await page.$(resolvedCaptionSel);
      if (captionEl) {
        await captionEl.click();
        await new Promise((r) => setTimeout(r, 150));
        if (captionText) {
          await client._insertMultilineText(page, captionText, resolvedCaptionSel);
          const hasText = await page.evaluate((sel) => {
            const el = document.querySelector(sel);
            return Boolean(el && (el.innerText || '').trim().length > 0);
          }, resolvedCaptionSel).catch(() => false);
          if (!hasText) {
            await captionEl.click();
            const lines = captionText.split(/\r?\n/);
            for (let i = 0; i < lines.length; i++) {
              if (lines[i].length > 0) await page.keyboard.type(lines[i], { delay: 4 });
              if (i < lines.length - 1) {
                await page.keyboard.down('Shift');
                await page.keyboard.press('Enter');
                await page.keyboard.up('Shift');
              }
            }
          }
        }
        if (hasMentions) {
          await client._insertMentions(page, mentionsList, resolvedCaptionSel);
        }
        captionInserted = true;
        await new Promise((r) => setTimeout(r, 250));
      }
    }
  }

  // 4. Dispara o envio da imagem (priorizando o botão de envio do modal fora do footer)
  const clickedModalSend = await page.evaluate((sel) => {
    const nodes = Array.from(document.querySelectorAll(sel));
    const modalBtn = nodes.find((n) => !n.closest('#main footer') && n.getBoundingClientRect().width > 0);
    const target = modalBtn || nodes.find((n) => n.getBoundingClientRect().width > 0);
    if (target) {
      target.click();
      return true;
    }
    return false;
  }, sendBtnSelector).catch(() => false);

  if (!clickedModalSend) {
    await page.keyboard.press('Enter');
  }
  await new Promise((r) => setTimeout(r, 1400));

  // 5. Garantia absoluta: se o campo de legenda não pôde ser preenchido, envia o texto logo após a imagem
  if ((captionText || hasMentions) && !captionInserted) {
    const freshComposer = await page.waitForSelector(composerSelector, { timeout: 8000 }).catch(() => null);
    if (freshComposer) {
      await freshComposer.click();
      if (captionText) {
        await client._insertMultilineText(page, captionText, composerSelector);
      }
      if (hasMentions) {
        await client._insertMentions(page, mentionsList, composerSelector);
      }
      await page.keyboard.press('Enter');
      await new Promise((r) => setTimeout(r, 800));
    }
  }
}

module.exports = {
  findMediaCaptionInput,
  sendImageInOpenChat
};
