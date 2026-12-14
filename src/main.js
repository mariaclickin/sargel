'use strict';
const {
  app, BrowserWindow, ipcMain, screen, globalShortcut, Tray, Menu,
  clipboard, shell, dialog, nativeImage, nativeTheme, powerMonitor, safeStorage, net,
} = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { Vault, VaultError } = require('./vault');
const { Config, DEFAULTS } = require('./config');
const launcher = require('./launcher');
const xlsx = require('./xlsx');
const report = require('./report');
const { Activity, combine, stats, focusStreak, workdayPlaces, withMeetings, dateKey } = require('./activity');
const journal = require('./journal');
const agenda = require('./agenda');

if (process.env.SARGEL_USER_DATA) app.setPath('userData', process.env.SARGEL_USER_DATA);

const isMac = process.platform === 'darwin';
const ASSETS = path.join(__dirname, '..', 'assets');
const RENDERER = path.join(__dirname, 'renderer');
// the edge handle window (a bit wider than the visible strip, so it's easy to hover); slimmer on Mac
const HANDLE = isMac ? { w: 12, h: 56 } : { w: 22, h: 104 };
const FILE_NAMES = { personal: 'sargel-personal.sargel', team: 'sargel-team.sargel' };
const MIN_PASSWORD = 8;

let cfg;
let sidebar = null;
let searchWin = null;
let keysWin = null;
let quickWin = null;
let toastWin = null;
let toastTimer = null;
let tray = null;
let quitting = false;
let hotkeyOk = true;
let launcherHotkeyOk = true;
let quickHotkeyOk = true;
let blockHotkeyOk = true;
let activity = null;
let screenLocked = false;
let clipTimer = null;
let saveChain = Promise.resolve();

const mkState = () => ({ expanded: false, pinned: false, hold: false, explicitOpen: false, insideSince: 0, outsideSince: 0 });
const state = mkState(); // purple sidebar
const tstate = mkState(); // pink tracker panel
const jstate = mkState(); // blue journal panel
let tracker = null;
let journalWin = null;

/** the edge drawers that share the hover / slide-out behaviour */
function drawers() {
  return [
    { kind: 'sidebar', win: sidebar, st: state },
    { kind: 'tracker', win: tracker, st: tstate },
    { kind: 'journal', win: journalWin, st: jstate },
  ];
}
const drawerByKind = (kind) => drawers().find((d) => d.kind === kind);
const anyExpanded = () => drawers().some((d) => d.st.expanded);
function reshowDrawers() {
  if (sidebar) sidebar.showInactive();
  if (tracker && cfg.get('trackerEnabled') !== false) tracker.showInactive();
  if (journalWin && cfg.get('journalEnabled') !== false) journalWin.showInactive();
}
const drawerBySender = (sender) => drawers().find((d) => d.win && !d.win.isDestroyed() && d.win.webContents === sender) || drawers()[0];
const vaults = { personal: null, team: null };

const uid = () => crypto.randomUUID();

// ───────────────────────── single instance ─────────────────────────
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => setExpanded(true, { explicit: true, focus: true }));
  app.whenReady().then(boot);
}

/** pause a running TIME BLOCK right now (app closing / computer sleeping), writing synchronously */
function pauseBlockNow() {
  const v = vaults.personal;
  if (v && v.unlocked) {
    try { if (endRunning(v)) v._write(v.data); } catch { /* ignore */ }
  } else {
    pendingStopAt = Date.now();
  }
}

app.on('before-quit', () => {
  quitting = true;
  pauseBlockNow();
  try { syncActivityToVault(); if (activity) { activity.s.lastAlive = Date.now(); activity.dirty = true; activity.save(); } } catch { /* ignore */ }
});
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => { /* tray app — keep running */ });

// ───────────────────────── geometry ─────────────────────────
function workArea() {
  return screen.getPrimaryDisplay().workArea;
}

function collapsedBounds(kind = 'sidebar') {
  const wa = workArea();
  let y = Math.round(wa.y + (wa.height - HANDLE.h) * clamp(cfg.get('handleY'), 0, 1));
  // the pink handle sits right below the purple one, the blue one below the pink (or above, if there's no room)
  const steps = kind === 'tracker' ? 1 : kind === 'journal' ? 2 : 0;
  if (steps) {
    const gap = HANDLE.h + (isMac ? 6 : 10);
    const below = y + steps * gap;
    y = below + HANDLE.h <= wa.y + wa.height ? below : y - steps * gap;
  }
  const x = cfg.get('side') === 'left' ? wa.x : wa.x + wa.width - HANDLE.w;
  return { x, y, width: HANDLE.w, height: HANDLE.h };
}

// (no extra strip beside an open panel — switching is done with the dots in each panel's header)
const TAB_GUTTER = 0;

function expandedBounds() {
  const wa = workArea();
  const w = clamp(cfg.get('width'), 300, 600) + TAB_GUTTER;
  const x = cfg.get('side') === 'left' ? wa.x : wa.x + wa.width - w;
  return { x, y: wa.y, width: w, height: wa.height };
}

function clamp(v, a, b) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(b, Math.max(a, n)) : a;
}

function reposition() {
  for (const d of drawers()) {
    if (!d.win || d.win.isDestroyed()) continue;
    d.win.setBounds(d.st.expanded ? expandedBounds() : collapsedBounds(d.kind));
  }
}

function createTracker() {
  tracker = new BrowserWindow({
    ...collapsedBounds('tracker'),
    frame: false, transparent: true, resizable: false, movable: false, minimizable: false, maximizable: false,
    fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, hasShadow: false, show: false, acceptFirstMouse: true,
    backgroundColor: '#00000000', title: 'הסרגל — המעקב', webPreferences,
  });
  tracker.setAlwaysOnTop(true, 'floating');
  if (isMac) tracker.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  tracker.loadFile(path.join(RENDERER, 'tracker.html'));
  tracker.once('ready-to-show', () => { if (cfg.get('trackerEnabled') !== false) tracker.showInactive(); });
  tracker.on('close', (e) => { if (!quitting) e.preventDefault(); });
  tracker.on('blur', () => { if (!tstate.pinned) tstate.explicitOpen = false; });
  tracker.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  tracker.webContents.on('will-navigate', (e) => e.preventDefault());
}

/* the blue "journal" panel — same page as the tracker, opened in journal mode */
function createJournal() {
  journalWin = new BrowserWindow({
    ...collapsedBounds('journal'),
    frame: false, transparent: true, resizable: false, movable: false, minimizable: false, maximizable: false,
    fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, hasShadow: false, show: false, acceptFirstMouse: true,
    backgroundColor: '#00000000', title: 'הסרגל — יומן', webPreferences,
  });
  journalWin.setAlwaysOnTop(true, 'floating');
  if (isMac) journalWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  journalWin.loadFile(path.join(RENDERER, 'tracker.html'), { query: { panel: 'journal' } });
  journalWin.once('ready-to-show', () => { if (cfg.get('journalEnabled') !== false) journalWin.showInactive(); });
  journalWin.on('close', (e) => { if (!quitting) e.preventDefault(); });
  journalWin.on('blur', () => { if (!jstate.pinned) jstate.explicitOpen = false; });
  journalWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  journalWin.webContents.on('will-navigate', (e) => e.preventDefault());
}

// ───────────────────────── windows ─────────────────────────
const webPreferences = {
  preload: path.join(__dirname, 'preload.js'),
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  spellcheck: false,
};

function createSidebar() {
  sidebar = new BrowserWindow({
    ...collapsedBounds(),
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    acceptFirstMouse: true,
    backgroundColor: '#00000000',
    title: 'הסרגל',
    webPreferences,
  });
  sidebar.setAlwaysOnTop(true, 'floating');
  if (isMac) sidebar.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  sidebar.loadFile(path.join(RENDERER, 'sidebar.html'));
  sidebar.once('ready-to-show', () => {
    sidebar.showInactive();
    if (!cfg.get('personalPath')) setExpanded(true, { explicit: true, focus: true });
  });
  sidebar.on('close', (e) => { if (!quitting) e.preventDefault(); });
  sidebar.on('blur', () => { if (!state.pinned) state.explicitOpen = false; });
  sidebar.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  sidebar.webContents.on('will-navigate', (e) => e.preventDefault());
}

function createSearch() {
  searchWin = new BrowserWindow({
    width: 640,
    height: 470,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    backgroundColor: '#00000000',
    title: 'הסרגל — חיפוש',
    webPreferences,
  });
  searchWin.setAlwaysOnTop(true, 'pop-up-menu');
  if (isMac) searchWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  searchWin.loadFile(path.join(RENDERER, 'search.html'));
  searchWin.on('blur', () => hideSearch());
  searchWin.on('close', (e) => { if (!quitting) { e.preventDefault(); hideSearch(); } });
  searchWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  searchWin.webContents.on('will-navigate', (e) => e.preventDefault());
}

function createKeys() {
  keysWin = new BrowserWindow({
    width: 820,
    height: 420,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    backgroundColor: '#00000000',
    title: 'הסרגל — מקלדת קיצורים',
    webPreferences,
  });
  keysWin.setAlwaysOnTop(true, 'pop-up-menu');
  if (isMac) keysWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  keysWin.loadFile(path.join(RENDERER, 'keys.html'));
  keysWin.on('blur', () => hideKeys());
  keysWin.on('close', (e) => { if (!quitting) { e.preventDefault(); hideKeys(); } });
  keysWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  keysWin.webContents.on('will-navigate', (e) => e.preventDefault());
}

function showKeys() {
  if (!keysWin) return;
  hideSearch();
  const wa = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const [w, h] = keysWin.getSize();
  keysWin.setPosition(Math.round(wa.x + (wa.width - w) / 2), Math.round(wa.y + (wa.height - h) / 2.4));
  keysWin.webContents.send('keys:open', publicState());
  keysWin.show();
  keysWin.focus();
}

function hideKeys() {
  if (!keysWin || !keysWin.isVisible()) return;
  keysWin.hide();
  if (isMac && !anyExpanded()) {
    app.hide();
    setTimeout(reshowDrawers, 80);
  }
}

function toggleKeys() {
  if (keysWin && keysWin.isVisible() && keysWin.isFocused()) hideKeys();
  else showKeys();
}

/* quick note window (Ctrl+Shift+Y) */
function createQuick() {
  quickWin = new BrowserWindow({
    width: 440, height: 300, frame: false, transparent: true, resizable: false, movable: false,
    minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, alwaysOnTop: true,
    hasShadow: false, show: false, backgroundColor: '#00000000', title: 'הסרגל — פתק מהיר', webPreferences,
  });
  quickWin.setAlwaysOnTop(true, 'pop-up-menu');
  if (isMac) quickWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  quickWin.loadFile(path.join(RENDERER, 'quicknote.html'));
  quickWin.on('blur', () => hideQuick());
  quickWin.on('close', (e) => { if (!quitting) { e.preventDefault(); hideQuick(); } });
  quickWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  quickWin.webContents.on('will-navigate', (e) => e.preventDefault());
}

function showQuick() {
  if (!quickWin) return;
  hideSearch();
  hideKeys();
  const wa = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const [w] = quickWin.getSize();
  quickWin.setPosition(Math.round(wa.x + (wa.width - w) / 2), Math.round(wa.y + wa.height * 0.2));
  quickWin.webContents.send('quick:open', publicState());
  quickWin.show();
  quickWin.focus();
}

function hideQuick() {
  if (!quickWin || !quickWin.isVisible()) return;
  quickWin.hide();
  if (isMac && !anyExpanded()) {
    app.hide();
    setTimeout(reshowDrawers, 80);
  }
}

/* small popup in the corner — hourly progress, water, end of day */
function createToast() {
  toastWin = new BrowserWindow({
    width: 360, height: 170, frame: false, transparent: true, resizable: false, movable: false,
    minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, alwaysOnTop: true,
    focusable: !isMac, hasShadow: false, show: false, backgroundColor: '#00000000', title: 'הסרגל', webPreferences,
  });
  toastWin.setAlwaysOnTop(true, 'screen-saver');
  if (isMac) toastWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  toastWin.loadFile(path.join(RENDERER, 'toast.html'));
  toastWin.on('close', (e) => { if (!quitting) { e.preventDefault(); toastWin.hide(); } });
  toastWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  toastWin.webContents.on('will-navigate', (e) => e.preventDefault());
}

/**
 * End-of-day confetti: a see-through, click-through window over the whole screen for a few seconds.
 * Made on demand and destroyed afterwards — nothing stays running.
 */
