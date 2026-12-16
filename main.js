// Main process.
//
// Each browser window is a pair:
//   - ui:   a visible window with the toolbar and the CRT canvas
//   - page: a hidden offscreen window that actually loads the site at a fixed 4:3 size
//
// The page's painted frames are sent to the ui, which draws them through the CRT
// shader. Mouse and keyboard input on the canvas is mapped back through the screen
// curvature and injected into the page with sendInputEvent.
//
// Links that open a new tab or window (target=_blank, window.open, Cmd/middle-click)
// get a new CRT browser window of their own. Sized script popups (sign-in, payment)
// open as plain windows instead, because they need window.opener and Electron can't
// render an opener-linked popup offscreen.

const { app, BrowserWindow, Menu, ipcMain, session, dialog, clipboard, nativeTheme } = require('electron');
const path = require('path');
const { pathToFileURL } = require('url');
const fs = require('fs');

// ---- Startup diagnostics -----------------------------------------------------
// Errors in the main process are written to startup-error.log next to this file
// (when running from source) and shown in a dialog, instead of failing silently.
const ERROR_LOG = path.join(__dirname, 'startup-error.log');
try { fs.rmSync(ERROR_LOG, { force: true }); } catch (_) {} // fresh log each launch
function reportError(where, err) {
  const text = `[${new Date().toISOString()}] ${where}: ${(err && err.stack) || err}\n`;
  console.error(text);
  if (!app.isPackaged) { try { fs.appendFileSync(ERROR_LOG, text); } catch (_) {} }
  return text;
}
process.on('uncaughtException', (err) => {
  const text = reportError('uncaughtException', err);
  if (app.isReady()) dialog.showErrorBox('CRT Browser error', text);
});
process.on('unhandledRejection', (err) => {
  // Harmless: a script injection raced a page that navigated away.
  if (/Render frame was disposed/.test(String(err && err.message))) return;
  reportError('unhandledRejection', err);
});

// The ad blocker is optional: if its package is missing (e.g. `npm install` wasn't
// run), the browser still starts and the shield explains what's wrong.
let Blocker = null;
let blockerLoadError = null;
try {
  ({ Blocker } = require('./blocker'));
} catch (err) {
  blockerLoadError = /Cannot find module/.test(err.message)
    ? 'Ad blocker package not installed. Run `npm install` in the project folder.'
    : String(err.message);
  reportError('loading ad blocker', err);
}

// The built-in start page: play a video file or a live camera input.
const HOME_URL = pathToFileURL(path.join(__dirname, 'home', 'index.html')).href;
const FRAME_RATE = 60;
const PARTITION = 'persist:crt-browser';
const isMac = process.platform === 'darwin';

// Clicks inside cross-site iframes (cookie banners, embedded players, CAPTCHAs,
// "Sign in with…" buttons) never arrive in offscreen-rendered pages while each site
// runs in its own process. Keeping iframes in their page's process fixes input, at
// the cost of Chromium's site-isolation hardening against cross-site data leaks.
app.commandLine.appendSwitch('disable-site-isolation-trials');

const PAGE_PREFS = {
  offscreen: true,
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  preload: path.join(__dirname, 'page-preload.js'), // in-page <select> dropdowns + home page API
  nodeIntegrationInSubFrames: true, // run that preload in iframes too (Node stays off; it's sandboxed)
};

