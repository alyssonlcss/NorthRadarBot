const ACTION_GLOSSARY = {
  'AB': 'Abertura',
  'CR': 'Fechamento',
  'OAB': 'Abertura Automática/Operada',
  'OCR': 'Fechamento Automático/Operado',
  'IND': 'Estado Indeterminado',
  'RE+': 'Religamento Ligado (ON)',
  'RE +': 'Religamento Ligado (ON)',
  'RE-': 'Religamento Bloqueado (OFF)',
  'RE -': 'Religamento Bloqueado (OFF)',
  'AV+': 'Início de Avaria',
  'AV +': 'Início de Avaria',
  'AV-': 'Fim de Avaria',
  'AV -': 'Fim de Avaria',
  'D+': 'Início de Descargo',
  'D +': 'Início de Descargo',
  'D-': 'Fim de Descargo',
  'D -': 'Fim de Descargo',
  'TT+': 'Início Trabalho em Tensão (LV)',
  'TT +': 'Início Trabalho em Tensão (LV)',
  'TT-': 'Fim Trabalho em Tensão (LV)',
  'TT -': 'Fim Trabalho em Tensão (LV)',
  'ERE': 'Entrega de Zona REER',
  'ENT': 'Entrega de Zona Protegida (ZP)',
  'DRE': 'Devolução de Zona REER',
  'DEV': 'Devolução de Zona Protegida (ZP)',
  'PA+': 'Inserção Ponte de Abertura (Jump Aberto)',
  'PA +': 'Inserção Ponte de Abertura (Jump Aberto)',
  'PA-': 'Retirada Ponte de Abertura (Jump Fechado)',
  'PA -': 'Retirada Ponte de Abertura (Jump Fechado)',
  'PF+': 'Abertura Ponte de Fase',
  'PF +': 'Abertura Ponte de Fase',
  'PF-': 'Fechamento Ponte de Fase',
  'PF -': 'Fechamento Ponte de Fase',
  'PU+': 'Inserção Ponte de União (By-pass)',
  'PU +': 'Inserção Ponte de União (By-pass)',
  'PU-': 'Retirada Ponte de União (By-pass)',
  'PU -': 'Retirada Ponte de União (By-pass)',
  'TI+': 'Inserção de Aterramento / TI',
  'TI +': 'Inserção de Aterramento / TI',
  'TI-': 'Retirada de Aterramento / TI',
  'TI -': 'Retirada de Aterramento / TI',
  'CO+': 'Cogerador Ligado',
  'CO +': 'Cogerador Ligado',
  'CO-': 'Cogerador Desligado',
  'CO -': 'Cogerador Desligado',
  'G+': 'Entrada de Grupo Gerador',
  'G +': 'Entrada de Grupo Gerador',
  'G-': 'Saída de Grupo Gerador',
  'G -': 'Saída de Grupo Gerador'
};

function translateAction(rawAction) {
  const clean = String(rawAction || '').trim();
  if (!clean) return '-';
  const upper = clean.toUpperCase().replace(/\s+/g, ' ');
  const compact = upper.replace(/\s+/g, '');
  return ACTION_GLOSSARY[upper] || ACTION_GLOSSARY[compact] || clean;
}

function classifyElement(elemento, acao) {
  const el = String(elemento || '').trim().toUpperCase();
  const act = String(acao || '').trim().toUpperCase().replace(/\s+/g, '');

  if (!el) {
    if (act.startsWith('PA') || act.startsWith('PF') || act.startsWith('PU')) {
      return { type: 'JUMP_PONTE', label: 'Ponte/Jump de Rede', isRemote: false };
    }
    if (act === 'ENT' || act === 'DEV' || act === 'ERE' || act === 'DRE') {
      return { type: 'ZONA_PROTEGIDA', label: 'Zona Protegida/REER', isRemote: false };
    }
    return { type: 'TRECHO', label: 'Trecho de Rede', isRemote: false };
  }

  if (/^(RUX|ROB|RFF|ROE|RLG|REL)/.test(el)) {
    return { type: 'RELIGADOR_LINHA', label: `Religador ${el}`, isRemote: true };
  }
  if (/^(SOF|SOB|SEC|SF|SB|S\d)/.test(el)) {
    return { type: 'CHAVE_SECCIONADORA', label: `Seccionadora ${el}`, isRemote: false };
  }
  if (/^(CSI|CF|FUS|BF|F\d)/.test(el)) {
    return { type: 'CHAVE_FUSIVEL', label: `Chave Fusível ${el}`, isRemote: false };
  }
  if (/^\d{2}[A-Z]\d$/.test(el) || /^21[A-Z]\d$/.test(el) || /^01[A-Z]\d$/.test(el)) {
    return { type: 'DISJUNTOR_SE', label: `Disjuntor/Religador SE ${el}`, isRemote: true };
  }
  return { type: 'EQUIPAMENTO', label: `Elemento ${el}`, isRemote: false };
}

module.exports = {
  ACTION_GLOSSARY,
  translateAction,
  classifyElement
};