let confettiWin = null;
function celebrate() {
  if (confettiWin && !confettiWin.isDestroyed()) return;
  const win = new BrowserWindow({
    ...screen.getPrimaryDisplay().bounds,
    frame: false, transparent: true, resizable: false, movable: false, minimizable: false, maximizable: false,
    fullscreenable: false, focusable: false, skipTaskbar: true, alwaysOnTop: true, hasShadow: false, show: false,
    backgroundColor: '#00000000',
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  confettiWin = win;
  win.setIgnoreMouseEvents(true);
  win.setAlwaysOnTop(true, 'screen-saver');
  if (isMac) win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.once('ready-to-show', () => win.showInactive());
  win.loadFile(path.join(RENDERER, 'confetti.html'));
  // ~2 s of firing + time for the last pieces to fall
  setTimeout(() => { if (!win.isDestroyed()) win.destroy(); if (confettiWin === win) confettiWin = null; }, 5500);
}

function showToast(payload) {
  if (!toastWin) return;
  const wa = screen.getPrimaryDisplay().workArea;
  const [w, h] = toastWin.getSize();
  const x = cfg.get('side') === 'left' ? wa.x + wa.width - w - 12 : wa.x + 12;
  toastWin.setPosition(Math.round(x), Math.round(wa.y + wa.height - h - 12));
  toastWin.webContents.send('toast:show', payload);
  toastWin.showInactive();
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastWin && toastWin.hide(), payload.ttl || 30000);
}

function setExpanded(v, opts = {}, kind = 'sidebar') {
  const d = drawerByKind(kind);
  const { win, st } = d;
  if (!win || win.isDestroyed()) return;
  st.insideSince = 0;
  st.outsideSince = 0;
  if (v && opts.explicit) st.explicitOpen = true;
  if (st.expanded === v) {
    if (v && opts.focus) win.focus();
    return;
  }
  if (v) {
    // only one panel open at a time
    for (const o of drawers()) {
      if (o.kind !== kind && o.st.expanded) { o.st.pinned = false; setExpanded(false, {}, o.kind); }
    }
  }
  st.expanded = v;
  if (v) {
    win.setBounds(expandedBounds());
    win.moveTop();
    win.webContents.send('ui:expanded', true);
    if (opts.focus) win.focus();
  } else {
    win.webContents.send('ui:expanded', false);
    if (win.isFocused()) win.blur();
    win.setBounds(collapsedBounds(kind));
  }
}

/** Poll the cursor: hover a handle → open; leave the panel → close. Works the same on Windows and Mac. */
function tick() {
  const p = screen.getCursorScreenPoint();
  const now = Date.now();
  const list = drawers().filter((d) => d.win && !d.win.isDestroyed() && d.win.isVisible());
  const within = (b) => p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height;
  const overOpen = list.some((d) => d.st.expanded && within(d.win.getBounds()));
  for (const { kind, win, st } of list) {
    const inside = within(win.getBounds());
    if (!st.expanded) {
      if (inside && !overOpen) {
        if (!st.insideSince) st.insideSince = now;
        if (now - st.insideSince >= 160) setExpanded(true, {}, kind);
      } else {
        st.insideSince = 0;
      }
      continue;
    }
    if (inside) {
      st.outsideSince = 0;
      st.explicitOpen = false;
      continue;
    }
    if (st.pinned || st.hold || st.explicitOpen) {
      st.outsideSince = 0;
      continue;
    }
    if (!st.outsideSince) st.outsideSince = now;
    if (now - st.outsideSince >= 650) setExpanded(false, {}, kind);
  }
}

function showSearch() {
  if (!searchWin) return;
  const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const wa = d.workArea;
  const [w, h] = searchWin.getSize();
  searchWin.setPosition(Math.round(wa.x + (wa.width - w) / 2), Math.round(wa.y + wa.height * 0.16));
  searchWin.webContents.send('search:open', publicState());
  searchWin.show();
  searchWin.focus();
}

function hideSearch() {
  if (!searchWin || !searchWin.isVisible()) return;
  searchWin.hide();
  if (isMac && !anyExpanded()) {
    // hand focus back to the app the user was in
    app.hide();
    setTimeout(reshowDrawers, 80);
  }
}

function toggleSearch() {
  if (searchWin && searchWin.isVisible() && searchWin.isFocused()) hideSearch();
  else showSearch();
}

// ───────────────────────── tray ─────────────────────────
function createTray() {
  const img = isMac
    ? nativeImage.createFromPath(path.join(ASSETS, 'trayTemplate.png'))
    : nativeImage.createFromPath(path.join(ASSETS, 'tray.png'));
  if (isMac) img.setTemplateImage(true);
  tray = new Tray(img);
  tray.setToolTip('הסרגל');
  rebuildTrayMenu();
  if (!isMac) tray.on('click', () => setExpanded(true, { explicit: true, focus: true }));
}

function rebuildTrayMenu() {
  if (!tray) return;
  const hk = prettyHotkey(cfg.get('hotkey'));
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'פתיחת הסרגל', click: () => setExpanded(true, { explicit: true, focus: true }) },
    { label: 'פתיחת המעקב', click: () => { if (cfg.get('trackerEnabled') === false) applyConfig({ trackerEnabled: true }); setExpanded(true, { explicit: true, focus: true }, 'tracker'); } },
    { label: 'פתיחת היומן', click: () => { if (cfg.get('journalEnabled') === false) applyConfig({ journalEnabled: true }); setExpanded(true, { explicit: true, focus: true }, 'journal'); } },
    { label: `חיפוש מהיר${hk ? `   (${hk})` : ''}`, click: () => showSearch() },
    { label: `מקלדת קיצורים${cfg.get('launcherHotkey') ? `   (${prettyHotkey(cfg.get('launcherHotkey'))})` : ''}`, click: () => showKeys() },
    { label: `פתק מהיר${cfg.get('quickNoteHotkey') ? `   (${prettyHotkey(cfg.get('quickNoteHotkey'))})` : ''}`, click: () => showQuick() },
    { label: `TIME BLOCK: השהיה / המשך${cfg.get('blockHotkey') ? `   (${prettyHotkey(cfg.get('blockHotkey'))})` : ''}`, click: () => blockToggleWithToast() },
    { type: 'separator' },
    {
      label: 'מעקב שעות',
      type: 'checkbox',
      checked: !!cfg.get('trackEnabled'),
      click: (mi) => applyConfig({ trackEnabled: mi.checked }),
    },
    { label: 'נעילה', click: () => lockAll() },
    {
      label: 'הפעלה אוטומטית עם המחשב',
      type: 'checkbox',
      checked: !!cfg.get('launchAtLogin'),
      click: (mi) => applyConfig({ launchAtLogin: mi.checked }),
    },
    { type: 'separator' },
    { label: 'יציאה מהסרגל', click: () => { quitting = true; app.quit(); } },
  ]));
}

function prettyHotkey(acc) {
  if (!acc) return '';
  return acc
    .replace('CommandOrControl', isMac ? 'Cmd' : 'Ctrl')
    .replace('Control', 'Ctrl')
    .replace('Option', 'Alt');
}

// ───────────────────────── config ─────────────────────────
function registerHotkey() {
  globalShortcut.unregisterAll();
  const reg = (acc, fn) => {
    if (!acc) return true;
    try { return globalShortcut.register(acc, fn); } catch { return false; }
  };
  hotkeyOk = reg(cfg.get('hotkey'), toggleSearch);
  launcherHotkeyOk = cfg.get('launcherHotkey') === cfg.get('hotkey') ? false : reg(cfg.get('launcherHotkey'), toggleKeys);
  const q = cfg.get('quickNoteHotkey');
  quickHotkeyOk = q === cfg.get('hotkey') || q === cfg.get('launcherHotkey') ? false
    : reg(q, () => (quickWin && quickWin.isVisible() ? hideQuick() : showQuick()));
  const bk = cfg.get('blockHotkey');
  blockHotkeyOk = [cfg.get('hotkey'), cfg.get('launcherHotkey'), q].includes(bk) ? false
    : reg(bk, () => blockToggleWithToast());
}

function applyLogin() {
  if (!app.isPackaged) return; // don't register electron.exe during development
  try {
    app.setLoginItemSettings({ openAtLogin: !!cfg.get('launchAtLogin'), openAsHidden: true });
  } catch { /* ignore */ }
}

function applyConfig(patch) {
  const clean = {};
  if (patch.side === 'left' || patch.side === 'right') clean.side = patch.side;
  if ('handleY' in patch) clean.handleY = clamp(patch.handleY, 0, 1);
  if ('width' in patch) clean.width = Math.round(clamp(patch.width, 300, 600));
  if (typeof patch.hotkey === 'string' && patch.hotkey.length < 80) clean.hotkey = patch.hotkey;
  if (typeof patch.launcherHotkey === 'string' && patch.launcherHotkey.length < 80) clean.launcherHotkey = patch.launcherHotkey;
  if (typeof patch.quickNoteHotkey === 'string' && patch.quickNoteHotkey.length < 80) clean.quickNoteHotkey = patch.quickNoteHotkey;
  if (typeof patch.blockHotkey === 'string' && patch.blockHotkey.length < 80) clean.blockHotkey = patch.blockHotkey;
  const hm = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (hm.test(patch.workStart || '')) clean.workStart = patch.workStart;
  if (hm.test(patch.workEnd || '')) clean.workEnd = patch.workEnd;
  if (Array.isArray(patch.workDays)) clean.workDays = [...new Set(patch.workDays.map(Number).filter((d) => d >= 0 && d <= 6))].sort();
  for (const k of ['trackEnabled', 'hourlyNotify', 'waterReminder', 'trackerEnabled', 'journalEnabled', 'avgWork', 'avgBreaks', 'confetti']) if (k in patch) clean[k] = !!patch[k];
  if ('breakMinutes' in patch) clean.breakMinutes = Math.round(clamp(patch.breakMinutes, 3, 60));
  if ('waterMinutes' in patch) clean.waterMinutes = Math.round(clamp(patch.waterMinutes, 15, 240));
  if ('waterGoal' in patch) clean.waterGoal = Math.round(clamp(patch.waterGoal, 1, 20));
  if ('homeGoal' in patch) clean.homeGoal = Math.round(clamp(patch.homeGoal, 60, 720) / 30) * 30;
  if ('autoLockMinutes' in patch) clean.autoLockMinutes = Math.round(clamp(patch.autoLockMinutes, 0, 1440));
  if ('launchAtLogin' in patch) clean.launchAtLogin = !!patch.launchAtLogin;
  if (['system', 'light', 'dark'].includes(patch.theme)) clean.theme = patch.theme;
  if (patch.workPlace === 'office' || patch.workPlace === 'home') clean.workPlace = patch.workPlace;
  const placeChanged = 'workPlace' in clean && clean.workPlace !== cfg.get('workPlace');
  cfg.set(clean);
  if (placeChanged && activity) {
    activity.switchPlace(clean.workPlace);
    activity.save();
    syncActivityToVault();
  }
  if (['hotkey', 'launcherHotkey', 'quickNoteHotkey', 'blockHotkey'].some((k) => k in clean)) registerHotkey();
  if ('launchAtLogin' in clean) applyLogin();
  if ('theme' in clean) nativeTheme.themeSource = clean.theme;
  if ('trackerEnabled' in clean && tracker) {
    if (clean.trackerEnabled) tracker.showInactive();
    else { setExpanded(false, {}, 'tracker'); tracker.hide(); }
  }
  if ('journalEnabled' in clean && journalWin) {
    if (clean.journalEnabled) journalWin.showInactive();
    else { setExpanded(false, {}, 'journal'); journalWin.hide(); }
  }
  if ('side' in clean || 'handleY' in clean || 'width' in clean) reposition();
  rebuildTrayMenu();
  broadcast();
}

// ───────────────────────── vault helpers ─────────────────────────
function publicState() {
  const info = (name) => {
    const p = cfg.get(`${name}Path`);
    const v = vaults[name];
    return {
      configured: !!p,
      path: p || null,
      name: p ? path.basename(p) : null,
      exists: p ? fs.existsSync(p) : false,
      unlocked: !!(v && v.unlocked),
    };
  };
  const data = { tabs: [], items: [] };
  for (const name of ['personal', 'team']) {
    const v = vaults[name];
    if (!v || !v.unlocked) continue;
    for (const t of v.data.tabs) if (!t.deleted) data.tabs.push({ ...t, vault: name });
    for (const i of v.data.items) if (!i.deleted) data.items.push({ ...i, vault: name });
  }
  const p = vaults.personal;
  data.launchers = p && p.unlocked
    ? p.data.launchers.filter((l) => !l.deleted).sort((a, b) => (a.order || 0) - (b.order || 0))
    : [];
  data.notes = p && p.unlocked ? p.data.notes.filter((n) => !n.deleted) : [];
  data.agenda = p && p.unlocked ? agendaToday(p) : null;
  const tf = activity ? getFix(dateKey()) : null;
  data.todayOff = tf && (tf.type === 'vac' || tf.type === 'sick') ? tf.type : null;
  data.tracker = p && p.unlocked ? {
    sessions: p.data.sessions.filter((x) => !x.deleted),
    checks: p.data.tchecks.filter((x) => !x.deleted),
    jobs: p.data.jobs.filter((x) => !x.deleted),
    blocks: p.data.tblocks.filter((x) => !x.deleted),
    subs: p.data.tsubs.filter((x) => !x.deleted),
    active: trkActive(p),
    journal: {
      books: p.data.books.filter((x) => !x.deleted),
      readlog: p.data.readlog.filter((x) => !x.deleted).map((x) => x.date),
      workouts: p.data.workouts.filter((x) => !x.deleted),
      courses: p.data.courses.filter((x) => !x.deleted),
      dates: p.data.jdates.filter((x) => !x.deleted),
      quotes: p.data.quotes.filter((x) => !x.deleted),
      settings: jSettings(p),
    },
  } : null;
  return {
    platform: process.platform,
    version: app.getVersion(),
    config: { ...cfg.data },
    hotkeyOk,
    hotkeyLabel: prettyHotkey(cfg.get('hotkey')),
    launcherHotkeyOk,
    launcherHotkeyLabel: prettyHotkey(cfg.get('launcherHotkey')),
    quickHotkeyOk,
    quickHotkeyLabel: prettyHotkey(cfg.get('quickNoteHotkey')),
    blockHotkeyOk,
    blockHotkeyLabel: prettyHotkey(cfg.get('blockHotkey')),
    vaults: { personal: info('personal'), team: info('team') },
    rememberTeam: !!(p && p.unlocked && p.data.settings.teamPassword),
    security: { noPassword: noPasswordOn(), canRemember: canRemember() },
    update: updateInfo,
    data,
    ui: {
      expanded: state.expanded, pinned: state.pinned,
      trackerExpanded: tstate.expanded, trackerPinned: tstate.pinned,
      journalExpanded: jstate.expanded, journalPinned: jstate.pinned,
      // where each handle sits (from the top of the work area) — the switch tabs line up with them
      handles: Object.fromEntries(['sidebar', 'tracker', 'journal'].map((k) => [k, collapsedBounds(k).y - workArea().y])),
      enabled: { sidebar: true, tracker: cfg.get('trackerEnabled') !== false, journal: cfg.get('journalEnabled') !== false },
      gutter: TAB_GUTTER,
    },
  };
}

function broadcast() {
  const s = publicState();
  for (const w of [sidebar, tracker, journalWin, searchWin, keysWin, quickWin]) {
    if (w && !w.isDestroyed()) w.webContents.send('state', s);
  }
}

function notify(message, kind = 'ok') {
  if (sidebar && !sidebar.isDestroyed()) sidebar.webContents.send('toast', { message, kind });
}

// ───────────────────────── open without a password (this computer only) ─────────────────────────
// The password is kept only on this computer, encrypted by the operating system (Windows DPAPI / macOS Keychain).
// The .sargel file itself stays encrypted, and every other computer still asks for the password.
const rememberFile = () => path.join(app.getPath('userData'), 'unlock.bin');
function canRemember() { try { return safeStorage.isEncryptionAvailable(); } catch { return false; } }
const noPasswordOn = () => !!cfg.get('noPassword');
function rememberPassword(pw) {
  if (!canRemember()) throw new VaultError('NO_SAFE_STORAGE');
  const blob = safeStorage.encryptString(JSON.stringify({ file: cfg.get('personalPath'), pw: String(pw) }));
  fs.writeFileSync(rememberFile(), blob);
}
function forgetPassword() { try { fs.unlinkSync(rememberFile()); } catch { /* not there */ } }
function rememberedPassword() {
  try {
    const o = JSON.parse(safeStorage.decryptString(fs.readFileSync(rememberFile())));
    return o.file === cfg.get('personalPath') ? o.pw : null;
  } catch { return null; }
}
/** at start: open the personal sargel by itself when this computer is set to open without a password */
async function autoUnlock() {
  if (!noPasswordOn() || !cfg.get('personalPath') || (vaults.personal && vaults.personal.unlocked)) return;
  const pw = rememberedPassword();
  if (!pw) return;
  try {
    await unlockPersonal(pw);
  } catch (err) {
    if (err && err.code === 'WRONG_PASSWORD') {
      forgetPassword(); // changed on another computer — typing it once makes this computer remember the new one
      notify('הסיסמה שונתה במחשב אחר — צריך להקליד אותה פעם אחת, ומאז הסרגל ייפתח שוב לבד', 'warn');
    }
  }
}
/** locks that happen by themselves (idle, screen lock, sleep) — skipped on a computer that opens without a password */
function autoLock() { if (!noPasswordOn()) lockAll(); }

function lockAll() {
  for (const name of ['personal', 'team']) if (vaults[name]) vaults[name].lock();
  if (clipTimer) { clearTimeout(clipTimer); clipTimer = null; }
  broadcast();
}

function checkNewPassword(pw) {
  if (typeof pw !== 'string' || pw.length < MIN_PASSWORD) throw new VaultError('WEAK_PASSWORD');
}