const isHome = (url) => typeof url === 'string' && url.split(/[?#]/)[0] === HOME_URL;

const VIDEO_EXTENSIONS = ['mp4', 'm4v', 'mov', 'webm', 'mkv', 'ogv', 'ogg', 'avi',
                          'mp3', 'm4a', 'aac', 'wav', 'flac', 'opus'];

const browsers = new Set();
let blocker = null;

function alive(win) { return win && !win.isDestroyed(); }

function normalizeUrl(input) {
  const text = String(input || '').trim();
  if (!text) return HOME_URL;
  if (/^[a-z][a-z0-9+.-]*:/i.test(text)) return text;               // has a scheme
  if (/^[^\s]+\.[^\s]{2,}$/.test(text) || text.startsWith('localhost')) return 'https://' + text;
  return 'https://duckduckgo.com/?q=' + encodeURIComponent(text); // treat as a search
}

function browserForUi(webContents) {
  for (const b of browsers) if (alive(b.ui) && b.ui.webContents === webContents) return b;
  return null;
}
function browserForPageId(id) {
  for (const b of browsers) if (alive(b.page) && b.page.webContents.id === id) return b;
  return null;
}
function focusedBrowser() {
  const win = BrowserWindow.getFocusedWindow();
  for (const b of browsers) if (b.ui === win) return b;
  return null;
}

// ---- New tabs / windows / popups ---------------------------------------------

function handleWindowOpen(webContents, opener) {
  webContents.setWindowOpenHandler(({ url, disposition, referrer, postBody }) => {
    if (disposition === 'new-window') {
      // window.open(url, name, 'width=…') — almost always a sign-in / payment / share
      // popup that talks back to its opener. Show it as a normal window so that works.
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          show: true,
          autoHideMenuBar: true,
          backgroundColor: '#ffffff',
          webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
        },
      };
    }
    if (disposition === 'foreground-tab' || disposition === 'background-tab') {
      const loadOptions = {};
      if (referrer && referrer.url) loadOptions.httpReferrer = referrer;
      if (postBody) {
        loadOptions.postData = postBody.data;
        loadOptions.extraHeaders = `Content-Type: ${postBody.contentType}`;
      }
      new Browser({ url, loadOptions, opener, background: disposition === 'background-tab' });
    }
    return { action: 'deny' };
  });
  // Plain popups get the same treatment for anything they open.
  webContents.on('did-create-window', (child) => handleWindowOpen(child.webContents, opener));
}

// ---- One browser window ------------------------------------------------------

