function registerShiftReportIpc(ipcMain, getDaemon, configStore) {
  ipcMain.handle('shift-report-preview', async (event, { schedule, polos } = {}) => {
    try {
      const daemon = getDaemon();
      const reporter = daemon && daemon.getShiftReporter();
      if (!reporter) return { ok: false, error: 'ShiftTeamsReporter não inicializado.' };
      const targetPolos = Array.isArray(polos) && polos.length > 0 ? polos : (configStore.getConfig().polos || ['ATLANTICO']);
      const reports = [];
      for (const polo of targetPolos) {
        reports.push(await reporter.collectPoloReport(polo, schedule || null, { fetchM300IfStale: false }));
      }
      return { ok: true, reports };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('shift-report-send-now', async (event, { schedule, polos } = {}) => {
    try {
      const daemon = getDaemon();
      const reporter = daemon && daemon.getShiftReporter();
      if (!reporter) return { ok: false, error: 'ShiftTeamsReporter não inicializado.' };
      const targetPolos = Array.isArray(polos) && polos.length > 0 ? polos : (configStore.getConfig().polos || ['ATLANTICO']);
      const results = [];
      for (const polo of targetPolos) {
        results.push(await reporter.dispatchScheduleForPolo(polo, schedule || null));
      }
      return { ok: results.every((r) => r.ok), results };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('shift-report-audit-log', async () => {
    try {
      const daemon = getDaemon();
      const reporter = daemon && daemon.getShiftReporter();
      if (!reporter || typeof reporter.getAuditHistory !== 'function') {
        return { ok: true, entries: [] };
      }
      return { ok: true, entries: reporter.getAuditHistory() };
    } catch (err) {
      return { ok: false, error: err.message, entries: [] };
    }
  });

  ipcMain.handle('shift-report-dynamic-status', async (event, { polos, forceRefresh } = {}) => {
    try {
      const daemon = getDaemon();
      const reporter = daemon && daemon.getShiftReporter();
      if (!reporter || typeof reporter.getDynamicStatus !== 'function') {
        return { ok: false, error: 'ShiftTeamsReporter não inicializado.' };
      }
      const targetPolos = Array.isArray(polos) && polos.length > 0 ? polos : (configStore.getConfig().polos || ['ATLANTICO']);
      const status = await reporter.getDynamicStatus(targetPolos, Boolean(forceRefresh));
      return { ok: true, status };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('shift-report-dynamic-test-send', async (event, { polos, targetMode } = {}) => {
    try {
      const daemon = getDaemon();
      const reporter = daemon && daemon.getShiftReporter();
      if (!reporter || typeof reporter.sendDynamicTest !== 'function') {
        return { ok: false, error: 'ShiftTeamsReporter não inicializado.' };
      }
      const targetPolos = Array.isArray(polos) && polos.length > 0 ? polos : (configStore.getConfig().polos || ['ATLANTICO']);
      return await reporter.sendDynamicTest(targetPolos, targetMode);
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });
}

module.exports = { registerShiftReportIpc };
