const fs = require('fs');
const os = require('os');
const path = require('path');

/**
 * Inspeciona os editores visíveis e localiza EXCLUSIVAMENTE o campo de legenda
 * do modal de prévia de imagem no WhatsApp Web.
 *
 * Nunca seleciona a busca (#side) nem o campo de mensagem normal do chat
 * ("Digite uma mensagem" / footer / conversation-compose-box-input).
 */
async function findMediaCaptionInput(page) {
  return page.evaluate(() => {
    document.querySelectorAll('[data-nr-caption="1"]').forEach((n) => n.removeAttribute('data-nr-caption'));

    const isVisible = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 80 || r.height < 14) return false;
      const st = window.getComputedStyle(el);
      return st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity || '1') > 0;
    };

    const getAttrBundle = (el) => {
      const ariaLabel = el.getAttribute('aria-label') || '';
      const ariaPlaceholder = el.getAttribute('aria-placeholder') || '';
      const placeholder = el.getAttribute('placeholder') || '';
      const testId = el.getAttribute('data-testid') || '';
      const dataTab = el.getAttribute('data-tab') || '';
      const parentText = (el.parentElement && el.parentElement.parentElement)
        ? String(el.parentElement.parentElement.innerText || '').slice(0, 80)
        : '';
      return {
        ariaLabel,
        ariaPlaceholder,
        placeholder,
        testId,
        dataTab,
        parentText,
        combined: `${ariaLabel} | ${ariaPlaceholder} | ${placeholder} | ${testId} | ${parentText}`.toLowerCase()
      };
    };

    const isChatOrSearchComposer = (el, info) => {
      if (el.closest('#side')) return true;
      if (el.closest('footer') || el.closest('#main footer')) return true;
      if (el.closest('[data-testid="conversation-compose-box-input"]')) return true;
      if (info.testId === 'conversation-compose-box-input') return true;
      // "Digite uma mensagem" / "Type a message" / "Pesquisar" pertencem ao chat normal ou busca
      if (/digite uma mensagem|type a message|pesquisar|search/i.test(`${info.ariaLabel} ${info.ariaPlaceholder} ${info.placeholder}`)) {
        return true;
      }
      return false;
    };

    const allVisible = Array.from(document.querySelectorAll('div[contenteditable="true"], [contenteditable="true"]'))
      .filter(isVisible)
      .map((el) => ({ el, info: getAttrBundle(el) }));

    // 1ª prioridade: match explícito por "legenda" / "caption" / container de mídia
    for (let i = allVisible.length - 1; i >= 0; i--) {
      const { el, info } = allVisible[i];
      if (isChatOrSearchComposer(el, info)) continue;
      if (
        el.closest('[data-testid="media-caption-input-container"]') ||
        /legenda|caption/i.test(info.combined)
      ) {
        el.setAttribute('data-nr-caption', '1');
        return {
          selector: '[data-nr-caption="1"]',
          matchedBy: `explicit(${info.ariaLabel || info.ariaPlaceholder || 'caption'})`,
          visibleEditors: allVisible.length
        };
      }
    }

    // 2ª prioridade: último editor visível no DOM (portal do modal fica no fim do DOM) que não seja busca nem chat composer
    const nonChat = allVisible.filter(({ el, info }) => !isChatOrSearchComposer(el, info));
    if (nonChat.length > 0) {
      const chosen = nonChat[nonChat.length - 1];
      chosen.el.setAttribute('data-nr-caption', '1');
      return {
        selector: '[data-nr-caption="1"]',
        matchedBy: `portal-last(${chosen.info.ariaLabel || chosen.info.ariaPlaceholder || chosen.info.dataTab || 'editor'})`,
        visibleEditors: allVisible.length
      };
    }

    return null;
  }).catch(() => null);
}

/**
 * Localiza o botão verde de Enviar do modal de mídia (fora de #side e fora do footer do chat).
 * Prioriza o último botão visível no DOM (portal do modal).
 */