class Browser {
  constructor({ url, loadOptions, background = false, opener = null }) {
    this.pageSize = { width: 1024, height: 768 };
    this.pageZoom = 1;
    this.crtFullscreen = false;
    this.pageInHtmlFullscreen = false;
    this.closing = false;
    browsers.add(this);

    // Cascade new windows from the one that opened them.
    const bounds = opener && alive(opener.ui) && !opener.ui.isFullScreen() ? opener.ui.getBounds() : null;
    this.ui = new BrowserWindow({
      width: bounds ? bounds.width : 1100,
      height: bounds ? bounds.height : 900,
      ...(bounds ? { x: bounds.x + 28, y: bounds.y + 28 } : {}),
      minWidth: 480,
      minHeight: 400,
      show: false,
      backgroundColor: '#161616',
      title: 'CRT Browser',
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    this.ui.loadFile(path.join(__dirname, 'renderer', 'index.html'));
    this.ui.once('ready-to-show', () => (background ? this.ui.showInactive() : this.ui.show()));

    // Green button / OS fullscreen also switches to CRT fullscreen (chrome hidden).
    this.ui.on('enter-full-screen', () => { if (!this.crtFullscreen) this.setCrtFullscreen(true); });
    this.ui.on('leave-full-screen', () => { if (this.crtFullscreen) this.setCrtFullscreen(false); });
    // The page lives in a hidden window, so it never has focus on its own. Mirror the
    // UI window's focus onto it so focus/blur events and document.hasFocus() work.
    this.ui.on('focus', () => this.setPageFocus(true));
    this.ui.on('blur', () => this.setPageFocus(false));
    this.ui.webContents.on('did-finish-load', () => {
      this.sendNavState();
      this.sendBlockerState();
      if (alive(this.page)) this.page.webContents.invalidate(); // send a fresh frame
    });
    this.ui.on('closed', () => this.destroy());

    this.page = new BrowserWindow({
      show: false,
      width: this.pageSize.width,
      height: this.pageSize.height,
      useContentSize: true,
      fullscreenable: false,
      webPreferences: { ...PAGE_PREFS, partition: PARTITION },
    });
    this.wirePage();
    this.page.webContents.loadURL(url || HOME_URL, loadOptions).catch(() => {}); // failures handled in did-fail-load
  }

  send(channel, payload) {
    if (alive(this.ui)) this.ui.webContents.send(channel, payload);
  }

  wirePage() {
    const page = this.page;
    const wc = page.webContents;
    const pageId = wc.id;
    wc.setFrameRate(FRAME_RATE);
    try {
      wc.debugger.attach('1.3');
      this.setPageFocus(alive(this.ui) && this.ui.isFocused());
    } catch (err) {
      reportError('attaching focus emulation', err);
    }

    // Ship every painted frame to the UI window as raw BGRA pixels.
    wc.on('paint', (_event, _dirty, image) => {
      if (!alive(this.ui)) return;
      const { width, height } = image.getSize();
      if (!width || !height) return;
      const [pageWidth, pageHeight] = page.getContentSize();
      this.ui.webContents.send('frame', { width, height, pageWidth, pageHeight, data: image.toBitmap() });
    });

    wc.on('cursor-changed', (_event, type) => this.send('cursor', type));
    // Right-click: Electron shows no menu by default, so build one (as a native menu
    // at the cursor, over the CRT window).
    wc.on('context-menu', (_event, params) => this.showContextMenu(params));

    handleWindowOpen(wc, this);

    // HTML fullscreen (e.g. a video's fullscreen button): fill the CRT, take the
    // window fullscreen, and keep the page itself at its normal 4:3 resolution.
    wc.on('enter-html-full-screen', () => {
      this.pageInHtmlFullscreen = true;
      setImmediate(() => this.enforcePageSize());
      this.setCrtFullscreen(true);
    });
    wc.on('leave-html-full-screen', () => {
      this.pageInHtmlFullscreen = false;
      setImmediate(() => this.enforcePageSize());
      this.setCrtFullscreen(false);
    });
    page.on('resize', () => setImmediate(() => this.enforcePageSize()));

    for (const ev of ['did-navigate', 'did-navigate-in-page', 'page-title-updated',
                      'did-start-loading', 'did-stop-loading']) {
      wc.on(ev, () => this.sendNavState());
    }
    wc.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument && blocker) blocker.resetCount(pageId);
    });
    wc.on('did-navigate', () => this.sendBlockerState());
    wc.on('did-finish-load', () => wc.setZoomFactor(this.pageZoom));
    wc.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
      if (isMainFrame && code !== -3) { // -3 = aborted, ignore
        const html = `<body style="background:#111;color:#ccc;font:20px sans-serif;padding:40px">
          <h1>Can't load this page</h1><p>${desc} (${code})</p><p>${url}</p></body>`;
        wc.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html)).catch(() => {});
      }
    });

    // The page called window.close(): close the whole browser window.
    page.on('closed', () => {
      if (blocker) blocker.forget(pageId);
      if (!this.closing && alive(this.ui)) this.ui.close();
    });
  }

  showContextMenu(p) {
    if (!alive(this.page) || !alive(this.ui)) return;
    const wc = this.page.webContents;
    const items = [];
    const sep = () => { if (items.length && items[items.length - 1].type !== 'separator') items.push({ type: 'separator' }); };
    const open = (url, background) => new Browser({ url, opener: this, background });
    const isWeb = (url) => /^(https?|file):/i.test(url || '');
    const short = (t) => (t.length > 30 ? t.slice(0, 29).trim() + '…' : t);
    const f = p.editFlags || {};

    // Spelling suggestions.
    if (p.misspelledWord) {
      const sugg = (p.dictionarySuggestions || []).slice(0, 5);
      for (const word of sugg) items.push({ label: word, click: () => wc.replaceMisspelling(word) });
      if (!sugg.length) items.push({ label: 'No guesses found', enabled: false });
      items.push({ label: 'Add to Dictionary', click: () => wc.session.addWordToSpellCheckerDictionary(p.misspelledWord) });
      sep();
    }

    if (p.linkURL) {
      items.push(
        { label: 'Open Link in New Window', enabled: isWeb(p.linkURL), click: () => open(p.linkURL) },
        { label: 'Open Link in Background Window', enabled: isWeb(p.linkURL), click: () => open(p.linkURL, true) },
        { label: 'Copy Link Address', click: () => clipboard.writeText(p.linkURL) },
      );
      sep();
    }

    if (p.mediaType === 'image' && p.srcURL) {
      items.push(
        { label: 'Open Image in New Window', enabled: isWeb(p.srcURL), click: () => open(p.srcURL) },
        { label: 'Save Image As…', click: () => wc.downloadURL(p.srcURL) },
        { label: 'Copy Image', click: () => wc.copyImageAt(p.x, p.y) },
        { label: 'Copy Image Address', click: () => clipboard.writeText(p.srcURL) },
      );
      sep();
    }

    if (p.mediaType === 'video' || p.mediaType === 'audio') {
      const m = p.mediaFlags || {};
      // Act on the media element under the cursor.
      const media = (js) => wc.executeJavaScript(`(() => { const el = document.elementFromPoint(${p.x}, ${p.y});
        const m = el && (el.closest('video,audio') || el.querySelector('video,audio')); if (m) { ${js} } })()`, true).catch(() => {});
      items.push(
        { label: m.isPaused ? 'Play' : 'Pause', click: () => media('m.paused ? m.play() : m.pause();') },
        { label: 'Mute', type: 'checkbox', checked: !!m.isMuted, click: () => media('m.muted = !m.muted;') },
        { label: 'Loop', type: 'checkbox', checked: !!m.isLooping, click: () => media('m.loop = !m.loop;') },
        { label: 'Show Controls', type: 'checkbox', checked: !!m.isControlsVisible, click: () => media('m.controls = !m.controls;') },
      );
      if (p.mediaType === 'video') items.push({ label: 'Full Screen', click: () => media('m.requestFullscreen();') });
      if (isWeb(p.srcURL)) {
        const kind = p.mediaType === 'video' ? 'Video' : 'Audio';
        items.push({ type: 'separator' },
          { label: `Open ${kind} in New Window`, click: () => open(p.srcURL) },
          { label: `Save ${kind} As…`, click: () => wc.downloadURL(p.srcURL) },
          { label: `Copy ${kind} Address`, click: () => clipboard.writeText(p.srcURL) });
      }
      sep();
    }

    if (p.isEditable) {
      items.push(
        { label: 'Undo', enabled: f.canUndo !== false, click: () => wc.undo() },
        { label: 'Redo', enabled: f.canRedo !== false, click: () => wc.redo() },
        { type: 'separator' },
        { label: 'Cut', enabled: !!f.canCut, click: () => wc.cut() },
        { label: 'Copy', enabled: !!f.canCopy, click: () => wc.copy() },
        { label: 'Paste', enabled: f.canPaste !== false, click: () => wc.paste() },
        { label: 'Paste and Match Style', enabled: f.canPaste !== false, click: () => wc.pasteAndMatchStyle() },
        { label: 'Select All', enabled: f.canSelectAll !== false, click: () => wc.selectAll() },
      );
      sep();
    } else if (p.selectionText && p.selectionText.trim()) {
      const text = p.selectionText.trim();
      items.push(
        { label: 'Copy', click: () => wc.copy() },
        { label: `Search DuckDuckGo for “${short(text)}”`, click: () => open('https://duckduckgo.com/?q=' + encodeURIComponent(text)) },
      );
      sep();
    }

    // Plain page: navigation and page actions.
    if (!p.linkURL && !p.isEditable && !(p.selectionText || '').trim() && p.mediaType === 'none') {
      const url = wc.getURL();
      items.push(
        { label: 'Back', enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
        { label: 'Forward', enabled: wc.navigationHistory.canGoForward(), click: () => wc.navigationHistory.goForward() },
        { label: 'Reload', click: () => wc.reload() },
        { type: 'separator' },
        { label: bookmarks.has(url) ? 'Remove Bookmark' : 'Bookmark This Page', enabled: !isHome(url) && isWeb(url),
          click: () => bookmarks.toggle(url, wc.getTitle()) },
        { label: 'View Page Source', enabled: /^https?:/i.test(url), click: () => open('view-source:' + url) },
      );
      sep();
    }

    // DevTools must be detached: a docked one would live in the hidden window.
    items.push({ label: 'Inspect Element', click: () => {
      if (!wc.isDevToolsOpened()) wc.openDevTools({ mode: 'detach' });
      wc.inspectElement(p.x, p.y);
    } });

    Menu.buildFromTemplate(items).popup({ window: this.ui });
  }

  // Tell Chromium the hidden page is (or isn't) the focused one.
  setPageFocus(on) {
    if (!alive(this.page)) return;
    const dbg = this.page.webContents.debugger;
    if (!dbg.isAttached()) return;
    dbg.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: !!on }).catch(() => {});
  }

  destroy() {
    this.closing = true;
    browsers.delete(this);
    if (alive(this.page)) this.page.destroy();
  }

  sendNavState() {
    if (!alive(this.page)) return;
    const wc = this.page.webContents;
    this.send('nav-state', {
      url: wc.getURL(),
      title: wc.getTitle(),
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward(),
      loading: wc.isLoading(),
      isHome: isHome(wc.getURL()),
      isBookmarked: bookmarks.has(wc.getURL()),
    });
  }

  // Play a local media file on the home page (switching to it if needed).
  playFile(filePath) {
    if (!alive(this.page) || !filePath) return;
    const url = pathToFileURL(filePath).href;
    const name = path.basename(filePath);
    const wc = this.page.webContents;
    if (isHome(wc.getURL()) && !wc.isLoading()) {
      wc.send('home:play-file', url, name);
    } else {
      const hash = new URLSearchParams({ play: url, name }).toString();
      wc.loadURL(`${HOME_URL}#${hash}`).catch(() => {});
    }
  }

  async chooseFile() {
    const { canceled, filePaths } = await dialog.showOpenDialog(this.ui, {
      title: 'Play a video',
      properties: ['openFile'],
      filters: [{ name: 'Video and audio', extensions: VIDEO_EXTENSIONS }, { name: 'All files', extensions: ['*'] }],
    });
    return canceled || !filePaths[0] ? null : filePaths[0];
  }

  sendBlockerState() {
    if (!alive(this.page)) return;
    if (blocker) this.send('blocker-state', blocker.stateFor(this.page.webContents));
    else this.send('blocker-state', {
      status: 'error', error: blockerLoadError || 'Ad blocker unavailable', enabled: false,
      host: '', siteEnabled: true, blocked: 0, total: 0, updatedAt: null, lists: [],
    });
  }

  // Keep the offscreen page at exactly pageSize, whatever the page tries to do
  // (e.g. HTML fullscreen on macOS would otherwise resize it to the whole display).
  enforcePageSize() {
    if (!alive(this.page)) return;
    if (this.page.isFullScreen()) this.page.setFullScreen(false);
    const [w, h] = this.page.getContentSize();
    if (w !== this.pageSize.width || h !== this.pageSize.height) {
      this.page.setContentSize(this.pageSize.width, this.pageSize.height);
    }
    this.page.webContents.invalidate();
  }

  setCrtFullscreen(on) {
    this.crtFullscreen = on;
    if (alive(this.ui) && this.ui.isFullScreen() !== on) this.ui.setFullScreen(on);
    this.send('fullscreen', { on, page: this.pageInHtmlFullscreen });
    // Leaving CRT fullscreen also takes the page out of its HTML fullscreen.
    if (!on && this.pageInHtmlFullscreen && alive(this.page)) {
      this.page.webContents.executeJavaScript(
        'document.fullscreenElement && document.exitFullscreen()', true).catch(() => {});
    }
  }
}

