// UI window: draws incoming page frames through the CRT shader and forwards input.
(function () {
  const $ = (id) => document.getElementById(id);
  const api = window.browser;
  const S = window.Settings;
  const Themes = window.Themes;
  const stage = $('stage');
  const screen = $('screen');
  const canvas = $('view');
  const urlInput = $('url');
  const crtBtn = $('crt-btn');
  const panel = $('settings');

  // ---- Settings -------------------------------------------------------------------
  S.buildPanel($('settings-body'));
  S.setOptions('maskType', window.Masks.options());
  $('settings-reset').onclick = () => S.reset();

  // vis: the visible resolution (what's on the glass, always 4:3).
  // page: the size the page actually renders at = vis + a hidden overscan border.
  // framePage: the page size of the frame currently on screen (lags while resizing).
  let vis = [1024, 768];
  let page = [1024, 768];
  let framePage = null;
  let pageSizeTimer = null;

  function applyOutput(key) {
    vis = S.resolution();
    page = window.CRT.pageSizeFor(vis, S.values.overscan);
    // Dragging the overscan slider would otherwise re-layout the page on every step.
    clearTimeout(pageSizeTimer);
    pageSizeTimer = setTimeout(() => api.setPageSize(page[0], page[1]), key === 'overscan' ? 120 : 0);
    api.setZoom(S.values.zoom);
    crtBtn.classList.toggle('on', !!S.values.enabled);
    if (typeof layout === 'function') layout();
  }
  S.onChange((key) => {
    if (key === null || ['resolution', 'overscan', 'zoom', 'enabled', 'integerScale'].includes(key)) applyOutput(key);
  });

  // ---- Theme ---------------------------------------------------------------------
  // Paint the window chrome with the chosen palette, and tell the main process
  // so the native menu / dialogs and the window background follow along.
  function applyTheme() {
    const t = Themes.apply(S.values.theme);
    api.setTheme({ mode: t.light ? 'light' : 'dark', bg: t.vars.bg });
  }
  applyTheme();
  S.onChange((key) => {
    if (key === null || key === 'theme') applyTheme();
  });

  // Fullscreen surround: the theme background by default, pure black when set.
  // The CSS only applies while body also has .fullscreen, so this can be synced
  // from the setting alone.
  function syncFullscreenBg() {
    document.body.classList.toggle('black-surround', !!S.values.fullscreenBlack);
  }
  syncFullscreenBg();
  S.onChange((key) => {
    if (key === null || key === 'fullscreenBlack') syncFullscreenBg();
  });

  function toggleSettings(force) {
    panel.hidden = force === undefined ? !panel.hidden : !force;
    if (panel.hidden) canvas.focus(); else closePopovers(panel);
  }
  $('settings-btn').onclick = () => toggleSettings();
  $('settings-close').onclick = () => toggleSettings(false);
  crtBtn.onclick = () => S.set('enabled', !S.values.enabled);

  // ---- Ad blocker button + popover -------------------------------------------------
  const blockerPanel = $('blocker');
  const blockerBtn = $('blocker-btn');
  let blocker = null;

  function closePopovers(except) {
    if (except !== blockerPanel) blockerPanel.hidden = true;
    if (except !== panel) panel.hidden = true;
    if (except !== bookmarksPanel) bookmarksPanel.hidden = true;
  }

  // ---- Bookmarks ------------------------------------------------------------------
  const bookmarksPanel = $('bookmarks');
  const bookmarksBtn = $('bookmarks-btn');

  function toggleBookmarks(force) {
    bookmarksPanel.hidden = force === undefined ? !bookmarksPanel.hidden : !force;
    if (!bookmarksPanel.hidden) { closePopovers(bookmarksPanel); api.getBookmarks(); } else canvas.focus();
  }
  bookmarksBtn.onclick = () => toggleBookmarks();
  $('star').onclick = () => api.toggleBookmark();
  $('bm-add').onclick = () => api.toggleBookmark();

  const hostOf = (url) => { try { return new URL(url).host || url; } catch (_) { return url; } };
  api.onBookmarks((list) => {
    const ul = $('bm-list');
    ul.innerHTML = '';
    for (const bm of list) {
      const li = document.createElement('li');
      const open = document.createElement('button');
      open.className = 'open';
      open.title = bm.url + '\nCmd/Ctrl-click or middle-click: new window';
      const t = document.createElement('span'); t.className = 't'; t.textContent = bm.title;
      const u = document.createElement('span'); u.className = 'u'; u.textContent = hostOf(bm.url);
      open.append(t, u);
      const go = (newWindow) => { api.openBookmark(bm.url, newWindow); if (!newWindow) toggleBookmarks(false); };
      open.onclick = (e) => go(e.metaKey || e.ctrlKey);
      open.onauxclick = (e) => { if (e.button === 1) go(true); };
      const rm = document.createElement('button');
      rm.className = 'rm';
      rm.title = 'Remove';
      rm.textContent = '✕';
      rm.onclick = () => api.removeBookmark(bm.url);
      li.append(open, rm);
      ul.appendChild(li);
    }
    $('bm-empty').hidden = list.length > 0;
  });
  api.getBookmarks();
  function toggleBlocker(force) {
    blockerPanel.hidden = force === undefined ? !blockerPanel.hidden : !force;
    if (!blockerPanel.hidden) closePopovers(blockerPanel); else canvas.focus();
  }
  blockerBtn.onclick = () => toggleBlocker();
  $('blocker-global').onchange = (e) => api.blockerSetEnabled(e.target.checked);
  $('blocker-site').onchange = (e) => api.blockerSetSite(e.target.checked);
  $('blocker-update').onclick = () => api.blockerUpdate();

  const fmtDate = (ms) => new Date(ms).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

  api.onBlockerState((st) => {
    blocker = st;
    const activeHere = st.status === 'ready' && st.enabled && st.siteEnabled;
    blockerBtn.classList.toggle('off', !activeHere);
    const badge = $('blocker-badge');
    badge.hidden = !activeHere || st.blocked === 0;
    badge.textContent = st.blocked > 999 ? '999+' : String(st.blocked);
    blockerBtn.title = st.status === 'loading' ? 'Ad blocker: loading filter lists…'
      : st.status === 'error' ? 'Ad blocker: filter lists failed to load'
      : activeHere ? `Ad blocker: ${st.blocked} blocked on this page`
      : 'Ad blocker: off for this page';

    $('blocker-global').checked = st.enabled;
    $('blocker-count').textContent = activeHere ? st.blocked.toLocaleString() : '—';
    blockerPanel.classList.toggle('disabled', !activeHere);
    $('blocker-site').checked = st.siteEnabled;
    $('blocker-site').disabled = !st.host || !st.enabled;
    $('blocker-site-label').textContent = st.host ? `Enabled on ${st.host}` : 'Enabled on this site';
    $('blocker-total').textContent = `${st.total.toLocaleString()} blocked in total`;
    $('blocker-status').textContent =
      st.status === 'loading' ? 'Loading filter lists…'
      : st.status === 'error' ? `Couldn't load filter lists: ${st.error}`
      : st.updatedAt ? `Lists updated ${fmtDate(st.updatedAt)}` : '';
    $('blocker-update').disabled = st.status === 'loading';
    const ul = $('blocker-lists');
    if (!ul.childElementCount) for (const name of st.lists) {
      const li = document.createElement('li');
      li.textContent = name;
      ul.appendChild(li);
    }
  });

  // Close popovers on Escape or a click elsewhere.
  document.addEventListener('mousedown', (e) => {
    if (!blockerPanel.hidden && !blockerPanel.contains(e.target) && !blockerBtn.contains(e.target)) blockerPanel.hidden = true;
    if (!bookmarksPanel.hidden && !bookmarksPanel.contains(e.target) && !bookmarksBtn.contains(e.target)) bookmarksPanel.hidden = true;
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!blockerPanel.hidden || !bookmarksPanel.hidden) {
      blockerPanel.hidden = true; bookmarksPanel.hidden = true; canvas.focus();
    }
  });

  // ---- Frames ---------------------------------------------------------------------
  let crt = window.CRT.create(canvas);
  let pending = null;
  let lastFrame = null;
  api.onFrame((frame) => { pending = frame; framePage = [frame.pageWidth, frame.pageHeight]; });

  // Recover if the GPU drops the WebGL context (driver reset, sleep, etc.).
  canvas.addEventListener('webglcontextlost', (e) => e.preventDefault());
  canvas.addEventListener('webglcontextrestored', () => {
    crt = window.CRT.create(canvas);
    pending = pending || lastFrame;
    applyMask(true);
  });

  // Color of the area outside the glass: the theme background, or pure black
  // when the CRT is full screen and the black-fullscreen setting is on. (The
  // loop runs after this IIFE finishes, so `fullscreen` is initialized here.)
  const hexToRgb = (hex) => {
    const m = /^#?([\da-f]{6})$/i.exec(hex || '');
    if (!m) return [0, 0, 0];
    const n = parseInt(m[1], 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  };
  const surroundColor = () => (fullscreen && S.values.fullscreenBlack)
    ? [0, 0, 0]
    : hexToRgb(Themes.get(S.values.theme).vars.bg);

  const start = performance.now();
  function loop() {
    if (pending) {
      lastFrame = pending;
      const d = pending.data; // Uint8Array of BGRA pixels
      crt.upload(pending.width, pending.height, new Uint8Array(d.buffer, d.byteOffset, d.byteLength));
      pending = null;
    }
    crt.draw((performance.now() - start) / 1000, S.values, vis, framePage || page, surroundColor());
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);

  // ---- Layout -----------------------------------------------------------------------
  // Normally the screen is the largest 4:3 box that fits. With integer scaling it's
  // the largest whole multiple of the visible resolution that fits, measured in real
  // display pixels (so on a Retina screen 640×480 can be 2×, 3×, 4×… device pixels).
  function layout() {
    const cs = getComputedStyle(stage);
    const availW = stage.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const availH = stage.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    const dpr = window.devicePixelRatio || 1;
    let devW, devH, label = '';

    const n = Math.floor(Math.min((availW * dpr) / vis[0], (availH * dpr) / vis[1]));
    if (S.values.integerScale && n >= 1) {
      devW = n * vis[0];
      devH = n * vis[1];
      label = ` · ${n}×`;
    } else {
      let w = availW, h = (availW * 3) / 4;
      if (h > availH) { h = availH; w = (availH * 4) / 3; }
      devW = Math.max(1, Math.floor(w * dpr));
      devH = Math.max(1, Math.floor(h * dpr));
      if (S.values.integerScale) label = ' · window too small for 1×';
    }
    canvas.width = devW;
    canvas.height = devH;
    screen.style.width = devW / dpr + 'px';
    screen.style.height = devH / dpr + 'px';
    $('res').textContent = `${vis[0]} × ${vis[1]}${label}`;
    applyMask(); // MiSTer masks pick a variant by output height
  }

  // ---- Shadow masks (MiSTer format) ---------------------------------------------------
  let maskKey = '';
  function applyMask(force) {
    const id = S.values.maskType;
    const isFile = id !== 'off' && id !== 'builtin';
    if (!isFile) {
      crt.setMask(null);
      S.setInfo('maskInfo', id === 'builtin' ? 'Procedural RGB stripes.' : '');
      maskKey = '';
      return;
    }
    const mask = window.Masks.get(id);
    if (!mask) { crt.setMask(null); S.setInfo('maskInfo', "Couldn't read this mask."); return; }
    const sec = window.Masks.pickSection(mask, canvas.height);
    const key = `${id}|${sec.res}|${S.values.maskRotate}`;
    if (key !== maskKey || force) {
      crt.setMask(window.Masks.texels(sec, S.values.maskRotate));
      maskKey = key;
    }
    const variant = mask.sections.length > 1 ? ` · ${sec.res ? sec.res + 'p' : 'base'} variant` : '';
    S.setInfo('maskInfo', `${sec.w}×${sec.h}${variant}${mask.author ? ' · by ' + mask.author : ''}`);
  }

  S.onChange((key) => {
    if (key === null || key === 'maskType' || key === 'maskRotate') applyMask();
  });

  new ResizeObserver(layout).observe(stage);
  // Moving the window to a display with a different pixel density.
  (function watchDpr() {
    matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`)
      .addEventListener('change', () => { layout(); watchDpr(); }, { once: true });
  })();
  applyOutput(null);

  // ---- Navigation UI --------------------------------------------------------------
  $('back').onclick = () => api.back();
  $('forward').onclick = () => api.forward();
  $('reload').onclick = () => api.reload();
  $('home').onclick = () => { api.home(); canvas.focus(); };

  // ---- Drag & drop a video file onto the window -------------------------------
  const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  let dragDepth = 0;
  document.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth++;
    document.body.classList.add('dropping');
  });
  document.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault(); // without this the window would navigate to the file
    e.dataTransfer.dropEffect = 'copy';
  });
  document.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dropping'); }
  });
  document.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    document.body.classList.remove('dropping');
    const file = e.dataTransfer && e.dataTransfer.files[0];
    if (file) { api.openMedia(file); canvas.focus(); }
  });
  $('urlform').onsubmit = (e) => {
    e.preventDefault();
    api.navigate(urlInput.value);
    canvas.focus();
  };
  urlInput.addEventListener('focus', () => urlInput.select());
  urlInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { urlInput.blur(); canvas.focus(); }
  });

  api.onNavState((s) => {
    const bookmarkable = !s.isHome && /^(https?|file):/.test(s.url);
    $('star').hidden = !bookmarkable;
    $('star').classList.toggle('on', !!s.isBookmarked);
    $('star').title = s.isBookmarked ? 'Remove bookmark (Cmd/Ctrl+D)' : 'Bookmark this page (Cmd/Ctrl+D)';
    $('bm-add').disabled = !bookmarkable;
    $('bm-add').textContent = s.isBookmarked ? 'Remove this page' : 'Bookmark this page';
    if (document.activeElement !== urlInput) urlInput.value = s.isHome || s.url.startsWith('data:') ? '' : s.url;
    $('back').disabled = !s.canGoBack;
    $('forward').disabled = !s.canGoForward;
    $('title').textContent = s.isHome ? (s.title === 'Home' ? 'Home' : `Home · ${s.title}`) : (s.title || s.url || '');
    $('spinner').classList.toggle('loading', s.loading);
    document.title = s.title ? `${s.title} — CRT Browser` : 'CRT Browser';
  });

  // Mirror the page cursor (Electron cursor names mostly match CSS ones).
  const cursorMap = { hand: 'pointer', ibeam: 'text', none: 'none' };
  api.onCursor((type) => { canvas.style.cursor = cursorMap[type] || type || 'default'; });

  // ---- Menu + fullscreen ------------------------------------------------------------
  let fullscreen = false;
  let pageFullscreen = false;
  api.onFullscreen(({ on, page }) => {
    fullscreen = on;
    pageFullscreen = on && page;
    document.body.classList.toggle('fullscreen', on);
    canvas.focus();
  });

  const isTextField = (el) => el && (el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA');

  api.onMenu(({ action, cmd }) => {
    switch (action) {
      case 'focus-url':
        if (fullscreen) api.setFullscreen(false);
        urlInput.focus();
        break;
      case 'toggle-crt': S.set('enabled', !S.values.enabled); break;
      case 'toggle-settings': toggleSettings(); break;
      case 'toggle-blocker': toggleBlocker(); break;
      case 'toggle-bookmarks': toggleBookmarks(); break;
      case 'edit':
        // Edit commands go to the address bar / settings if they have focus, otherwise to the page.
        api.edit(isTextField(document.activeElement) ? 'ui' : 'page', cmd);
        break;
    }
  });

  // ---- Mouse --------------------------------------------------------------------
  // Map a canvas position through the same barrel distortion the shader uses.
  function toPage(e) {
    const rect = canvas.getBoundingClientRect();
    let u = (e.clientX - rect.left) / rect.width;
    let v = (e.clientY - rect.top) / rect.height;
    const curvature = S.values.enabled && !crt.fallback ? S.values.curvature : null;
    const p = window.CRT.screenToPage(u, v, curvature, vis, framePage || page);
    return p && { x: Math.round(p[0]), y: Math.round(p[1]) };
  }

  const buttonName = ['left', 'middle', 'right'];

  function keyMods(e) {
    const m = [];
    if (e.shiftKey) m.push('shift');
    if (e.ctrlKey) m.push('control');
    if (e.altKey) m.push('alt');
    if (e.metaKey) m.push('meta');
    return m;
  }
  function mouseMods(e) {
    const m = keyMods(e);
    if (e.buttons & 1) m.push('leftButtonDown');
    if (e.buttons & 2) m.push('rightButtonDown');
    if (e.buttons & 4) m.push('middleButtonDown');
    return m;
  }

  let mouseDownOnCanvas = false;

  canvas.addEventListener('mousedown', (e) => {
    canvas.focus();
    api.focusPage();
    const p = toPage(e);
    if (!p) return;
    e.preventDefault();
    mouseDownOnCanvas = true;
    api.input({ type: 'mouseDown', ...p, button: buttonName[e.button] || 'left',
                clickCount: e.detail || 1, modifiers: mouseMods(e) });
  });

  window.addEventListener('mouseup', (e) => {
    if (!mouseDownOnCanvas) return;
    mouseDownOnCanvas = false;
    const p = toPage(e) || { x: 0, y: 0 };
    api.input({ type: 'mouseUp', ...p, button: buttonName[e.button] || 'left',
                clickCount: e.detail || 1, modifiers: mouseMods(e) });
  });

  canvas.addEventListener('mousemove', (e) => {
    const p = toPage(e);
    if (!p) return;
    api.input({ type: 'mouseMove', ...p, modifiers: mouseMods(e) });
  });

  canvas.addEventListener('mouseleave', (e) => {
    api.input({ type: 'mouseLeave', x: 0, y: 0, modifiers: mouseMods(e) });
  });

  canvas.addEventListener('wheel', (e) => {
    const p = toPage(e);
    if (!p) return;
    e.preventDefault();
    const scale = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? vis[1] : 1;
    api.input({ type: 'mouseWheel', ...p, deltaX: -e.deltaX * scale, deltaY: -e.deltaY * scale,
                canScroll: true, modifiers: mouseMods(e) });
  }, { passive: false });

  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  // ---- Keyboard -----------------------------------------------------------------
  // Browser shortcuts (reload, back, copy/paste, F2…) live in the app menu, so the
  // menu handles them before they get here. Everything else goes to the page.
  const keyMap = {
    ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
    Enter: 'Return', Escape: 'Escape', Backspace: 'Backspace', Delete: 'Delete',
    Tab: 'Tab', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
    ' ': 'Space', Insert: 'Insert',
  };

  function keyCodeFor(e) {
    if (keyMap[e.key]) return keyMap[e.key];
    if (/^F\d{1,2}$/.test(e.key)) return e.key;
    if (e.key.length === 1) return e.key;
    return null; // Shift, Control, etc. on their own
  }

  canvas.addEventListener('keydown', (e) => {
    // Escape leaves CRT fullscreen we entered ourselves; if the page asked for
    // fullscreen, it goes to the page, which exits and tells us.
    if (e.key === 'Escape' && fullscreen && !pageFullscreen) {
      e.preventDefault();
      api.setFullscreen(false);
      return;
    }
    const keyCode = keyCodeFor(e);
    if (!keyCode) return;
    e.preventDefault();
    const mods = keyMods(e);
    api.input({ type: 'keyDown', keyCode, modifiers: mods });
    // Printable characters also need a 'char' event to actually type text.
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) {
      api.input({ type: 'char', keyCode: e.key, modifiers: mods });
    } else if (e.key === 'Enter') {
      api.input({ type: 'char', keyCode: '\r', modifiers: mods });
    }
  });

  canvas.addEventListener('keyup', (e) => {
    const keyCode = keyCodeFor(e);
    if (!keyCode) return;
    e.preventDefault();
    api.input({ type: 'keyUp', keyCode, modifiers: keyMods(e) });
  });

  canvas.focus();
})();