async function findModalSendButton(page, sendBtnSelector) {
  return page.evaluate((sel) => {
    document.querySelectorAll('[data-nr-modal-send="1"]').forEach((n) => n.removeAttribute('data-nr-modal-send'));

    const isVis = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 10 || r.height < 10) return false;
      const st = window.getComputedStyle(el);
      return st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity || '1') > 0;
    };

    const candidates = Array.from(document.querySelectorAll(sel)).filter((n) => {
      if (n.closest('#side') || n.closest('footer') || n.closest('#main footer')) return false;
      return isVis(n);
    });

    if (candidates.length > 0) {
      const last = candidates[candidates.length - 1];
      const clickable = last.closest('div[role="button"], button') || last;
      clickable.setAttribute('data-nr-modal-send', '1');
      return '[data-nr-modal-send="1"]';
    }
    return null;
  }, sendBtnSelector).catch(() => null);
}

/**
 * Digita texto multilinha via eventos reais de teclado do Puppeteer (isTrusted: true),
 * convertendo `* ` no início da linha em `• ` para evitar lista duplicada (`* *`) no Lexical.
 */
async function typeCaptionMultiline(page, text) {
  const lines = String(text || '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const safeLine = lines[i].replace(/^\*\s+/, '• ');
    if (safeLine.length > 0) {
      await page.keyboard.type(safeLine, { delay: 6 });
    }
    if (i < lines.length - 1) {
      await page.keyboard.down('Shift');
      await page.keyboard.press('Enter');
      await page.keyboard.up('Shift');
      await new Promise((r) => setTimeout(r, 30));
    }
  }
}

function toPngBuffer(raw) {
  if (Buffer.isBuffer(raw)) return raw;
  if (typeof raw === 'string' && raw.includes('base64,')) {
    return Buffer.from(raw.split('base64,')[1], 'base64');
  }
  return Buffer.from(raw);
}

function normalizeImageItems(task) {
  if (Array.isArray(task.images) && task.images.length > 0) {
    return task.images
      .filter((it) => it && (it.imageBuffer || it.buffer))
      .map((it, idx) => ({
        buffer: toPngBuffer(it.imageBuffer || it.buffer),
        fileName: it.fileName || `imagem-${idx + 1}.png`
      }));
  }
  return [{
    buffer: toPngBuffer(task.imageBuffer),
    fileName: task.fileName || 'equipes-turno.png'
  }];
}