// ---- Application menu ------------------------------------------------------

// ---- Bookmarks -------------------------------------------------------------------
// Stored as JSON in the app's user-data folder; shared by all windows.

const bookmarks = {
  list: [],
  file: null,
  load() {
    this.file = path.join(app.getPath('userData'), 'bookmarks.json');
    try { this.list = JSON.parse(fs.readFileSync(this.file, 'utf8')).filter((b) => b && b.url); } catch (_) { this.list = []; }
  },
  save() {
    fs.promises.writeFile(this.file, JSON.stringify(this.list, null, 2)).catch((err) => reportError('saving bookmarks', err));
  },
  has(url) { return this.list.some((b) => b.url === url); },
  add(url, title) {
    if (!url || isHome(url) || /^(data|about|devtools):/.test(url) || this.has(url)) return;
    this.list.push({ url, title: title || url, added: Date.now() });
    this.changed();
  },
  remove(url) {
    const before = this.list.length;
    this.list = this.list.filter((b) => b.url !== url);
    if (this.list.length !== before) this.changed();
  },
  toggle(url, title) { if (this.has(url)) this.remove(url); else this.add(url, title); },
  changed() {
    this.save();
    buildMenu();
    for (const b of browsers) {
      b.send('bookmarks', this.list);
      b.sendNavState();
      if (alive(b.page) && isHome(b.page.webContents.getURL())) b.page.webContents.send('home:bookmarks', this.list);
    }
  },
};

