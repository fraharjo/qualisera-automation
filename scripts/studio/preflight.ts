import fs from 'fs';
import path from 'path';
import { execFileSync, spawn } from 'child_process';
import { TargetPlatform } from './types';

function runStep(cmd: string, args: string[], cwd: string, log: (msg: string) => void): Promise<number> {
  return new Promise((resolve, reject) => {
    log(`$ ${cmd} ${args.join(' ')}\n`);
    const child = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (d: Buffer) => log(d.toString('utf-8')));
    child.stderr.on('data', (d: Buffer) => log(d.toString('utf-8')));
    child.on('error', reject);
    child.on('close', (code) => resolve(code ?? 1));
  });
}

function detectChromeVersion(): string | null {
  const candidates =
    process.platform === 'darwin'
      ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
      : ['google-chrome', 'chromium', 'chromium-browser'];

  for (const bin of candidates) {
    try {
      const out = execFileSync(bin, ['--version'], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] });
      const m = out.match(/(\d+\.\d+\.\d+\.\d+)/);
      if (m) return m[1];
    } catch {
      // try next
    }
  }
  return null;
}

function getChromeForTestingArch(): string {
  if (process.platform === 'darwin') return process.arch === 'arm64' ? 'mac-arm64' : 'mac-x64';
  if (process.platform === 'linux') return 'linux64';
  return 'win64';
}

export async function ensurePlatformPrerequisites(
  rootDir: string,
  platform: TargetPlatform,
  log: (msg: string) => void
): Promise<void> {
  log(`[Pre-Flight] Memeriksa kebutuhan environment untuk platform "${platform}"...\n`);

  // 1. Ensure .env exists
  const envPath = path.join(rootDir, '.env');
  const envExample = path.join(rootDir, '.env.example');
  if (!fs.existsSync(envPath) && fs.existsSync(envExample)) {
    fs.copyFileSync(envExample, envPath);
    log(`[Pre-Flight] Membuat file .env dari .env.example ✅\n`);
  }

  // 2. Ensure node_modules exists
  if (!fs.existsSync(path.join(rootDir, 'node_modules'))) {
    log(`[Pre-Flight] node_modules tidak ditemukan, menjalankan npm install...\n`);
    const code = await runStep('npm', ['install'], rootDir, log);
    if (code !== 0) throw new Error('npm install gagal.');
  }

  // 3. Platform-specific driver setup
  if (platform === 'web') {
    const arch = getChromeForTestingArch();
    const cacheDir = path.join(rootDir, 'node_modules', '.cache', 'chromedriver');
    const binaryName = process.platform === 'win32' ? 'chromedriver.exe' : 'chromedriver';
    const localDriver = path.join(cacheDir, `chromedriver-${arch}`, binaryName);

    let hasDriver = Boolean(process.env.CHROMEDRIVER_PATH && fs.existsSync(process.env.CHROMEDRIVER_PATH)) || fs.existsSync(localDriver);
    if (!hasDriver) {
      try {
        execFileSync(process.platform === 'win32' ? 'where' : 'which', ['chromedriver'], { stdio: 'ignore' });
        hasDriver = true;
      } catch {
        hasDriver = false;
      }
    }

    if (hasDriver) {
      log(`[Pre-Flight] ChromeDriver lokal terdeteksi ✅\n`);
    } else {
      const chromeVer = detectChromeVersion();
      if (!chromeVer) {
        log(`[Pre-Flight] ⚠️ Google Chrome tidak terdeteksi; melanjutkan dengan auto-driver WDIO.\n`);
      } else {
        log(`[Pre-Flight] Chrome v${chromeVer} terdeteksi. Mengunduh ChromeDriver (${arch})...\n`);
        fs.mkdirSync(cacheDir, { recursive: true });
        const zipUrl = `https://storage.googleapis.com/chrome-for-testing-public/${chromeVer}/${arch}/chromedriver-${arch}.zip`;
        const zipPath = path.join(cacheDir, 'chromedriver.zip');
        const dlCode = await runStep('curl', ['-fL', zipUrl, '-o', zipPath], rootDir, log);
        if (dlCode === 0) {
          await runStep('unzip', ['-o', zipPath, '-d', cacheDir], rootDir, log);
          if (process.platform !== 'win32' && fs.existsSync(localDriver)) {
            fs.chmodSync(localDriver, 0o755);
            if (process.platform === 'darwin') {
              try {
                execFileSync('xattr', ['-d', 'com.apple.quarantine', localDriver], { stdio: 'ignore' });
              } catch {
                // ignore if no quarantine attr
              }
            }
          }
          log(`[Pre-Flight] ChromeDriver v${chromeVer} berhasil dipasang ✅\n`);
        } else {
          log(`[Pre-Flight] ⚠️ Gagal mengunduh ChromeDriver v${chromeVer}, mencoba fallback bawaan WDIO...\n`);
        }
      }
    }
  } else if (platform === 'android' || platform === 'ios') {
    const driverName = platform === 'android' ? 'uiautomator2' : 'xcuitest';
    let installed = false;
    try {
      const out = execFileSync('npx', ['appium', 'driver', 'list', '--installed', '--json'], {
        cwd: rootDir,
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'pipe']
      });
      installed = out.toLowerCase().includes(driverName);
    } catch {
      installed = false;
    }

    if (installed) {
      log(`[Pre-Flight] Appium driver "${driverName}" sudah terpasang ✅\n`);
    } else {
      log(`[Pre-Flight] Menginstall Appium driver "${driverName}"...\n`);
      const code = await runStep('npx', ['appium', 'driver', 'install', driverName], rootDir, log);
      if (code !== 0) {
        log(`[Pre-Flight] ⚠️ Gagal auto-install "${driverName}". Pastikan Appium & SDK terpasang.\n`);
      } else {
        log(`[Pre-Flight] Appium driver "${driverName}" berhasil terpasang ✅\n`);
      }
    }
  }

  log(`[Pre-Flight] Semua pengecekan selesai. Memulai eksekusi WebdriverIO...\n\n`);
}