function requireVault(name) {
  if (name !== 'personal' && name !== 'team') throw new VaultError('BAD_INPUT');
  const v = vaults[name];
  if (!v || !v.unlocked) throw new VaultError('LOCKED');
  return v;
}

function queueSave(name) {
  const v = vaults[name];
  saveChain = saveChain
    .then(() => (v && v.unlocked ? v.save() : null))
    .then(() => broadcast())
    .catch((err) => handleVaultError(name, err));
  return saveChain;
}

function handleVaultError(name, err) {
  if (err && err.code === 'WRONG_PASSWORD') {
    if (vaults[name]) vaults[name].lock();
    notify(name === 'team'
      ? 'סיסמת הצוות שונתה במחשב אחר — צריך להקליד אותה מחדש'
      : 'הסיסמה הראשית שונתה במחשב אחר — צריך להקליד אותה מחדש', 'warn');
    broadcast();
    return;
  }
  notify(`שגיאה בשמירה: ${err && err.message ? err.message : err}`, 'warn');
}

const watched = new Set();
function watch(name) {
  const file = cfg.get(`${name}Path`);
  if (!file || watched.has(file)) return;
  watched.add(file);
  fs.watchFile(file, { interval: 2000 }, (curr, prev) => {
    if (curr.mtimeMs === prev.mtimeMs && curr.size === prev.size) return;
    const v = vaults[name];
    if (!v || !v.unlocked || v.filePath !== file) return;
    saveChain = saveChain
      .then(() => v.pullExternal())
      .then((changed) => { if (changed) broadcast(); })
      .catch((err) => handleVaultError(name, err));
  });
}
function unwatch(file) {
  if (!file || !watched.has(file)) return;
  fs.unwatchFile(file);
  watched.delete(file);
}

function backupDaily(name) {
  try {
    const v = vaults[name];
    if (!v || !fs.existsSync(v.filePath)) return;
    const dir = path.join(app.getPath('userData'), 'backups');
    fs.mkdirSync(dir, { recursive: true });
    const base = path.basename(v.filePath, '.sargel');
    const day = new Date().toISOString().slice(0, 10);
    const target = path.join(dir, `${base}-${day}.sargel`);
    if (!fs.existsSync(target)) fs.copyFileSync(v.filePath, target);
    const old = fs.readdirSync(dir).filter((f) => f.startsWith(`${base}-`)).sort().reverse().slice(14);
    for (const f of old) fs.unlinkSync(path.join(dir, f));
  } catch { /* backups are best-effort */ }
}

// tabs every new sargel starts with (and older ones are migrated to, once)
const STARTER_TABS = [
  ['כללי', '📌'],
  ['מיילים', '✉️'],
  ['מאמרים', '📝'],
  ['משימות', '✅'],
  ['לקוחות', '👥'],
  ['גישות', '🔑'],
  ['קישורים', '🔗'],
];
const MIGRATION = 'v011';

function starterData() {
  const now = Date.now();
  const tabs = STARTER_TABS.map(([name, icon], order) => ({ id: uid(), name, icon, order, updatedAt: now }));
  const T = Object.fromEntries(tabs.map((t) => [t.name, t]));
  const f = (label, kind, value) => ({ id: uid(), label, kind, value });
  const items = [
    {
      id: uid(), tabId: T['מיילים'].id, order: 0, updatedAt: now, color: 'blue', icon: 'mail',
      title: 'דוגמה — לחיצה מעתיקה אותי',
      fields: [f('', 'text', 'שלום, תודה על פנייתך! נחזור אלייך בהקדם.')],
    },
    {
      id: uid(), tabId: T['לקוחות'].id, order: 0, updatedAt: now, color: 'purple', icon: 'user',
      title: 'לקוח לדוגמה',
      fields: [
        f('טלפון', 'text', '050-0000000'),
        f('מייל', 'text', 'client@example.com'),
        f('אתר', 'link', 'https://example.com'),
        f('סיסמה', 'secret', 'Example-Pass-123'),
      ],
    },
    {
      id: uid(), tabId: T['קישורים'].id, order: 0, updatedAt: now, color: 'green', icon: 'link',
      title: 'Google Drive',
      fields: [f('', 'link', 'https://drive.google.com')],
    },
  ];
  const launchers = launcher.suggestedLaunchers().map((l) => ({ id: uid(), ...l }));
  return { schema: 1, tabs, items, launchers, settings: { updatedAt: now, migrations: [MIGRATION] } };
}

/**
 * One-time upgrade of a sargel made with v0.1.0:
 * "נושאים ומיילים" → "מיילים", add כללי / מאמרים / משימות in the right order, and add starter buttons.
 */
async function migratePersonal() {
  const v = vaults.personal;
  if (!v || !v.unlocked) return;
  const s = v.data.settings || {};
  if (Array.isArray(s.migrations) && s.migrations.includes(MIGRATION)) return;
  const now = Date.now();
  const live = v.data.tabs.filter((t) => !t.deleted).sort((a, b) => (a.order || 0) - (b.order || 0));
  const old = live.find((t) => t.name === 'נושאים ומיילים');
  if (old && !live.some((t) => t.name === 'מיילים')) Object.assign(old, { name: 'מיילים', updatedAt: now });
  const byName = new Map(live.map((t) => [t.name, t]));
  const ordered = [];
  for (const [name, icon] of STARTER_TABS.slice(0, 4)) {
    let t = byName.get(name);
    if (!t) {
      t = { id: uid(), name, icon, order: 0, updatedAt: now };
      v.data.tabs.push(t);
    }
    ordered.push(t);
  }
  for (const t of live) if (!ordered.includes(t)) ordered.push(t);
  ordered.forEach((t, i) => { if (t.order !== i) { t.order = i; t.updatedAt = now; } });

  if (!v.data.launchers.some((l) => !l.deleted)) {
    for (const l of launcher.suggestedLaunchers()) v.data.launchers.push({ id: uid(), ...l });
  }
  v.data.settings = { ...s, migrations: [...(s.migrations || []), MIGRATION], updatedAt: now };
  await queueSave('personal');
}

function teamStarter() {
  const now = Date.now();
  return {
    schema: 1,
    tabs: [{ id: uid(), name: 'משותף לצוות', icon: '🤝', order: 100, updatedAt: now }],
    items: [],
    settings: { updatedAt: now },
  };
}

async function setRememberedTeamPassword(pw) {
  const p = vaults.personal;
  if (!p || !p.unlocked) return;
  const s = { ...p.data.settings, updatedAt: Date.now() };
  if (pw) s.teamPassword = pw; else delete s.teamPassword;
  p.data.settings = s;
  await queueSave('personal');
}

async function autoUnlockTeam() {
  const p = vaults.personal;
  const teamPath = cfg.get('teamPath');
  if (!p || !p.unlocked || !teamPath) return;
  if (vaults.team && vaults.team.unlocked) return;
  const pw = p.data.settings.teamPassword;
  if (!pw) return;
  const t = vaults.team && vaults.team.filePath === teamPath ? vaults.team : new Vault(teamPath);
  try {
    await t.unlock(pw);
    vaults.team = t;
    watch('team');
    backupDaily('team');
  } catch { /* stays locked — the UI offers to type it */ }
}

async function attachVault(which, v, password, remember) {
  const prev = vaults[which];
  if (prev && prev !== v) {
    prev.lock();
    if (prev.filePath !== v.filePath) unwatch(prev.filePath);
  }
  vaults[which] = v;
  cfg.set({ [`${which}Path`]: v.filePath });
  watch(which);
  backupDaily(which);
  if (which === 'team') await setRememberedTeamPassword(remember ? password : null);
  else { await migratePersonal(); await autoUnlockTeam(); syncActivityToVault(); fixRunning(); carryChecks(); carryAgenda(); seedQuotes(); flushPendingMeets(); }
  broadcast();
}

async function createVault(which, folder, password, remember) {
  checkNewPassword(password);
  if (typeof folder !== 'string' || !folder) throw new VaultError('BAD_INPUT');
  const file = path.join(folder, FILE_NAMES[which]);
  const v = await Vault.create(file, password, which === 'personal' ? starterData() : teamStarter());
  await attachVault(which, v, password, remember);
}

async function openVault(which, file, password, remember) {
  if (typeof file !== 'string' || !file) throw new VaultError('BAD_INPUT');
  const v = new Vault(file);
  await v.unlock(password);
  await attachVault(which, v, password, remember);
}

async function unlockPersonal(password) {
  const file = cfg.get('personalPath');
  if (!file) throw new VaultError('NOT_FOUND');
  const v = vaults.personal && vaults.personal.filePath === file ? vaults.personal : new Vault(file);
  await v.unlock(password);
  vaults.personal = v;
  watch('personal');
  backupDaily('personal');
  await migratePersonal();
  await autoUnlockTeam();
  syncActivityToVault();
  fixRunning();
  carryChecks();
  carryAgenda();
  seedQuotes();
  flushPendingMeets();
  broadcast();
}

function suggestFolders() {
  const out = [];
  const seen = new Set();
  const home = os.homedir();
  const add = (label, dir, synced = true) => {
    try {
      if (!fs.statSync(dir).isDirectory()) return;
    } catch { return; }
    const p = path.join(dir, 'Sargel');
    if (seen.has(p)) return;
    seen.add(p);
    out.push({ label, path: p, synced });
  };
  if (process.platform === 'win32') {
    for (const L of 'DEFGHIJKLMNOPQRSTUVWXYZ') {
      add('Google Drive', `${L}:\\My Drive`);
      add('Google Drive', `${L}:\\האחסון שלי`);
    }
    try {
      for (const d of fs.readdirSync(home)) if (/^OneDrive/i.test(d)) add(d.replace(/^OneDrive\s*-\s*/i, 'OneDrive · '), path.join(home, d));
    } catch { /* ignore */ }
    add('Dropbox', path.join(home, 'Dropbox'));
  } else if (isMac) {
    const cs = path.join(home, 'Library', 'CloudStorage');
    try {
      for (const d of fs.readdirSync(cs)) {
        if (d.startsWith('GoogleDrive')) {
          add('Google Drive', path.join(cs, d, 'My Drive'));
          add('Google Drive', path.join(cs, d, 'האחסון שלי'));
        } else if (d.startsWith('OneDrive')) add('OneDrive', path.join(cs, d));
        else if (d.startsWith('Dropbox')) add('Dropbox', path.join(cs, d));
      }
    } catch { /* ignore */ }
    add('Dropbox', path.join(home, 'Dropbox'));
  }
  add('מסמכים — במחשב הזה בלבד', app.getPath('documents'), false);
  return out;
}

// ───────────────────────── data operations ─────────────────────────
const KINDS = new Set(['text', 'link', 'secret']);
const COLORS = new Set(['purple', 'blue', 'green', 'amber', 'coral', 'red', 'pink', 'gray']);
const LAUNCH_TYPES = new Set(['web', 'app', 'path', 'copy', 'block']);
const KEY_RE = /^[0-9A-Z]$/;
const str = (v, max) => String(v == null ? '' : v).slice(0, max);

function cleanTab(t) {
  return { name: str(t.name, 60).trim() || 'טאב חדש', icon: str(t.icon, 16) };
}

function cleanFields(fields) {
  if (!Array.isArray(fields)) throw new VaultError('BAD_INPUT');
  return fields.slice(0, 40).map((f) => ({
    id: typeof f.id === 'string' && f.id ? f.id.slice(0, 64) : uid(),
    label: str(f.label, 100),
    kind: KINDS.has(f.kind) ? f.kind : 'text',
    value: str(f.value, 50000),
  }));
}

function nextOrder(list) {
  return list.reduce((m, x) => Math.max(m, Number(x.order) || 0), -1) + 1;
}

function saveTab({ vault, tab }) {
  const v = requireVault(vault);
  if (!tab || typeof tab !== 'object') throw new VaultError('BAD_INPUT');
  const now = Date.now();
  const clean = cleanTab(tab);
  const existing = tab.id && v.data.tabs.find((t) => t.id === tab.id && !t.deleted);
  if (existing) {
    Object.assign(existing, clean, { updatedAt: now });
    queueSave(vault);
    return { id: existing.id };
  }
  const allTabs = [...(vaults.personal?.data?.tabs || []), ...(vaults.team?.data?.tabs || [])].filter((t) => !t.deleted);
  const id = uid();
  v.data.tabs.push({ id, ...clean, order: nextOrder(allTabs), updatedAt: now });
  queueSave(vault);
  return { id };
}

function deleteTab({ vault, id }) {
  const v = requireVault(vault);
  const now = Date.now();
  const t = v.data.tabs.find((x) => x.id === id);
  if (!t) return;
  v.data.tabs = v.data.tabs.map((x) => (x.id === id ? { id, deleted: true, updatedAt: now } : x));
  v.data.items = v.data.items.map((x) => (x.tabId === id && !x.deleted ? { id: x.id, deleted: true, updatedAt: now } : x));
  queueSave(vault);
}

function saveItem({ vault, item, fromVault }) {
  const v = requireVault(vault);
  if (!item || typeof item !== 'object') throw new VaultError('BAD_INPUT');
  const tab = v.data.tabs.find((t) => t.id === item.tabId && !t.deleted);
  if (!tab) throw new VaultError('BAD_INPUT', 'tab not found');
  const now = Date.now();
  const id = typeof item.id === 'string' && item.id ? item.id : uid();

  if (fromVault && fromVault !== vault) {
    const src = requireVault(fromVault);
    src.data.items = src.data.items.map((x) => (x.id === id ? { id, deleted: true, updatedAt: now } : x));
    queueSave(fromVault);
  }

  const clean = {
    id,
    tabId: tab.id,
    title: str(item.title, 200).trim(),
    fields: cleanFields(item.fields),
    color: COLORS.has(item.color) ? item.color : '',
    icon: /^[a-z]{1,24}$/.test(item.icon || '') ? item.icon : '',
    updatedAt: now,
  };
  const idx = v.data.items.findIndex((x) => x.id === id);
  const prev = idx >= 0 ? v.data.items[idx] : null;
  const wasDone = !!(prev && !prev.deleted && prev.done);
  clean.done = 'done' in item ? !!item.done : wasDone;
  clean.doneAt = clean.done ? (wasDone ? prev.doneAt : now) : 0;
  const sameTab = prev && !prev.deleted && prev.tabId === tab.id;
  clean.order = sameTab ? prev.order : nextOrder(v.data.items.filter((x) => !x.deleted && x.tabId === tab.id));
  if (idx >= 0) v.data.items[idx] = clean; else v.data.items.push(clean);
  queueSave(vault);
  return { id };
}

function toggleDone({ vault, id }) {
  const v = requireVault(vault);
  const it = v.data.items.find((x) => x.id === id && !x.deleted);
  if (!it) throw new VaultError('NOT_FOUND');
  const now = Date.now();
  it.done = !it.done;
  it.doneAt = it.done ? now : 0;
  it.updatedAt = now;
  queueSave(vault);
  return { done: it.done };
}

