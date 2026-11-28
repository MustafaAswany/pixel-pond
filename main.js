const { app, BrowserWindow, Menu, dialog } = require('electron');
const path = require('path');

let win = null;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    win = new BrowserWindow({
      width: 1280,
      height: 720,
      minWidth: 480,
      minHeight: 320,
      backgroundColor: '#123b52',
      autoHideMenuBar: true,
      title: 'Pixel Pond',
      icon: path.join(__dirname, 'src', 'icon.ico'),
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true }
    });
    win.loadFile(path.join(__dirname, 'src', 'index.html'));

    // F11 = full screen, Esc = leave full screen
    win.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      if (input.key === 'F11') { win.setFullScreen(!win.isFullScreen()); event.preventDefault(); }
      else if (input.key === 'Escape' && win.isFullScreen()) { win.setFullScreen(false); event.preventDefault(); }
    });
    win.on('closed', () => { win = null; });

    checkForUpdates();
  });

  app.on('window-all-closed', () => app.quit());
}

// Updates come from the GitHub Releases of this repo.
function checkForUpdates() {
  if (!app.isPackaged) return;
  let autoUpdater;
  try { ({ autoUpdater } = require('electron-updater')); } catch (e) { return; }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('error', () => {});
  autoUpdater.on('update-downloaded', (info) => {
    if (!win) return;
    dialog.showMessageBox(win, {
      type: 'info',
      buttons: ['حدّث دلوقتي', 'بعدين'],
      defaultId: 0,
      cancelId: 1,
      title: 'Pixel Pond',
      message: 'فيه تحديث جديد (' + info.version + ')',
      detail: 'التحديث نزل خلاص. تحب تعيد تشغيل البرنامج دلوقتي؟ لو اخترت بعدين هيتثبت لما تقفل البرنامج.'
    }).then((r) => { if (r.response === 0) autoUpdater.quitAndInstall(); }).catch(() => {});
  });
  autoUpdater.checkForUpdates().catch(() => {});
}