async function pasteImagesViaClipboard(page, composerSelector, items) {
  const payload = items.map((it) => ({ b64: it.buffer.toString('base64'), name: it.fileName }));
  return page.evaluate((sel, list) => {
    try {
      const el = document.querySelector(sel);
      if (!el || typeof DataTransfer === 'undefined' || typeof ClipboardEvent === 'undefined') return false;
      const dt = new DataTransfer();
      for (const item of list) {
        const bin = atob(item.b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        dt.items.add(new File([bytes], item.name, { type: 'image/png' }));
      }
      el.focus();
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      return true;
    } catch (_) {
      return false;
    }
  }, composerSelector, payload).catch(() => false);
}

async function uploadImagesViaFileInput(page, items) {
  const tmpPaths = [];
  try {
    for (let i = 0; i < items.length; i++) {
      const safeName = String(items[i].fileName || `img-${i + 1}.png`).replace(/[^a-zA-Z0-9._-]/g, '_');
      const tmpPath = path.join(os.tmpdir(), `northradar-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}-${safeName}`);
      fs.writeFileSync(tmpPath, items[i].buffer);
      tmpPaths.push(tmpPath);
    }
    const attachSelector = '[data-testid="clip"], button[title*="Anexar" i], button[title*="Attach" i], button[aria-label*="Anexar" i], button[aria-label*="Attach" i], span[data-icon="plus"], span[data-icon="plus-rounded"]';
    const attachBtn = await page.$(attachSelector);
    if (attachBtn) {
      await attachBtn.click();
      await new Promise((r) => setTimeout(r, 400));
    }
    const fileInput = await page.waitForSelector('input[type="file"][accept*="image"]', { timeout: 6000 });
    if (!fileInput) throw new Error('Input de anexo de imagem não encontrado no WhatsApp Web.');
    await fileInput.uploadFile(...tmpPaths);
    return true;
  } finally {
    for (const p of tmpPaths) {
      try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch (_) {}
    }
  }
}

async function waitForMediaModal(page, sendBtnSelector, maxAttempts = 20) {
  let captionInfo = null;
  let modalSendSel = null;
  for (let i = 0; i < maxAttempts; i++) {
    captionInfo = await findMediaCaptionInput(page);
    modalSendSel = await findModalSendButton(page, sendBtnSelector);
    if (captionInfo && modalSendSel) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  return { captionInfo, modalSendSel };
}

async function sendImageInOpenChat(client, page, composer, composerSelector, task) {
  const items = normalizeImageItems(task);
  const sendBtnSelector = '[data-testid="send"], span[data-icon="send"], span[data-icon="wds-ic-send-filled"], div[role="button"][aria-label*="Enviar" i], div[role="button"][aria-label*="Send" i], button[aria-label*="Enviar" i], button[aria-label*="Send" i]';

  // Limpa eventual rascunho anterior no composer do chat
  await composer.click();
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyA');
  await page.keyboard.up('Control');
  await page.keyboard.press('Backspace');
  await new Promise((r) => setTimeout(r, 120));

  let captionInfo = null;
  let modalSendSel = null;

  if (items.length > 1) {
    // Para múltiplas imagens juntas, usa input[type="file"] primeiro (anexa todas no mesmo modal)
    await uploadImagesViaFileInput(page, items).catch(() => false);
    ({ captionInfo, modalSendSel } = await waitForMediaModal(page, sendBtnSelector, 24));
    if (!captionInfo && !modalSendSel) {
      await pasteImagesViaClipboard(page, composerSelector, items);
      ({ captionInfo, modalSendSel } = await waitForMediaModal(page, sendBtnSelector, 20));
    }
  } else {
    // 1. Cola a imagem PNG via ClipboardEvent('paste')
    await pasteImagesViaClipboard(page, composerSelector, items);
    ({ captionInfo, modalSendSel } = await waitForMediaModal(page, sendBtnSelector, 20));

    // 2. Fallback de upload via input[type="file"] caso o paste não tenha aberto o modal
    if (!captionInfo && !modalSendSel) {
      await uploadImagesViaFileInput(page, items);
      ({ captionInfo, modalSendSel } = await waitForMediaModal(page, sendBtnSelector, 24));
    }
  }

  if (!captionInfo && !modalSendSel) {
    throw new Error('Modal de prévia de imagem não abriu no WhatsApp Web.');
  }

  // Aguarda animação do modal estabilizar completamente
  await new Promise((r) => setTimeout(r, 500));

  const mentionsList = client._parseMentions(task.mentions);
  const hasMentions = mentionsList.length > 0;
  const captionText = String(task.messageText || '').trim();
  let captionInserted = false;
  let captionLenBeforeSend = 0;
  let captionLenAfterMentions = 0;
  let captionHead = '';
  let matchedBy = captionInfo ? captionInfo.matchedBy : 'none';

  const readCaptionSnapshot = async (sel) => page.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return { len: -1, head: '' };
    const txt = String(el.innerText || el.textContent || '').trim();
    return {
      len: txt.length,
      head: txt.replace(/\s+/g, ' ').slice(0, 36)
    };
  }, sel).catch(() => ({ len: -1, head: '' }));

  // 3. Digita a previsão com eventos reais de teclado (isTrusted: true) direto na legenda do modal
  if (captionText || hasMentions) {
    let captionEl = null;
    for (let attempt = 0; attempt < 8; attempt++) {
      captionInfo = await findMediaCaptionInput(page);
      if (captionInfo && captionInfo.selector) {
        matchedBy = captionInfo.matchedBy;
        captionEl = await page.$(captionInfo.selector);
        if (captionEl) break;
      }
      await new Promise((r) => setTimeout(r, 250));
    }

    if (captionEl && captionInfo) {
      await captionEl.click();
      await new Promise((r) => setTimeout(r, 200));

      if (captionText) {
        await typeCaptionMultiline(page, captionText);
        await new Promise((r) => setTimeout(r, 300));

        const snap = await readCaptionSnapshot(captionInfo.selector);
        captionLenBeforeSend = snap.len;
        captionHead = snap.head;
        captionInserted = captionLenBeforeSend >= 10;
      } else {
        captionInserted = true;
      }

      if (captionInserted && hasMentions) {
        await client._insertMentions(page, mentionsList, captionInfo.selector, { skipFocus: true });
        await new Promise((r) => setTimeout(r, 250));
      }

      // Auditoria final ANTES de clicar Enviar: garante que o texto principal não foi apagado
      const finalSnap = await readCaptionSnapshot(captionInfo.selector);
      captionLenAfterMentions = finalSnap.len;
      captionHead = finalSnap.head || captionHead;

      if (captionText && captionLenAfterMentions < Math.min(40, captionText.length)) {
        // Guarda de segurança: se o Lexical do modal limpou o texto acima ao inserir a menção,
        // move o cursor para o INÍCIO (antes da menção), redigita a legenda + quebra de linha + *Cc:*
        // garantindo que a marcação fique sempre no FINAL da mensagem.
        await captionEl.click();
        await new Promise((r) => setTimeout(r, 100));
        await page.keyboard.down('Control');
        await page.keyboard.press('Home');
        await page.keyboard.up('Control');
        await new Promise((r) => setTimeout(r, 80));

        await typeCaptionMultiline(page, captionText);
        await page.keyboard.down('Shift');
        await page.keyboard.press('Enter');
        await page.keyboard.press('Enter');
        await page.keyboard.up('Shift');
        if (hasMentions && captionLenAfterMentions > 0) {
          await page.keyboard.type('*Cc:* ', { delay: 6 });
        }
        await new Promise((r) => setTimeout(r, 250));
        const recovered = await readCaptionSnapshot(captionInfo.selector);
        captionLenAfterMentions = recovered.len;
        captionHead = recovered.head;
      }
    }
  }

  // 4. Dispara o envio clicando no botão verde do modal (mesmo fluxo comprovado que envia imagem + legenda juntos)
  let submitMethod = 'none';
  modalSendSel = await findModalSendButton(page, sendBtnSelector);
  if (modalSendSel) {
    const btnHandle = await page.$(modalSendSel);
    if (btnHandle) {
      await btnHandle.click();
      submitMethod = 'modal-btn-click';
    }
  }

  if (submitMethod === 'none') {
    await page.keyboard.press('Enter');
    submitMethod = 'enter-fallback';
  }

  await new Promise((r) => setTimeout(r, 800));
  if (await findMediaCaptionInput(page)) {
    await page.keyboard.press('Enter');
    submitMethod += '+enter';
  }

  // Aguarda fechamento do modal e upload da mídia
  for (let i = 0; i < 12; i++) {
    if (!(await findMediaCaptionInput(page))) break;
    await new Promise((r) => setTimeout(r, 300));
  }
  await new Promise((r) => setTimeout(r, 700));

  return {
    modalEditorFound: Boolean(captionInfo),
    captionInserted,
    captionLenBeforeSend,
    captionLenAfterMentions,
    captionHead,
    insertMethod: `keyboard(${matchedBy})`,
    submitMethod
  };
}

module.exports = {
  findMediaCaptionInput,
  sendImageInOpenChat
};
