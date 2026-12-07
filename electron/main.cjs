const { app, BrowserWindow, ipcMain, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const security = require('./security.cjs');

let mainWindow = null;
let localServer = null;
let localServerPort = 45821;
let isOwnerAuthenticated = false;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.glb': 'model/gltf-binary',
  '.json': 'application/json; charset=utf-8',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.woff2': 'font/woff2',
};

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

function startLocalDistServer() {
  const distDir = path.join(__dirname, '..', 'dist');
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      try {
        const cleanUrl = decodeURIComponent((req.url || '/').split('?')[0]);
        let relPath = cleanUrl === '/' ? 'index.html' : cleanUrl.replace(/^\/+/, '');
        let filePath = path.join(distDir, relPath);

        if (!filePath.startsWith(distDir) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
          filePath = path.join(distDir, 'index.html');
        }

        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'Cache-Control': 'no-cache',
        });
        fs.createReadStream(filePath).pipe(res);
      } catch {
        res.writeHead(500);
        res.end('Server error');
      }
    });

    server.on('error', () => {
      server.listen(0, '127.0.0.1', () => {
        localServer = server;
        localServerPort = server.address().port;
        resolve(localServerPort);
      });
    });

    server.listen(45821, '127.0.0.1', () => {
      localServer = server;
      localServerPort = server.address().port;
      resolve(localServerPort);
    });
  });
}

async function createWindow() {
  const iconPath = path.join(__dirname, '..', 'public', 'nur-chess-logo.png');

  mainWindow = new BrowserWindow({
    width: 1200,
    height: 760,
    minWidth: 420,
    minHeight: 660,
    center: true,
    title: 'Nur Shaxmat 100',
    icon: iconPath,
    autoHideMenuBar: true,
    backgroundColor: '#f3efe8',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webSecurity: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url.includes('accounts.google.com') || url.includes('supabase.co/auth/v1/authorize')) {
      event.preventDefault();
      shell.openExternal(url);
    }
  });

  const devUrl = process.env.ELECTRON_START_URL;
  if (devUrl) {
    await mainWindow.loadURL(devUrl);
  } else {
    const port = await startLocalDistServer();
    await mainWindow.loadURL(`http://127.0.0.1:${port}/`);
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
    isOwnerAuthenticated = false;
  });
}

function registerIpc() {
  const userDataDir = app.getPath('userData');

  ipcMain.handle('desktop:getStatus', () => {
    return security.getLicenseStatus(userDataDir);
  });

  ipcMain.handle('desktop:activateWithKey', (_evt, key) => {
    return security.activateWithKey(userDataDir, key);
  });

  ipcMain.handle('desktop:revokeLocal', () => {
    return security.revokeLocalLicense(userDataDir);
  });

  ipcMain.handle('desktop:ownerLogin', (_evt, pin) => {
    const ok = security.verifyOwnerPin(userDataDir, pin);
    if (ok) isOwnerAuthenticated = true;
    return { success: ok };
  });

  ipcMain.handle('desktop:ownerLogout', () => {
    isOwnerAuthenticated = false;
    return { success: true };
  });

  ipcMain.handle('desktop:ownerChangePin', (_evt, currentPin, newPin) => {
    if (!isOwnerAuthenticated) return { success: false, error: 'Ruxsat yo‘q' };
    return security.changeOwnerPin(userDataDir, currentPin, newPin);
  });

  ipcMain.handle('desktop:syncOwnerPinHash', (_evt, pinHash) => {
    security.setOwnerPinHash(userDataDir, pinHash);
    return { success: true };
  });

  ipcMain.handle('desktop:getOwnerPinHash', () => {
    if (!isOwnerAuthenticated) return null;
    return security.getStoredOwnerPinHash(userDataDir);
  });

  ipcMain.handle('desktop:ownerGenerateKey', (_evt, { deviceId, pcName, note, unlocked }) => {
    if (!isOwnerAuthenticated) return { success: false, error: 'Ruxsat yo‘q' };
    try {
      const key = security.generateActivationKey(deviceId);
      const devices = security.upsertOwnerDevice(userDataDir, {
        deviceId,
        pcName: pcName || 'Kompyuter',
        note: note || '',
        unlocked: unlocked !== false,
      });
      return { success: true, key, devices };
    } catch (err) {
      return { success: false, error: err?.message || 'Xatolik' };
    }
  });

  ipcMain.handle('desktop:ownerGetDevices', () => {
    if (!isOwnerAuthenticated) return [];
    return security.getOwnerDevices(userDataDir);
  });

  ipcMain.handle('desktop:ownerSetDeviceState', (_evt, entry) => {
    if (!isOwnerAuthenticated) return { success: false };
    const devices = security.upsertOwnerDevice(userDataDir, entry);
    return { success: true, devices };
  });

  ipcMain.handle('desktop:ownerRemoveDevice', (_evt, deviceId) => {
    if (!isOwnerAuthenticated) return { success: false };
    const devices = security.removeOwnerDevice(userDataDir, deviceId);
    return { success: true, devices };
  });
}

app.whenReady().then(async () => {
  registerIpc();
  await createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('will-quit', () => {
  if (localServer) {
    try { localServer.close(); } catch {}
    localServer = null;
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
