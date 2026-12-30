/**
 * infinityButtons.js
 *
 * Construtor reutilizável para botões no formato infinito duplo (80 × 34)
 * com preenchimento colorido nas duas alças e feixe luminoso animado que
 * acompanha a cor do lado onde o mouse está.
 */

const { icon } = require('./uiIcons');

const INFINITY_PALETTES = {
  blue: { c1: '#2563eb', c2: '#0ea5e9', stroke: '#38bdf8', glow: 'rgba(56, 189, 248, 0.5)' },
  green: { c1: '#059669', c2: '#10b981', stroke: '#34d399', glow: 'rgba(16, 185, 129, 0.5)' },
  red: { c1: '#dc2626', c2: '#ef4444', stroke: '#f87171', glow: 'rgba(248, 113, 113, 0.5)' },
  amber: { c1: '#d97706', c2: '#f59e0b', stroke: '#fbbf24', glow: 'rgba(245, 158, 11, 0.5)' },
  indigo: { c1: '#4f46e5', c2: '#6366f1', stroke: '#818cf8', glow: 'rgba(129, 140, 248, 0.5)' }
};

let seq = 0;

function buildInfinityPair({
  id = '',
  uid = '',
  left = {},
  right = {},
  initialSide = 'left',
  ariaLabel = 'Ações',
  extraClass = ''
}) {
  const safeUid = uid || `infp_${++seq}`;
  const lp = INFINITY_PALETTES[left.color] || INFINITY_PALETTES.blue;
  const rp = INFINITY_PALETTES[right.color] || INFINITY_PALETTES.green;
  const initSide = initialSide === 'right' ? 'right' : 'left';
  const initStroke = initSide === 'right' ? rp.stroke : lp.stroke;

  const leftAttrs = [
    left.id ? `id="${left.id}"` : '',
    left.title ? `title="${left.title}" aria-label="${left.title}"` : '',
    left.attrs || ''
  ].filter(Boolean).join(' ');

  const rightAttrs = [
    right.id ? `id="${right.id}"` : '',
    right.title ? `title="${right.title}" aria-label="${right.title}"` : '',
    right.attrs || ''
  ].filter(Boolean).join(' ');

  const wrapIdAttr = id ? `id="${id}"` : '';
  const cls = ['infinity-pair-btn', extraClass].filter(Boolean).join(' ');

  return `
    <div ${wrapIdAttr} class="${cls}" data-side="${initSide}" data-left-stroke="${lp.stroke}" data-right-stroke="${rp.stroke}" style="--inf-left-glow:${lp.glow}; --inf-right-glow:${rp.glow}; --inf-loop-stroke:${initStroke};" role="group" aria-label="${ariaLabel}">
      <svg class="infinity-send-svg" viewBox="0 0 80 34" aria-hidden="true">
        <defs>
          <linearGradient id="igL_${safeUid}" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="${lp.c1}" /><stop offset="100%" stop-color="${lp.c2}" /></linearGradient>
          <linearGradient id="igR_${safeUid}" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="${rp.c1}" /><stop offset="100%" stop-color="${rp.c2}" /></linearGradient>
        </defs>
        <path class="infinity-pair-fill infinity-pair-fill-left" fill="url(#igL_${safeUid})" d="M 40 17 C 34 8, 27 2.5, 18.5 2.5 C 9.5 2.5, 3 8.8, 3 17 C 3 25.2, 9.5 31.5, 18.5 31.5 C 27 31.5, 34 26, 40 17 Z" />
        <path class="infinity-pair-fill infinity-pair-fill-right" fill="url(#igR_${safeUid})" d="M 40 17 C 46 8, 53 2.5, 61.5 2.5 C 70.5 2.5, 77 8.8, 77 17 C 77 25.2, 70.5 31.5, 61.5 31.5 C 53 31.5, 46 26, 40 17 Z" />
        <path class="infinity-send-track" d="M 40 17 C 34 8, 27 2.5, 18.5 2.5 C 9.5 2.5, 3 8.8, 3 17 C 3 25.2, 9.5 31.5, 18.5 31.5 C 27 31.5, 34 26, 40 17 C 46 8, 53 2.5, 61.5 2.5 C 70.5 2.5, 77 8.8, 77 17 C 77 25.2, 70.5 31.5, 61.5 31.5 C 53 31.5, 46 26, 40 17 Z" />
        <path class="infinity-pair-loop" d="M 40 17 C 34 8, 27 2.5, 18.5 2.5 C 9.5 2.5, 3 8.8, 3 17 C 3 25.2, 9.5 31.5, 18.5 31.5 C 27 31.5, 34 26, 40 17 C 46 8, 53 2.5, 61.5 2.5 C 70.5 2.5, 77 8.8, 77 17 C 77 25.2, 70.5 31.5, 61.5 31.5 C 53 31.5, 46 26, 40 17 Z" />
      </svg>
      <button type="button" class="infinity-send-half infinity-pair-half ${left.className || ''}" data-pair-side="left" ${leftAttrs}>${icon(left.icon, left.iconSize || 13)}</button>
      <button type="button" class="infinity-send-half infinity-pair-half ${right.className || ''}" data-pair-side="right" ${rightAttrs}>${icon(right.icon, right.iconSize || 13)}</button>
    </div>
  `;
}

function setInfinityPairSide(wrap, side) {
  if (!wrap) return;
  const s = side === 'right' ? 'right' : 'left';
  wrap.dataset.side = s;
  const stroke = s === 'right' ? wrap.dataset.rightStroke : wrap.dataset.leftStroke;
  if (stroke) wrap.style.setProperty('--inf-loop-stroke', stroke);
}

function bindInfinityHover(root = document) {
  if (!root || typeof root.querySelectorAll !== 'function') return;
  root.querySelectorAll('.infinity-pair-btn').forEach((wrap) => {
    if (wrap.dataset.infHoverBound === '1') return;
    wrap.dataset.infHoverBound = '1';
    wrap.querySelectorAll('.infinity-pair-half').forEach((btn) => {
      btn.addEventListener('mouseenter', () => {
        if (!wrap.classList.contains('is-sending')) {
          setInfinityPairSide(wrap, btn.dataset.pairSide);
        }
      });
    });
  });
}

module.exports = {
  buildInfinityPair,
  setInfinityPairSide,
  bindInfinityHover
};
