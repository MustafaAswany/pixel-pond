const {
  app, BrowserWindow, Menu, Tray, dialog, ipcMain, screen, session, desktopCapturer, nativeImage, shell, Notification
} = require('electron');
const path = require('path');
const fs = require('fs');
const wallpaper = require('./wallpaper');

const isWin = process.platform === 'win32';
const isMac = process.platform === 'darwin';
const RELEASES = 'https://github.com/MustafaAswany/pixel-pond/releases/latest';
const ICON = path.join(__dirname, 'src', 'icon.ico');
const TRAY_ICON = path.join(__dirname, 'src', isMac ? 'trayTemplate.png' : 'tray.png');

let win = null;
let tray = null;
let cfg = null;
let quitting = false;
let switching = false;
let lastWasWall = false;
let feedTimer = null;
let watchTimer = null;
let wallDisplay = null;
let macAudioSource = 'frame'; // macOS: try our own page as the video track first (no screen-recording prompt)

/* ---------- settings ---------- */
const DEFAULTS = { mode: 'fish', wallpaper: isWin || isMac, music: true, autostart: true };
const cfgPath = () => path.join(app.getPath('userData'), 'settings.json');
function loadCfg() {
  try { return Object.assign({}, DEFAULTS, JSON.parse(fs.readFileSync(cfgPath(), 'utf8'))); }
  catch (e) { return Object.assign({}, DEFAULTS, { firstRun: true }); }
}
function saveCfg() {
  try {
    const { firstRun, ...c } = cfg;
    fs.mkdirSync(path.dirname(cfgPath()), { recursive: true });
    fs.writeFileSync(cfgPath(), JSON.stringify(c, null, 2));
  } catch (e) { /* ignore */ }
}
function publicCfg() { return { mode: cfg.mode, music: cfg.music, wallpaper: !!(win && win.isWall) }; }
function setCfg(patch) {
  const wallBefore = cfg.wallpaper;
  Object.assign(cfg, patch);
  saveCfg();
  if ('autostart' in patch) applyAutostart();
  buildTray();
  if (cfg.wallpaper !== wallBefore) recreate();
  else if (win && !win.isDestroyed()) win.webContents.send('cfg', publicCfg());
}
function applyAutostart() {
  if (!app.isPackaged) return;
  try { app.setLoginItemSettings({ openAtLogin: !!cfg.autostart, args: ['--autostart'] }); } catch (e) { /* ignore */ }
}

/* ---------- window ---------- */
function physicalRect(bounds) {
  // our window's rect inside the desktop host, which spans the virtual screen
  const all = screen.getAllDisplays().map((d) => screen.dipToScreenRect(null, d.bounds));
  const ox = Math.min(...all.map((r) => r.x));
  const oy = Math.min(...all.map((r) => r.y));
  const r = screen.dipToScreenRect(null, bounds);
  return { x: r.x - ox, y: r.y - oy, width: r.width, height: r.height };
}

