// Preload for browsed pages (runs in every frame, in an isolated world).
//
// 1. On the built-in home page it exposes a file picker and dropped-file events.
// 2. On every page it replaces Chromium's native popups, which are drawn in separate
//    windows that never appear in offscreen-rendered frames, with in-page versions
//    that show up on the CRT:
//      - <select> dropdowns
//      - date / datetime-local / month / week / time pickers
//      - the colour picker
//    (<datalist> suggestions already render, so they're left alone.)
const { contextBridge, ipcRenderer } = require('electron');

if (window === window.top && location.protocol === 'file:' && /\/home\/index\.html$/.test(location.pathname)) {
  contextBridge.exposeInMainWorld('crtHome', {
    openFile: () => ipcRenderer.invoke('home:open-file'),
    onPlayFile: (cb) => ipcRenderer.on('home:play-file', (_e, url, name) => cb(url, name)),
    getBookmarks: () => ipcRenderer.invoke('home:bookmarks'),
    onBookmarks: (cb) => ipcRenderer.on('home:bookmarks', (_e, list) => cb(list)),
  });
}

(function inPagePopups() {
  const isMac = /Mac/.test(navigator.platform);

  // ==== Shared popup plumbing ========================================================
  // One popup at a time: { host, panel, onKey(e) -> handled, close(reason) }.
  let active = null;

  const BASE_CSS = `
    :host { all: initial; }
    .panel {
      position: fixed; box-sizing: border-box; margin: 0;
      background: #fff; color: #111; color-scheme: light;
      border: 1px solid rgba(0,0,0,.25); border-radius: 8px;
      box-shadow: 0 6px 24px rgba(0,0,0,.25);
      font: 13px -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
      line-height: 1.35; user-select: none; outline: none;
    }
    button {
      font: inherit; color: inherit; background: none; border: 0; border-radius: 5px;
      padding: 4px 8px; cursor: default;
    }
    button:hover { background: rgba(0,0,0,.07); }
    button:disabled { color: #bbb; background: none; }
  `;

  function createPopup(css) {
    const host = document.createElement('crt-popup');
    // Top layer (above every z-index and transform) where the Popover API exists.
    host.setAttribute('popover', 'manual');
    host.style.cssText = 'all:initial; position:fixed; inset:auto; margin:0; padding:0; border:0; background:transparent; overflow:visible; z-index:2147483647;';
    const root = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = BASE_CSS + css;
    const panel = document.createElement('div');
    panel.className = 'panel';
    root.append(style, panel);
    (document.body || document.documentElement).appendChild(host);
    try { host.showPopover(); } catch (_) { /* older engines: fixed + z-index */ }
    return { host, root, panel };
  }

  // Place a panel under (or above) an anchor element, kept inside the viewport.
  function place(panel, anchor, { matchWidth = false, maxHeight = Infinity } = {}) {
    const r = anchor.getBoundingClientRect();
    const vw = window.innerWidth, vh = window.innerHeight;
    if (matchWidth) panel.style.minWidth = Math.max(r.width, 80) + 'px';
    panel.style.maxWidth = vw - 8 + 'px';
    const natural = panel.scrollHeight;
    const below = vh - r.bottom - 6, above = r.top - 6;
    const placeBelow = below >= Math.min(natural, 240) || below >= above;
    const room = Math.max(60, Math.min(maxHeight, placeBelow ? below : above));
    panel.style.maxHeight = room + 'px';
    const h = Math.min(natural, room);
    panel.style.top = (placeBelow ? r.bottom + 2 : r.top - h - 2) + 'px';
    panel.style.left = Math.max(4, Math.min(r.left, vw - panel.offsetWidth - 4)) + 'px';
  }

  function closeActive(reason = 'dismiss') {
    if (!active) return;
    const a = active;
    active = null;
    try { a.host.hidePopover(); } catch (_) {}
    a.host.remove();
    if (a.onClose) a.onClose(reason);
  }

  function fire(el, ...types) {
    for (const t of types) el.dispatchEvent(new Event(t, { bubbles: true, composed: t === 'input' }));
  }
  function setValue(input, value, events = ['input', 'change']) {
    if (input.value === value) return;
    input.value = value;
    fire(input, ...events);
  }

  const pad = (n, w = 2) => String(n).padStart(w, '0');

  // ==== <select> dropdowns ===========================================================
  const isDropdown = (el) => el instanceof HTMLSelectElement && !el.multiple && el.size <= 1 && !el.disabled;

  const SELECT_CSS = `
    .panel { overflow-y: auto; overscroll-behavior: contain; padding: 4px 0; border-radius: 6px; }
    .item { padding: 3px 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: default; }
    .item.grouped { padding-left: 24px; }
    .item.active { background: #2f6fde; color: #fff; }
    .item.selected:not(.active) { background: rgba(47,111,222,.12); }
    .item.disabled { color: #999; }
    .group { padding: 4px 12px 2px; font-weight: 600; color: #555; cursor: default; }
  `;

  function openSelect(select, byMouse) {
    closeActive();
    const items = [];
    const add = (opt, grouped) => {
      if (!opt.hidden) items.push({ opt, grouped, disabled: opt.disabled || (opt.parentElement && opt.parentElement.disabled) });
    };
    for (const child of select.children) {
      if (child instanceof HTMLOptGroupElement) {
        items.push({ group: child.label });
        for (const o of child.children) if (o instanceof HTMLOptionElement) add(o, true);
      } else if (child instanceof HTMLOptionElement) add(child, false);
    }
    if (!items.some((i) => i.opt)) return;

    const { host, panel } = createPopup(SELECT_CSS);
    panel.setAttribute('role', 'listbox');
    const cs = getComputedStyle(select);
    panel.style.fontFamily = cs.fontFamily;
    panel.style.fontSize = Math.max(13, parseFloat(cs.fontSize) || 13) + 'px';

    const state = { cur: -1, typed: '', typedAt: 0, pressOpen: !!byMouse, openedAt: Date.now() };
    const enabled = (i) => items[i] && items[i].opt && !items[i].disabled;
    const step = (from, dir) => { for (let i = from + dir; i >= 0 && i < items.length; i += dir) if (enabled(i)) return i; return from; };

    function setCur(i, center) {
      if (i < 0) return;
      if (state.cur >= 0) items[state.cur].el.classList.remove('active');
      state.cur = i;
      const el = items[i].el;
      el.classList.add('active');
      if (center) panel.scrollTop = el.offsetTop - panel.clientHeight / 2 + el.offsetHeight / 2;
      else if (el.offsetTop < panel.scrollTop) panel.scrollTop = el.offsetTop;
      else if (el.offsetTop + el.offsetHeight > panel.scrollTop + panel.clientHeight) panel.scrollTop = el.offsetTop + el.offsetHeight - panel.clientHeight;
    }
    function choose(i) {
      const opt = items[i].opt;
      closeActive('commit');
      select.focus({ preventScroll: true });
      if (!opt.selected) { opt.selected = true; fire(select, 'input', 'change'); }
    }

    items.forEach((it, i) => {
      const el = document.createElement('div');
      if (it.group !== undefined) { el.className = 'group'; el.textContent = it.group; }
      else {
        el.className = 'item' + (it.grouped ? ' grouped' : '') + (it.disabled ? ' disabled' : '') + (it.opt.selected ? ' selected' : '');
        el.textContent = it.opt.label || it.opt.text || ' ';
        el.addEventListener('mousemove', () => { if (!it.disabled) setCur(i); });
        el.addEventListener('click', () => { if (!it.disabled) choose(i); });
        // Press on the select, drag onto an option, release: picks it (like the native popup).
        el.addEventListener('mouseup', () => { if (state.pressOpen && !it.disabled && Date.now() - state.openedAt > 150) choose(i); });
      }
      it.el = el;
      panel.appendChild(el);
    });
    panel.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus on the <select>
    place(panel, select, { matchWidth: true });

    const sel = items.findIndex((i) => i.opt && i.opt.selected);
    setCur(sel >= 0 ? sel : step(-1, 1), true);

    active = {
      host, panel, kind: 'select', state,
      onKey(e) {
        const page = Math.max(1, Math.floor(panel.clientHeight / 24));
        const c = state.cur;
        switch (e.key) {
          case 'ArrowDown': setCur(step(c, 1)); return true;
          case 'ArrowUp': setCur(step(c, -1)); return true;
          case 'PageDown': { let i = c; for (let k = 0; k < page; k++) i = step(i, 1); setCur(i); return true; }
          case 'PageUp': { let i = c; for (let k = 0; k < page; k++) i = step(i, -1); setCur(i); return true; }
          case 'Home': setCur(step(-1, 1)); return true;
          case 'End': setCur(step(items.length, -1)); return true;
          case 'Enter': case ' ': if (c >= 0) choose(c); else closeActive(); return true;
          case 'Tab': if (c >= 0) choose(c); return false;
          case 'Escape': closeActive(); return true;
        }
        if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
          const now = Date.now();
          state.typed = (now - state.typedAt > 800 ? '' : state.typed) + e.key.toLowerCase();
          state.typedAt = now;
          const start = state.typed.length === 1 ? c + 1 : c;
          for (let k = 0; k < items.length; k++) {
            const i = (start + k) % items.length;
            if (enabled(i) && (items[i].opt.label || items[i].opt.text).trim().toLowerCase().startsWith(state.typed)) { setCur(i); break; }
          }
          return true;
        }
        return false;
      },
    };
  }

  // ==== Date / time pickers ==========================================================
  const DATE_TYPES = ['date', 'datetime-local', 'month', 'week', 'time'];
  const isPickerInput = (el) => el instanceof HTMLInputElement && !el.disabled && !el.readOnly
    && (DATE_TYPES.includes(el.type) || el.type === 'color');

  const locale = navigator.language || 'en-US';
  const hour12 = new Intl.DateTimeFormat(locale, { hour: 'numeric' }).resolvedOptions().hour12 !== false;
  const firstDayOfWeek = (() => {
    try { const wi = new Intl.Locale(locale).weekInfo || new Intl.Locale(locale).getWeekInfo(); return wi.firstDay % 7; } catch (_) { return 0; }
  })(); // 0 = Sunday
  const monthName = (y, m, style = 'long') => new Date(y, m, 1).toLocaleString(locale, { month: style });
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parseYMD = (s) => { const m = /^(\d{4,})-(\d\d)-(\d\d)/.exec(s || ''); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };

  // ISO 8601 week: { year, week } for a date.
  function isoWeek(d) {
    const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
    const day = t.getUTCDay() || 7;
    t.setUTCDate(t.getUTCDate() + 4 - day);
    const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
    return { year: t.getUTCFullYear(), week: Math.ceil(((t - yearStart) / 86400000 + 1) / 7) };
  }
  function weekStart(year, week) { // Monday of ISO week
    const jan4 = new Date(year, 0, 4);
    const mon = new Date(jan4); mon.setDate(jan4.getDate() - ((jan4.getDay() + 6) % 7) + (week - 1) * 7);
    return mon;
  }
  const weekValue = (d) => { const w = isoWeek(d); return `${w.year}-W${pad(w.week)}`; };

  const PICKER_CSS = `
    .panel { padding: 8px; display: flex; gap: 10px; }
    .cal { width: 238px; }
    .head { display: flex; align-items: center; gap: 2px; margin-bottom: 6px; }
    .head .title { flex: 1; text-align: center; font-weight: 600; }
    .head button { width: 26px; padding: 3px 0; font-size: 14px; }
    .grid { display: grid; grid-template-columns: repeat(7, 1fr); gap: 1px; }
    .grid.weeks { grid-template-columns: 28px repeat(7, 1fr); }
    .dow { text-align: center; font-size: 11px; color: #777; padding: 2px 0 4px; }
    .wk { text-align: center; font-size: 11px; color: #999; padding: 5px 0; }
    .day { text-align: center; padding: 5px 0; border-radius: 5px; }
    .day.other { color: #aaa; }
    .day.today { box-shadow: inset 0 0 0 1px #2f6fde; }
    .day.cursor { background: rgba(47,111,222,.15); }
    .day.selected { background: #2f6fde; color: #fff; }
    .day.disabled { color: #ccc; background: none; }
    .day:not(.disabled):hover { background: rgba(47,111,222,.15); }
    .day.selected:hover { background: #2f6fde; }
    .row-hover .day { background: rgba(47,111,222,.12); }
    .months { display: grid; grid-template-columns: repeat(3, 1fr); gap: 4px; }
    .months .day { padding: 10px 0; }
    .foot { display: flex; justify-content: space-between; margin-top: 8px; }
    .foot button { color: #2f6fde; }
    .time { display: flex; gap: 2px; height: 236px; }
    .col { overflow-y: auto; overscroll-behavior: contain; width: 46px; scrollbar-width: thin; }
    .col div { text-align: center; padding: 4px 0; border-radius: 5px; font-variant-numeric: tabular-nums; }
    .col div:hover { background: rgba(47,111,222,.15); }
    .col div.selected { background: #2f6fde; color: #fff; }
    .col div.disabled { color: #ccc; }
  `;

  function openDatePicker(input) {
    closeActive();
    const type = input.type;
    const original = input.value;
    const { host, panel } = createPopup(PICKER_CSS);
    panel.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus on the input

    const today = new Date();
    // For datetime-local the calendar compares whole days against the date part of min/max.
    const min = type === 'datetime-local' ? input.min.slice(0, 10) : input.min;
    const max = type === 'datetime-local' ? input.max.slice(0, 10) : input.max;
    const inRange = (v) => (!min || v >= min) && (!max || v <= max);

    // Current value as a Date (plus time for datetime-local / time).
    let date = null, hh = null, mm = null;
    if (type === 'date' || type === 'datetime-local') date = parseYMD(input.value);
    if (type === 'month' && /^\d{4,}-\d\d$/.test(input.value)) { const [y, m] = input.value.split('-'); date = new Date(+y, +m - 1, 1); }
    if (type === 'week') { const m = /^(\d{4,})-W(\d\d)$/.exec(input.value); if (m) date = weekStart(+m[1], +m[2]); }
    const tm = /(?:T|^)(\d\d):(\d\d)/.exec(input.value);
    if (tm && (type === 'time' || type === 'datetime-local')) { hh = +tm[1]; mm = +tm[2]; }

    let view = date ? new Date(date) : new Date(today.getFullYear(), today.getMonth(), today.getDate());
    let cursor = new Date(view);

    const commit = (value, close) => {
      setValue(input, value);
      if (close) { closeActive('commit'); input.focus({ preventScroll: true }); }
      else render();
    };
    const timePart = () => {
      if (hh === null) { const n = new Date(); hh = n.getHours(); mm = n.getMinutes(); }
      return `${pad(hh)}:${pad(mm)}`;
    };
    const pickDate = (d) => {
      if (!inRange(type === 'week' ? weekValue(d) : ymd(d))) return; // outside min/max
      date = d; cursor = new Date(d);
      if (type === 'date') commit(ymd(d), true);
      else if (type === 'week') commit(weekValue(d), true);
      else if (type === 'datetime-local') commit(`${ymd(d)}T${timePart()}`, false);
    };

    // ---- calendar / month grid
    function buildCalendar() {
      const cal = document.createElement('div');
      cal.className = 'cal';
      const head = document.createElement('div');
      head.className = 'head';
      const btn = (label, title, fn) => { const b = document.createElement('button'); b.textContent = label; b.title = title; b.onclick = fn; return b; };
      const title = document.createElement('div');
      title.className = 'title';

      if (type === 'month') {
        title.textContent = view.getFullYear();
        head.append(btn('‹', 'Previous year', () => { view.setFullYear(view.getFullYear() - 1); render(); }), title,
          btn('›', 'Next year', () => { view.setFullYear(view.getFullYear() + 1); render(); }));
        cal.appendChild(head);
        const grid = document.createElement('div');
        grid.className = 'months';
        for (let m = 0; m < 12; m++) {
          const v = `${view.getFullYear()}-${pad(m + 1)}`;
          const el = document.createElement('div');
          el.className = 'day' + (v === input.value ? ' selected' : '') + (cursor.getMonth() === m && cursor.getFullYear() === view.getFullYear() ? ' cursor' : '') + (inRange(v) ? '' : ' disabled');
          el.textContent = monthName(view.getFullYear(), m, 'short');
          if (inRange(v)) el.onclick = () => commit(v, true);
          grid.appendChild(el);
        }
        cal.appendChild(grid);
      } else {
        title.textContent = `${monthName(view.getFullYear(), view.getMonth())} ${view.getFullYear()}`;
        const shift = (months) => () => { view = new Date(view.getFullYear(), view.getMonth() + months, 1); render(); };
        head.append(btn('«', 'Previous year', shift(-12)), btn('‹', 'Previous month', shift(-1)), title,
          btn('›', 'Next month', shift(1)), btn('»', 'Next year', shift(12)));
        cal.appendChild(head);

        const weeks = type === 'week';
        const first = weeks ? 1 : firstDayOfWeek; // ISO weeks start on Monday
        const grid = document.createElement('div');
        grid.className = 'grid' + (weeks ? ' weeks' : '');
        if (weeks) grid.appendChild(Object.assign(document.createElement('div'), { className: 'dow', textContent: 'Wk' }));
        for (let i = 0; i < 7; i++) {
          const d = new Date(2024, 0, 7 + ((first + i) % 7)); // 2024-01-07 is a Sunday
          grid.appendChild(Object.assign(document.createElement('div'), { className: 'dow', textContent: d.toLocaleString(locale, { weekday: 'narrow' }) }));
        }
        const start = new Date(view.getFullYear(), view.getMonth(), 1);
        start.setDate(1 - ((start.getDay() - first + 7) % 7));
        const selWeek = weeks && date ? weekValue(date) : null;
        for (let row = 0; row < 6; row++) {
          const rowStart = new Date(start); rowStart.setDate(start.getDate() + row * 7);
          const cells = [];
          if (weeks) grid.appendChild(Object.assign(document.createElement('div'), { className: 'wk', textContent: isoWeek(rowStart).week }));
          for (let c = 0; c < 7; c++) {
            const d = new Date(rowStart); d.setDate(rowStart.getDate() + c);
            const v = weeks ? weekValue(d) : ymd(d);
            const ok = inRange(v);
            const el = document.createElement('div');
            const selected = weeks ? v === selWeek : date && ymd(d) === ymd(date);
            el.className = 'day' + (d.getMonth() !== view.getMonth() ? ' other' : '') + (ymd(d) === ymd(today) ? ' today' : '')
              + (ymd(d) === ymd(cursor) ? ' cursor' : '') + (selected ? ' selected' : '') + (ok ? '' : ' disabled');
            el.textContent = d.getDate();
            if (ok) el.onclick = () => pickDate(d);
            cells.push(el);
            grid.appendChild(el);
          }
          if (weeks) for (const el of cells) {
            el.onmouseenter = () => cells.forEach((x) => x.parentElement && x.classList.add('cursor'));
            el.onmouseleave = () => cells.forEach((x) => x.classList.remove('cursor'));
          }
        }
        cal.appendChild(grid);
      }

      const foot = document.createElement('div');
      foot.className = 'foot';
      const clear = btn('Clear', 'Clear', () => commit('', true));
      const nowLabel = type === 'week' ? 'This week' : type === 'month' ? 'This month' : 'Today';
      const nowValue = type === 'week' ? weekValue(today) : type === 'month' ? `${today.getFullYear()}-${pad(today.getMonth() + 1)}` : ymd(today);
      const todayBtn = btn(nowLabel, nowLabel, () => (type === 'month' ? commit(nowValue, true) : pickDate(new Date(today.getFullYear(), today.getMonth(), today.getDate()))));
      todayBtn.disabled = !inRange(nowValue);
      foot.append(clear, todayBtn);
      cal.appendChild(foot);
      return cal;
    }

    // ---- time columns
    function buildTime() {
      const wrap = document.createElement('div');
      wrap.className = 'time';
      const stepSec = Number(input.step) > 0 ? Number(input.step) : 60;
      const minStep = stepSec >= 60 && stepSec % 60 === 0 ? Math.min(30, stepSec / 60) : 1;
      const cols = [];
      const setTime = (h, m) => {
        hh = h; mm = m;
        const t = `${pad(hh)}:${pad(mm)}`;
        if (type === 'time') commit(t, false);
        else commit(`${ymd(date || today)}T${t}`, false);
        if (!date) date = new Date(today);
      };
      const col = (values, isSel, onPick) => {
        const c = document.createElement('div');
        c.className = 'col';
        for (const [label, v] of values) {
          const el = document.createElement('div');
          el.textContent = label;
          if (isSel(v)) el.className = 'selected';
          el.onclick = () => onPick(v);
          c.appendChild(el);
        }
        cols.push(c);
        wrap.appendChild(c);
      };
      const h = hh === null ? -1 : hh, m = mm === null ? -1 : mm;
      if (hour12) {
        col([...Array(12)].map((_, i) => [String(i === 0 ? 12 : i), i]), (v) => h >= 0 && h % 12 === v,
          (v) => setTime((h >= 12 ? 12 : 0) + v, Math.max(0, m)));
      } else {
        col([...Array(24)].map((_, i) => [pad(i), i]), (v) => v === h, (v) => setTime(v, Math.max(0, m)));
      }
      col([...Array(Math.ceil(60 / minStep))].map((_, i) => [pad(i * minStep), i * minStep]), (v) => v === m,
        (v) => setTime(Math.max(0, h), v));
      if (hour12) col([['AM', 0], ['PM', 12]], (v) => h >= 0 && (h >= 12 ? 12 : 0) === v,
        (v) => setTime((Math.max(0, h) % 12) + v, Math.max(0, m)));
      // Scroll the selected values into view once laid out.
      requestAnimationFrame(() => cols.forEach((c) => { const s = c.querySelector('.selected'); if (s) c.scrollTop = s.offsetTop - c.clientHeight / 2 + 12; }));
      return wrap;
    }

    function render() {
      const keep = [...panel.querySelectorAll('.col')].map((c) => c.scrollTop);
      panel.innerHTML = '';
      if (type !== 'time') panel.appendChild(buildCalendar());
      if (type === 'time' || type === 'datetime-local') panel.appendChild(buildTime());
      if (keep.length) requestAnimationFrame(() => panel.querySelectorAll('.col').forEach((c, i) => { c.scrollTop = keep[i]; }));
    }

    render();
    place(panel, input);

    const moveCursor = (days, months = 0) => {
      cursor = months ? new Date(cursor.getFullYear(), cursor.getMonth() + months, Math.min(cursor.getDate(), 28)) : new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() + days);
      if (type === 'month') view = new Date(cursor.getFullYear(), 0, 1);
      else view = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
      render();
    };

    active = {
      host, panel, kind: 'date',
      onKey(e) {
        switch (e.key) {
          case 'Escape': setValue(input, original); closeActive(); input.focus({ preventScroll: true }); return true;
          case 'Enter':
            if (type === 'time') { closeActive('commit'); return true; }
            if (type === 'month') { const v = `${cursor.getFullYear()}-${pad(cursor.getMonth() + 1)}`; if (inRange(v)) commit(v, true); return true; }
            if (type === 'datetime-local' && date && ymd(date) === ymd(cursor)) { closeActive('commit'); return true; }
            pickDate(new Date(cursor));
            if (type === 'datetime-local') { /* stays open for the time */ }
            return true;
          case 'ArrowLeft': if (type !== 'time') { type === 'month' ? moveCursor(0, -1) : moveCursor(-1); return true; } return false;
          case 'ArrowRight': if (type !== 'time') { type === 'month' ? moveCursor(0, 1) : moveCursor(1); return true; } return false;
          case 'ArrowUp': if (type !== 'time') { type === 'month' ? moveCursor(0, -3) : moveCursor(-7); return true; } return false;
          case 'ArrowDown': if (type !== 'time') { type === 'month' ? moveCursor(0, 3) : moveCursor(7); return true; } return false;
          case 'PageUp': if (type !== 'time') { moveCursor(0, e.shiftKey || type === 'month' ? -12 : -1); return true; } return false;
          case 'PageDown': if (type !== 'time') { moveCursor(0, e.shiftKey || type === 'month' ? 12 : 1); return true; } return false;
          case 'Tab': closeActive('commit'); return false;
        }
        return false;
      },
    };
  }

  // ==== Colour picker ================================================================
  const COLOR_CSS = `
    .panel { padding: 10px; width: 232px; }
    .sv { position: relative; height: 140px; border-radius: 5px; cursor: crosshair; }
    .sv .w, .sv .b { position: absolute; inset: 0; border-radius: 5px; }
    .sv .w { background: linear-gradient(to right, #fff, rgba(255,255,255,0)); }
    .sv .b { background: linear-gradient(to top, #000, rgba(0,0,0,0)); }
    .knob { position: absolute; width: 12px; height: 12px; margin: -7px 0 0 -7px; border: 2px solid #fff; border-radius: 50%; box-shadow: 0 0 0 1px rgba(0,0,0,.5); pointer-events: none; }
    .hue { position: relative; height: 12px; margin: 10px 0; border-radius: 6px; cursor: pointer;
      background: linear-gradient(to right, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00); }
    .hue .knob { top: 6px; }
    .row { display: flex; align-items: center; gap: 8px; }
    .swatch { width: 28px; height: 28px; border-radius: 5px; box-shadow: inset 0 0 0 1px rgba(0,0,0,.2); flex: none; }
    input { flex: 1; min-width: 0; font: 13px ui-monospace, Menlo, monospace; padding: 5px 7px; border: 1px solid #ccc; border-radius: 5px; color: #111; background: #fff; }
    .presets { display: grid; grid-template-columns: repeat(8, 1fr); gap: 4px; margin-top: 10px; }
    .presets div { height: 20px; border-radius: 4px; box-shadow: inset 0 0 0 1px rgba(0,0,0,.15); cursor: pointer; }
  `;
  const PRESETS = ['#000000', '#555555', '#aaaaaa', '#ffffff', '#ff3b30', '#ff9500', '#ffcc00', '#34c759',
    '#00c7be', '#30b0c7', '#007aff', '#5856d6', '#af52de', '#ff2d55', '#a2845e', '#8e8e93'];

  const hexToRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const rgbToHex = (r, g, b) => '#' + [r, g, b].map((x) => pad(Math.round(x).toString(16))).join('');
  function rgbToHsv(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    let h = 0;
    if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return [(h * 60 + 360) % 360, max ? d / max : 0, max];
  }
  function hsvToRgb(h, s, v) {
    const f = (n) => { const k = (n + h / 60) % 6; return (v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255; };
    return [f(5), f(3), f(1)];
  }

  function openColorPicker(input) {
    closeActive();
    const original = input.value || '#000000';
    let [h, s, v] = rgbToHsv(...hexToRgb(/^#[0-9a-f]{6}$/i.test(original) ? original : '#000000'));
    const { host, panel } = createPopup(COLOR_CSS);
    panel.innerHTML = `
      <div class="sv"><div class="w"></div><div class="b"></div><div class="knob"></div></div>
      <div class="hue"><div class="knob"></div></div>
      <div class="row"><div class="swatch"></div><input spellcheck="false" maxlength="7" aria-label="Hex colour"></div>
      <div class="presets"></div>`;
    const sv = panel.querySelector('.sv'), svKnob = sv.querySelector('.knob');
    const hue = panel.querySelector('.hue'), hueKnob = hue.querySelector('.knob');
    const swatch = panel.querySelector('.swatch'), hex = panel.querySelector('input');
    const presets = panel.querySelector('.presets');
    for (const c of PRESETS) {
      const d = document.createElement('div');
      d.style.background = c;
      d.title = c;
      d.onclick = () => { [h, s, v] = rgbToHsv(...hexToRgb(c)); update(true); };
      presets.appendChild(d);
    }

    function update(fromPicker) {
      const color = rgbToHex(...hsvToRgb(h, s, v));
      sv.style.background = `hsl(${h}, 100%, 50%)`;
      svKnob.style.left = s * 100 + '%';
      svKnob.style.top = (1 - v) * 100 + '%';
      hueKnob.style.left = (h / 360) * 100 + '%';
      swatch.style.background = color;
      if (fromPicker) hex.value = color;
      setValue(input, color, ['input']); // live, like the native picker; 'change' on close
    }

    const drag = (el, onMove) => el.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const move = (ev) => { const r = el.getBoundingClientRect(); onMove(Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height))); update(true); };
      move(e);
      const up = () => { window.removeEventListener('mousemove', move, true); window.removeEventListener('mouseup', up, true); };
      window.addEventListener('mousemove', move, true);
      window.addEventListener('mouseup', up, true);
    });
    drag(sv, (x, y) => { s = x; v = 1 - y; });
    drag(hue, (x) => { h = Math.min(359.9, x * 360); });
    hex.addEventListener('input', () => {
      let t = hex.value.trim();
      if (!t.startsWith('#')) t = '#' + t;
      if (/^#[0-9a-f]{6}$/i.test(t)) { [h, s, v] = rgbToHsv(...hexToRgb(t.toLowerCase())); update(false); }
    });

    update(true);
    place(panel, input);

    active = {
      host, panel, kind: 'color',
      onClose(reason) { if (reason !== 'revert' && input.value !== original) fire(input, 'change'); },
      onKey(e) {
        if (e.key === 'Escape') {
          input.value = original; fire(input, 'input');
          closeActive('revert'); input.focus({ preventScroll: true });
          return true;
        }
        if (e.key === 'Enter') { closeActive('commit'); input.focus({ preventScroll: true }); return true; }
        return false; // let typing reach the hex field
      },
    };
  }

  // ==== Triggers =====================================================================
  // Date/time inputs open their picker from the calendar/clock icon at the right edge.
  function onPickerIcon(input, e) {
    const r = input.getBoundingClientRect();
    const cs = getComputedStyle(input);
    const inner = r.right - parseFloat(cs.borderRightWidth || 0) - parseFloat(cs.paddingRight || 0);
    return e.clientX >= inner - 24 && e.clientX <= r.right;
  }

  function openFor(el, byMouse) {
    if (isDropdown(el)) return openSelect(el, byMouse);
    if (el.type === 'color') return openColorPicker(el);
    return openDatePicker(el);
  }

  let suppressClickOn = null;

  window.addEventListener('mousedown', (e) => {
    const path = e.composedPath();
    if (active && path.includes(active.host)) return; // inside the popup
    // Clicking the control that opened the popup toggles it closed.
    if (active && active.anchor && path.includes(active.anchor)) {
      const anchor = active.anchor;
      const toggles = anchor instanceof HTMLSelectElement || anchor.type === 'color' || (e.button === 0 && onPickerIcon(anchor, e));
      if (toggles) {
        e.preventDefault();
        suppressClickOn = anchor;
        closeActive('commit');
        return;
      }
    }
    if (active) closeActive('commit');
    if (e.button !== 0 || !(e.target instanceof Element)) return;

    const select = e.target.closest('select');
    if (select && isDropdown(select)) {
      e.preventDefault(); // stops the (invisible) native popup
      select.focus({ preventScroll: true });
      openSelect(select, true);
      if (active) active.anchor = select;
      return;
    }
    const input = e.target.closest('input');
    if (input && isPickerInput(input) && (input.type === 'color' || onPickerIcon(input, e))) {
      e.preventDefault();
      input.focus({ preventScroll: true });
      suppressClickOn = input;
      openFor(input, true);
      if (active) active.anchor = input;
    }
  }, true);

  // The click after that mousedown would open the native picker as well.
  window.addEventListener('click', (e) => {
    if (suppressClickOn && e.composedPath().includes(suppressClickOn)) e.preventDefault();
    suppressClickOn = null;
  }, true);

  // The press that opened a dropdown is over once the button comes up.
  window.addEventListener('mouseup', () => {
    if (active && active.state) setTimeout(() => { if (active && active.state) active.state.pressOpen = false; }, 0);
  }, true);

  window.addEventListener('keydown', (e) => {
    if (active) {
      if (active.onKey(e)) { e.preventDefault(); e.stopImmediatePropagation(); }
      return;
    }
    const el = document.activeElement;
    let opens = false;
    if (isDropdown(el)) {
      opens = e.key === ' ' || e.key === 'F4' || (e.altKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp'))
        || (isMac && !e.altKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter'));
    } else if (el instanceof HTMLInputElement && isPickerInput(el)) {
      opens = el.type === 'color' ? (e.key === ' ' || e.key === 'Enter')
        : (e.key === 'F4' || (e.altKey && e.key === 'ArrowDown'));
    }
    if (opens) {
      e.preventDefault();
      e.stopImmediatePropagation();
      openFor(el, false);
      if (active) active.anchor = el;
    }
  }, true);

  // Close when the page scrolls (outside the popup), resizes, or loses focus.
  window.addEventListener('scroll', (e) => {
    if (active && !e.composedPath().includes(active.host)) closeActive('commit');
  }, true);
  window.addEventListener('resize', () => closeActive('commit'));
  window.addEventListener('blur', () => closeActive('commit'));
  window.addEventListener('pagehide', () => closeActive());
})();
