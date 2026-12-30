/**
 * infinityButtons.js
 *
 * Construtor unificado para botões no formato infinito duplo (80 × 34)
 * e triplo (116 × 34), compartilhando classes de design e paletas.
 */

const { icon } = require('./uiIcons');

const INFINITY_PALETTES = {
  blue: { c1: '#2563eb', c2: '#0ea5e9', stroke: '#38bdf8', glow: 'rgba(56, 189, 248, 0.5)' },
  green: { c1: '#059669', c2: '#10b981', stroke: '#34d399', glow: 'rgba(16, 185, 129, 0.5)' },
  red: { c1: '#dc2626', c2: '#ef4444', stroke: '#f87171', glow: 'rgba(248, 113, 113, 0.5)' },
  amber: { c1: '#d97706', c2: '#f59e0b', stroke: '#fbbf24', glow: 'rgba(245, 158, 11, 0.5)' },
  indigo: { c1: '#4f46e5', c2: '#6366f1', stroke: '#818cf8', glow: 'rgba(129, 140, 248, 0.5)' }
};

const PAIR_PATHS = {
  viewBox: '0 0 80 34',
  fills: [
    'M 40 17 C 34 8, 27 2.5, 18.5 2.5 C 9.5 2.5, 3 8.8, 3 17 C 3 25.2, 9.5 31.5, 18.5 31.5 C 27 31.5, 34 26, 40 17 Z',
    'M 40 17 C 46 8, 53 2.5, 61.5 2.5 C 70.5 2.5, 77 8.8, 77 17 C 77 25.2, 70.5 31.5, 61.5 31.5 C 53 31.5, 46 26, 40 17 Z'
  ],
  loop: 'M 40 17 C 34 8, 27 2.5, 18.5 2.5 C 9.5 2.5, 3 8.8, 3 17 C 3 25.2, 9.5 31.5, 18.5 31.5 C 27 31.5, 34 26, 40 17 C 46 8, 53 2.5, 61.5 2.5 C 70.5 2.5, 77 8.8, 77 17 C 77 25.2, 70.5 31.5, 61.5 31.5 C 53 31.5, 46 26, 40 17 Z'
};

const TRIPLE_PATHS = {
  viewBox: '0 0 116 34',
  fills: [
    'M 39 17 C 33.5 8, 26.5 2.5, 18.5 2.5 C 9.5 2.5, 3 8.8, 3 17 C 3 25.2, 9.5 31.5, 18.5 31.5 C 26.5 31.5, 33.5 26, 39 17 Z',
    'M 39 17 C 44.5 7, 50.5 2.5, 58 2.5 C 65.5 2.5, 71.5 7, 77 17 C 71.5 27, 65.5 31.5, 58 31.5 C 50.5 31.5, 44.5 27, 39 17 Z',
    'M 77 17 C 82.5 8, 89.5 2.5, 97.5 2.5 C 106.5 2.5, 113 8.8, 113 17 C 113 25.2, 106.5 31.5, 97.5 31.5 C 89.5 31.5, 82.5 26, 77 17 Z'
  ],
  loop: 'M 39 17 C 33.5 8, 26.5 2.5, 18.5 2.5 C 9.5 2.5, 3 8.8, 3 17 C 3 25.2, 9.5 31.5, 18.5 31.5 C 26.5 31.5, 33.5 26, 39 17 C 44.5 7, 50.5 2.5, 58 2.5 C 65.5 2.5, 71.5 7, 77 17 C 82.5 26, 89.5 31.5, 97.5 31.5 C 106.5 31.5, 113 25.2, 113 17 C 113 8.8, 106.5 2.5, 97.5 2.5 C 89.5 2.5, 82.5 8, 77 17 C 71.5 27, 65.5 31.5, 58 31.5 C 50.5 31.5, 44.5 27, 39 17 Z'
};

let seq = 0;