function createWindow() {
  const wall = !!(cfg.wallpaper && ((isWin && wallpaper.available()) || isMac));
  const d = screen.getPrimaryDisplay();
  const opts = {
    show: false,
    backgroundColor: cfg.mode === 'cats' ? '#6b4a2e' : '#123b52',
    title: 'Pixel Pond',
    icon: ICON,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required'
    }
  };
  if (wall && isMac) {
    // macOS: a desktop-level window sits under the Finder icons on every Space
    Object.assign(opts, {
      type: 'desktop', x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height,
      frame: false, resizable: false, movable: false, minimizable: false, maximizable: false,
      skipTaskbar: true, focusable: false, hasShadow: false, enableLargerThanScreen: true
    });
  } else if (wall) {
    Object.assign(opts, {
      x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height,
      frame: false, resizable: false, movable: false, minimizable: false, maximizable: false,
      skipTaskbar: true, focusable: false, hasShadow: false, roundedCorners: false, thickFrame: false
    });
  } else {
    Object.assign(opts, { width: 1280, height: 720, minWidth: 480, minHeight: 320 });
  }

  const w = new BrowserWindow(opts);
  w.isWall = wall;
  win = w;
  lastWasWall = wall;
  wallDisplay = wall ? d : null;
  w.loadFile(path.join(__dirname, 'src', 'index.html'), { query: { wall: wall ? '1' : '0' } });

  w.webContents.on('before-input-event', (event, input) => {
    if (w.isWall || input.type !== 'keyDown') return;
    if (input.key === 'F11') { w.setFullScreen(!w.isFullScreen()); event.preventDefault(); }
    else if (input.key === 'Escape' && w.isFullScreen()) { w.setFullScreen(false); event.preventDefault(); }
  });

  w.once('ready-to-show', () => {
    if (isMac && app.dock) { if (wall) app.dock.hide(); else app.dock.show().catch(() => {}); }
    if (!wall) { w.show(); return; }
    if (isMac) {
      w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: false });
      w.showInactive();
      startFeeds();
      return;
    }
    w.showInactive();
    const res = wallpaper.attach(w.getNativeWindowHandle(), physicalRect(d.bounds));
    if (!res.ok) {
      // could not get behind the icons: fall back to a normal window this time
      notify('مقدرتش أحطه كخلفية على الجهاز ده، فاتفتح في نافذة عادية. (' + res.why + ')');
      cfg.wallpaper = false;
      buildTray();
      recreate();
      return;
    }
    startFeeds();
  });

  w.on('closed', () => {
    stopFeeds();
    wallpaper.forget();
    if (win === w) win = null;
    if (w.isWall && !quitting && !switching) {
      // Explorer restarted and took the desktop window with it: come back
      setTimeout(() => { if (!win && !quitting) createWindow(); }, 2500);
    }
  });
}

function recreate() {
  switching = true;
  const old = win;
  win = null;
  if (old && !old.isDestroyed()) {
    const wasWall = old.isWall;
    old.destroy();
    if (wasWall) wallpaper.refresh();
  }
  createWindow();
  switching = false;
}

/* cursor + clicks for the wallpaper (the desktop owns the real mouse events) */
function startFeeds() {
  stopFeeds();
  let lx = -1, ly = -1, lin = null;
  feedTimer = setInterval(() => {
    if (!win || win.isDestroyed() || !win.isWall || !wallDisplay) return;
    const p = screen.getCursorScreenPoint();
    const b = wallDisplay.bounds;
    const inside = p.x >= b.x && p.y >= b.y && p.x < b.x + b.width && p.y < b.y + b.height;
    const x = p.x - b.x, y = p.y - b.y;
    if (x !== lx || y !== ly || inside !== lin) {
      lx = x; ly = y; lin = inside;
      win.webContents.send('cursor', { x, y, inside });
    }
    if (wallpaper.pollClick() && inside) win.webContents.send('click', { x, y });
  }, 33);
  if (isWin) {
    watchTimer = setInterval(() => {
      if (win && win.isWall && !wallpaper.isAttached()) recreate();
    }, 5000);
  }
}
function stopFeeds() {
  if (feedTimer) clearInterval(feedTimer);
  if (watchTimer) clearInterval(watchTimer);
  feedTimer = watchTimer = null;
}

