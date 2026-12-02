// DaAgent desktop shell: tray icon, always-on-top widget, dashboard window, autostart and notifications.
const { app, BrowserWindow, Tray, Menu, Notification, shell, nativeImage, screen, powerSaveBlocker, powerMonitor } = require('electron');
const path = require('path');
const fs = require('fs');
const config = require('../src/config');
const store = require('../src/store');
const { setHandler } = require('../src/notify');
const { makeIcon } = require('./icon');

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }
app.setAppUserModelId('com.shadhin.daagent');

let engine, widget, dash, tray, blocker = null;
const URL_BASE = () => `http://127.0.0.1:${config.get().port}`;
const ui = store.load('ui', { widget: null, widgetVisible: true });
const icon = (c, a) => nativeImage.createFromBuffer(makeIcon(64, c, a)).resize({ width: 32, height: 32 });
const ICON_IDLE = () => icon([0, 229, 255], [255, 43, 214]);
const ICON_WORK = () => icon([182, 255, 59], [0, 229, 255]);

function createWidget() {
  const wa = screen.getPrimaryDisplay().workArea;
  const W = 360, H = 112;
  const pos = ui.widget && screen.getAllDisplays().some(d => ui.widget.x >= d.bounds.x && ui.widget.x < d.bounds.x + d.bounds.width) ? ui.widget : { x: wa.x + wa.width - W - 16, y: wa.y + wa.height - H - 16 };
  widget = new BrowserWindow({
    width: W, height: H, x: pos.x, y: pos.y, frame: false, transparent: true, resizable: false, maximizable: false, minimizable: false,
    alwaysOnTop: true, skipTaskbar: true, hasShadow: false, focusable: true, show: false, backgroundColor: '#00000000',
    webPreferences: { contextIsolation: true, nodeIntegration: false }
  });
  widget.setAlwaysOnTop(true, 'screen-saver');
  widget.setVisibleOnAllWorkspaces(true);
  widget.loadURL(URL_BASE() + '/widget');
  widget.once('ready-to-show', () => { if (ui.widgetVisible !== false) widget.showInactive(); });
  widget.on('moved', () => { ui.widget = widget.getBounds(); store.save('ui', ui); });
  widget.on('closed', () => { widget = null; });
  // re-assert topmost periodically (some fullscreen apps steal it)
  setInterval(() => { if (widget && widget.isVisible()) widget.setAlwaysOnTop(true, 'screen-saver'); }, 30000);
}

function toggleWidget() {
  if (!widget) return createWidget();
  if (widget.isVisible()) widget.hide(); else widget.showInactive();
  ui.widgetVisible = widget.isVisible(); store.save('ui', ui);
}

function openDashboard() {
  if (dash) { dash.show(); dash.focus(); return; }
  dash = new BrowserWindow({ width: 1480, height: 960, minWidth: 380, backgroundColor: '#03050b', autoHideMenuBar: true, title: 'DaAgent',
    icon: ICON_IDLE(), webPreferences: { contextIsolation: true, nodeIntegration: false } });
  dash.loadURL(URL_BASE() + '/');
  dash.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  dash.on('closed', () => { dash = null; });
}

function openUrl(u) {
  if (/^https:\/\//.test(u)) shell.openExternal(u);
  else if (fs.existsSync(u)) shell.openPath(u);
}

function buildTray() {
  tray = new Tray(ICON_IDLE());
  tray.setToolTip('DaAgent — autonomous agent studio');
  const menu = () => Menu.buildFromTemplate([
    { label: 'Open Dashboard', click: openDashboard },
    { label: 'Show / Hide Widget', click: toggleWidget },
    { type: 'separator' },
    { label: 'Run a session now', click: () => engine.runNow(), enabled: !engine.run },
    engine.state.paused ? { label: 'Resume autonomous mode', click: () => engine.resume() } : { label: 'Pause autonomous mode', click: () => engine.pause() },
    { type: 'separator' },
    { label: 'Start with Windows', type: 'checkbox', checked: app.getLoginItemSettings(loginArgs()).openAtLogin, click: (i) => setAutostart(i.checked) },
    { label: 'Open workspace folder', click: () => shell.openPath(config.WORKSPACE) },
    { type: 'separator' },
    { label: 'Quit DaAgent', click: () => { app.isQuitting = true; app.quit(); } }
  ]);
  tray.setContextMenu(menu());
  tray.on('click', openDashboard);
  engine.on('event', (e) => { if (e.type === 'state') tray.setContextMenu(menu()); });
}

function loginArgs() { return app.isPackaged ? {} : { path: process.execPath, args: [app.getAppPath(), '--hidden'] }; }
function setAutostart(on) {
  app.setLoginItemSettings({ openAtLogin: on, ...loginArgs() });
  config.update({ autostart: on });
}

app.whenReady().then(() => {
  const { Engine } = require('../src/engine');
  const { startServer } = require('../src/server');
  engine = new Engine();

  setHandler((title, body, url) => {
    if (!Notification.isSupported()) return;
    const n = new Notification({ title, body, icon: ICON_IDLE(), silent: false });
    n.on('click', () => (url ? openUrl(url) : openDashboard()));
    n.show();
  });

  engine.on('working', (on) => {
    tray?.setImage(on ? ICON_WORK() : ICON_IDLE());
    if (on && blocker === null) blocker = powerSaveBlocker.start('prevent-app-suspension');
    if (!on && blocker !== null) { powerSaveBlocker.stop(blocker); blocker = null; }
  });

  // marketing social cards: render SVG -> PNG offscreen
  engine.renderPng = (svg, out, width, height) => new Promise((resolve) => {
    const win = new BrowserWindow({ show: false, width, height, useContentSize: true, webPreferences: { offscreen: true, javascript: false } });
    const done = (ok) => { clearTimeout(t); if (!win.isDestroyed()) win.destroy(); resolve(ok); };
    const t = setTimeout(() => done(false), 15000);
    win.webContents.on('did-finish-load', () => setTimeout(async () => {
      try { const img = await win.webContents.capturePage(); const png = img.resize({ width, height }).toPNG(); if (png.length > 1000) { fs.writeFileSync(out, png); return done(true); } } catch { }
      done(false);
    }, 400));
    const html = `<html><head><meta charset="utf-8"></head><body style="margin:0;overflow:hidden;background:#05070f">${svg}</body></html>`;
    win.loadURL('data:text/html;base64,' + Buffer.from(html).toString('base64'));
  });

  engine.launchInfo = { cmd: process.execPath, args: [app.getAppPath()] };
  engine.quitApp = () => { app.isQuitting = true; try { engine.stop(); } catch { } app.exit(0); };
  startServer(engine, { openDashboard, openUrl, toggleWidget });
  engine.start();
  powerMonitor.on('resume', () => engine.onResume('resume'));
  powerMonitor.on('unlock-screen', () => engine.onResume('unlock'));
  if (config.get().autostart) setAutostart(true);
  setTimeout(() => {
    createWidget();
    buildTray();
    if (!process.argv.includes('--hidden')) openDashboard();
    if (process.argv.includes('--run-now')) engine.runNow();
  }, 600);
});

app.on('second-instance', () => openDashboard());
app.on('window-all-closed', () => { /* keep running in tray */ });
app.on('before-quit', () => engine?.stop());