/* notes (Keep-style cards) — personal vault */
function saveNote({ note: n }) {
  const v = requireVault('personal');
  if (!n || typeof n !== 'object') throw new VaultError('BAD_INPUT');
  const now = Date.now();
  const id = typeof n.id === 'string' && n.id ? n.id.slice(0, 64) : uid();
  const checks = Array.isArray(n.checks) ? n.checks.slice(0, 100).map((c) => ({
    id: typeof c.id === 'string' && c.id ? c.id.slice(0, 64) : uid(),
    text: str(c.text, 500),
    done: !!c.done,
  })) : [];
  const clean = {
    id,
    title: str(n.title, 200).trim(),
    text: str(n.text, 20000),
    checklist: !!n.checklist,
    checks,
    color: COLORS.has(n.color) ? n.color : '',
    pinned: !!n.pinned,
    updatedAt: now,
  };
  const idx = v.data.notes.findIndex((x) => x.id === id);
  const prev = idx >= 0 && !v.data.notes[idx].deleted ? v.data.notes[idx] : null;
  clean.createdAt = prev && prev.createdAt ? prev.createdAt : now;
  // keep a note's place when it's edited; a new one goes first in its group
  if (prev && typeof prev.order === 'number' && prev.pinned === clean.pinned) clean.order = prev.order;
  else {
    const group = v.data.notes.filter((x) => !x.deleted && x.id !== id && !!x.pinned === clean.pinned && typeof x.order === 'number');
    if (group.length) clean.order = Math.min(...group.map((x) => x.order)) - 1;
  }
  if (idx >= 0) v.data.notes[idx] = clean; else v.data.notes.push(clean);
  queueSave('personal');
  return { id };
}

/** drag & drop: ids in their new order (one group — pinned or not) */
function reorderNotes({ ids }) {
  const v = requireVault('personal');
  if (!Array.isArray(ids)) throw new VaultError('BAD_INPUT');
  const now = Date.now();
  ids.slice(0, 2000).forEach((nid, i) => {
    const n = v.data.notes.find((x) => x.id === nid && !x.deleted);
    if (n && n.order !== i) { n.order = i; n.updatedAt = now; }
  });
  queueSave('personal');
}

function deleteNote({ id }) {
  const v = requireVault('personal');
  const now = Date.now();
  v.data.notes = v.data.notes.map((x) => (x.id === id ? { id, deleted: true, updatedAt: now } : x));
  queueSave('personal');
}

/* ───────── "סדר יום": the day's tasks (first tab of the sidebar) — personal vault ───────── */
const cleanSubs = (subs) => (Array.isArray(subs) ? subs.slice(0, 50).map((s) => ({
  id: typeof s.id === 'string' && s.id ? s.id.slice(0, 64) : uid(),
  title: agenda.tidy(s.title),
  done: !!s.done,
})).filter((s) => s.title) : []);

/** today's open + done tasks for the screen */
function agendaToday(v) {
  const today = logicalToday();
  const list = v.data.agenda.filter((t) => !t.deleted && t.date === today)
    .map((t) => ({ ...t, age: t.since && t.since < today ? agenda.daysBetween(t.since, today) : 0 }));
  return { date: today, tasks: agenda.sortTasks(list) };
}

/** unfinished tasks from earlier days move to today */
function carryAgenda() {
  const v = vaults.personal;
  if (!v || !v.unlocked) return 0;
  const moved = agenda.carry(v.data.agenda, logicalToday());
  if (moved) queueSave('personal');
  return moved;
}

/** add or change one task (title, colour, done, sub-tasks) */
function saveAgenda({ task: t }) {
  const v = requireVault('personal');
  if (!t || typeof t !== 'object') throw new VaultError('BAD_INPUT');
  const now = Date.now();
  const id = typeof t.id === 'string' && t.id ? t.id.slice(0, 64) : uid();
  const idx = v.data.agenda.findIndex((x) => x.id === id);
  const prev = idx >= 0 && !v.data.agenda[idx].deleted ? v.data.agenda[idx] : null;
  const title = agenda.tidy(t.title != null ? t.title : prev && prev.title);
  if (!title) throw new VaultError('BAD_INPUT');
  const today = logicalToday();
  const clean = {
    id,
    date: prev ? prev.date : today,
    since: prev ? prev.since || prev.date : today,
    title,
    p: agenda.PRIORITIES.has(t.p) ? t.p : (prev ? prev.p || '' : ''),
    done: t.done != null ? !!t.done : !!(prev && prev.done),
    subs: t.subs ? cleanSubs(t.subs) : (prev ? prev.subs || [] : []),
    createdAt: prev ? prev.createdAt || now : now,
    updatedAt: now,
  };
  // a new task goes to the end of the list (regular tasks sit at the bottom)
  clean.order = prev && typeof prev.order === 'number' ? prev.order
    : Math.max(0, ...v.data.agenda.filter((x) => !x.deleted && x.date === clean.date).map((x) => (x.order || 0) + 1));
  if (typeof t.order === 'number' && Number.isFinite(t.order)) clean.order = t.order;
  if (idx >= 0) v.data.agenda[idx] = clean; else v.data.agenda.push(clean);
  queueSave('personal');
  return { id };
}

/** a pasted list: several titles at once; ones already on today's list are skipped */
function addAgenda({ titles }) {
  const v = requireVault('personal');
  if (!Array.isArray(titles)) throw new VaultError('BAD_INPUT');
  const today = logicalToday();
  const have = new Set(v.data.agenda.filter((x) => !x.deleted && x.date === today).map((x) => agenda.key(x.title)));
  const now = Date.now();
  let order = Math.max(0, ...v.data.agenda.filter((x) => !x.deleted && x.date === today).map((x) => (x.order || 0) + 1));
  const ids = [];
  for (const raw of titles.slice(0, 100)) {
    const title = agenda.tidy(raw);
    const k = agenda.key(title);
    if (!title || have.has(k)) continue;
    have.add(k);
    const id = uid();
    v.data.agenda.push({ id, date: today, since: today, title, p: '', done: false, subs: [], order: order++, createdAt: now, updatedAt: now });
    ids.push(id);
  }
  if (ids.length) queueSave('personal');
  return { ids };
}

function deleteAgenda({ ids }) {
  const v = requireVault('personal');
  const del = new Set((Array.isArray(ids) ? ids : [ids]).filter((x) => typeof x === 'string'));
  const now = Date.now();
  v.data.agenda = v.data.agenda.map((x) => (del.has(x.id) ? { id: x.id, deleted: true, updatedAt: now } : x));
  queueSave('personal');
}

/** drag & drop: today's ids in their new order, and the colour the dragged one took */
function reorderAgenda({ ids, id, p }) {
  const v = requireVault('personal');
  if (!Array.isArray(ids)) throw new VaultError('BAD_INPUT');
  const now = Date.now();
  ids.slice(0, 500).forEach((tid, i) => {
    const t = v.data.agenda.find((x) => x.id === tid && !x.deleted);
    if (!t) return;
    if (t.order !== i) { t.order = i; t.updatedAt = now; }
    if (tid === id && agenda.PRIORITIES.has(p) && (t.p || '') !== p) { t.p = p; t.updatedAt = now; }
  });
  queueSave('personal');
}

/* reading task titles from a pasted screenshot — Hebrew, on this computer, no internet */
let ocrWorker = null;
let ocrIdle = null;
async function readScreenshot({ png }) {
  if (typeof png !== 'string' || png.length > 20 * 1024 * 1024) throw new VaultError('BAD_INPUT');
  const src = nativeImage.createFromBuffer(Buffer.from(png, 'base64'));
  if (src.isEmpty()) throw new VaultError('BAD_INPUT');
  // bigger, black on white: small grey-on-colour CRM cards read much better this way
  let { width } = src.getSize();
  const k = width < 900 ? 2 : 1;
  const img = k > 1 ? src.resize({ width: width * k, quality: 'best' }) : src;
  const bmp = img.toBitmap();
  for (let i = 0; i < bmp.length; i += 4) {
    const y = 0.114 * bmp[i] + 0.587 * bmp[i + 1] + 0.299 * bmp[i + 2];
    bmp[i] = bmp[i + 1] = bmp[i + 2] = y < 150 ? 0 : 255;
  }
  const clean = nativeImage.createFromBitmap(bmp, img.getSize()).toPNG();
  if (!ocrWorker) {
    const { createWorker } = require('tesseract.js');
    // the engine runs in a worker thread, which can't read inside app.asar — its files are unpacked next to it
    const out = (p) => p.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
    const langPath = out(path.join(path.dirname(require.resolve('@tesseract.js-data/heb/package.json')), '4.0.0_best_int'));
    const workerPath = out(path.join(path.dirname(require.resolve('tesseract.js/package.json')), 'src', 'worker-script', 'node', 'index.js'));
    ocrWorker = createWorker('heb', 1, { langPath, workerPath, cacheMethod: 'none', gzip: true });
    ocrWorker.catch(() => { ocrWorker = null; });
  }
  clearTimeout(ocrIdle);
  const w = await ocrWorker;
  const { data } = await w.recognize(clean, {}, { blocks: true });
  // the reader is heavy — let it go after a few quiet minutes
  ocrIdle = setTimeout(() => { const p = ocrWorker; ocrWorker = null; if (p) p.then((x) => x.terminate()).catch(() => {}); }, 3 * 60 * 1000);
  const lines = (data.blocks || []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines)).map((l) => ({ text: l.text, confidence: l.confidence }));
  return { titles: agenda.parseOcr(lines) };
}

/* ───────── journal tab: books, workouts, learning, dates, quotes ───────── */
const J_LISTS = { books: 'books', workouts: 'workouts', courses: 'courses', jdates: 'jdates', quotes: 'quotes' };

function jSettings(v) {
  const d = v.data.jset.find((x) => x.id === 'jset' && !x.deleted);
  return { ...journal.JSET_DEFAULT, ...(d || {}) };
}

function jSave({ list, doc }) {
  const v = requireVault('personal');
  if (list === 'jset') {
    const clean = { id: 'jset', ...journal.CLEAN.jset({ ...jSettings(v), ...(doc || {}) }), updatedAt: Date.now() };
    const i = v.data.jset.findIndex((x) => x.id === 'jset');
    if (i >= 0) v.data.jset[i] = clean; else v.data.jset.push(clean);
    queueSave('personal');
    return { id: 'jset' };
  }
  if (!J_LISTS[list] || !doc || typeof doc !== 'object') throw new VaultError('BAD_INPUT');
  const arr = v.data[list];
  const now = Date.now();
  const id = typeof doc.id === 'string' && doc.id ? doc.id.slice(0, 64) : journal.uid();
  const i = arr.findIndex((x) => x.id === id);
  const prev = i >= 0 && !arr[i].deleted ? arr[i] : null;
  const clean = { id, ...journal.CLEAN[list]({ ...(prev || {}), ...doc }), createdAt: prev && prev.createdAt ? prev.createdAt : now, updatedAt: now };
  if (list === 'quotes' && !clean.text) throw new VaultError('BAD_INPUT');
  if (list === 'workouts' && !clean.date) clean.date = dateKey();
  if (list === 'books') {
    if (clean.status === 'reading' && !clean.startedAt) clean.startedAt = now;
    if (clean.status === 'done' && !clean.finishedAt) { clean.finishedAt = now; if (clean.pages) clean.page = clean.pages; }
    if (clean.status !== 'done') clean.finishedAt = 0;
    // reading pages forward counts as reading today
    if (prev && clean.page > (prev.page || 0)) logReading(v, clean.page - (prev.page || 0));
  }
  if (list === 'courses') {
    if (!clean.startedAt) clean.startedAt = now;
    // every course has its own TIME BLOCK, so ▶ counts time for it
    if (!clean.blockId || !liveBlock(v, clean.blockId)) {
      const b = { id: journal.uid(), name: `🎓 ${clean.title}`, done: false, doneAt: 0, createdAt: now, order: nextOrder(v.data.tblocks.filter((x) => !x.deleted)), updatedAt: now };
      v.data.tblocks.push(b);
      clean.blockId = b.id;
    } else {
      const b = liveBlock(v, clean.blockId);
      if (b.name !== `🎓 ${clean.title}`) { b.name = `🎓 ${clean.title}`; b.updatedAt = now; }
    }
  }
  if (i >= 0) arr[i] = clean; else arr.push(clean);
  queueSave('personal');
  return { id };
}

function jDelete({ list, id }) {
  const v = requireVault('personal');
  if (!J_LISTS[list]) throw new VaultError('BAD_INPUT');
  const now = Date.now();
  v.data[list] = v.data[list].map((x) => (x.id === id ? { id, deleted: true, updatedAt: now } : x));
  queueSave('personal');
}

/** today's reading mark (keeps the daily reading streak) */
function logReading(v, pages = 0) {
  const k = dateKey();
  const i = v.data.readlog.findIndex((x) => x.id === k);
  const prev = i >= 0 && !v.data.readlog[i].deleted ? v.data.readlog[i] : null;
  const doc = { id: k, date: k, pages: (prev ? prev.pages || 0 : 0) + Math.max(0, pages), updatedAt: Date.now() };
  if (i >= 0) v.data.readlog[i] = doc; else v.data.readlog.push(doc);
}

function readToday({ bookId, page }) {
  const v = requireVault('personal');
  const b = bookId ? v.data.books.find((x) => x.id === bookId && !x.deleted) : null;
  if (b && page != null && page !== '') {
    const p = Math.round(Number(page));
    if (Number.isFinite(p) && p > (b.page || 0)) {
      logReading(v, p - (b.page || 0));
      b.page = b.pages ? Math.min(p, b.pages) : p;
      if (b.status === 'want') { b.status = 'reading'; b.startedAt = b.startedAt || Date.now(); }
      if (b.pages && b.page >= b.pages) { b.status = 'done'; b.finishedAt = Date.now(); }
      b.updatedAt = Date.now();
    } else logReading(v, 0);
  } else logReading(v, 0);
  queueSave('personal');
}

function unreadToday() {
  const v = requireVault('personal');
  const k = dateKey();
  v.data.readlog = v.data.readlog.map((x) => (x.id === k ? { id: k, deleted: true, updatedAt: Date.now() } : x));
  queueSave('personal');
}

function seedQuotes() {
  const v = vaults.personal;
  if (!v || !v.unlocked) return;
  const s = v.data.settings || {};
  if (Array.isArray(s.migrations) && s.migrations.includes('quotes1')) return;
  v.data.quotes.push(...journal.starterQuotes());
  v.data.settings = { ...s, migrations: [...(s.migrations || []), 'quotes1'], updatedAt: Date.now() };
  queueSave('personal');
}

/** reminders for important dates — any day of the week */
function dateReminders() {
  const v = vaults.personal;
  if (!v || !v.unlocked || !activity) return;
  const key = dateKey();
  const h = new Date().getHours();
  if (h < 8 || h >= 21) return;
  for (const d of v.data.jdates) {
    if (d.deleted) continue;
    const { when, days } = journal.nextOccurrence(d);
    const id = `jd:${d.id}:${dateKey(when)}:${days === 0 ? 0 : 1}`;
    if ((days === 0 || days === d.remind) && !activity.wasNotified(key, id)) {
      activity.setNotified(key, id);
      showToast({
        kind: 'date', quiet: false, ttl: 60000,
        title: `${d.emoji || '📅'} ${d.title}`,
        body: days === 0 ? 'היום!' : `בעוד ${days} ימים · ${when.getDate()}.${when.getMonth() + 1}`,
      });
      return; // one at a time
    }
  }
}