/* ---------- tray ---------- */
function buildTray() {
  if (!tray) {
    let img = nativeImage.createFromPath(TRAY_ICON);
    if (img.isEmpty()) img = nativeImage.createFromPath(ICON);
    if (isMac) img.setTemplateImage(true);
    tray = new Tray(img);
    tray.setToolTip('Pixel Pond');
    tray.on('click', () => {
      if (win && !win.isDestroyed() && !win.isWall) { win.show(); win.focus(); }
      else tray.popUpContextMenu();
    });
  }
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'سمك', type: 'radio', checked: cfg.mode === 'fish', click: () => setCfg({ mode: 'fish' }) },
    { label: 'قطط', type: 'radio', checked: cfg.mode === 'cats', click: () => setCfg({ mode: 'cats' }) },
    { type: 'separator' },
    { label: 'خلفية لسطح المكتب', type: 'checkbox', checked: !!cfg.wallpaper, enabled: isWin || isMac,
      click: (i) => setCfg({ wallpaper: i.checked }) },
    { label: 'يتفاعل مع الموسيقى', type: 'checkbox', checked: !!cfg.music,
      click: (i) => setCfg({ music: i.checked }) },
    { label: isMac ? 'يشتغل مع الماك' : 'يشتغل مع ويندوز', type: 'checkbox', checked: !!cfg.autostart, enabled: app.isPackaged,
      click: (i) => setCfg({ autostart: i.checked }) },
    { type: 'separator' },
    { label: 'تحقق من التحديثات', click: () => checkForUpdates(true) },
    { label: 'خروج', click: () => { quitting = true; app.quit(); } }
  ]));
}
function notify(text) {
  try {
    if (tray && isWin) tray.displayBalloon({ title: 'Pixel Pond', content: text, iconType: 'info' });
    else if (Notification.isSupported()) new Notification({ title: 'Pixel Pond', body: text }).show();
  } catch (e) { /* ignore */ }
}

/* ---------- app ---------- */
/* ---------- CI self-test: Pixel Pond.exe --smoke=<result.json> ---------- */
const smokeArg = process.argv.find((a) => a.startsWith('--smoke='));
if (smokeArg) {
  const out = smokeArg.slice(8);
  const result = { version: app.getVersion() };
  const finish = (code) => { try { fs.writeFileSync(out, JSON.stringify(result, null, 2)); } catch (e) { /* ignore */ } app.exit(code); };
  app.whenReady().then(() => {
    result.platform = process.platform;
    if (isWin) {
      try { result.bindings = wallpaper.selfTest(); } catch (e) { result.bindingsError = String(e.message || e); return finish(1); }
    }
    const d = screen.getPrimaryDisplay();
    const w = new BrowserWindow({ show: false, frame: false, skipTaskbar: true, focusable: false, type: isMac ? 'desktop' : undefined,
      x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height,
      webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true } });
    w.loadFile(path.join(__dirname, 'src', 'index.html'), { query: { wall: '1' } });
    w.webContents.on('console-message', (e) => {
      if (e.level === 'error') (result.pageErrors = result.pageErrors || []).push(e.message);
    });
    w.webContents.on('render-process-gone', (_e, d2) => { result.rendererGone = d2 && d2.reason; });
    w.once('ready-to-show', () => {
      w.showInactive();
      if (isWin) {
        result.attach = wallpaper.attach(w.getNativeWindowHandle(), physicalRect(d.bounds));
        result.attachedAfter = wallpaper.isAttached();
      }
      setTimeout(() => {
        if (isWin) result.stillAttached = wallpaper.isAttached();
        result.visible = w.isVisible();
        w.webContents.executeJavaScript('({w: document.getElementById("c").width, h: document.getElementById("c").height, wall: document.body.classList.contains("wall")})')
          .then((r) => { result.page = r; }).catch((e) => { result.pageCheckError = String(e); })
          .finally(() => { w.destroy(); if (isWin) wallpaper.refresh(); finish(0); });
      }, 3000);
    });
    setTimeout(() => { result.timeout = true; finish(1); }, 30000);
  });
} else
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win && !win.isDestroyed() && !win.isWall) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
    else notify('Pixel Pond شغال كخلفية. التحكم من الأيقونة اللي جنب الساعة.');
  });

  ipcMain.handle('cfg:get', () => publicCfg());
  ipcMain.on('cfg:set', (_e, patch) => {
    const p = {};
    if (patch && (patch.mode === 'fish' || patch.mode === 'cats')) p.mode = patch.mode;
    if (patch && typeof patch.music === 'boolean') p.music = patch.music;
    if (Object.keys(p).length) setCfg(p);
  });
  ipcMain.on('audio:fallback', () => { macAudioSource = 'screen'; });

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    cfg = loadCfg();
    if (cfg.firstRun) { saveCfg(); applyAutostart(); }

    // system sound for the music reaction: share the screen's audio (loopback), no picker
    session.defaultSession.setDisplayMediaRequestHandler((req, callback) => {
      if (isMac && macAudioSource === 'frame' && req.frame) {
        callback({ video: req.frame, audio: 'loopback' });
        return;
      }
      desktopCapturer.getSources({ types: ['screen'] })
        .then((sources) => callback(sources.length ? { video: sources[0], audio: 'loopback' } : null))
        .catch(() => callback(null));
    });

    buildTray();
    createWindow();
    if (cfg.firstRun && cfg.wallpaper) notify('Pixel Pond شغال كخلفية لسطح المكتب. التحكم من الأيقونة اللي جنب الساعة.');

    screen.on('display-metrics-changed', () => { if (win && win.isWall) recreate(); });
    screen.on('display-added', () => { if (win && win.isWall) recreate(); });
    screen.on('display-removed', () => { if (win && win.isWall) recreate(); });

    checkForUpdates(false);
  });

  app.on('window-all-closed', () => {
    if (quitting || switching || lastWasWall || BrowserWindow.getAllWindows().length) return;
    quitting = true;
    app.quit();
  });
  app.on('before-quit', () => { quitting = true; stopFeeds(); });
  app.on('activate', () => { if (!win && cfg && !quitting) createWindow(); });
  app.on('will-quit', () => {
    if (win && !win.isDestroyed() && win.isWall) { win.destroy(); }
    if (lastWasWall) wallpaper.refresh();
  });
}