function openBookmark(url, newWindow) {
  const b = focusedBrowser() || [...browsers].pop();
  if (newWindow || !b) new Browser({ url, opener: b });
  else if (alive(b.page)) b.page.webContents.loadURL(url).catch(() => {});
}

function buildMenu() {
  const onFocused = (fn) => () => { const b = focusedBrowser(); if (b) fn(b); };
  const menuAction = (action, extra) => onFocused((b) => b.send('menu', { action, ...extra }));
  const edit = (cmd) => menuAction('edit', { cmd });
  const pageWc = (fn) => onFocused((b) => alive(b.page) && fn(b.page.webContents));

  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Window', accelerator: 'CmdOrCtrl+N',
          click: () => new Browser({ url: HOME_URL, opener: focusedBrowser() }) },
        { label: 'Open Location…', accelerator: 'CmdOrCtrl+L', click: menuAction('focus-url') },
        { label: 'Open File…', accelerator: 'CmdOrCtrl+O',
          click: onFocused(async (b) => b.playFile(await b.chooseFile())) },
        { type: 'separator' },
        { label: 'Close Window', accelerator: 'CmdOrCtrl+W',
          click: () => { const w = BrowserWindow.getFocusedWindow(); if (w) w.close(); } },
        ...(isMac ? [] : [{ role: 'quit' }]),
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { label: 'Undo', accelerator: 'CmdOrCtrl+Z', click: edit('undo') },
        { label: 'Redo', accelerator: isMac ? 'Shift+Cmd+Z' : 'Ctrl+Y', click: edit('redo') },
        { type: 'separator' },
        { label: 'Cut', accelerator: 'CmdOrCtrl+X', click: edit('cut') },
        { label: 'Copy', accelerator: 'CmdOrCtrl+C', click: edit('copy') },
        { label: 'Paste', accelerator: 'CmdOrCtrl+V', click: edit('paste') },
        { label: 'Select All', accelerator: 'CmdOrCtrl+A', click: edit('selectAll') },
      ],
    },
    {
      label: 'View',
      submenu: [
        { label: 'Home', accelerator: 'CmdOrCtrl+Shift+H', click: pageWc((wc) => wc.loadURL(HOME_URL).catch(() => {})) },
        { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: pageWc((wc) => wc.reload()) },
        { label: 'Back', accelerator: isMac ? 'Cmd+[' : 'Alt+Left',
          click: pageWc((wc) => wc.navigationHistory.goBack()) },
        { label: 'Forward', accelerator: isMac ? 'Cmd+]' : 'Alt+Right',
          click: pageWc((wc) => wc.navigationHistory.goForward()) },
        { type: 'separator' },
        { label: 'Toggle CRT Effect', accelerator: 'F2', click: menuAction('toggle-crt') },
        { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: menuAction('toggle-settings') },
        { label: 'Ad Blocker…', accelerator: 'CmdOrCtrl+Shift+B', click: menuAction('toggle-blocker') },
        { type: 'separator' },
        { label: 'CRT Full Screen', accelerator: isMac ? 'Ctrl+Cmd+F' : 'F11',
          click: onFocused((b) => b.setCrtFullscreen(!b.crtFullscreen)) },
        { type: 'separator' },
        { label: 'Page Developer Tools', accelerator: isMac ? 'Alt+Cmd+J' : 'Ctrl+Shift+J',
          click: pageWc((wc) => wc.openDevTools({ mode: 'detach' })) },
        { label: 'UI Developer Tools', accelerator: isMac ? 'Alt+Cmd+I' : 'Ctrl+Shift+I',
          click: onFocused((b) => b.ui.webContents.openDevTools({ mode: 'detach' })) },
      ],
    },
    {
      label: 'Bookmarks',
      submenu: [
        { label: 'Bookmark This Page', accelerator: 'CmdOrCtrl+D',
          click: onFocused((b) => alive(b.page) && bookmarks.toggle(b.page.webContents.getURL(), b.page.webContents.getTitle())) },
        { label: 'Show Bookmarks…', accelerator: 'CmdOrCtrl+Shift+O', click: menuAction('toggle-bookmarks') },
        { type: 'separator' },
        ...(bookmarks.list.length
          ? bookmarks.list.slice(0, 50).map((bm) => ({
            label: bm.title.length > 60 ? bm.title.slice(0, 57) + '…' : bm.title,
            click: (_item, _win, event) => openBookmark(bm.url, event && (event.metaKey || event.ctrlKey)),
          }))
          : [{ label: 'No bookmarks yet', enabled: false }]),
      ],
    },
    ...(isMac ? [{ role: 'windowMenu' }] : []),
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---- IPC from UI windows -----------------------------------------------------