/* ───────── tracker panel: TIME BLOCKS, daily checklist, jobs & leads ───────── */
const bootAt = Date.now();
let prevAlive = 0; // last time the previous run of the app was alive
let pendingStopAt = 0; // computer went to sleep while the vault was locked

function trkActive(v) {
  return v.data.tstate.find((x) => x.id === 'active' && !x.deleted) || null;
}

function setActive(v, patch) {
  const i = v.data.tstate.findIndex((x) => x.id === 'active');
  const doc = { id: 'active', name: '', blockId: '', subId: '', sessionId: '', ...(i >= 0 && !v.data.tstate[i].deleted ? v.data.tstate[i] : {}), ...patch, updatedAt: Date.now() };
  if (i >= 0) v.data.tstate[i] = doc; else v.data.tstate.push(doc);
}

const liveBlock = (v, id) => v.data.tblocks.find((b) => b.id === id && !b.deleted);
const liveSub = (v, id) => v.data.tsubs.find((s) => s.id === id && !s.deleted);

/** one-time: sessions from before blocks existed are grouped into a block per name */
function migrateBlocks(v) {
  let changed = false;
  const now = Date.now();
  const byName = new Map(v.data.tblocks.filter((b) => !b.deleted).map((b) => [b.name, b]));
  for (const s of v.data.sessions) {
    if (s.deleted || s.blockId) continue;
    let b = byName.get(s.name);
    if (!b) {
      b = { id: uid(), name: s.name, done: false, doneAt: 0, createdAt: s.start, order: 0, updatedAt: now };
      v.data.tblocks.push(b);
      byName.set(b.name, b);
    }
    s.blockId = b.id;
    s.subId = s.subId || '';
    s.updatedAt = now;
    changed = true;
  }
  const a = trkActive(v);
  if (a && a.name && !a.blockId && byName.get(a.name)) { setActive(v, { blockId: byName.get(a.name).id }); changed = true; }
  return changed;
}

function endRunning(v, at = Date.now()) {
  const a = trkActive(v);
  if (!a || !a.sessionId) return false;
  const s = v.data.sessions.find((x) => x.id === a.sessionId);
  if (s && !s.end) { s.end = Math.max(s.start, at); s.updatedAt = Date.now(); }
  setActive(v, { sessionId: '' });
  return true;
}

/** start (or continue) a block — optionally on one of its steps */
function startBlock({ blockId, subId, name }) {
  const v = requireVault('personal');
  const now = Date.now();
  let b = blockId ? liveBlock(v, blockId) : null;
  if (!b && name) {
    const n = str(name, 80).trim();
    if (!n) throw new VaultError('BAD_INPUT');
    b = v.data.tblocks.find((x) => !x.deleted && !x.done && x.name === n);
    if (!b) {
      b = { id: uid(), name: n, done: false, doneAt: 0, createdAt: now, order: nextOrder(v.data.tblocks.filter((x) => !x.deleted)), updatedAt: now };
      v.data.tblocks.push(b);
    }
  }
  if (!b) throw new VaultError('NOT_FOUND');
  if (b.done) { b.done = false; b.doneAt = 0; b.updatedAt = now; }
  const sub = subId ? liveSub(v, subId) : null;
  if (sub && sub.done) { sub.done = false; sub.doneAt = 0; sub.updatedAt = now; }
  endRunning(v);
  const s = { id: uid(), name: b.name, blockId: b.id, subId: sub ? sub.id : '', start: now, end: 0, machine: activity ? activity.machine : '', updatedAt: now };
  v.data.sessions.push(s);
  setActive(v, { name: b.name, blockId: b.id, subId: s.subId, sessionId: s.id });
  queueSave('personal');
  return { blockId: b.id };
}

function pauseBlock() {
  const v = requireVault('personal');
  if (endRunning(v)) queueSave('personal');
}

function resumeBlock() {
  const v = requireVault('personal');
  const a = trkActive(v);
  if (a && a.blockId && !a.sessionId) return startBlock({ blockId: a.blockId, subId: a.subId });
  return null;
}

function stopBlock() {
  const v = requireVault('personal');
  endRunning(v);
  setActive(v, { name: '', blockId: '', subId: '', sessionId: '' });
  queueSave('personal');
}

/**
 * Pause/resume from a hotkey or a launcher.
 * blockId empty → toggle the current block; blockId given → start that block (or pause it if it's the one running).
 * Returns {done:'paused'|'resumed'|'started'|'none', name, step}
 */
function blockAction(blockId = '') {
  const v = requireVault('personal');
  const a = trkActive(v);
  const names = () => {
    const now = trkActive(v);
    const b = now && liveBlock(v, now.blockId);
    const s = now && now.subId && liveSub(v, now.subId);
    return { name: b ? b.name : '', step: s ? s.text : '' };
  };
  if (blockId && !(a && a.blockId === blockId && a.sessionId)) {
    if (!liveBlock(v, blockId)) throw new VaultError('NOT_FOUND');
    startBlock({ blockId });
    return { done: 'started', ...names() };
  }
  if (a && a.sessionId) { const n = names(); pauseBlock(); return { done: 'paused', ...n }; }
  if (a && a.blockId && liveBlock(v, a.blockId)) { resumeBlock(); return { done: 'resumed', ...names() }; }
  return { done: 'none', name: '', step: '' };
}

function blockToggleWithToast(blockId = '') {
  let r;
  try {
    r = blockAction(blockId);
  } catch (e) {
    showToast({ kind: 'block', quiet: true, ttl: 3500, title: e.code === 'LOCKED' ? '🔒 הסרגל נעול' : 'לא הצלחתי', body: e.code === 'LOCKED' ? 'פותחים את הסרגל עם הסיסמה ואז אפשר להשהות ולהמשיך' : '' });
    return null;
  }
  const label = r.name ? `${r.name}${r.step ? ` › ${r.step}` : ''}` : '';
  const t = {
    paused: ['⏸ הושהה', label],
    resumed: ['▶ ממשיך', label],
    started: ['▶ התחלת', label],
    none: ['אין בלוק פתוח', 'מתחילים בלוק מהפאנל הוורוד (TIME BLOCKS)'],
  }[r.done];
  showToast({ kind: 'block', quiet: true, ttl: 2600, title: t[0], body: t[1] });
  return r;
}

function addBlock({ name }) {
  const v = requireVault('personal');
  const n = str(name, 80).trim();
  if (!n) throw new VaultError('BAD_INPUT');
  const now = Date.now();
  const b = { id: uid(), name: n, done: false, doneAt: 0, createdAt: now, order: nextOrder(v.data.tblocks.filter((x) => !x.deleted)), updatedAt: now };
  v.data.tblocks.push(b);
  queueSave('personal');
  return { id: b.id };
}

function renameBlock({ id, name }) {
  const v = requireVault('personal');
  const b = liveBlock(v, id);
  const n = str(name, 80).trim();
  if (!b || !n) throw new VaultError('BAD_INPUT');
  b.name = n;
  b.updatedAt = Date.now();
  const a = trkActive(v);
  if (a && a.blockId === id) setActive(v, { name: n });
  queueSave('personal');
}

function setBlockDone({ id, done }) {
  const v = requireVault('personal');
  const b = liveBlock(v, id);
  if (!b) throw new VaultError('NOT_FOUND');
  const a = trkActive(v);
  if (done && a && a.blockId === id) { endRunning(v); setActive(v, { name: '', blockId: '', subId: '', sessionId: '' }); }
  b.done = !!done;
  b.doneAt = done ? Date.now() : 0;
  b.updatedAt = Date.now();
  queueSave('personal');
}

/** deletes the block, its steps and all its recorded time */
function deleteBlock({ id }) {
  const v = requireVault('personal');
  const now = Date.now();
  const a = trkActive(v);
  if (a && a.blockId === id) { endRunning(v); setActive(v, { name: '', blockId: '', subId: '', sessionId: '' }); }
  const kill = (x) => ({ id: x.id, deleted: true, updatedAt: now });
  v.data.tblocks = v.data.tblocks.map((x) => (x.id === id ? kill(x) : x));
  v.data.tsubs = v.data.tsubs.map((x) => (x.blockId === id && !x.deleted ? kill(x) : x));
  v.data.sessions = v.data.sessions.map((x) => (x.blockId === id && !x.deleted ? kill(x) : x));
  queueSave('personal');
}

function addSub({ blockId, text }) {
  const v = requireVault('personal');
  const b = liveBlock(v, blockId);
  const t = str(text, 200).trim();
  if (!b || !t) throw new VaultError('BAD_INPUT');
  const now = Date.now();
  v.data.tsubs.push({ id: uid(), blockId, text: t, done: false, doneAt: 0, order: nextOrder(v.data.tsubs.filter((x) => !x.deleted && x.blockId === blockId)), updatedAt: now });
  if (b.done) { b.done = false; b.doneAt = 0; b.updatedAt = now; }
  queueSave('personal');
}

function toggleSub({ id }) {
  const v = requireVault('personal');
  const s = liveSub(v, id);
  if (!s) throw new VaultError('NOT_FOUND');
  s.done = !s.done;
  s.doneAt = s.done ? Date.now() : 0;
  s.updatedAt = Date.now();
  const a = trkActive(v);
  // finishing the step that's running: move on to the next open step (or the block itself)
  if (s.done && a && a.subId === id) {
    const next = v.data.tsubs.filter((x) => !x.deleted && !x.done && x.blockId === s.blockId).sort((p, q) => (p.order || 0) - (q.order || 0))[0];
    if (a.sessionId) {
      endRunning(v);
      queueSave('personal');
      return startBlock({ blockId: s.blockId, subId: next ? next.id : '' });
    }
    setActive(v, { subId: next ? next.id : '' });
  }
  queueSave('personal');
  return null;
}

function deleteSub({ id }) {
  const v = requireVault('personal');
  const now = Date.now();
  const a = trkActive(v);
  if (a && a.subId === id) {
    if (a.sessionId) { endRunning(v); }
    setActive(v, { subId: '' });
  }
  v.data.tsubs = v.data.tsubs.map((x) => (x.id === id ? { id, deleted: true, updatedAt: now } : x));
  // the step's time stays on the block
  for (const s of v.data.sessions) if (!s.deleted && s.subId === id) { s.subId = ''; s.updatedAt = now; }
  queueSave('personal');
}

/** a block left running when the app closed / the computer slept is paused at that moment */
function fixRunning() {
  const v = vaults.personal;
  if (!v || !v.unlocked || !activity) return;
  if (migrateBlocks(v)) queueSave('personal');
  const a = trkActive(v);
  if (!a || !a.sessionId) { pendingStopAt = 0; return; }
  const s = v.data.sessions.find((x) => x.id === a.sessionId);
  if (!s || s.end) { setActive(v, { sessionId: '' }); queueSave('personal'); return; }
  if (s.machine && s.machine !== activity.machine) return; // running on another computer
  let stopAt = 0;
  if (s.start < bootAt) stopAt = Math.max(s.start, prevAlive || s.start);
  if (pendingStopAt && pendingStopAt > s.start) stopAt = stopAt ? Math.min(stopAt, pendingStopAt) : pendingStopAt;
  pendingStopAt = 0;
  if (stopAt) { endRunning(v, stopAt); queueSave('personal'); }
}

function addCheck({ text }) {
  const v = requireVault('personal');
  const t = str(text, 300).trim();
  if (!t) throw new VaultError('BAD_INPUT');
  const now = Date.now();
  v.data.tchecks.push({ id: uid(), text: t, done: false, doneAt: 0, date: dateKey(), carried: false, order: nextOrder(v.data.tchecks.filter((c) => !c.deleted)), updatedAt: now });
  queueSave('personal');
}

function toggleCheck({ id }) {
  const v = requireVault('personal');
  const c = v.data.tchecks.find((x) => x.id === id && !x.deleted);
  if (!c) throw new VaultError('NOT_FOUND');
  c.done = !c.done;
  c.doneAt = c.done ? Date.now() : 0;
  c.updatedAt = Date.now();
  queueSave('personal');
}

function deleteCheck({ id }) {
  const v = requireVault('personal');
  const now = Date.now();
  v.data.tchecks = v.data.tchecks.map((x) => (x.id === id ? { id, deleted: true, updatedAt: now } : x));
  queueSave('personal');
}

/** unfinished checklist items from earlier days move to today */
function carryChecks() {
  const v = vaults.personal;
  if (!v || !v.unlocked) return;
  const today = dateKey();
  const now = Date.now();
  let moved = false;
  for (const c of v.data.tchecks) {
    if (c.deleted || c.done || !c.date || c.date >= today) continue;
    c.date = today;
    c.carried = true;
    c.updatedAt = now;
    moved = true;
  }
  if (moved) queueSave('personal');
}

const JOB_KINDS = new Set(['job', 'lead']);
function saveJob({ job: j }) {
  const v = requireVault('personal');
  if (!j || typeof j !== 'object') throw new VaultError('BAD_INPUT');
  const now = Date.now();
  const id = typeof j.id === 'string' && j.id ? j.id.slice(0, 64) : uid();
  const clean = {
    id,
    title: str(j.title, 200).trim() || 'ללא שם',
    kind: JOB_KINDS.has(j.kind) ? j.kind : 'job',
    status: Math.round(clamp(j.status, 0, 3)),
    due: /^\d{4}-\d{2}-\d{2}$/.test(j.due || '') ? j.due : '',
    note: str(j.note, 5000),
    updatedAt: now,
  };
  const i = v.data.jobs.findIndex((x) => x.id === id);
  clean.createdAt = i >= 0 && v.data.jobs[i].createdAt ? v.data.jobs[i].createdAt : now;
  if (i >= 0) v.data.jobs[i] = clean; else v.data.jobs.push(clean);
  queueSave('personal');
  return { id };
}

function deleteJob({ id }) {
  const v = requireVault('personal');
  const now = Date.now();
  v.data.jobs = v.data.jobs.map((x) => (x.id === id ? { id, deleted: true, updatedAt: now } : x));
  queueSave('personal');
}

/* ───────── activity tracking + reminders ───────── */
const hm = (s) => { const [h, m] = String(s).split(':').map(Number); return h * 60 + m; };
const fmtH = (min) => `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}`;
const isHome = () => cfg.get('workPlace') === 'home';
/** a full day in minutes: the work hours at the office, the daily goal at home (no start / end time there) */
const dayTarget = () => (isHome() ? clamp(cfg.get('homeGoal'), 60, 720) : hm(cfg.get('workEnd')) - hm(cfg.get('workStart')));

function activityTick() {
  if (!activity) return;
  try { checkReturn(); } catch { /* never stops the tick */ }
  activity.s.lastAlive = Date.now();
  activity.sample({
    enabled: !!cfg.get('trackEnabled'),
    idleSec: powerMonitor.getSystemIdleTime(),
    locked: screenLocked,
    breakMin: cfg.get('breakMinutes'),
    place: cfg.get('workPlace') === 'home' ? 'home' : 'office',
  });
}

