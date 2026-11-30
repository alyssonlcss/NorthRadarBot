const path = require('path');
const fs = require('fs');
const os = require('os');

class EdgeProfileManager {
  static getSystemEdgeUserDataDir() {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(localAppData, 'Microsoft', 'Edge', 'User Data');
  }

  static getIsolatedUserDataDir() {
    return path.join(os.homedir(), '.northradar-bot', 'edge-profile');
  }

  /**
   * Retorna o diretório de dados isolado e sincronizado com o Edge do usuário,
   * permitindo execução simultânea do Puppeteer sem colidir com locks do Edge aberto.
   */
  static getEdgeUserDataDir() {
    return this.prepareIsolatedProfile();
  }

  static resolveBrowserContext(forcedStrategy = null) {
    const strategy = (forcedStrategy || process.env.EDGE_PROFILE_STRATEGY || 'system').toLowerCase();
    const profileDirectory = process.env.EDGE_PROFILE_DIRECTORY || 'Default';
    const systemUserDataDir = process.env.EDGE_USER_DATA_DIR || this.getSystemEdgeUserDataDir();

    if (strategy === 'system' && fs.existsSync(systemUserDataDir)) {
      return {
        strategy: 'system',
        profileDirectory,
        userDataDir: systemUserDataDir,
        isEphemeral: false
      };
    }

    const ephemeralDir = path.join(os.tmpdir(), `northradar-bot-edge-${process.pid}-${Date.now()}`);
    this.prepareIsolatedProfile(profileDirectory, ephemeralDir);
    return {
      strategy: 'copy',
      profileDirectory,
      userDataDir: ephemeralDir,
      isEphemeral: true
    };
  }

  static cleanupEphemeralProfile(dirPath) {
    if (!dirPath) return;
    try {
      const resolvedTmp = path.resolve(os.tmpdir());
      const resolvedDir = path.resolve(dirPath);
      if (resolvedDir.startsWith(resolvedTmp) && path.basename(resolvedDir).includes('northradar-bot-edge-')) {
        fs.rmSync(resolvedDir, { recursive: true, force: true });
      }
    } catch (_) {}
  }

  static extractValidTokenFromEdgeLocalStorage(validateFn, profileDirectory = 'Default', excludeToken = null) {
    try {
      const systemUserDataDir = process.env.EDGE_USER_DATA_DIR || this.getSystemEdgeUserDataDir();
      const levelDbDir = path.join(systemUserDataDir, profileDirectory, 'Local Storage', 'leveldb');
      if (!fs.existsSync(levelDbDir)) return null;

      const files = fs.readdirSync(levelDbDir)
        .filter((name) => /\.(ldb|log)$/i.test(name))
        .map((name) => {
          const fullPath = path.join(levelDbDir, name);
          try {
            return { fullPath, mtimeMs: fs.statSync(fullPath).mtimeMs };
          } catch (_) {
            return null;
          }
        })
        .filter(Boolean)
        .sort((a, b) => b.mtimeMs - a.mtimeMs)
        .slice(0, 12);

      const jwtRegex = /eyJ[A-Za-z0-9_-]{15,}\.eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}/g;
      let bestToken = null;
      let bestExp = -1;

      for (const file of files) {
        let content = '';
        try {
          content = fs.readFileSync(file.fullPath, 'latin1');
        } catch (_) {
          continue;
        }

        const matches = content.match(jwtRegex);
        if (!matches) continue;

        for (const candidate of matches) {
          if (excludeToken && candidate === excludeToken.trim()) continue;
          if (typeof validateFn === 'function' && !validateFn(candidate)) continue;

          try {
            const payload = JSON.parse(Buffer.from(candidate.split('.')[1], 'base64url').toString('utf8'));
            const exp = Number(payload.exp || 0);
            if (exp > bestExp) {
              bestExp = exp;
              bestToken = candidate;
            }
          } catch (_) {}
        }
      }

      return bestToken;
    } catch (_) {
      return null;
    }
  }

  static isEdgeInstalled() {
    const edgePaths = [
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
    ];
    return edgePaths.some((p) => fs.existsSync(p));
  }

  static getEdgeExecutable() {
    const edgePaths = [
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
    ];
    for (const p of edgePaths) {
      if (fs.existsSync(p)) return p;
    }
    return null;
  }

  /**
   * Prepara cópia isolada dos arquivos de sessão e credenciais do Edge
   */
  static prepareIsolatedProfile(profileDirectory = 'Default', targetDir = null) {
    const systemUserDataDir = process.env.EDGE_USER_DATA_DIR || this.getSystemEdgeUserDataDir();
    const isolatedDir = targetDir || this.getIsolatedUserDataDir();

    fs.mkdirSync(isolatedDir, { recursive: true });
    this.cleanStaleLocks(isolatedDir);

    if (!fs.existsSync(systemUserDataDir)) {
      return isolatedDir;
    }

    const filesToCopy = [
      'Local State',
      path.join(profileDirectory, 'Preferences'),
      path.join(profileDirectory, 'Secure Preferences'),
      path.join(profileDirectory, 'Login Data'),
      path.join(profileDirectory, 'Web Data'),
      path.join(profileDirectory, 'Network', 'Cookies'),
      path.join(profileDirectory, 'Network', 'Cookies-journal')
    ];

    for (const rel of filesToCopy) {
      this.copyPathBestEffort(
        path.join(systemUserDataDir, rel),
        path.join(isolatedDir, rel)
      );
    }

    const dirsToCopy = [
      path.join(profileDirectory, 'Local Storage'),
      path.join(profileDirectory, 'Session Storage')
    ];

    for (const rel of dirsToCopy) {
      const targetSubDir = path.join(isolatedDir, rel);
      try {
        fs.rmSync(targetSubDir, { recursive: true, force: true });
      } catch (_) {}
      this.copyPathBestEffort(
        path.join(systemUserDataDir, rel),
        targetSubDir
      );
    }

    this.cleanStaleLocks(isolatedDir);
    return isolatedDir;
  }

  static copyPathBestEffort(src, dest) {
    if (!fs.existsSync(src)) return;
    try {
      const stat = fs.statSync(src);
      if (stat.isDirectory()) {
        fs.mkdirSync(dest, { recursive: true });
        const entries = fs.readdirSync(src, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.name === 'LOCK' || entry.name.includes('Singleton') || entry.name.includes('lockfile')) continue;
          this.copyPathBestEffort(path.join(src, entry.name), path.join(dest, entry.name));
        }
        return;
      }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(src, dest);
    } catch (err) {
      const code = String(err && err.code || '').toUpperCase();
      if (['EBUSY', 'EPERM', 'EACCES'].includes(code)) {
        return;
      }
      // Ignora outros arquivos bloqueados pelo Edge aberto
    }
  }

  static cleanStaleLocks(dir) {
    const lockFiles = [
      'SingletonLock',
      'SingletonCookie',
      'SingletonSocket',
      'lockfile'
    ];
    for (const file of lockFiles) {
      try {
        const fullPath = path.join(dir, file);
        if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
      } catch (_) {}
    }
  }
}

module.exports = EdgeProfileManager;