// Route each message to the browser whose UI sent it.
function on(channel, handler) {
  ipcMain.on(channel, (e, ...args) => {
    const b = browserForUi(e.sender);
    if (b) handler(b, ...args);
  });
}
const withPage = (fn) => (b, ...args) => { if (alive(b.page)) fn(b.page.webContents, ...args); };

on('navigate', withPage((wc, input) => wc.loadURL(normalizeUrl(input)).catch(() => {})));
on('back', withPage((wc) => wc.navigationHistory.goBack()));
on('forward', withPage((wc) => wc.navigationHistory.goForward()));
on('reload', withPage((wc) => wc.reload()));
on('home', withPage((wc) => wc.loadURL(HOME_URL).catch(() => {})));
on('open-media', (b, filePath) => b.playFile(filePath));

on('bookmarks-get', (b) => b.send('bookmarks', bookmarks.list));
on('bookmark-toggle', (b) => alive(b.page) && bookmarks.toggle(b.page.webContents.getURL(), b.page.webContents.getTitle()));
on('bookmark-remove', (_b, url) => bookmarks.remove(url));
on('bookmark-open', (b, url, newWindow) => {
  if (!/^(https?|file):/i.test(url)) return;
  if (newWindow) new Browser({ url, opener: b });
  else if (alive(b.page)) b.page.webContents.loadURL(url).catch(() => {});
});
ipcMain.handle('home:bookmarks', (e) => (isHome(e.sender.getURL()) ? bookmarks.list : []));