function syncActivityToVault() {
  const v = vaults.personal;
  if (!activity || !v || !v.unlocked) return;
  const list = v.data.days;
  let changed = false;
  for (const r of activity.records(14)) {
    const i = list.findIndex((x) => x.id === r.id);
    if (i >= 0 && (list[i].updatedAt || 0) >= r.updatedAt) continue;
    if (i >= 0) list[i] = r; else list.push(r);
    changed = true;
  }
  const cut = dateKey(new Date(Date.now() - 120 * 864e5));
  const before = list.length;
  v.data.days = list.filter((d) => d.deleted || !d.date || d.date >= cut);
  if (changed || v.data.days.length !== before) queueSave('personal');
}

/**
 * The day as seen from all computers: local + other machines' copies in the vault.
 * Lines are also split by where each computer was set to (office / home) — home counts only active time.
 */
function dayView(key) {
  const local = activity.day(key);
  const next = nextDayKey(key);
  const byPlace = { office: [], home: [] };
  // [line, line of the next day on the same computer (for the night part of a home day), was it home then]
  const homeParts = [];
  const add = (place, line, nextLine, nextPlace) => {
    if (place === 'home') { byPlace.home.push(line); homeParts.push([line, nextPlace === 'office' ? null : nextLine]); } else byPlace.office.push(line);
  };
  const nextLocal = activity.s.days[next] || null;
  add((local.place || cfg.get('workPlace')) === 'home' ? 'home' : 'office', local.line,
    nextLocal && nextLocal.line, nextLocal ? (nextLocal.place || cfg.get('workPlace')) : null);
  let water = local.water || 0;
  const v = vaults.personal;
  if (v && v.unlocked) {
    for (const d of v.data.days) {
      if (d.deleted || d.date !== key || d.machine === activity.machine) continue;
      const n = v.data.days.find((x) => !x.deleted && x.date === next && x.machine === d.machine);
      add(d.place === 'home' ? 'home' : 'office', d.line, n && n.line, n ? (n.place === 'home' ? 'home' : 'office') : null);
      water += d.water || 0;
    }
  }
  // a day worked only from home runs 05:00 → 05:00: work after midnight belongs to the evening before.
  // Its line is shifted — index 0 is 05:00, and `shift` tells the screen how to read the clock.
  const meets = dayMeets(key);
  if (!byPlace.office.length && homeParts.length) {
    const shifted = combine(homeParts.map(([l, n]) => l.slice(HOME_DAY_START) + (n || '.'.repeat(1440)).slice(0, HOME_DAY_START)));
    const { line: home, minutes } = withMeetings(shifted, meets, HOME_DAY_START);
    return { line: home, office: null, home, water, shift: HOME_DAY_START, meetMinutes: minutes };
  }
  // meetings count on the office line (or the home one when this day has no office computer)
  let office = byPlace.office.length ? combine(byPlace.office) : null;
  let home = byPlace.home.length ? combine(byPlace.home) : null;
  let meetMinutes = 0;
  if (meets.length) {
    if (office) ({ line: office, minutes: meetMinutes } = withMeetings(office, meets));
    else if (home) ({ line: home, minutes: meetMinutes } = withMeetings(home, meets));
  }
  return {
    line: combine([office, home].filter(Boolean).length ? [office, home].filter(Boolean) : ['.'.repeat(1440)]),
    office,
    home,
    water,
    shift: 0,
    meetMinutes,
  };
}

/* ───────── meetings / setups: work away from the computer (asked when coming back) ───────── */
const MEET_KINDS = { meeting: 'ישיבה', setup: 'הקמה', other: 'עבודה אחרת' };
const AWAY_ASK_MIN = 20; // a quiet stretch this long (or longer) gets the question
function dayMeets(key) {
  const v = vaults.personal;
  return v && v.unlocked ? v.data.meets.filter((m) => !m.deleted && m.date === key) : [];
}
/** answers given while the sargel was locked wait on disk (in the activity file) until the next unlock */
function pendingMeets() {
  if (!activity) return [];
  if (!Array.isArray(activity.s.pendingMeets)) activity.s.pendingMeets = [];
  return activity.s.pendingMeets;
}
function saveMeet(m) {
  const kind = MEET_KINDS[m.kind] ? m.kind : 'other';
  const v = vaults.personal;
  if (!v || !v.unlocked) {
    if (!activity) return;
    pendingMeets().push({ date: m.date, from: m.from, to: m.to, kind });
    activity.dirty = true;
    activity.save();
    return;
  }
  // the same stretch answered again (or a pending answer already saved) — keep one record
  const same = v.data.meets.find((x) => !x.deleted && x.date === m.date && x.from === m.from && x.to === m.to);
  if (same) { same.kind = kind; same.updatedAt = Date.now(); } else v.data.meets.push({ id: uid(), date: m.date, from: m.from, to: m.to, kind, updatedAt: Date.now() });
  queueSave('personal');
}
/** called once the personal vault is really open */
function flushPendingMeets() {
  const v = vaults.personal;
  if (!activity || !v || !v.unlocked) return;
  const list = pendingMeets().slice();
  if (!list.length) return;
  for (const m of list) saveMeet(m);
  activity.s.pendingMeets = [];
  activity.dirty = true;
  activity.save();
}
/** the "fix this day" dialog: change, add or remove meetings of one day */
function saveMeets({ date, items }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') || !Array.isArray(items) || items.length > 50) throw new VaultError('BAD_INPUT');
  const v = requireVault('personal');
  const now = Date.now();
  for (const it of items) {
    if (!it || typeof it !== 'object') continue;
    const ex = it.id ? v.data.meets.find((x) => x.id === it.id && !x.deleted && x.date === date) : null;
    if (it.id && !ex) continue;
    if (it.deleted) {
      if (ex) v.data.meets = v.data.meets.map((x) => (x === ex ? { id: ex.id, deleted: true, updatedAt: now } : x));
      continue;
    }
    const from = Math.round(Number(it.from));
    const to = Math.round(Number(it.to));
    if (!Number.isFinite(from) || !Number.isFinite(to) || from < 0 || from >= 1440 + HOME_DAY_START || to <= from || to - from > 16 * 60) throw new VaultError('BAD_INPUT');
    const kind = MEET_KINDS[it.kind] ? it.kind : 'other';
    if (ex) Object.assign(ex, { from, to, kind, updatedAt: now });
    else v.data.meets.push({ id: uid(), date, from, to, kind, updatedAt: now });
  }
  queueSave('personal');
}
function deleteMeet({ id }) {
  const v = requireVault('personal');
  const now = Date.now();
  v.data.meets = v.data.meets.map((x) => (x.id === id ? { id, deleted: true, updatedAt: now } : x));
  queueSave('personal');
}
/** the day a moment belongs to on this computer (05:00 → 05:00 at home) */
const logicalKeyAt = (ts) => dateKey(new Date(isHome() ? ts - HOME_DAY_START * 60000 : ts));
let lastActiveAt = 0;
/** called with the activity tick: after a long quiet stretch, ask what it was */
function checkReturn() {
  if (!activity || !cfg.get('trackEnabled') || screenLocked) return;
  const idle = powerMonitor.getSystemIdleTime();
  if (idle >= 60) return;
  const back = Date.now() - idle * 1000;
  const prev = lastActiveAt;
  lastActiveAt = back;
  if (!prev) return;
  const gap = Math.round((back - prev) / 60000);
  if (gap < AWAY_ASK_MIN || gap > 6 * 60) return;
  const key = logicalKeyAt(prev);
  if (key !== logicalKeyAt(back)) return;
  const day = new Date(isHome() ? prev - HOME_DAY_START * 60000 : prev);
  if (!(cfg.get('workDays') || []).includes(day.getDay())) return;
  const fix = getFix(key);
  if (fix && (fix.type === 'vac' || fix.type === 'sick')) return;
  const p = new Date(prev);
  const from = p.getHours() * 60 + p.getMinutes();
  const to = from + gap;
  if (!isHome() && !(from < hm(cfg.get('workEnd')) && to > hm(cfg.get('workStart')))) return; // office: only around work hours
  showToast({
    kind: 'away',
    title: `חזרת אחרי ${fmtH(gap)} בלי פעילות`,
    body: `מ-${fmtH(from % 1440)} עד ${fmtH(to % 1440)} · מה זה היה?`,
    choices: [['break', 'הפסקה'], ['meeting', 'ישיבה'], ['setup', 'הקמה'], ['other', 'עבודה אחרת']],
    away: { date: key, from, to },
    ttl: 10 * 60 * 1000,
  });
}

/** a home day starts at 05:00 — until then it is still yesterday there */
const HOME_DAY_START = 300;
const nextDayKey = (key) => { const [y, m, d] = key.split('-').map(Number); return dateKey(new Date(y, m - 1, d + 1)); };
const logicalNow = () => (isHome() ? new Date(Date.now() - HOME_DAY_START * 60000) : new Date());
/** "today" on this computer: the calendar day at the office, the 05:00 → 05:00 day at home */
const logicalToday = () => dateKey(logicalNow());
/** minutes into the day, in the same frame as dayView(key).line */
const minuteIn = (dv) => { const n = new Date(); const m = n.getHours() * 60 + n.getMinutes(); return dv.shift ? (m - dv.shift + 1440) % 1440 : m; };

/** today's workday on all computers (office / home aware) */
function todayWorkday() {
  const key = logicalToday();
  const dv = dayView(key);
  return workdayPlaces(dv, cfg.get('breakMinutes'), {
    ws: hm(cfg.get('workStart')), we: hm(cfg.get('workEnd')), fix: getFix(key), nowMin: minuteIn(dv), shift: dv.shift,
  });
}

/* manual day fixes + vacation / sick days (synced in the vault; cached for when it's locked) */
const fixCache = new Map();
function getFix(date) {
  const v = vaults.personal;
  if (v && v.unlocked) {
    const f = v.data.dayfix.find((x) => x.id === date && !x.deleted) || null;
    if (f) fixCache.set(date, f); else fixCache.delete(date);
    return f;
  }
  return fixCache.get(date) || null;
}

const HM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
function saveDayFix({ date, type, arrive, leave, breaks, note }) {
  const v = requireVault('personal');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) throw new VaultError('BAD_INPUT');
  const clean = {
    id: date,
    date,
    type: ['work', 'vac', 'sick'].includes(type) ? type : 'work',
    arrive: HM_RE.test(arrive || '') ? arrive : '',
    leave: HM_RE.test(leave || '') ? leave : '',
    breaks: Number.isFinite(Number(breaks)) && breaks !== null && breaks !== '' ? Math.round(clamp(breaks, 0, 600)) : null,
    note: str(note, 300),
    updatedAt: Date.now(),
  };
  const i = v.data.dayfix.findIndex((x) => x.id === date);
  if (i >= 0) v.data.dayfix[i] = clean; else v.data.dayfix.push(clean);
  fixCache.set(date, clean);
  queueSave('personal');
}

function clearDayFix({ date }) {
  const v = requireVault('personal');
  const now = Date.now();
  v.data.dayfix = v.data.dayfix.map((x) => (x.id === date ? { id: date, deleted: true, updatedAt: now } : x));
  fixCache.delete(date);
  queueSave('personal');
}

const MAX_WEEKS_BACK = 16;
function activitySummary({ weekOffset = 0 } = {}) {
  const breakMin = cfg.get('breakMinutes');
  const ws = hm(cfg.get('workStart'));
  const we = hm(cfg.get('workEnd'));
  const target = dayTarget();
  const workDays = cfg.get('workDays') || [];
  const now = logicalNow(); // at home the day runs 05:00 → 05:00
  const todayKey = dateKey(now);
  const dayInfo = (k) => {
    const dv = k <= todayKey ? dayView(k) : { line: '.'.repeat(1440), water: 0 };
    const fix = getFix(k);
    const wd = workdayPlaces(dv, breakMin, { ws, we, fix, nowMin: k === todayKey ? minuteIn(dv) : null, shift: dv.shift || 0 });
    if (wd.off) wd.total = target; // vacation / sick count as a full day (the daily goal at home)
    return { dv, fix, wd };
  };

  const t = dayInfo(todayKey);
  // weekOffset 0 = this week, 1 = last week, ... (local history goes back ~4 months)
  const off = Math.round(clamp(weekOffset, 0, MAX_WEEKS_BACK));
  const buildWeek = (o) => {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - now.getDay() - o * 7); // Sunday
    const days = [];
    let total = 0;
    for (let i = 0; i < 7; i++) {
      const k = dateKey(new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
      const { dv, fix, wd } = k === todayKey ? t : dayInfo(k);
      if (k <= todayKey) total += wd.total;
      days.push({ date: k, dow: i, future: k > todayKey, workday: workDays.includes(i), total: wd.total, overtime: wd.overtime, breaks: wd.breakMinutes || 0, off: wd.off, place: wd.place, fixed: !!fix && !wd.off, water: dv.water });
    }
    return { days, total };
  };
  const cur = buildWeek(0);
  const week = off ? buildWeek(off).days : cur.days;
  const weekTotal = cur.total;
  // per-day averages: only days that were worked and are over (no vacation / sick / empty days, not today)
  const counted = week.filter((d) => !d.off && d.total > 0 && d.date < todayKey);
  const avg = (f) => (counted.length ? Math.round(counted.reduce((a, d) => a + f(d), 0) / counted.length) : null);
  // breaks only mean something at the office — home days have no breaks, just time off the computer
  const atOffice = counted.filter((d) => d.place !== 'home');
  const breaksAvg = atOffice.length ? Math.round(atOffice.reduce((a, d) => a + d.breaks, 0) / atOffice.length) : null;
  const weekAvg = { days: counted.length, work: avg((d) => d.total), breaks: breaksAvg };
  // overtime this month (days up to today)
  let monthOver = 0;
  const m0 = new Date(now.getFullYear(), now.getMonth(), 1);
  for (let d = new Date(m0); dateKey(d) <= todayKey; d.setDate(d.getDate() + 1)) monthOver += dayInfo(dateKey(d)).wd.overtime;

  return {
    enabled: !!cfg.get('trackEnabled'),
    breakMin,
    target,
    ws,
    we,
    today: {
      date: todayKey,
      line: t.dv.line,
      water: t.dv.water,
      stats: stats(t.dv.line, breakMin),
      workday: t.wd,
      focus: focusStreak(t.dv.line, breakMin),
      shift: t.dv.shift || 0, // the line (and stats / focus) start at this clock minute
      fix: t.fix,
    },
    week,
    weekOffset: off,
    weekMax: MAX_WEEKS_BACK,
    weekAvg,
    weekTotal,
    weekTarget: workDays.length * target,
    monthOver,
  };
}

