// Preload for browsed pages. It only exposes anything on the built-in home page,
// which needs a native file picker and to receive files dropped on the CRT.
const { contextBridge, ipcRenderer } = require('electron');

if (location.protocol === 'file:' && /\/home\/index\.html$/.test(location.pathname)) {
  contextBridge.exposeInMainWorld('crtHome', {
    openFile: () => ipcRenderer.invoke('home:open-file'),
    onPlayFile: (cb) => ipcRenderer.on('home:play-file', (_e, url, name) => cb(url, name)),
    getBookmarks: () => ipcRenderer.invoke('home:bookmarks'),
    onBookmarks: (cb) => ipcRenderer.on('home:bookmarks', (_e, list) => cb(list)),
  });
}