// The home page's "Choose file…" button. Only the home page may ask.
ipcMain.handle('home:open-file', async (e) => {
  const b = browserForPageId(e.sender.id);
  if (!b || !isHome(e.sender.getURL())) return null;
  const filePath = await b.chooseFile();
  return filePath ? { url: pathToFileURL(filePath).href, name: path.basename(filePath) } : null;
});

// ---- Permissions -------------------------------------------------------------
// Camera / microphone: always allowed for the built-in home page; any website
// has to ask, once per site per run. Everything else keeps Electron's defaults.
function setupPermissions(ses) {
  const granted = new Set();
  const originOf = (url) => { try { return new URL(url).origin; } catch (_) { return url; } };

  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    if (permission !== 'media') return callback(true);
    const url = details.requestingUrl || wc.getURL();
    if (isHome(url)) return callback(true);
    const origin = originOf(url);
    if (granted.has(origin)) return callback(true);

    const kinds = (details.mediaTypes || []).map((t) => (t === 'video' ? 'camera' : 'microphone'));
    const what = kinds.length ? kinds.join(' and ') : 'camera and microphone';
    const b = browserForPageId(wc.id);
    const opts = {
      type: 'question',
      buttons: ['Allow', 'Block'],
      defaultId: 1,
      cancelId: 1,
      message: `Allow ${origin} to use your ${what}?`,
    };
    const ask = b && alive(b.ui) ? dialog.showMessageBox(b.ui, opts) : dialog.showMessageBox(opts);
    ask.then(({ response }) => {
      if (response === 0) granted.add(origin);
      callback(response === 0);
    });
  });

  ses.setPermissionCheckHandler((wc, permission, requestingOrigin, details) => {
    if (permission !== 'media') return true;
    if ((details && isHome(details.requestingUrl)) || (wc && isHome(wc.getURL()))) return true;
    return granted.has(originOf(requestingOrigin));
  });
}
on('focus-page', withPage((wc) => wc.focus()));
on('input', withPage((wc, event) => wc.sendInputEvent(event)));