function buildInfinityGroup({
  id = '',
  uid = '',
  items = [],
  initialIndex = 0,
  ariaLabel = 'Ações',
  extraClass = ''
}) {
  const isTriple = items.length === 3;
  const geom = isTriple ? TRIPLE_PATHS : PAIR_PATHS;
  const safeUid = uid || `inf_${++seq}`;
  const palettes = items.map((it) => INFINITY_PALETTES[it.color] || INFINITY_PALETTES.blue);
  const initIdx = Math.max(0, Math.min(items.length - 1, Number(initialIndex) || 0));
  const initPal = palettes[initIdx];

  const defsHtml = palettes.map((p, i) => (
    `<linearGradient id="ig_${safeUid}_${i}" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="${p.c1}" /><stop offset="100%" stop-color="${p.c2}" /></linearGradient>`
  )).join('');

  const fillsHtml = geom.fills.map((d, i) => (
    `<path class="inf-fill" data-idx="${i}" fill="url(#ig_${safeUid}_${i})" d="${d}" />`
  )).join('');

  const buttonsHtml = items.map((it, i) => {
    const p = palettes[i];
    const optSend = it.icon === 'send' ? 'data-optical-send="1"' : '';
    const attrs = [
      it.id ? `id="${it.id}"` : '',
      it.title ? `title="${it.title}" aria-label="${it.title}"` : '',
      `data-idx="${i}"`,
      `data-stroke="${p.stroke}"`,
      `data-glow="${p.glow}"`,
      optSend,
      it.attrs || ''
    ].filter(Boolean).join(' ');
    return `<button type="button" class="inf-half ${it.className || ''}" ${attrs}>${icon(it.icon, it.iconSize || 13)}</button>`;
  }).join('');

  const cls = ['inf-btn', isTriple ? 'inf-btn--triple' : 'inf-btn--pair', extraClass].filter(Boolean).join(' ');
  const wrapIdAttr = id ? `id="${id}"` : '';

  return `
    <div ${wrapIdAttr} class="${cls}" data-side="${initIdx}" style="--inf-loop-stroke:${initPal.stroke}; --inf-active-glow:${initPal.glow};" role="group" aria-label="${ariaLabel}">
      <svg class="inf-svg" viewBox="${geom.viewBox}" aria-hidden="true">
        <defs>${defsHtml}</defs>
        ${fillsHtml}
        <path class="inf-track" d="${geom.loop}" />
        <path class="inf-loop" d="${geom.loop}" />
      </svg>
      ${buttonsHtml}
    </div>
  `;
}

function buildInfinityPair({ id, uid, left, right, initialSide = 'left', ariaLabel, extraClass }) {
  return buildInfinityGroup({
    id,
    uid,
    items: [left || {}, right || {}],
    initialIndex: initialSide === 'right' ? 1 : 0,
    ariaLabel,
    extraClass
  });
}

function buildInfinityTriple({ id, uid, items, initialIndex = 1, ariaLabel, extraClass }) {
  return buildInfinityGroup({ id, uid, items, initialIndex, ariaLabel, extraClass });
}

function setInfinitySide(wrap, indexOrSide) {
  if (!wrap) return;
  const idx = indexOrSide === 'right' ? 1 : indexOrSide === 'left' ? 0 : Number(indexOrSide) || 0;
  const btn = wrap.querySelector(`.inf-half[data-idx="${idx}"]`);
  wrap.dataset.side = String(idx);
  if (btn?.dataset?.stroke) wrap.style.setProperty('--inf-loop-stroke', btn.dataset.stroke);
  if (btn?.dataset?.glow) wrap.style.setProperty('--inf-active-glow', btn.dataset.glow);
}

function bindInfinityHover(root = document) {
  if (!root || typeof root.querySelectorAll !== 'function') return;
  root.querySelectorAll('.inf-btn').forEach((wrap) => {
    if (wrap.dataset.infHoverBound === '1') return;
    wrap.dataset.infHoverBound = '1';
    wrap.querySelectorAll('.inf-half').forEach((btn) => {
      btn.addEventListener('mouseenter', () => {
        if (!wrap.classList.contains('is-sending')) {
          setInfinitySide(wrap, btn.dataset.idx);
        }
      });
    });
  });
}

module.exports = {
  buildInfinityPair,
  buildInfinityTriple,
  setInfinitySide,
  setInfinityPairSide: setInfinitySide,
  bindInfinityHover
};
