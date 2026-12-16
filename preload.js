const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('browser', {
  navigate: (url) => ipcRenderer.send('navigate', url),
  back: () => ipcRenderer.send('back'),
  forward: () => ipcRenderer.send('forward'),
  reload: () => ipcRenderer.send('reload'),
  home: () => ipcRenderer.send('home'),
  // A file dropped on the window: resolve its path here (renderers can't) and play it.
  openMedia: (file) => {
    const filePath = webUtils.getPathForFile(file);
    if (filePath) ipcRenderer.send('open-media', filePath);
  },
  setPageSize: (width, height) => ipcRenderer.send('set-page-size', { width, height }),
  setZoom: (zoom) => ipcRenderer.send('set-zoom', zoom),
  setFullscreen: (on) => ipcRenderer.send('set-fullscreen', on),
  // Color theme: mode drives the native menu/dialogs, bg the window background.
  setTheme: (info) => ipcRenderer.send('set-theme', info),
  input: (event) => ipcRenderer.send('input', event),
  edit: (target, cmd) => ipcRenderer.send('edit', { target, cmd }),
  focusPage: () => ipcRenderer.send('focus-page'),
  blockerSetEnabled: (on) => ipcRenderer.send('blocker-set-enabled', on),
  blockerSetSite: (on) => ipcRenderer.send('blocker-set-site', on),
  blockerUpdate: () => ipcRenderer.send('blocker-update'),

  onFrame: (cb) => ipcRenderer.on('frame', (_e, frame) => cb(frame)),
  onNavState: (cb) => ipcRenderer.on('nav-state', (_e, state) => cb(state)),
  onCursor: (cb) => ipcRenderer.on('cursor', (_e, type) => cb(type)),
  onMenu: (cb) => ipcRenderer.on('menu', (_e, msg) => cb(msg)),
  onBlockerState: (cb) => ipcRenderer.on('blocker-state', (_e, state) => cb(state)),
  getBookmarks: () => ipcRenderer.send('bookmarks-get'),
  toggleBookmark: () => ipcRenderer.send('bookmark-toggle'),
  removeBookmark: (url) => ipcRenderer.send('bookmark-remove', url),
  openBookmark: (url, newWindow) => ipcRenderer.send('bookmark-open', url, !!newWindow),
  onBookmarks: (cb) => ipcRenderer.on('bookmarks', (_e, list) => cb(list)),
  onFullscreen: (cb) => ipcRenderer.on('fullscreen', (_e, state) => cb(state)),
});