on('set-page-size', (b, { width, height }) => {
  b.pageSize = { width: Math.round(width), height: Math.round(height) };
  b.enforcePageSize();
});
on('set-zoom', (b, zoom) => {
  b.pageZoom = Number(zoom) || 1;
  if (alive(b.page)) b.page.webContents.setZoomFactor(b.pageZoom);
});
on('set-fullscreen', (b, onOff) => b.setCrtFullscreen(!!onOff));

// The UI window's color theme: follow it with the native menu and dialogs, and
// repaint the window background so light themes don't flash dark on open.
on('set-theme', (b, info) => {
  nativeTheme.themeSource = info && info.mode === 'light' ? 'light' : 'dark';
  const bg = info && typeof info.bg === 'string' ? info.bg : '';
  if (/^#[0-9a-f]{6}$/i.test(bg)) b.ui.setBackgroundColor(bg);
});

const EDIT_CMDS = ['copy', 'cut', 'paste', 'selectAll', 'undo', 'redo'];
on('edit', (b, { target, cmd }) => {
  if (!EDIT_CMDS.includes(cmd)) return;
  const win = target === 'ui' ? b.ui : b.page;
  if (alive(win)) win.webContents[cmd]();
});

on('blocker-set-enabled', (_b, onOff) => blocker && blocker.setEnabled(onOff));
on('blocker-set-site', (b, onOff) => {
  if (!blocker || !alive(b.page)) return;
  blocker.setSiteEnabled(blocker.stateFor(b.page.webContents).host, onOff);
  b.page.webContents.reload(); // re-run the page with the new setting
});
on('blocker-update', () => blocker && blocker.update());

// ---- App lifecycle ---------------------------------------------------------

function startBlocker() {
  if (!Blocker) return Promise.resolve();
  blocker = new Blocker();
  // Throttle badge updates: many requests can be blocked in a burst.
  const dirty = new Set();
  let timer = null;
  blocker.on('change', (pageId) => {
    if (pageId === null) for (const b of browsers) dirty.add(b); else {
      const b = browserForPageId(pageId);
      if (b) dirty.add(b);
    }
    if (!timer) timer = setTimeout(() => {
      timer = null;
      for (const b of dirty) b.sendBlockerState();
      dirty.clear();
    }, 150);
  });
  return blocker.init(session.fromPartition(PARTITION));
}

app.whenReady().then(async () => {
  bookmarks.load();
  buildMenu();
  setupPermissions(session.fromPartition(PARTITION));

  // Give the filter lists a moment to load (instant once cached) so the first
  // page is already filtered, but never hold the window up for long — and never
  // let a blocker problem stop the window from opening.
  try {
    await Promise.race([startBlocker(), new Promise((r) => setTimeout(r, 2500))]);
  } catch (err) {
    reportError('starting ad blocker', err);
  }
  new Browser({ url: HOME_URL });

  app.on('activate', () => { if (browsers.size === 0) new Browser({ url: HOME_URL }); });
}).catch((err) => {
  const text = reportError('startup', err);
  dialog.showErrorBox('CRT Browser failed to start', text);
});

// Quit when the last window closes (on macOS too: it's launched from a terminal,
// and an invisible app left running in the Dock is confusing).
app.on('window-all-closed', () => app.quit());

module.exports = { getBlocker: () => blocker, browsers };