/* ───────── monthly hours report (Excel) ───────── */
/** month = 'YYYY-MM' → the days of that month up to today, as the report needs them */
function monthData(month) {
  if (!/^\d{4}-\d{2}$/.test(month || '')) throw new VaultError('BAD_INPUT');
  const [y, m] = month.split('-').map(Number);
  const breakMin = cfg.get('breakMinutes');
  const ws = hm(cfg.get('workStart'));
  const we = hm(cfg.get('workEnd'));
  const target = dayTarget();
  const workDays = cfg.get('workDays') || [];
  const todayKey = logicalToday();
  const days = [];
  let workDaysInMonth = 0;
  for (let d = 1; ; d++) {
    const dt = new Date(y, m - 1, d);
    if (dt.getMonth() !== m - 1) break;
    if (workDays.includes(dt.getDay())) workDaysInMonth++;
    const k = dateKey(dt);
    if (k > todayKey) continue;
    const dv = dayView(k);
    const fix = getFix(k);
    const wd = workdayPlaces(dv, breakMin, { ws, we, fix, nowMin: k === todayKey ? minuteIn(dv) : null, shift: dv.shift || 0 });
    if (wd.off) wd.total = target;
    if (!wd.total && !wd.off && !workDays.includes(dt.getDay())) continue; // a weekend with nothing
    days.push({
      date: k, dow: dt.getDay(), place: wd.place, fixed: !!fix && !wd.off, off: wd.off,
      arrival: wd.arrival, leave: wd.leave, total: wd.total, meet: dv.meetMinutes || 0,
      breaks: wd.place === 'home' ? null : wd.breakMinutes || 0, overtime: wd.overtime || 0,
      focus: focusStreak(dv.line, breakMin).len || 0, note: fix && fix.note ? fix.note : '',
    });
  }
  // TIME BLOCKS that started this month
  const blocks = [];
  const v = vaults.personal;
  if (v && v.unlocked) {
    const from = new Date(y, m - 1, 1).getTime();
    const to = new Date(y, m, 1).getTime();
    const by = new Map();
    for (const sn of v.data.sessions) {
      if (sn.deleted || !sn.start || sn.start < from || sn.start >= to) continue;
      const min = Math.max(0, Math.round(((sn.end || Date.now()) - sn.start) / 60000));
      const name = (liveBlock(v, sn.blockId) || {}).name || sn.name || 'בלי שם';
      const x = by.get(name) || { name, minutes: 0, count: 0 };
      x.minutes += min;
      x.count++;
      by.set(name, x);
    }
    blocks.push(...[...by.values()].filter((x) => x.minutes > 0));
  }
  return { month, days, blocks, target: workDaysInMonth * target };
}

/** details for the "fix this day" dialog */
function dayForEdit({ date }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) throw new VaultError('BAD_INPUT');
  const breakMin = cfg.get('breakMinutes');
  const ws = hm(cfg.get('workStart'));
  const we = hm(cfg.get('workEnd'));
  const isToday = date === logicalToday();
  const dv = date <= logicalToday() ? dayView(date) : { line: '.'.repeat(1440) };
  const measured = workdayPlaces(dv, breakMin, { ws, we, nowMin: isToday ? minuteIn(dv) : null, shift: dv.shift || 0 });
  const meets = dayMeets(date).sort((a, b) => a.from - b.from).map((m) => ({ id: m.id, from: m.from, to: m.to, kind: MEET_KINDS[m.kind] ? m.kind : 'other', label: MEET_KINDS[m.kind] || MEET_KINDS.other }));
  return { day: { date, measured, fix: getFix(date), future: date > logicalToday(), meets, shift: dv.shift || 0, kinds: MEET_KINDS } };
}

let agendaDay = '';
function remindersTick() {
  if (!activity || !cfg) return;
  carryChecks();
  // a new day: unfinished tasks move over, and the list on screen starts the new day
  const aday = logicalToday();
  if (carryAgenda() || (agendaDay && aday !== agendaDay)) broadcast();
  agendaDay = aday;
  dateReminders();
  const now = new Date();
  const day = logicalNow(); // at home, 01:00 still belongs to yesterday's day
  if (!(cfg.get('workDays') || []).includes(day.getDay())) return;
  const key = dateKey(day);
  const todayFix = getFix(key);
  if (todayFix && (todayFix.type === 'vac' || todayFix.type === 'sick')) return; // day off: no reminders
  const m = now.getHours() * 60 + now.getMinutes();
  const ws = hm(cfg.get('workStart'));
  const we = hm(cfg.get('workEnd'));
  const total = Math.max(1, Math.round(dayTarget() / 60));
  const hourly = !!cfg.get('hourlyNotify');
  const water = !!cfg.get('waterReminder');
  const wm = cfg.get('waterMinutes');
  const waterWithHour = hourly && water && wm === 60;
  const celebrateOn = cfg.get('confetti') !== false;

  const home = isHome();
  const events = [];
  if (home) {
    // home: no work hours — toasts follow the time actually worked (a 3-hour break brings none)
    const worked = (hourly || water || celebrateOn) ? todayWorkday().total : 0;
    if (hourly) {
      const done = Math.min(total, Math.floor(worked / 60));
      for (let h = 1; h <= done; h++) events.push({ id: `a${h}`, t: m, h, kind: h >= total ? 'end' : 'hour' });
    } else if (celebrateOn && worked >= total * 60) {
      events.push({ id: `a${total}`, t: m, h: total, kind: 'end' }); // the end of the day still comes, with its confetti
    }
    if (water && !waterWithHour) {
      const cups = Math.min(30, Math.floor(worked / Math.max(15, wm)));
      for (let n = 1; n <= cups; n++) events.push({ id: `aw${n}`, t: m, kind: 'water' });
    }
  } else {
    if (hourly) for (let t = ws + 60; t <= we; t += 60) events.push({ id: `h${t}`, t, h: Math.round((t - ws) / 60), kind: t >= we ? 'end' : 'hour' });
    else if (celebrateOn) events.push({ id: `h${we}`, t: we, h: total, kind: 'end' }); // the end of the day still comes, with its confetti
    if (water && !waterWithHour) for (let t = ws + wm; t < we; t += wm) events.push({ id: `w${t}`, t, kind: 'water' });
  }
  // due = time passed (shown up to 45 min late, e.g. after a break) and not shown yet
  const due = events.filter((e) => m >= e.t && m < e.t + 45 && !activity.wasNotified(key, e.id)).sort((a, b) => a.t - b.t);
  if (!due.length) return;
  // wait while the person is away — the reminder shows when they're back
  if (screenLocked || powerMonitor.getSystemIdleTime() >= cfg.get('breakMinutes') * 60) return;
  for (const e of due) activity.setNotified(key, e.id);
  const e = due[due.length - 1];
  const dv = dayView(key);
  const goal = cfg.get('waterGoal');
  let payload;
  if (e.kind === 'end') {
    const st = stats(dv.line, cfg.get('breakMinutes'));
    payload = {
      kind: 'end', title: home ? `השלמת ${total} שעות עבודה 🎉` : 'סיימת את יום העבודה 🎉',
      body: `${cfg.get('trackEnabled') ? `${fmtH(st.active)} שעות פעילות · ` : ''}${dv.water} כוסות מים`,
      water: false,
    };
  } else if (e.kind === 'hour') {
    const { h } = e;
    payload = {
      kind: 'hour', title: home ? `עבדת ${h} ${h === 1 ? 'שעה' : 'שעות'} מתוך ${total}` : `שעה ${h} מתוך ${total} הושלמה`,
      body: `${Math.round((h / total) * 100)}% ${home ? 'מהיעד' : 'מהיום'} · נשארו ${total - h} שעות`,
      water: waterWithHour, waterText: `💧 זמן לכוס מים · ${dv.water}/${goal} היום`,
    };
  } else {
    payload = { kind: 'water', title: 'זמן לכוס מים 💧', body: `${dv.water}/${goal} כוסות היום`, water: true };
  }
  showToast(payload);
  // the day is done (end of work hours, or the daily goal at home) — once a day, like the toast itself
  if (e.kind === 'end' && cfg.get('confetti') !== false) celebrate();
}

function deleteItem({ vault, id }) {
  const v = requireVault(vault);
  const now = Date.now();
  v.data.items = v.data.items.map((x) => (x.id === id ? { id, deleted: true, updatedAt: now } : x));
  queueSave(vault);
}

function reorder({ entries }) {
  if (!Array.isArray(entries)) throw new VaultError('BAD_INPUT');
  const now = Date.now();
  const touched = new Set();
  for (const e of entries.slice(0, 2000)) {
    const v = vaults[e.vault];
    if (!v || !v.unlocked) continue;
    const list = e.kind === 'tabs' ? v.data.tabs : v.data.items;
    const x = list.find((y) => y.id === e.id && !y.deleted);
    if (!x || x.order === e.order) continue;
    x.order = Number(e.order) || 0;
    x.updatedAt = now;
    touched.add(e.vault);
  }
  for (const name of touched) queueSave(name);
}

function saveLauncher({ launcher: l }) {
  const v = requireVault('personal');
  if (!l || typeof l !== 'object' || !LAUNCH_TYPES.has(l.type)) throw new VaultError('BAD_INPUT');
  const now = Date.now();
  const id = typeof l.id === 'string' && l.id ? l.id.slice(0, 64) : uid();
  const key = KEY_RE.test(l.key || '') ? l.key : '';
  const clean = {
    id,
    key,
    title: str(l.title, 40).trim() || 'כפתור',
    icon: /^[a-z]{1,24}$/.test(l.icon || '') ? l.icon : 'bolt',
    color: COLORS.has(l.color) ? l.color : 'purple',
    type: l.type,
    url: str(l.url, 2000).trim(),
    profile: str(l.profile, 64),
    target: str(l.target, 1000),
    itemId: str(l.itemId, 64),
    fieldId: str(l.fieldId, 64),
    updatedAt: now,
  };
  const list = v.data.launchers;
  if (key) {
    for (const o of list) if (!o.deleted && o.id !== id && o.key === key) { o.key = ''; o.updatedAt = now; }
  }
  const idx = list.findIndex((x) => x.id === id);
  clean.order = idx >= 0 && !list[idx].deleted ? list[idx].order : nextOrder(list.filter((x) => !x.deleted));
  if (idx >= 0) list[idx] = clean; else list.push(clean);
  queueSave('personal');
  return { id };
}

function deleteLauncher({ id }) {
  const v = requireVault('personal');
  const now = Date.now();
  v.data.launchers = v.data.launchers.map((x) => (x.id === id ? { id, deleted: true, updatedAt: now } : x));
  queueSave('personal');
}

function findField(itemId, fieldId) {
  for (const name of ['personal', 'team']) {
    const v = vaults[name];
    if (!v || !v.unlocked) continue;
    const it = v.data.items.find((i) => i.id === itemId && !i.deleted);
    if (!it) continue;
    const f = (it.fields || []).find((x) => x.id === fieldId) || (it.fields || [])[0];
    if (f) return f;
  }
  return null;
}

async function runLauncher({ id }) {
  const v = requireVault('personal');
  const l = v.data.launchers.find((x) => x.id === id && !x.deleted);
  if (!l) throw new VaultError('NOT_FOUND');
  try {
    if (l.type === 'web') { await launcher.openWeb(l.url, l.profile); return { done: 'opened' }; }
    if (l.type === 'app') { const r = await launcher.openApp(l); return { done: r.fallback ? 'fallback' : 'opened' }; }
    if (l.type === 'path') { await launcher.openPath(l.target); return { done: 'opened' }; }
    if (l.type === 'block') { blockToggleWithToast(l.target || ''); return { done: 'block' }; }
    const f = findField(l.itemId, l.fieldId);
    if (!f) throw new VaultError('NOT_FOUND');
    copyText(f.value, f.kind === 'secret');
    return { done: 'copied', secret: f.kind === 'secret' };
  } catch (e) {
    throw new VaultError(e.code || 'LAUNCH_FAILED', e.message);
  }
}

function copyText(text, secret) {
  const value = String(text == null ? '' : text);
  clipboard.writeText(value);
  if (clipTimer) clearTimeout(clipTimer);
  clipTimer = null;
  if (secret) {
    clipTimer = setTimeout(() => {
      if (clipboard.readText() === value) clipboard.clear();
      clipTimer = null;
    }, 30000);
  }
}

function openExternal(url) {
  const u = String(url || '');
  if (!/^(https?:\/\/|mailto:|tel:)/i.test(u)) throw new VaultError('BAD_INPUT');
  return shell.openExternal(u);
}

// ───────────────────────── IPC ─────────────────────────
function handle(channel, fn) {
  ipcMain.handle(channel, async (e, arg) => {
    const ok = [sidebar, tracker, journalWin, searchWin, keysWin, quickWin, toastWin].some((w) => w && !w.isDestroyed() && w.webContents === e.sender);
    if (!ok) return { ok: false, code: 'FORBIDDEN' };
    try {
      const r = await fn(arg || {}, e);
      return { ok: true, ...(r || {}) };
    } catch (err) {
      return { ok: false, code: err.code || 'ERROR', message: err.message };
    }
  });
}