/* ---------- updates from GitHub Releases ---------- */
let updater = null;
function checkForUpdates(manual) {
  if (!app.isPackaged) { if (manual) notify('التحديثات بتشتغل في النسخة المتثبتة بس.'); return; }
  if (!updater) {
    try { updater = require('electron-updater').autoUpdater; } catch (e) { return; }
    updater.autoDownload = !isMac;
    updater.autoInstallOnAppQuit = !isMac;
    updater.on('error', () => {});
    if (isMac) {
      updater.on('update-available', (info) => {
        dialog.showMessageBox({
          type: 'info', buttons: ['افتح صفحة التحميل', 'بعدين'], defaultId: 0, cancelId: 1, title: 'Pixel Pond',
          message: 'فيه نسخة جديدة (' + info.version + ')',
          detail: 'نزّل ملف الـ dmg الجديد وانقل التطبيق لـ Applications مكان القديم.'
        }).then((r) => { if (r.response === 0) shell.openExternal(RELEASES); }).catch(() => {});
      });
    }
    updater.on('update-downloaded', (info) => {
      const parent = win && !win.isDestroyed() && !win.isWall ? win : undefined;
      const box = {
        type: 'info',
        buttons: ['حدّث دلوقتي', 'بعدين'],
        defaultId: 0,
        cancelId: 1,
        title: 'Pixel Pond',
        message: 'فيه تحديث جديد (' + info.version + ')',
        detail: 'التحديث نزل خلاص. تحب تعيد تشغيل البرنامج دلوقتي؟ لو اخترت بعدين هيتثبت لما تقفل البرنامج.'
      };
      (parent ? dialog.showMessageBox(parent, box) : dialog.showMessageBox(box))
        .then((r) => { if (r.response === 0) { quitting = true; updater.quitAndInstall(); } })
        .catch(() => {});
    });
  }
  const p = updater.checkForUpdates();
  if (manual && p && p.then) {
    p.then((r) => {
      if (!r || !r.updateInfo || r.updateInfo.version === app.getVersion()) notify('عندك آخر نسخة (' + app.getVersion() + ').');
      else notify('بنزّل نسخة ' + r.updateInfo.version + '…');
    }).catch(() => notify('مقدرتش أتشيّك على التحديثات دلوقتي.'));
  } else if (p && p.catch) p.catch(() => {});
}
