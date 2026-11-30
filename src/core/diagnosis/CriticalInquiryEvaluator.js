const { parseTimestamp, buildConsolidatedDeslocamentos } = require('./DeslocamentosConsolidator');

function formatGapMs(ms) {
  if (isNaN(ms) || ms <= 0) return '0m';
  const totalMin = Math.round(ms / 60000);
  if (totalMin < 1) return '< 1m';
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return `${m}m`;
  return `${h}h ${String(m).padStart(2, '0')}m`;
}

function analyzeObservationSemantics(obsText) {
  const raw = String(obsText || '').trim();
  const info = {
    raw,
    tags: [],
    trafoCode: null,
    estruturaCode: null,
    chaveRamal: null,
    equipamentosCitados: [],
    isDefeitoTrafo: false,
    isJumpPartido: false,
    isCaboPartido: false,
    isPosteAbalroado: false,
    testeNaoAceitou: false,
    sobreavisoSemSucesso: false,
    contingenciaAlimentador: null,
    dificilAcesso: false,
    aguardandoPesada: false
  };
  if (!raw) return info;

  const tagMatches = raw.match(/#[A-Z0-9_-]+#/gi);
  if (tagMatches) info.tags = [...new Set(tagMatches.map((t) => t.toUpperCase()))];

  const trafoMatch = raw.match(/\b(TNT\d{3,6}|TRAFO\s+[A-Z0-9-]+|TRANSFORMADOR\s+([A-Z0-9-]+))\b/i);
  if (trafoMatch) {
    const token = (trafoMatch[2] || trafoMatch[1] || '').toUpperCase();
    if (/\d/.test(token)) info.trafoCode = token.replace(/^TRANSFORMADOR\s+/i, '').trim();
  }

  const estMatch = raw.match(/\b(FFF\d{3,6}|ESTRUTURA\s+([A-Z0-9-]+))\b/i);
  if (estMatch) info.estruturaCode = (estMatch[2] || estMatch[1] || '').toUpperCase();

  const csiMatch = raw.match(/\b(CSI\s*(?:ILEG[IÍ]VEL|[A-Z0-9]+)|CF\s*(?:ILEG[IÍ]VEL|[A-Z0-9]+))\b/i);
  if (csiMatch) info.chaveRamal = csiMatch[1].toUpperCase();

  const eqMatches = raw.match(/\b(RUX\d+|ROB\d+|RFF\d+|ROE\d+|SOF\d+|SOB\d+|21[A-Z]\d|01[A-Z]\d)\b/gi);
  if (eqMatches) info.equipamentosCitados = [...new Set(eqMatches.map((e) => e.toUpperCase()))];

  info.isDefeitoTrafo = info.tags.includes('#PT-TF#') || /trafo\s+queimado|transformador.*queimado|defeito\s+em\s+transformador/i.test(raw);
  info.isJumpPartido = info.tags.includes('#MB-JP#') || /jump\s+partido|jamper\s+partido/i.test(raw);
  info.isCaboPartido = info.tags.includes('#MB-CR#') || /cabo\s+partido|condutor\s+partido|condutor\s+rompido/i.test(raw);
  info.isPosteAbalroado = /poste\s+abalroado|poste\s+quebrado|substitui[cç][aã]o\s+de\s+poste/i.test(raw);
  info.testeNaoAceitou = /n[aã]o\s+aceitou|atuou\s+novamente/i.test(raw);
  info.sobreavisoSemSucesso = /sobreaviso.*sem\s+sucesso|sem\s+sucesso.*sobreaviso/i.test(raw);
  info.dificilAcesso = /dif[ií]cil\s+acesso|alagad|atoleiro|mata\s+fechada/i.test(raw);
  info.aguardandoPesada = /equipe\s+pesada|guindauto|caminh[aã]o\s+cesto|munck/i.test(raw);

  const contMatch = raw.match(/recebendo\s+cargas?\s+do\s+([A-Z0-9/]+)/i);
  if (contMatch) info.contingenciaAlimentador = contMatch[1].toUpperCase();

  return info;
}

function formulateCompactQuestions(ctx) {
  const {
    inc, baseName, virouDia, iniciouMadrugada,
    firstTeamAudit, secondTeamAudit, dispatch2ndStage,
    postReleaseNowFormatted, sdeAnalysis, obsSemantics
  } = ctx;

  const questions = [];
  const clientes = Number(inc.clientes || 0);
  const alimFallback = inc.alimentador || '-';

  if (sdeAnalysis && sdeAnalysis.hasManeuvers && sdeAnalysis.maxChiWindow) {
    const mw = sdeAnalysis.maxChiWindow;
    const alimStr = (mw.alimentadores && mw.alimentadores.length > 0)
      ? mw.alimentadores.join(' / ')
      : (sdeAnalysis.alimentadoresEnvolvidos.join(' / ') || alimFallback);
    const elemStr = (mw.elementos && mw.elementos.length > 0) ? mw.elementos.slice(0, 3).join(', ') : 'trecho principal';
    const ampTransfer = (sdeAnalysis.loadTransfers || []).find((t) => t.type === 'AMPLIACAO_AFETACAO');
    const recTransfer = (sdeAnalysis.loadTransfers || []).find((t) => t.type === 'RECOMPOSICAO_TRANSFERENCIA');

    if (ampTransfer) {
      const assetDetail = obsSemantics.trafoCode
        ? `o trafo ${obsSemantics.trafoCode}`
        : (obsSemantics.chaveRamal ? `a chave ${obsSemantics.chaveRamal}` : 'o ponto de defeito');
      questions.push(
        `*Manobra & Maior CHI (${mw.startShortTime} ➔ ${mw.endShortTime} | ${Math.round(mw.chi)} CHI):* Por que na manobra das ${ampTransfer.shortTime} (${alimStr} — ${elemStr}) a Afetação Real subiu de ${ampTransfer.fromClients} para *${ampTransfer.toClients} clientes* por ${mw.durationFormatted}, em vez de manter ${assetDetail} isolado localmente?`
      );
    } else if (recTransfer && recTransfer.waitBeforeTransferMs >= 60 * 60000) {
      const crossText = recTransfer.isCrossFeeder
        ? `a transferência entre alimentadores (${recTransfer.fromSubestLinha} ➔ ${recTransfer.toSubestLinha} via ${recTransfer.elemento || 'chave'})`
        : `o seccionamento via ${recTransfer.elemento || elemStr}`;
      questions.push(
        `*Range de Maior CHI (${mw.startShortTime} ➔ ${mw.endShortTime} | ${Math.round(mw.chi)} CHI):* *${mw.clientes} clientes* ficaram ${mw.durationFormatted} aguardando ${crossText}. O atraso decorreu de contingência no alimentador ou espera de equipe para manobra em campo?`
      );
    } else {
      questions.push(
        `*Range de Maior CHI (${mw.startShortTime} ➔ ${mw.endShortTime} | ${Math.round(mw.chi)} CHI):* No alimentador *${alimStr}* (${elemStr}), *${mw.clientes} clientes* acumularam ${mw.durationFormatted} sem recomposição parcial. Não havia transferência ou seccionamento viável para reduzir esse bloco?`
      );
    }
  } else {
    questions.push(
      `*Manobras & Recomposição (${alimFallback}):* Diante de *${clientes} clientes* interrompidos por ${inc.duracao || 'mais de 8h'}, houve tentativa de seccionamento ou transferência parcial de carga no alimentador *${alimFallback}* para reduzir o impacto de CHI?`
    );
  }

  const t1Exceeded = firstTeamAudit && firstTeamAudit.exceededStages.length > 0 ? firstTeamAudit.exceededStages[0] : null;
  const t2Exceeded = secondTeamAudit && secondTeamAudit.exceededStages.length > 0 ? secondTeamAudit.exceededStages[0] : null;
  const defectHint = obsSemantics.trafoCode
    ? ` (defeito no trafo ${obsSemantics.trafoCode})`
    : (obsSemantics.estruturaCode ? ` (defeito na estrutura ${obsSemantics.estruturaCode})` : '');
  const turnoHint = (virouDia || iniciouMadrugada)
    ? ' Houve falta de recurso/equipe pesada na escala da madrugada ao virar o dia?'
    : ' Houve indisponibilidade de recurso na base?';

  if (!secondTeamAudit) {
    const t1Note = t1Exceeded ? `atuou por *${t1Exceeded.formatted}* na etapa [${t1Exceeded.label} > 2h] e ` : '';
    questions.push(
      `*2º Recurso & Equipe (${postReleaseNowFormatted} pós-liberação):* A 1ª equipe (*${firstTeamAudit ? firstTeamAudit.equipe : 'N/D'}*) ${t1Note}foi liberada às ${firstTeamAudit ? firstTeamAudit.liberada : '-'}${defectHint}, mas a incidência segue ativa há *${postReleaseNowFormatted}* sem 2º recurso atribuído.${turnoHint}`
    );
  } else {
    const dispWaitStr = (dispatch2ndStage && !isNaN(dispatch2ndStage.ms) && dispatch2ndStage.ms >= 30 * 60000)
      ? `levou *${dispatch2ndStage.formatted}* para ser despachada após a 1ª equipe (${firstTeamAudit.equipe}) e `
      : '';
    if (t2Exceeded) {
      questions.push(
        `*Atraso no 2º Recurso (${secondTeamAudit.equipe}):* A 2ª equipe ${dispWaitStr}acumula *${t2Exceeded.formatted}* na etapa [${t2Exceeded.label} > 2h]${defectHint}. Qual o impeditivo para conclusão do reparo?${virouDia ? ' Impacto de troca de turno/madrugada?' : ''}`
      );
    } else if (t1Exceeded) {
      questions.push(
        `*Atraso de Etapa > 2h (${firstTeamAudit.equipe}) & Transição:* A 1ª equipe levou *${t1Exceeded.formatted}* em [${t1Exceeded.label}] antes de liberar às ${firstTeamAudit.liberada}${defectHint}, e a 2ª equipe (*${secondTeamAudit.equipe}*) ${dispWaitStr || 'foi acionada na sequência'}. Por que a normalização não ocorreu no 1º atendimento?`
      );
    } else {
      questions.push(
        `*Transição 1º/2º Recurso (${firstTeamAudit.equipe} ➔ ${secondTeamAudit.equipe}):* Após a liberação da 1ª equipe às ${firstTeamAudit.liberada}${defectHint}, a ocorrência soma *${postReleaseNowFormatted}* pendente de conclusão com a 2ª equipe (${secondTeamAudit.equipe}).${turnoHint}`
      );
    }
  }

  const hasGen = sdeAnalysis && sdeAnalysis.hasGenerator;
  if (!hasGen) {
    const reasonGen = obsSemantics.isDefeitoTrafo
      ? `a queima de transformador${obsSemantics.trafoCode ? ' (' + obsSemantics.trafoCode + ')' : ''}`
      : (virouDia ? 'a virada de dia com reparo prolongado' : `as ${inc.duracao || '>8h'} de interrupção`);
    questions.push(
      `*Mitigação / Grupo Gerador:* Considerando ${reasonGen} afetando *${clientes} clientes* na Base *${baseName}*, por que não foi solicitado *Grupo Gerador* para alimentar o trecho e qual a previsão real de retorno?`
    );
  } else {
    questions.push(
      `*Previsão de Normalização (${baseName}):* Qual o status atual de conclusão da intervenção em campo e o horário firme para fechamento e restabelecimento total dos *${clientes} clientes*?`
    );
  }

  return questions.slice(0, 3);
}

function evaluateCriticalInquiry(engine, inc, teamsInfoMap = {}, deslRows = null) {
  if (!inc || engine._isProgramada(inc)) return null;
  if (String(inc.ordem || '').toUpperCase().startsWith('DT')) return null;
  if (String(inc.estado || inc.status || '').trim().toUpperCase() !== 'ACTIVO') return null;

  const duracaoH = engine._parseHours(inc.duracao);
  if (duracaoH < 8) return null;

  const clientes = Number(inc.clientes || 0);
  if (clientes < 100) return null;

  const chi = Number(inc.chi) > 0 ? Math.round(Number(inc.chi)) : Math.round(clientes * duracaoH);
  if (chi < 800) return null;

  const rows = Array.isArray(deslRows) ? deslRows : buildConsolidatedDeslocamentos(inc, teamsInfoMap);
  const completedTeams = rows
    .filter((r) => r.acionada !== '-' && r.emDeslocamento !== '-' && r.noLocal !== '-' && r.liberada !== '-' && !isNaN(r.liberadaTimestamp) && r.liberadaTimestamp > 0)
    .sort((a, b) => a.liberadaTimestamp - b.liberadaTimestamp);

  if (completedTeams.length === 0) return null;

  return { isCritical: true, chi, clientes, duracaoH, firstCompletedTeam: completedTeams[0], completedTeams, allTeams: rows };
}

function buildCriticalInquiryDossier(engine, inc, teamsInfoMap = {}, sdeDetails = null, sdeAnalysis = null) {
  const nowTs = Date.now();
  const deslRows = buildConsolidatedDeslocamentos(inc, teamsInfoMap);
  const evalResult = evaluateCriticalInquiry(engine, inc, teamsInfoMap, deslRows);

  const incStartStr = inc.dataInicio || inc.inicio || (sdeDetails && sdeDetails.datas && sdeDetails.datas.inicio) || '';
  const incStartTs = parseTimestamp(incStartStr);

  let virouDia = false;
  let iniciouMadrugada = false;
  if (!isNaN(incStartTs)) {
    const startDate = new Date(incStartTs);
    virouDia = startDate.toDateString() !== new Date(nowTs).toDateString() || (nowTs - incStartTs) >= 12 * 3600000;
    iniciouMadrugada = startDate.getHours() >= 0 && startDate.getHours() < 6;
  } else if (engine._parseHours(inc.duracao) >= 12) {
    virouDia = true;
  }

  const sortedTeams = [...deslRows].sort((a, b) => {
    const ta = !isNaN(a.acionadaTimestamp) ? a.acionadaTimestamp : (!isNaN(a.liberadaTimestamp) ? a.liberadaTimestamp : Infinity);
    const tb = !isNaN(b.acionadaTimestamp) ? b.acionadaTimestamp : (!isNaN(b.liberadaTimestamp) ? b.liberadaTimestamp : Infinity);
    return ta - tb;
  });

  const firstTeam = (evalResult && evalResult.firstCompletedTeam) || sortedTeams.find((r) => r.hasAll4Stages) || sortedTeams[0] || null;
  const otherTeams = sortedTeams.filter((r) => !firstTeam || r.equipe !== firstTeam.equipe);
  const TWO_HOURS_MS = 2 * 3600 * 1000;
  const teamAudits = [];

  const parseDurationLabelMs = (str) => {
    if (!str || str === '-' || str === '—') return NaN;
    let totalMin = 0;
    const hMatch = String(str).match(/(\d+)\s*h/i);
    const mMatch = String(str).match(/(\d+)\s*m/i);
    if (!hMatch && !mMatch) return NaN;
    if (hMatch) totalMin += parseInt(hMatch[1], 10) * 60;
    if (mMatch) totalMin += parseInt(mMatch[1], 10);
    return totalMin * 60000;
  };

  const auditSingleTeam = (row, idx, prevReleaseTs) => {
    const refStartTs = idx === 0 ? incStartTs : prevReleaseTs;
    const earliestTeamTs = (!isNaN(row.acionadaTimestamp) && !isNaN(row.emDeslocamentoTimestamp))
      ? Math.min(row.acionadaTimestamp, row.emDeslocamentoTimestamp)
      : (!isNaN(row.acionadaTimestamp) ? row.acionadaTimestamp : row.emDeslocamentoTimestamp);

    const acionamentoMs = (!isNaN(earliestTeamTs) && !isNaN(refStartTs) && earliestTeamTs >= refStartTs)
      ? (earliestTeamTs - refStartTs)
      : NaN;
    const saidaMs = (!isNaN(row.emDeslocamentoTimestamp) && !isNaN(row.acionadaTimestamp) && row.emDeslocamentoTimestamp >= row.acionadaTimestamp)
      ? (row.emDeslocamentoTimestamp - row.acionadaTimestamp)
      : parseDurationLabelMs(row.waitTimeStr);
    let transitoMs = (!isNaN(row.noLocalTimestamp) && !isNaN(row.emDeslocamentoTimestamp) && row.noLocalTimestamp >= row.emDeslocamentoTimestamp)
      ? (row.noLocalTimestamp - row.emDeslocamentoTimestamp)
      : parseDurationLabelMs(row.travelTimeStr);
    if (isNaN(transitoMs) && !isNaN(row.emDeslocamentoTimestamp) && isNaN(row.noLocalTimestamp) && isNaN(row.liberadaTimestamp)) {
      transitoMs = Math.max(0, nowTs - row.emDeslocamentoTimestamp);
    }
    const campoMs = !isNaN(row.noLocalTimestamp)
      ? ((!isNaN(row.liberadaTimestamp) && row.liberadaTimestamp >= row.noLocalTimestamp)
        ? (row.liberadaTimestamp - row.noLocalTimestamp)
        : Math.max(0, nowTs - row.noLocalTimestamp))
      : parseDurationLabelMs(row.workTimeStr);

    const stages = [
      { key: 'acionamento', label: idx === 0 ? 'Acionamento' : 'Despacho 2º Rec.', ms: acionamentoMs, formatted: formatGapMs(acionamentoMs), exceeded2h: !isNaN(acionamentoMs) && acionamentoMs >= TWO_HOURS_MS },
      { key: 'saida', label: 'Saída', ms: saidaMs, formatted: formatGapMs(saidaMs), exceeded2h: !isNaN(saidaMs) && saidaMs >= TWO_HOURS_MS },
      { key: 'transito', label: 'Deslocamento', ms: transitoMs, formatted: formatGapMs(transitoMs), exceeded2h: !isNaN(transitoMs) && transitoMs >= TWO_HOURS_MS },
      { key: 'campo', label: 'No Local', ms: campoMs, formatted: formatGapMs(campoMs), exceeded2h: !isNaN(campoMs) && campoMs >= TWO_HOURS_MS }
    ];

    const validStages = stages.filter((s) => !isNaN(s.ms) && s.ms > 0);
    return {
      orderIndex: idx + 1,
      equipe: row.equipe,
      eqStatus: row.eqStatus,
      acionada: row.acionada,
      emDeslocamento: row.emDeslocamento,
      noLocal: row.noLocal,
      liberada: row.liberada,
      liberadaTimestamp: row.liberadaTimestamp,
      hasAll4Stages: row.hasAll4Stages,
      stages,
      exceededStages: validStages.filter((s) => s.exceeded2h),
      maxStage: validStages.length > 0 ? [...validStages].sort((a, b) => b.ms - a.ms)[0] : null
    };
  };

  if (firstTeam) teamAudits.push(auditSingleTeam(firstTeam, 0, incStartTs));
  let lastRelTs = firstTeam ? firstTeam.liberadaTimestamp : incStartTs;
  for (let i = 0; i < otherTeams.length; i++) {
    teamAudits.push(auditSingleTeam(otherTeams[i], i + 1, lastRelTs));
    if (!isNaN(otherTeams[i].liberadaTimestamp)) lastRelTs = otherTeams[i].liberadaTimestamp;
  }

  const postReleaseNowMs = (firstTeam && !isNaN(firstTeam.liberadaTimestamp)) ? Math.max(0, nowTs - firstTeam.liberadaTimestamp) : 0;
  const postReleaseNowFormatted = formatGapMs(postReleaseNowMs);
  const secondTeamAudit = teamAudits.length > 1 ? teamAudits[1] : null;
  const dispatch2ndStage = secondTeamAudit ? secondTeamAudit.stages.find((s) => s.key === 'acionamento') : null;

  const obsOpenview = String(inc.observacao || inc.observacoes || '').trim();
  const obsSde = String((sdeDetails && sdeDetails.observacao) || '').trim();
  const combinedObs = obsSde.length >= obsOpenview.length ? (obsSde || obsOpenview) : obsOpenview;
  const obsSemantics = analyzeObservationSemantics(combinedObs);

  let baseName = String(inc.base || inc.sucursal || '').trim();
  if ((!baseName || baseName === 'N/D') && engine._router) {
    const resolved = engine._router.resolveBaseByAlimentador(inc.alimentador);
    if (resolved && resolved.base) baseName = resolved.base;
  }
  baseName = baseName || 'BASE OPERACIONAL';

  const questions = formulateCompactQuestions({
    inc, baseName, virouDia, iniciouMadrugada,
    firstTeamAudit: teamAudits[0] || null,
    secondTeamAudit, dispatch2ndStage, postReleaseNowMs,
    postReleaseNowFormatted, sdeDetails, sdeAnalysis, obsSemantics
  });

  return {
    incOrdem: inc.ordem || inc.numero || '-',
    baseName,
    conjuntoName: inc.conjunto || baseName,
    chi: Number(inc.chi) > 0 ? Math.round(Number(inc.chi)) : Math.round(Number(inc.clientes || 0) * engine._parseHours(inc.duracao)),
    clientes: Number(inc.clientes || 0),
    fecClients: (sdeAnalysis && sdeAnalysis.fecClients) || Number(inc.clientes || 0),
    duracao: inc.duracao || '-',
    duracaoH: engine._parseHours(inc.duracao),
    dataInicio: incStartStr || '-',
    virouDia,
    iniciouMadrugada,
    causaSde: (sdeDetails && sdeDetails.causa) || inc.causa || '-',
    observacao: combinedObs || '-',
    obsSemantics,
    teamAudits,
    hasSecondTeam: Boolean(secondTeamAudit),
    postReleaseNowMs,
    postReleaseNowFormatted,
    sdeDetails,
    sdeAnalysis,
    questions
  };
}

function formatCriticalInquiryMessage(engine, inc, dossier = null, routeTarget = {}, teamsInfoMap = {}) {
  const d = dossier || buildCriticalInquiryDossier(engine, inc, teamsInfoMap);
  const incNum = d.incOrdem;
  const nivelTensao = String(inc.tensao || inc.nivelTensao || 'MT').toUpperCase();
  const dataInicioShort = String(d.dataInicio || '-').replace(/\/20\d{2}/, '').replace(/:\d{2}$/, '').trim();
  const virouTag = d.virouDia ? ' *(Virou o dia 🌙)*' : '';

  const lines = [
    `*🚨 APURAÇÃO CRÍTICA — BASE ${d.baseName.toUpperCase()} 🚨*`,
    `Clientes: *${d.clientes}* *(FEC: ${d.fecClients})* | CHI: *${d.chi.toLocaleString('pt-BR')}*`,
    `INCIDÊNCIA: *${incNum}* | *${nivelTensao}*`,
    `DURAÇÃO: *${d.duracao}* | INÍCIO: *${dataInicioShort}*${virouTag}`,
    `BASE / CONJUNTO: *${d.baseName} / ${d.conjuntoName}*`,
    '',
    '*🚚 DESLOCAMENTOS (EQUIPESBRCE + ProdutividadeM300):*'
  ];

  if (d.teamAudits && d.teamAudits.length > 0) {
    for (const t of d.teamAudits) {
      const icon = t.eqStatus.includes('Concluída') ? '✅' : (t.eqStatus.includes('No Local') ? '🛠️' : (t.eqStatus.includes('A Caminho') ? '🚚' : '📲'));
      const cleanStatus = String(t.eqStatus || '').replace(/^(?:✅|🛠️|🚚|📲)\s*/u, '').trim();
      const exceededNotes = t.exceededStages.map((s) => `⚠️ ${s.formatted} em ${s.label}`).join(', ');
      const gapSuffix = exceededNotes ? ` *(${exceededNotes})*` : (t.maxStage ? ` *(Maior etapa: ${t.maxStage.formatted} em ${t.maxStage.label})*` : '');
      lines.push(`${icon} *${t.equipe}* (${cleanStatus}): Atrib: ${t.acionada} | Desl: ${t.emDeslocamento} | Local: ${t.noLocal} | Lib: ${t.liberada}${gapSuffix}`);
    }
    lines.push(
      !d.hasSecondTeam
        ? `🔴 *Status 2º Recurso:* *${d.postReleaseNowFormatted}* após liberação da 1ª equipe sem 2º recurso atribuído.`
        : `🟠 *Pós-Liberação 1ª Eq.:* *${d.postReleaseNowFormatted}* decorridos desde a saída da 1ª equipe.`
    );
  } else {
    lines.push('* Nenhuma equipe detalhada no EquipesBrCE / ProdutividadeM300.');
  }

  const sa = d.sdeAnalysis;
  if (sa && sa.hasManeuvers && sa.realWindows.length > 0) {
    lines.push('', '*⚡ MANOBRAS & MAIOR IMPACTO CHI (SDE):*');
    if (sa.savedWithin3MinClients > 0) {
      lines.push(`• *Recomposição < 3m (Isenta ANEEL):* ${sa.savedWithin3MinClients} clts normalizados nos primeiros 3 min (Pico bruto: ${sa.initialPeakClients}).`);
    }
    const windowsToShow = sa.realWindows.length <= 3
      ? sa.realWindows
      : [
          sa.realWindows[0],
          ...(sa.maxChiWindow && sa.maxChiWindow !== sa.realWindows[0] && sa.maxChiWindow !== sa.realWindows[sa.realWindows.length - 1] ? [sa.maxChiWindow] : []),
          sa.realWindows[sa.realWindows.length - 1]
        ];
    for (const w of windowsToShow) {
      const isMax = sa.maxChiWindow && w.startTimestamp === sa.maxChiWindow.startTimestamp && sa.realWindows.length > 1;
      const prefix = isMax ? '🔥 *Maior CHI' : '• *Patamar Real';
      const elDesc = (w.elementos && w.elementos.length > 0) ? w.elementos.slice(0, 2).join(' / ') : (w.triggerSubestLinha || '-');
      lines.push(`${prefix} (${w.startShortTime} ➔ ${w.endShortTime} | ${w.durationFormatted}):* ${elDesc} ➔ *${w.clientes} clts* (*${Math.round(w.chi)} CHI*)`);
    }
    if (sa.zonaProtegidaEvents && sa.zonaProtegidaEvents.length > 0) {
      const zp = sa.zonaProtegidaEvents[0];
      lines.push(`• *Zona Protegida:* [${zp.acao}] registrada às ${zp.shortTime}.`);
    }
  }

  lines.push('');
  const obsClean = String(d.observacao || '-').replace(/\s+/g, ' ').trim();
  const obsShort = obsClean.length > 340 ? obsClean.slice(0, 337) + '...' : obsClean;
  lines.push(`*📝 OBSERVAÇÃO:* ${obsShort}`, '', `*❓ QUESTIONAMENTOS — SUPERVISÃO ${d.baseName.toUpperCase()}:*`);
  d.questions.forEach((q, idx) => lines.push(`${idx + 1}. ${q}`));

  const rawMentions = routeTarget.mentions || '';
  if (rawMentions) {
    const parts = engine._parseMentions(rawMentions);
    if (parts.length > 0) lines.push('', `*Cc:* ${parts.map((m) => '@' + m).join(' ')}`);
  }

  return lines.join('\n');
}

module.exports = {
  evaluateCriticalInquiry,
  buildCriticalInquiryDossier,
  formatCriticalInquiryMessage
};