function registerIpc() {
  handle('state:get', () => ({ state: publicState() }));

  handle('ui:expand', ({ focus }, e) => setExpanded(true, { explicit: true, focus: !!focus }, drawerBySender(e.sender).kind));
  handle('ui:collapse', (_a, e) => { const d = drawerBySender(e.sender); d.st.explicitOpen = false; setExpanded(false, {}, d.kind); });
  handle('ui:pin', ({ pinned }, e) => { drawerBySender(e.sender).st.pinned = !!pinned; broadcast(); });
  handle('ui:hold', ({ hold }, e) => { drawerBySender(e.sender).st.hold = !!hold; });

  handle('vault:suggestFolders', () => ({ folders: suggestFolders() }));
  handle('vault:pickFolder', async (_a, e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    state.hold = true;
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], title: 'בחירת תיקייה' });
    return { path: r.canceled ? null : r.filePaths[0] };
  });
  handle('vault:pickFile', async (_a, e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    state.hold = true;
    const r = await dialog.showOpenDialog(win, {
      properties: ['openFile'],
      title: 'בחירת קובץ סרגל',
      filters: [{ name: 'Sargel', extensions: ['sargel'] }],
    });
    return { path: r.canceled ? null : r.filePaths[0] };
  });
  handle('vault:create', async ({ which, folder, password, remember }) => {
    if (which !== 'personal' && which !== 'team') throw new VaultError('BAD_INPUT');
    if (which === 'team') requireVault('personal');
    await createVault(which, folder, password, !!remember);
  });
  handle('vault:open', async ({ which, file, password, remember }) => {
    if (which !== 'personal' && which !== 'team') throw new VaultError('BAD_INPUT');
    if (which === 'team') requireVault('personal');
    await openVault(which, file, password, !!remember);
  });
  handle('vault:unlock', async ({ password }) => {
    await unlockPersonal(password);
    if (noPasswordOn()) { try { rememberPassword(password); } catch { /* keeps asking */ } }
  });
  handle('vault:unlockTeam', async ({ password, remember }) => {
    requireVault('personal');
    const file = cfg.get('teamPath');
    if (!file) throw new VaultError('NOT_FOUND');
    await openVault('team', file, password, !!remember);
  });
  handle('vault:lock', () => lockAll());
  handle('security:noPassword', async ({ on, password }) => {
    if (on) {
      const v = requireVault('personal');
      if (!v.checkPassword(password)) throw new VaultError('WRONG_PASSWORD');
      rememberPassword(password);
      cfg.set({ noPassword: true });
    } else {
      forgetPassword();
      cfg.set({ noPassword: false });
    }
    broadcast();
  });
  handle('vault:disconnect', async ({ which }) => {
    if (which !== 'personal' && which !== 'team') throw new VaultError('BAD_INPUT');
    const v = vaults[which];
    if (which === 'team' && vaults.personal?.unlocked) await setRememberedTeamPassword(null);
    if (v) { v.lock(); unwatch(v.filePath); }
    vaults[which] = null;
    if (which === 'personal') {
      if (vaults.team) { vaults.team.lock(); unwatch(vaults.team.filePath); vaults.team = null; }
      cfg.set({ personalPath: null, teamPath: null, noPassword: false });
      forgetPassword();
    } else {
      cfg.set({ teamPath: null });
    }
    broadcast();
  });
  handle('vault:changePassword', async ({ which, current, next }) => {
    const v = requireVault(which);
    if (!v.checkPassword(current)) throw new VaultError('WRONG_PASSWORD');
    checkNewPassword(next);
    await (saveChain = saveChain.then(() => v.changePassword(next)));
    if (which === 'team' && vaults.personal?.data?.settings?.teamPassword) await setRememberedTeamPassword(next);
    if (which === 'personal' && noPasswordOn()) { try { rememberPassword(next); } catch { /* asks next time */ } }
    broadcast();
  });
  handle('vault:backup', async ({ which }, e) => {
    const v = requireVault(which);
    const win = BrowserWindow.fromWebContents(e.sender);
    state.hold = true;
    const day = new Date().toISOString().slice(0, 10);
    const r = await dialog.showSaveDialog(win, {
      title: 'שמירת גיבוי',
      defaultPath: path.join(app.getPath('documents'), `${path.basename(v.filePath, '.sargel')}-${day}.sargel`),
      filters: [{ name: 'Sargel', extensions: ['sargel'] }],
    });
    if (r.canceled || !r.filePath) return { saved: false };
    fs.copyFileSync(v.filePath, r.filePath);
    return { saved: true };
  });
  handle('vault:reveal', ({ which }) => {
    const p = cfg.get(`${which}Path`);
    if (p) shell.showItemInFolder(p);
  });

  handle('data:saveTab', (a) => saveTab(a));
  handle('data:deleteTab', (a) => deleteTab(a));
  handle('data:saveItem', (a) => saveItem(a));
  handle('data:deleteItem', (a) => deleteItem(a));
  handle('data:toggleDone', (a) => toggleDone(a));
  handle('notes:save', (a) => saveNote(a));
  handle('notes:delete', (a) => deleteNote(a));
  handle('quick:hide', () => hideQuick());
  handle('quick:show', () => showQuick());

  handle('j:save', (a) => jSave(a));
  handle('j:delete', (a) => jDelete(a));
  handle('j:readToday', (a) => readToday(a));
  handle('j:unreadToday', () => unreadToday());
  handle('ui:switch', ({ to }) => {
    if (!['sidebar', 'tracker', 'journal'].includes(to)) throw new VaultError('BAD_INPUT');
    setExpanded(true, { explicit: true, focus: true }, to);
  });
  handle('ui:openSidebar', () => setExpanded(true, { explicit: true, focus: true }, 'sidebar'));
  handle('trk:start', (a) => startBlock(a));
  handle('trk:pause', () => pauseBlock());
  handle('trk:resume', () => resumeBlock());
  handle('trk:stop', () => stopBlock());
  handle('trk:addBlock', (a) => addBlock(a));
  handle('trk:renameBlock', (a) => renameBlock(a));
  handle('trk:blockDone', (a) => setBlockDone(a));
  handle('trk:deleteBlock', (a) => deleteBlock(a));
  handle('trk:addSub', (a) => addSub(a));
  handle('trk:toggleSub', (a) => toggleSub(a));
  handle('trk:deleteSub', (a) => deleteSub(a));
  handle('trk:checkAdd', (a) => addCheck(a));
  handle('trk:checkToggle', (a) => toggleCheck(a));
  handle('trk:checkDelete', (a) => deleteCheck(a));
  handle('trk:jobSave', (a) => saveJob(a));
  handle('trk:jobDelete', (a) => deleteJob(a));

  handle('activity:get', ({ weekOffset }) => ({ summary: activitySummary({ weekOffset }) }));
  handle('activity:today', () => {
    const wd = activity ? todayWorkday() : { total: 0 };
    return { worked: wd.total, target: dayTarget() };
  });
  handle('activity:day', (a) => dayForEdit(a));
  handle('activity:fix', (a) => saveDayFix(a));
  handle('activity:unfix', (a) => clearDayFix(a));
  handle('notes:reorder', (a) => reorderNotes(a));
  handle('agenda:save', (a) => { const r = saveAgenda(a || {}); broadcast(); return r; });
  handle('agenda:add', (a) => { const r = addAgenda(a || {}); broadcast(); return r; });
  handle('agenda:delete', (a) => { deleteAgenda(a || {}); broadcast(); });
  handle('agenda:reorder', (a) => { reorderAgenda(a || {}); broadcast(); });
  handle('agenda:ocr', (a) => readScreenshot(a || {}));
  handle('activity:water', ({ delta }) => {
    const n = activity.addWater(dateKey(), delta > 0 ? 1 : -1);
    activity.save();
    syncActivityToVault();
    return { water: n };
  });
  handle('activity:clear', () => {
    activity.clear();
    activity.save();
    const v = vaults.personal;
    if (v && v.unlocked) {
      const now = Date.now();
      v.data.days = v.data.days.map((d) => ({ id: d.id, deleted: true, updatedAt: now }));
      queueSave('personal');
    }
  });
  handle('toast:water', () => {
    activity.addWater(dateKey(), 1);
    activity.save();
    syncActivityToVault();
    if (toastWin) toastWin.hide();
    broadcast();
  });
  handle('toast:close', () => { if (toastWin) toastWin.hide(); });
  handle('away:answer', ({ kind, away }) => {
    if (toastWin) toastWin.hide();
    if (kind === 'break' || !away || !/^\d{4}-\d{2}-\d{2}$/.test(away.date || '')) return;
    const from = Math.round(clamp(away.from, 0, 1439));
    const to = Math.round(clamp(away.to, from + 1, from + 6 * 60));
    saveMeet({ date: away.date, from, to, kind });
    broadcast();
  });
  handle('meets:delete', (a) => { deleteMeet(a); broadcast(); });
  handle('meets:save', (a) => { saveMeets(a || {}); broadcast(); });
  handle('update:install', () => {
    if (!updateInfo || !updateInfo.ready || !autoUpdaterRef) throw new VaultError('BAD_INPUT');
    quitting = true;
    autoUpdaterRef.quitAndInstall(true, true);
  });
  handle('update:download', () => {
    if (!updateInfo || !updateInfo.url) throw new VaultError('BAD_INPUT');
    return shell.openExternal(updateInfo.url);
  });
  handle('report:summary', ({ month }) => {
    const d = monthData(month);
    return { summary: report.summarize(d.days, d.target), title: report.monthTitle(month) };
  });
  handle('report:save', async ({ month }, e) => {
    const d = monthData(month);
    const win = BrowserWindow.fromWebContents(e.sender);
    state.hold = true;
    const r = await dialog.showSaveDialog(win, {
      title: 'שמירת דוח שעות',
      defaultPath: path.join(app.getPath('documents'), `שעות ${report.monthTitle(month)}.xlsx`),
      filters: [{ name: 'Excel', extensions: ['xlsx'] }],
    });
    if (r.canceled || !r.filePath) return { saved: false };
    fs.writeFileSync(r.filePath, xlsx.build(report.sheets(d)));
    shell.openPath(r.filePath);
    return { saved: true };
  });
  handle('confetti:show', () => celebrate());
  handle('toast:test', ({ kind }) => {
    if (kind === 'water') showToast({ kind: 'water', title: 'זמן לכוס מים 💧', body: 'כך תיראה התזכורת', water: true });
    else {
      const total = Math.max(1, Math.round(dayTarget() / 60));
      const pct = Math.round((3 / total) * 100);
      showToast(isHome()
        ? { kind: 'hour', title: `עבדת 3 שעות מתוך ${total}`, body: `${pct}% מהיעד · נשארו ${total - 3} שעות`, water: !!cfg.get('waterReminder'), waterText: '💧 זמן לכוס מים' }
        : { kind: 'hour', title: `שעה 3 מתוך ${total} הושלמה`, body: `${pct}% מהיום · נשארו ${total - 3} שעות`, water: !!cfg.get('waterReminder'), waterText: '💧 זמן לכוס מים' });
    }
  });
  handle('data:reorder', (a) => reorder(a));

  handle('launch:save', (a) => saveLauncher(a));
  handle('launch:delete', (a) => deleteLauncher(a));
  handle('launch:run', (a) => runLauncher(a));
  handle('launch:chromeProfiles', () => ({ profiles: launcher.chromeProfiles() }));
  handle('launch:apps', async () => ({ apps: await launcher.listApps() }));
  handle('launch:pickPath', async ({ kind }, e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    state.hold = true;
    const r = await dialog.showOpenDialog(win, {
      properties: [kind === 'folder' ? 'openDirectory' : 'openFile'],
      title: kind === 'folder' ? 'בחירת תיקייה' : 'בחירת קובץ או תוכנה',
    });
    return { path: r.canceled ? null : r.filePaths[0] };
  });
  handle('keys:show', () => showKeys());
  handle('keys:hide', () => hideKeys());
  handle('keys:openEditor', ({ key }) => {
    hideKeys();
    setExpanded(true, { explicit: true, focus: true });
    sidebar.webContents.send('ui:editLauncher', { key: KEY_RE.test(key || '') ? key : '' });
  });

  handle('clip:copy', ({ text, secret }) => copyText(text, !!secret));
  handle('shell:open', ({ url }) => openExternal(url));

  handle('config:set', ({ patch }) => applyConfig(patch || {}));
  handle('config:reset', () => applyConfig({ ...DEFAULTS, personalPath: undefined, teamPath: undefined }));

  handle('search:hide', () => hideSearch());
  handle('search:show', () => showSearch());
  handle('app:quit', () => { quitting = true; app.quit(); });
}

// ───────────────────────── auto lock & updates ─────────────────────────
function autoLockCheck() {
  const mins = Number(cfg.get('autoLockMinutes')) || 0;
  if (!mins) return;
  const anyOpen = ['personal', 'team'].some((n) => vaults[n] && vaults[n].unlocked);
  if (anyOpen && !noPasswordOn() && powerMonitor.getSystemIdleTime() >= mins * 60) lockAll();
}

/*
 * New version: a small tag in the sidebar header.
 * Windows updates itself (electron-updater) — the tag says it is ready and installs on the next quit.
 * The Mac app is not signed, so it cannot update itself — the tag links straight to the right .dmg.
 */
let updateInfo = null; // { version, url (Mac .dmg), ready (Windows: downloaded) }
let autoUpdaterRef = null;
/** '0.1.12' newer than '0.1.11' / '0.1.11-beta.2' */
function isNewer(a, b) {
  const parse = (x) => { const [core, pre] = String(x).split('-'); return { n: core.split('.').map(Number), pre: !!pre }; };
  const A = parse(a);
  const B = parse(b);
  for (let i = 0; i < 3; i++) if ((A.n[i] || 0) !== (B.n[i] || 0)) return (A.n[i] || 0) > (B.n[i] || 0);
  return !A.pre && B.pre;
}
async function checkLatest() {
  try {
    const res = await net.fetch('https://api.github.com/repos/mariaclickin/sargel/releases/latest', {
      headers: { 'User-Agent': 'Sargel', Accept: 'application/vnd.github+json' },
    });
    if (!res.ok) return;
    const j = await res.json();
    const version = String(j.tag_name || '').replace(/^v/, '');
    if (!version || !isNewer(version, app.getVersion())) return;
    const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
    const dmg = (j.assets || []).find((a) => a.name && a.name.endsWith(`mac-${arch}.dmg`));
    updateInfo = { version, url: isMac && dmg ? dmg.browser_download_url : null, ready: !!(updateInfo && updateInfo.ready && updateInfo.version === version) };
    broadcast();
  } catch { /* offline — try again later */ }
}

function checkUpdates() {
  if (!app.isPackaged) return;
  checkLatest();
  setInterval(checkLatest, 6 * 60 * 60 * 1000);
  try {
    const { autoUpdater } = require('electron-updater');
    autoUpdaterRef = autoUpdater;
    if (isMac) autoUpdater.autoDownload = false; // an unsigned Mac app can't install it — the tag links to the .dmg instead
    autoUpdater.on('update-downloaded', (info) => {
      updateInfo = { version: (info && info.version) || (updateInfo && updateInfo.version) || '', url: null, ready: true };
      broadcast();
    });
    autoUpdater.checkForUpdates().catch(() => {});
    setInterval(() => autoUpdater.checkForUpdates().catch(() => {}), 6 * 60 * 60 * 1000);
  } catch { /* no updater in dev */ }
}

// ───────────────────────── boot ─────────────────────────
async function boot() {
  if (isMac && app.dock) app.dock.hide();
  cfg = new Config(path.join(app.getPath('userData'), 'config.json'));
  nativeTheme.themeSource = cfg.get('theme') || 'system';

  if (cfg.get('personalPath')) { vaults.personal = new Vault(cfg.get('personalPath')); watch('personal'); }
  if (cfg.get('teamPath')) { vaults.team = new Vault(cfg.get('teamPath')); watch('team'); }

  registerIpc();
  createSidebar();
  createTracker();
  createJournal();
  createSearch();
  createKeys();
  createQuick();
  createToast();
  createTray();
  registerHotkey();
  applyLogin();

  activity = new Activity(path.join(app.getPath('userData'), 'activity.json'));
  prevAlive = activity.s.lastAlive || 0;
  sidebar.on('session-end', () => { pauseBlockNow(); activity.save(); }); // Windows shutdown / sign-out
  setInterval(tick, 80);
  setInterval(autoLockCheck, 15000);
  setInterval(() => { activityTick(); remindersTick(); }, 30000);
  setInterval(() => activity.save(), 5 * 60 * 1000);
  setInterval(syncActivityToVault, 10 * 60 * 1000);
  activityTick();
  powerMonitor.on('lock-screen', () => { screenLocked = true; activityTick(); autoLock(); });
  powerMonitor.on('unlock-screen', () => { screenLocked = false; });
  powerMonitor.on('suspend', () => { activityTick(); activity.save(); pauseBlockNow(); autoLock(); });
  screen.on('display-metrics-changed', reposition);
  screen.on('display-added', reposition);
  screen.on('display-removed', reposition);

  checkUpdates();
  autoUnlock();

  if (process.env.SARGEL_SHOTS) {
    // development only: scripted screenshots of every screen
    require('./devshots')({
      app, state, tstate, jstate, tracker: () => tracker, journal: () => journalWin, vaults, setExpanded, trk: { startBlock, toggleSub, addSub, blockToggleWithToast, saveLauncher, runLauncher }, createVault, openVault, unlockPersonal, lockAll, showSearch, showKeys, broadcast,
      sidebar: () => sidebar, search: () => searchWin, keys: () => keysWin,
      quick: () => quickWin, toastWin: () => toastWin, showQuick, showToast, activity: () => activity, activitySummary, cfg: () => cfg, celebrate, confettiWin: () => confettiWin, autoUnlock, rememberedPassword, autoLock,
      setUpdate: (u) => { updateInfo = u; broadcast(); }, checkReturnAt: (prev) => { lastActiveAt = prev; checkReturn(); }, monthData, isNewer, carryAgenda,
    });
  }
}
